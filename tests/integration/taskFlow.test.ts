import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { TaskService } from '../../src/main/queue/taskService'
import { HookServer } from '../../src/main/monitor/hookServer'
import type { PtyLike, PtySpawner } from '../../src/main/sessions/sessionManager'
import { openDb } from '../../src/main/db/db'
import { getTask, listEvents } from '../../src/main/db/taskRepo'
import { getUsage } from '../../src/main/db/usageRepo'
import { listAlerts } from '../../src/main/db/alertRepo'
import type { Alert } from '../../src/shared/types'

const fakeScript = path.resolve('tests/fake-agent.mjs')
const reporter = path.resolve('resources/hook-reporter.cjs')
const originalReporterEnv = process.env.AGENT_PANEL_FAKE_REPORTER
const dirs: string[] = []
const cleanups: (() => Promise<void> | void)[] = []

afterEach(async () => {
  // 逆序清理：先停轮询/关服务，再关数据库与 HTTP 服务
  for (const cleanup of cleanups.splice(0).reverse()) {
    try {
      await cleanup()
    } catch {
      // 清理阶段尽量继续执行后续清理，避免掩盖测试本身的失败
    }
  }
  if (originalReporterEnv === undefined) delete process.env.AGENT_PANEL_FAKE_REPORTER
  else process.env.AGENT_PANEL_FAKE_REPORTER = originalReporterEnv
  for (const d of dirs.splice(0)) {
    try {
      fs.rmSync(d, { recursive: true, force: true })
    } catch {
      // 临时目录清理失败不影响测试结论
    }
  }
})

const waitFor = async (
  desc: string,
  check: () => boolean,
  diag?: () => string,
  timeoutMs = 10_000
): Promise<void> => {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (check()) return
    await new Promise((r) => setTimeout(r, 50))
  }
  const detail = diag ? diag() : ''
  throw new Error(`waitFor 超时（${desc}）${detail ? `，当前状态：${detail}` : ''}`)
}

describe('端到端任务流（假 Codex agent）', () => {
  it('runs a task through logs, hooks, usage, completion alert and exit', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ap-e2e-'))
    const workdir = fs.mkdtempSync(path.join(os.tmpdir(), 'ap-e2e-work-'))
    dirs.push(dir, workdir)
    process.env.AGENT_PANEL_FAKE_REPORTER = reporter

    const db = openDb(':memory:')
    cleanups.push(() => {
      db.close()
    })

    let svc!: TaskService
    const hookServer = new HookServer((msg) => svc.handleHook(msg))
    await hookServer.start()
    cleanups.push(() => hookServer.stop())

    const toasts: Alert[] = []
    const childSpawner: PtySpawner = (file, args, opts) => {
      if (file !== 'fake') throw new Error(`测试仅允许启动 fake agent，实际命令：${file}`)
      const child = spawn(process.execPath, [fakeScript, ...args], {
        cwd: opts.cwd,
        env: opts.env,
        stdio: ['pipe', 'pipe', 'pipe']
      })
      let dataCb: (d: string) => void = () => {}
      let exitCb: (e: { exitCode: number | null }) => void = () => {}
      let exited = false
      const emitExit = (exitCode: number | null) => {
        if (exited) return
        exited = true
        exitCb({ exitCode })
      }
      child.stdout.on('data', (d: Buffer) => dataCb(d.toString('utf8')))
      // 消费 stderr 避免管道写满阻塞；stdin 关闭后的 EPIPE 也静默处理
      child.stderr.resume()
      child.stdin.on('error', () => {})
      child.on('exit', (code) => emitExit(code))
      child.on('error', () => emitExit(null))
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
      spawnPty: childSpawner,
      commandResolver: () => 'fake'
    })
    cleanups.push(() => svc.shutdown())

    const [task] = svc.createTasks([{ prompt: 'do it', workdir, agent: 'codex', providerId: '' }])

    const pollTimer = setInterval(() => svc.poll(), 100)
    cleanups.push(() => clearInterval(pollTimer))

    const diag = () => {
      const t = getTask(db, task.id)
      const events = listEvents(db, task.id).map((e) => `${e.kind}:${e.summary}`)
      return `status=${t?.status} exitCode=${t?.exitCode} sessionId=${t?.cliSessionId} usage=${JSON.stringify(getUsage(db, task.id))} events=[${events.join(' | ')}]`
    }

    // hook 与日志两条路径都可能先触发 idle，这里等全部结果落库，避免顺序竞态
    await waitFor(
      '任务 idle 且 hook 会话 ID、日志用量与事件均已落库',
      () => {
        const t = getTask(db, task.id)
        if (t?.status !== 'idle' || t.cliSessionId !== 'th-e2e') return false
        const u = getUsage(db, task.id)
        if (!u || u.inputTokens !== 1200 || u.outputTokens !== 30 || u.cacheReadTokens !== 100 || u.model !== 'fake-model') {
          return false
        }
        const events = listEvents(db, task.id)
        return (
          events.some((e) => e.kind === 'tool_use' && e.summary === '运行 echo hi') &&
          events.some((e) => e.kind === 'turn_end')
        )
      },
      diag
    )

    const afterIdle = getTask(db, task.id)
    expect(afterIdle?.status).toBe('idle')
    expect(afterIdle?.cliSessionId).toBe('th-e2e')

    const u = getUsage(db, task.id)
    expect(u?.inputTokens).toBe(1200)
    expect(u?.outputTokens).toBe(30)
    expect(u?.cacheReadTokens).toBe(100)
    expect(u?.model).toBe('fake-model')

    const events = listEvents(db, task.id)
    expect(events.some((e) => e.kind === 'tool_use' && e.summary === '运行 echo hi')).toBe(true)
    expect(events.filter((e) => e.kind === 'turn_end')).toHaveLength(1)

    // 终端输出已落盘到任务日志（fake agent 的 stdout）
    expect(fs.readFileSync(svc.logFilePath(task.id), 'utf8')).toContain('fake agent started')

    await waitFor(
      'completed 告警到达 toast',
      () => toasts.some((a) => a.type === 'completed' && a.level === 'normal'),
      diag
    )
    expect(toasts.filter((a) => a.type === 'completed')).toHaveLength(1)
    const alertRows = listAlerts(db).filter((a) => a.taskId === task.id && a.type === 'completed')
    expect(alertRows).toHaveLength(1)
    expect(alertRows[0].level).toBe('normal')

    svc.writeTerminal(task.id, 'exit\n')
    await waitFor('进程退出后任务状态为 closed', () => getTask(db, task.id)?.status === 'closed', diag)
    expect(getTask(db, task.id)?.exitCode).toBe(0)
  })
})
