import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { TaskService } from '../../src/main/queue/taskService'
import { HookServer } from '../../src/main/monitor/hookServer'
import type { PtyLike, PtySpawner } from '../../src/main/sessions/sessionManager'
import { openDb, type DB } from '../../src/main/db/db'
import { getTask, listEvents } from '../../src/main/db/taskRepo'
import { getUsage } from '../../src/main/db/usageRepo'
import { listAlerts } from '../../src/main/db/alertRepo'
import type { Alert } from '../../src/shared/types'

// 通过 import.meta.url 定位脚本，不依赖测试进程的 cwd
const fakeScript = fileURLToPath(new URL('../fake-agent.mjs', import.meta.url))
const reporter = fileURLToPath(new URL('../../resources/hook-reporter.cjs', import.meta.url))

// 与测试中 TaskService 轮询间隔一致
const POLL_INTERVAL_MS = 100
// 每段等待 5s；fake-agent.mjs 启动延迟为 300ms，主流程最多经历前两段失败路径，合计 10s < vitest testTimeout (15s)
const WAIT_TIMEOUT_MS = 5000
// cleanup 等待子进程退出的短超时
const CLEANUP_EXIT_WAIT_MS = 2000
// 子进程 stdout/stderr 尾部诊断上限（各 8KB）
const OUTPUT_TAIL_LIMIT = 8 * 1024
const RESUME_SESSION_ID = 'th-e2e'
const FAKE_MODEL = 'fake-model'
const EXPECTED_USAGE = { inputTokens: 1200, outputTokens: 30, cacheReadTokens: 100 }

interface SpawnedProc {
  child: ChildProcessWithoutNullStreams
  stdoutTail: string
  stderrTail: string
  spawnError: string | null
}

const dirs: string[] = []
const cleanups: (() => Promise<void> | void)[] = []
const procs: SpawnedProc[] = []

function appendTail(current: string, chunk: string): string {
  const next = current + chunk
  return next.length > OUTPUT_TAIL_LIMIT ? next.slice(-OUTPUT_TAIL_LIMIT) : next
}

function waitForChildExit(child: ChildProcessWithoutNullStreams, timeoutMs: number): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve()
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, timeoutMs)
    child.once('exit', () => {
      clearTimeout(timer)
      resolve()
    })
  })
}

afterEach(async () => {
  // 失败路径：先结束仍存活的 fake agent 子进程并等待短超时（最多 2s），再清理服务与临时目录
  for (const p of procs) {
    const child = p.child
    if (child.exitCode === null && child.signalCode === null) {
      try {
        child.kill()
      } catch {
        // 进程可能已退出，忽略
      }
    }
  }
  await Promise.all(procs.map((p) => waitForChildExit(p.child, CLEANUP_EXIT_WAIT_MS)))
  procs.length = 0

  // 逆序清理（注册顺序：db.close → HookServer.stop → TaskService.shutdown → 轮询定时器）：
  // 先停轮询定时器，再停 TaskService（关闭会话）与 HookServer，最后关闭数据库
  for (const cleanup of cleanups.splice(0).reverse()) {
    try {
      await cleanup()
    } catch {
      // 清理阶段尽量继续执行后续清理，避免掩盖测试本身的失败
    }
  }
  for (const d of dirs.splice(0)) {
    try {
      fs.rmSync(d, { recursive: true, force: true })
    } catch (err) {
      // 临时目录清理失败不影响测试结论，但保留告警便于排查文件占用
      console.warn(`[e2e] 清理临时目录失败: ${d}`, err)
    }
  }
})

const waitFor = async (
  desc: string,
  check: () => boolean,
  diag?: () => string,
  timeoutMs = WAIT_TIMEOUT_MS
): Promise<void> => {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    let ok = false
    try {
      ok = check()
    } catch (err) {
      const detail = diag ? diag() : ''
      const reason = err instanceof Error ? err.message : String(err)
      throw new Error(`waitFor 检查异常（${desc}）：${reason}${detail ? `，当前状态：${detail}` : ''}`)
    }
    if (ok) return
    await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS))
  }
  const detail = diag ? diag() : ''
  throw new Error(`waitFor 超时（${desc}）${detail ? `，当前状态：${detail}` : ''}`)
}

function createFakeSpawner(reporterPath: string | null): PtySpawner {
  return (file, args, opts) => {
    if (file !== 'fake') throw new Error(`测试仅允许启动 fake agent，实际命令：${file}`)
    // 仅通过子进程 env 注入 reporter，避免修改 process.env 造成跨用例污染。
    // 未启用 reporter 时显式置空，覆盖宿主环境可能残留的同名变量以进入纯日志 fallback 路径。
    const env: Record<string, string> = {
      ...opts.env,
      AGENT_PANEL_FAKE_REPORTER: reporterPath ?? ''
    }
    const child = spawn(process.execPath, [fakeScript, ...args], {
      cwd: opts.cwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe']
    })
    const proc: SpawnedProc = { child, stdoutTail: '', stderrTail: '', spawnError: null }
    procs.push(proc)

    let dataCb: (d: string) => void = () => {}
    let exitCb: (e: { exitCode: number | null }) => void = () => {}
    let exited = false
    const emitExit = (exitCode: number | null) => {
      if (exited) return
      exited = true
      exitCb({ exitCode })
    }
    // 显式按 UTF-8 解码，避免多字节字符跨 chunk 截断；同时保留 stdout/stderr 尾部用于超时诊断
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk) => {
      const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8')
      proc.stdoutTail = appendTail(proc.stdoutTail, text)
      dataCb(text)
    })
    child.stderr.on('data', (chunk) => {
      // 消费 stderr 避免管道写满阻塞，并保留尾部用于诊断
      const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8')
      proc.stderrTail = appendTail(proc.stderrTail, text)
    })
    // stdin 关闭后的 EPIPE 静默处理
    child.stdin.on('error', () => {})
    // 用 close 而非 exit，确保 stdout/stderr 在通知退出前已冲刷完毕
    child.on('close', (code) => emitExit(code ?? null))
    child.on('error', (err) => {
      proc.spawnError = err instanceof Error ? err.message : String(err)
      emitExit(null)
    })

    const pty: PtyLike = {
      pid: child.pid ?? 0,
      onData: (cb) => {
        dataCb = cb
      },
      onExit: (cb) => {
        exitCb = cb
      },
      write: (d) => {
        child.stdin.write(d)
      },
      resize: () => {},
      kill: () => {
        child.kill()
      }
    }
    return pty
  }
}

interface Harness {
  workdir: string
  db: DB
  svc: TaskService
  toasts: Alert[]
  getPollError: () => string | null
}

async function setupHarness(opts: { reporterPath: string | null }): Promise<Harness> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ap-e2e-'))
  const workdir = fs.mkdtempSync(path.join(os.tmpdir(), 'ap-e2e-work-'))
  dirs.push(dir, workdir)

  const db = openDb(':memory:')
  cleanups.push(() => {
    db.close()
  })

  let svc!: TaskService
  const hookServer = new HookServer((msg) => svc.handleHook(msg))
  await hookServer.start()
  cleanups.push(() => hookServer.stop())

  const toasts: Alert[] = []
  let pollError: string | null = null
  svc = new TaskService({
    db,
    appData: dir,
    hookReporterPath: reporter,
    pricingFallbackPath: path.join(dir, 'none.json'),
    ccSwitchDir: path.join(dir, 'no-cc'),
    hookUrl: hookServer.url,
    hookToken: hookServer.token,
    notifier: {
      toast: (a) => toasts.push(a),
      trayUpdate: () => {},
      sound: () => {},
      webhook: async () => ({ ok: true })
    },
    emit: () => {},
    spawnPty: createFakeSpawner(opts.reporterPath),
    commandResolver: () => 'fake'
  })
  cleanups.push(() => svc.shutdown())

  const pollTimer = setInterval(() => {
    try {
      svc.poll()
    } catch (err) {
      pollError = err instanceof Error ? (err.stack ?? err.message) : String(err)
    }
  }, POLL_INTERVAL_MS)
  cleanups.push(() => clearInterval(pollTimer))

  return { workdir, db, svc, toasts, getPollError: () => pollError }
}

function buildDiag(h: Harness, taskId: string): () => string {
  return () => {
    const t = getTask(h.db, taskId)
    const events = listEvents(h.db, taskId).map((e) => `${e.kind}:${e.summary}`)
    const toastList = h.toasts.map((a) => `${a.type}/${a.level}`)
    const dbAlerts = listAlerts(h.db)
      .filter((a) => a.taskId === taskId)
      .map((a) => `${a.type}/${a.level}`)
    const procInfo = procs.map((p, idx) => {
      const parts = [`#${idx} exit=${p.child.exitCode ?? p.child.signalCode ?? 'running'}`]
      if (p.spawnError) parts.push(`spawnError=${p.spawnError}`)
      if (p.stdoutTail) parts.push(`stdoutTail=${JSON.stringify(p.stdoutTail)}`)
      if (p.stderrTail) parts.push(`stderrTail=${JSON.stringify(p.stderrTail)}`)
      return parts.join(' ')
    })
    return [
      `status=${t?.status} exitCode=${t?.exitCode} sessionId=${t?.cliSessionId}`,
      `usage=${JSON.stringify(getUsage(h.db, taskId))}`,
      `events=[${events.join(' | ')}]`,
      `toasts=[${toastList.join(', ')}]`,
      `dbAlerts=[${dbAlerts.join(', ')}]`,
      `pollError=${h.getPollError() ?? 'none'}`,
      `procs=[${procInfo.join(' ; ')}]`
    ].join(' ')
  }
}

describe('端到端任务流（假 Codex agent）', () => {
  it('runs a task through logs, hooks, usage, completion alert and exit', async () => {
    const h = await setupHarness({ reporterPath: reporter })
    const [task] = h.svc.createTasks([{ prompt: 'do it', workdir: h.workdir, agent: 'codex', providerId: '' }])
    const diag = buildDiag(h, task.id)

    // hook 与日志两条路径都可能先触发 idle，这里等全部结果落库，避免顺序竞态
    await waitFor(
      '任务 idle 且 hook 会话 ID、日志用量与事件均已落库',
      () => {
        const t = getTask(h.db, task.id)
        if (t?.status !== 'idle' || t.cliSessionId !== RESUME_SESSION_ID) return false
        const u = getUsage(h.db, task.id)
        if (
          !u ||
          u.inputTokens !== EXPECTED_USAGE.inputTokens ||
          u.outputTokens !== EXPECTED_USAGE.outputTokens ||
          u.cacheReadTokens !== EXPECTED_USAGE.cacheReadTokens ||
          u.model !== FAKE_MODEL
        ) {
          return false
        }
        const events = listEvents(h.db, task.id)
        return (
          events.some((e) => e.kind === 'tool_use' && e.summary === '运行 echo hi') &&
          events.some((e) => e.kind === 'turn_end')
        )
      },
      diag
    )

    const afterIdle = getTask(h.db, task.id)
    expect(afterIdle?.status).toBe('idle')
    expect(afterIdle?.cliSessionId).toBe(RESUME_SESSION_ID)

    const u = getUsage(h.db, task.id)
    expect(u?.inputTokens).toBe(EXPECTED_USAGE.inputTokens)
    expect(u?.outputTokens).toBe(EXPECTED_USAGE.outputTokens)
    expect(u?.cacheReadTokens).toBe(EXPECTED_USAGE.cacheReadTokens)
    expect(u?.model).toBe(FAKE_MODEL)

    const events = listEvents(h.db, task.id)
    expect(events.some((e) => e.kind === 'tool_use' && e.summary === '运行 echo hi')).toBe(true)
    // 退出后 handleProcessExit 会为 closed 任务追加一条 turn_end 事件，因此精确计数断言必须在退出前
    expect(events.filter((e) => e.kind === 'turn_end')).toHaveLength(1)

    // 终端输出已落盘到任务日志（fake agent 的 stdout）
    expect(fs.readFileSync(h.svc.logFilePath(task.id), 'utf8')).toContain('fake agent started')

    await waitFor(
      'completed 告警到达 toast',
      () => h.toasts.some((a) => a.type === 'completed' && a.level === 'normal'),
      diag
    )
    expect(h.toasts.filter((a) => a.type === 'completed')).toHaveLength(1)
    const alertRows = listAlerts(h.db).filter((a) => a.taskId === task.id && a.type === 'completed')
    expect(alertRows).toHaveLength(1)
    expect(alertRows[0].level).toBe('normal')

    h.svc.writeTerminal(task.id, 'exit\n')
    await waitFor('进程退出后任务状态为 closed', () => getTask(h.db, task.id)?.status === 'closed', diag)
    expect(getTask(h.db, task.id)?.exitCode).toBe(0)
  })

  it('falls back to log parsing when Codex notify is unavailable', async () => {
    const h = await setupHarness({ reporterPath: null })
    const [task] = h.svc.createTasks([
      { prompt: 'do it without notify', workdir: h.workdir, agent: 'codex', providerId: '' }
    ])
    const diag = buildDiag(h, task.id)

    // 不触发 notify：仅靠日志解析（turn_context/token_count/item_completed/task_complete）推进状态与用量
    await waitFor(
      '无 notify 时仅靠日志解析进入 idle 并落库用量与事件',
      () => {
        const t = getTask(h.db, task.id)
        if (t?.status !== 'idle') return false
        const u = getUsage(h.db, task.id)
        if (
          !u ||
          u.inputTokens !== EXPECTED_USAGE.inputTokens ||
          u.outputTokens !== EXPECTED_USAGE.outputTokens ||
          u.cacheReadTokens !== EXPECTED_USAGE.cacheReadTokens ||
          u.model !== FAKE_MODEL
        ) {
          return false
        }
        const events = listEvents(h.db, task.id)
        return (
          events.some((e) => e.kind === 'tool_use' && e.summary === '运行 echo hi') &&
          events.some((e) => e.kind === 'turn_end')
        )
      },
      diag
    )

    const afterIdle = getTask(h.db, task.id)
    expect(afterIdle?.status).toBe('idle')
    // Codex 日志解析不产出会话 ID，未启用 notify 时 cliSessionId 保持为空（“恢复”不可用）
    expect(afterIdle?.cliSessionId).toBeNull()

    const u = getUsage(h.db, task.id)
    expect(u?.inputTokens).toBe(EXPECTED_USAGE.inputTokens)
    expect(u?.outputTokens).toBe(EXPECTED_USAGE.outputTokens)
    expect(u?.cacheReadTokens).toBe(EXPECTED_USAGE.cacheReadTokens)
    expect(u?.model).toBe(FAKE_MODEL)

    const events = listEvents(h.db, task.id)
    expect(events.some((e) => e.kind === 'tool_use' && e.summary === '运行 echo hi')).toBe(true)
    // 同上：退出会追加 turn_end，计数断言需在退出前完成
    expect(events.filter((e) => e.kind === 'turn_end')).toHaveLength(1)

    expect(fs.readFileSync(h.svc.logFilePath(task.id), 'utf8')).toContain('fake agent started')

    await waitFor(
      'completed 告警到达 toast',
      () => h.toasts.some((a) => a.type === 'completed' && a.level === 'normal'),
      diag
    )
    expect(h.toasts.filter((a) => a.type === 'completed')).toHaveLength(1)
    const alertRows = listAlerts(h.db).filter((a) => a.taskId === task.id && a.type === 'completed')
    expect(alertRows).toHaveLength(1)
    expect(alertRows[0].level).toBe('normal')

    h.svc.writeTerminal(task.id, 'exit\n')
    await waitFor('进程退出后任务状态为 closed', () => getTask(h.db, task.id)?.status === 'closed', diag)
    const finalTask = getTask(h.db, task.id)
    expect(finalTask?.status).toBe('closed')
    expect(finalTask?.exitCode).toBe(0)
  })
})
