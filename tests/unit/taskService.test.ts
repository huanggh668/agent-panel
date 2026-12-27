import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parse as parseToml } from 'smol-toml'
import { afterEach, describe, expect, it } from 'vitest'
import { TaskService } from '../../src/main/queue/taskService'
import type { PtyLike, PtySpawner } from '../../src/main/sessions/sessionManager'
import { openDb, type DB } from '../../src/main/db/db'
import { createTask, getTask, listEvents, updateTask } from '../../src/main/db/taskRepo'
import { addUsageDelta, dayKey, getDailyTotals, getUsage } from '../../src/main/db/usageRepo'
import { listAlerts } from '../../src/main/db/alertRepo'
import { saveAppSettings } from '../../src/main/db/settingsRepo'
import { DEFAULT_SETTINGS } from '../../src/shared/defaults'
import { resolvePiAgentDir } from '../../src/main/skills/skillScanner'
import { locateCodexTranscript } from '../../src/main/monitor/transcriptLocator'
import type { Alert, Task } from '../../src/shared/types'
import type { PanelEvent } from '../../src/shared/ipc'

const MAX_LOG_BYTES = 5 * 1024 * 1024
const TRUNCATION_NOTICE = '\r\n[--- 日志已截断，仅保留后半段 ---]\r\n'

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

interface SpawnRec {
  file: string
  args: string[]
  opts: { cwd: string; env: Record<string, string>; cols: number; rows: number }
  writes: string[]
  killed: boolean
  emitExit: (c: number | null) => void
  emitData: (d: string) => void
}

interface MakeSvcOptions {
  /** 第 attempt 次 spawn（从 1 开始）返回 Error 则抛错，返回 null 则正常创建 */
  spawnError?: (attempt: number) => Error | null
  toastThrows?: boolean
  emitThrows?: boolean
  /** kill() 时同步触发 onExit（模拟原生 pty 同步退出回调） */
  syncExitOnKill?: boolean
  /** pty.onExit 注册回调后抛错，模拟 spawn 成功但 SessionManager.start 回调注册阶段失败 */
  failOnExitRegister?: (attempt: number) => boolean
  /** 构造 TaskService 之前向面板数据库写入夹具 */
  seed?: (db: DB) => void
  homeDir?: string
  now?: () => number
  env?: NodeJS.ProcessEnv
}

interface SeedProviderRow {
  id: string
  appType: 'claude' | 'codex' | 'opencode' | 'pi'
  name: string
  config: Record<string, unknown>
  defaultModel?: string | null
  isDefault?: boolean
  costMultiplier?: number
}

function seedProvider(db: DB, row: SeedProviderRow): void {
  db.prepare(
    `INSERT INTO providers (id, agent, name, default_model, settings_config, cost_multiplier, is_default, sort_order, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    row.id,
    row.appType,
    row.name,
    row.defaultModel ?? null,
    JSON.stringify(row.config),
    row.costMultiplier ?? 1,
    row.isDefault ? 1 : 0,
    0,
    50_000,
    50_000
  )
}

function piProviderRow(): SeedProviderRow {
  return {
    id: 'p1',
    appType: 'pi',
    name: 'demo-pi',
    config: {
      name: 'pi-demo',
      baseUrl: 'https://pi.example/v1',
      api: 'openai-completions',
      apiKey: 'dummy-key',
      models: [{ id: 'm1', name: 'M1' }, { id: 'm2', name: 'M2' }]
    }
  }
}

function seedPiProvider(db: DB): void {
  seedProvider(db, piProviderRow())
}

function makeSvc(options: MakeSvcOptions = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tasksvc-'))
  dirs.push(dir)
  const db = openDb(':memory:')
  options.seed?.(db)
  const spawned: SpawnRec[] = []
  let spawnAttempts = 0
  const spawner: PtySpawner = (file, args, opts) => {
    spawnAttempts += 1
    const spawnErr = options.spawnError?.(spawnAttempts) ?? null
    if (spawnErr) throw spawnErr
    let dataCb: (d: string) => void = () => {}
    let exitCb: (e: { exitCode: number | null }) => void = () => {}
    const rec: SpawnRec = {
      file,
      args,
      opts,
      writes: [],
      killed: false,
      emitExit: (c) => exitCb({ exitCode: c }),
      emitData: (d) => dataCb(d)
    }
    spawned.push(rec)
    const pty: PtyLike = {
      pid: 1000 + spawned.length,
      onData: (cb) => {
        dataCb = cb
      },
      onExit: (cb) => {
        exitCb = cb
        if (options.failOnExitRegister?.(spawnAttempts)) throw new Error('onExit register failed')
      },
      write: (d) => {
        rec.writes.push(d)
      },
      resize: () => {},
      kill: () => {
        rec.killed = true
        if (options.syncExitOnKill) exitCb({ exitCode: 1 })
      }
    }
    return pty
  }
  const toasts: Alert[] = []
  const events: PanelEvent[] = []
  const svc = new TaskService({
    db,
    appData: dir,
    backupRoot: path.join(dir, 'backups'),
    hookReporterPath: 'C:\\app\\hook-reporter.cjs',
    homeDir: options.homeDir ?? path.join(dir, 'home'),
    hookUrl: 'http://127.0.0.1:1/hook',
    hookToken: 'tok',
    notifier: {
      toast: (a) => {
        if (options.toastThrows) throw new Error('toast failed')
        toasts.push(a)
      },
      trayUpdate: () => {},
      sound: () => {},
      webhook: async () => ({ ok: true })
    },
    emit: (e) => {
      if (options.emitThrows) throw new Error('emit failed')
      events.push(e)
    },
    spawnPty: spawner,
    now: options.now ?? (() => 50_000),
    env: options.env
  })
  return { svc, db, dir, spawned, toasts, events }
}

const input = (prompt: string, extra: Record<string, unknown> = {}) => ({
  prompt,
  workdir: 'C:\\Projects\\demo',
  agent: 'claude' as const,
  providerId: 'c1',
  ...extra
})

describe('TaskService', () => {
  it('creates tasks, starts up to maxConcurrent, and schedules the rest on exit', () => {
    const { svc, db, spawned } = makeSvc()
    const tasks = svc.createTasks([input('a'), input('b'), input('c'), input('d')])
    expect(tasks).toHaveLength(4)
    expect(spawned).toHaveLength(3)
    expect(spawned[0].file).toBe('claude')
    expect(spawned[0].args.at(-1)).toBe('a')
    expect(getTask(db, tasks[0].id)?.status).toBe('running')
    expect(getTask(db, tasks[3].id)?.status).toBe('queued')

    spawned[0].emitExit(0)
    expect(getTask(db, tasks[0].id)?.status).toBe('closed')
    expect(spawned).toHaveLength(4)
    expect(spawned[3].args.at(-1)).toBe('d')
    expect(getTask(db, tasks[3].id)?.status).toBe('running')
  })

  it('respects maxConcurrent setting', () => {
    const { svc, spawned } = makeSvc()
    svc.saveSettings({ ...DEFAULT_SETTINGS, maxConcurrent: 1 })
    svc.createTasks([input('a'), input('b')])
    expect(spawned).toHaveLength(1)
  })

  it('interrupt marks cancelled without interrupted alert', () => {
    const { svc, db, spawned, toasts } = makeSvc()
    const [t] = svc.createTasks([input('a')])
    svc.interruptTask(t.id)
    expect(spawned[0].writes).toEqual(['\x03'])
    spawned[0].emitExit(1)
    expect(getTask(db, t.id)?.status).toBe('cancelled')
    expect(toasts.filter((a) => a.type === 'interrupted')).toHaveLength(0)
  })

  it('unexpected exit and failure raise strong alerts', () => {
    const { svc, db, spawned, toasts } = makeSvc()
    const [t1, t2] = svc.createTasks([input('a'), input('b')])
    spawned[0].emitExit(null)
    expect(getTask(db, t1.id)?.status).toBe('interrupted')
    expect(toasts.at(-1)?.type).toBe('interrupted')
    expect(toasts.at(-1)?.level).toBe('strong')
    spawned[1].emitExit(2)
    expect(getTask(db, t2.id)?.status).toBe('failed')
    expect(toasts.at(-1)?.type).toBe('failed')
  })

  it('resume creates a linked task and passes resume args', () => {
    const { svc, db, spawned } = makeSvc()
    const [t] = svc.createTasks([input('a')])
    spawned[0].emitExit(0)
    updateTask(db, t.id, { cliSessionId: 'sid-1' })
    const r = svc.resumeTask(t.id, '继续')
    expect(r).not.toBeNull()
    expect(r!.resumeOf).toBe(t.id)
    expect(r!.cliSessionId).toBe('sid-1')
    expect(spawned).toHaveLength(2)
    expect(spawned[1].args).toContain('--resume')
    expect(spawned[1].args).toContain('sid-1')
    expect(spawned[1].args.at(-1)).toBe('继续')
  })

  it('recovers stale running tasks on startup', () => {
    const { svc, db } = makeSvc()
    const t = createTask(
      db,
      { title: 'x', prompt: 'x', workdir: 'C:\\demo', agent: 'claude', providerId: null, providerName: null, model: null },
      { queueOrder: 1 }
    )
    updateTask(db, t.id, { status: 'running', startedAt: 100 })
    svc.recoverOnStartup()
    expect(getTask(db, t.id)?.status).toBe('interrupted')
  })

  it('shutdown marks live tasks interrupted without alerts', () => {
    const { svc, db, spawned, toasts } = makeSvc()
    const [t] = svc.createTasks([input('a')])
    svc.shutdown()
    expect(getTask(db, t.id)?.status).toBe('interrupted')
    expect(spawned[0].killed).toBe(true)
    spawned[0].emitExit(0)
    expect(listAlerts(db)).toHaveLength(0)
    expect(toasts).toHaveLength(0)
  })

  it('ignores late hooks and polls after shutdown', () => {
    const { svc, db, spawned, toasts } = makeSvc()
    const [t] = svc.createTasks([input('a')])
    svc.shutdown()
    expect(getTask(db, t.id)?.status).toBe('interrupted')
    svc.handleHook({ taskId: t.id, source: 'claude', payload: { hook_event_name: 'Stop' } })
    spawned[0].emitData('late output')
    svc.poll()
    expect(getTask(db, t.id)?.status).toBe('interrupted')
    expect(listAlerts(db)).toHaveLength(0)
    expect(toasts).toHaveLength(0)
  })

  it('cancels queued tasks and reorders queue', () => {
    const { svc, db } = makeSvc()
    svc.saveSettings({ ...DEFAULT_SETTINGS, maxConcurrent: 1 })
    const [a, b, c] = svc.createTasks([input('a'), input('b'), input('c')])
    svc.reorderQueue([c.id, b.id])
    expect(getTask(db, c.id)!.queueOrder).toBeLessThan(getTask(db, b.id)!.queueOrder)
    svc.cancelQueued(b.id)
    expect(getTask(db, b.id)?.status).toBe('cancelled')
    expect(getTask(db, a.id)?.status).toBe('running')
  })

  it('deleting an idle task kills it, stops log/emit, and schedules queued work', () => {
    const { svc, db, spawned, toasts, events } = makeSvc()
    svc.saveSettings({ ...DEFAULT_SETTINGS, maxConcurrent: 1 })
    const [a] = svc.createTasks([input('a')])
    svc.handleHook({ taskId: a.id, source: 'claude', payload: { hook_event_name: 'Stop' } })
    expect(getTask(db, a.id)?.status).toBe('idle')
    spawned[0].emitData('hello')
    const logFile = svc.logFilePath(a.id)
    expect(fs.existsSync(logFile)).toBe(true)
    const b = createTask(
      db,
      { title: 'b', prompt: 'b', workdir: 'C:\\Projects\\demo', agent: 'claude', providerId: 'c1', providerName: null, model: null },
      { queueOrder: 10, now: 50_000 }
    )
    expect(getTask(db, b.id)?.status).toBe('queued')

    const eventsBeforeDelete = events.length
    svc.deleteTask(a.id)
    expect(events.slice(eventsBeforeDelete).some((e) => e.type === 'alerts-changed')).toBe(true)
    expect(spawned[0].killed).toBe(true)
    expect(getTask(db, a.id)).toBeNull()
    expect(fs.existsSync(logFile)).toBe(false)
    const countAfterDelete = events.length
    spawned[0].emitData('after-delete')
    expect(events.slice(countAfterDelete).some((e) => e.type === 'terminal-data')).toBe(false)
    expect(fs.existsSync(logFile)).toBe(false)
    expect(spawned).toHaveLength(2)
    expect(spawned[1].args.at(-1)).toBe('b')
    expect(getTask(db, b.id)?.status).toBe('running')
    expect(toasts.filter((x) => x.type === 'failed' || x.type === 'interrupted')).toHaveLength(0)
    expect(listAlerts(db).filter((x) => x.type === 'failed' || x.type === 'interrupted')).toHaveLength(0)
  })

  it('deleting a running task raises no alert even when kill exits synchronously, and fills the slot', () => {
    const { svc, db, spawned, toasts, events } = makeSvc({ syncExitOnKill: true })
    svc.saveSettings({ ...DEFAULT_SETTINGS, maxConcurrent: 1 })
    const [a, b] = svc.createTasks([input('a'), input('b')])
    expect(spawned).toHaveLength(1)
    const beforeDelete = events.length
    svc.deleteTask(a.id)
    expect(events.slice(beforeDelete).filter((e) => e.type === 'alerts-changed')).toHaveLength(1)
    expect(spawned[0].killed).toBe(true)
    expect(getTask(db, a.id)).toBeNull()
    expect(spawned).toHaveLength(2)
    expect(spawned[1].args.at(-1)).toBe('b')
    expect(getTask(db, b.id)?.status).toBe('running')
    expect(listAlerts(db)).toHaveLength(0)
    expect(toasts).toHaveLength(0)
  })

  it('codex 启动：复制注入 homeDir 的 .codex/skills 到隔离 CODEX_HOME，源缺失时清理旧副本', () => {
    const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tasksvc-home-'))
    dirs.push(homeDir)
    const userSkills = path.join(homeDir, '.codex', 'skills')
    fs.mkdirSync(path.join(userSkills, 'codex-skill'), { recursive: true })
    fs.writeFileSync(
      path.join(userSkills, 'codex-skill', 'SKILL.md'),
      '---\nname: codex-skill\n---\n'
    )
    const { svc, db, dir, spawned } = makeSvc({ homeDir })
    const [t] = svc.createTasks([input('codex skills', { agent: 'codex' })])
    expect(spawned).toHaveLength(1)
    const persisted = getTask(db, t.id)!
    expect(persisted.codexHome).toBe(path.resolve(dir, 'codex-homes', t.id))
    expect(
      fs.readFileSync(path.join(persisted.codexHome!, 'skills', 'codex-skill', 'SKILL.md'), 'utf8')
    ).toContain('name: codex-skill')
    expect(spawned[0].opts.env.CODEX_HOME).toBe(persisted.codexHome)

    spawned[0].emitExit(0)
    updateTask(db, t.id, { cliSessionId: 'sid-codex-skills' })
    fs.rmSync(userSkills, { recursive: true, force: true })
    const child = svc.resumeTask(t.id, '继续')
    expect(child).not.toBeNull()
    expect(spawned).toHaveLength(2)
    expect(getTask(db, child!.id)?.codexHome).toBe(persisted.codexHome)
    expect(fs.existsSync(path.join(persisted.codexHome!, 'skills'))).toBe(false)
  })

  it('codex 启动：共享 home 的兄弟任务未终止时跳过 skills 同步，无共享时正常同步', () => {
    const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tasksvc-home-'))
    dirs.push(homeDir)
    const userSkills = path.join(homeDir, '.codex', 'skills')
    const putSkill = (dirName: string): void => {
      fs.mkdirSync(path.join(userSkills, dirName), { recursive: true })
      fs.writeFileSync(path.join(userSkills, dirName, 'SKILL.md'), `---\nname: ${dirName}\n---\n`)
    }
    putSkill('v1')
    const { svc, db, spawned } = makeSvc({ homeDir })
    const [orig] = svc.createTasks([input('codex shared', { agent: 'codex' })])
    const home = getTask(db, orig.id)!.codexHome!
    expect(fs.existsSync(path.join(home, 'skills', 'v1', 'SKILL.md'))).toBe(true)

    spawned[0].emitExit(0)
    updateTask(db, orig.id, { cliSessionId: 'sid-codex-shared' })
    fs.rmSync(userSkills, { recursive: true, force: true })
    putSkill('v2')
    // 无其它未终止任务共享 home：正常同步
    const child1 = svc.resumeTask(orig.id, '继续')
    expect(child1).not.toBeNull()
    expect(spawned).toHaveLength(2)
    expect(fs.existsSync(path.join(home, 'skills', 'v1'))).toBe(false)
    expect(fs.existsSync(path.join(home, 'skills', 'v2', 'SKILL.md'))).toBe(true)

    // child1 保持未终止状态（idle）共享 home：第二个恢复任务跳过同步
    updateTask(db, child1!.id, { status: 'idle' })
    fs.rmSync(userSkills, { recursive: true, force: true })
    putSkill('v3')
    const child2 = svc.resumeTask(orig.id, '再来')
    expect(child2).not.toBeNull()
    expect(spawned).toHaveLength(3)
    expect(fs.existsSync(path.join(home, 'skills', 'v2', 'SKILL.md'))).toBe(true)
    expect(fs.existsSync(path.join(home, 'skills', 'v3'))).toBe(false)
  })

  it('codex 启动：同 home 的 queued 恢复子任务不阻止技能同步', () => {
    const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tasksvc-home-'))
    dirs.push(homeDir)
    const userSkills = path.join(homeDir, '.codex', 'skills')
    const putSkill = (dirName: string): void => {
      fs.mkdirSync(path.join(userSkills, dirName), { recursive: true })
      fs.writeFileSync(path.join(userSkills, dirName, 'SKILL.md'), `---\nname: ${dirName}\n---\n`)
    }
    putSkill('v1')
    const { svc, db, spawned } = makeSvc({ homeDir })
    svc.saveSettings({ ...DEFAULT_SETTINGS, maxConcurrent: 1 })
    const [orig] = svc.createTasks([input('codex queued-sibling', { agent: 'codex' })])
    const home = getTask(db, orig.id)!.codexHome!
    expect(spawned).toHaveLength(1)
    expect(fs.existsSync(path.join(home, 'skills', 'v1', 'SKILL.md'))).toBe(true)

    spawned[0].emitExit(0)
    updateTask(db, orig.id, { cliSessionId: 'sid-codex-queued' })

    // 占满并发槽，让两个共享 home 的恢复子任务都处于 queued
    svc.createTasks([input('blocker')])
    expect(spawned).toHaveLength(2)
    const child1 = svc.resumeTask(orig.id, 'child1')
    const child2 = svc.resumeTask(orig.id, 'child2')
    expect(child1).not.toBeNull()
    expect(child2).not.toBeNull()
    expect(spawned).toHaveLength(2)
    expect(getTask(db, child1!.id)?.status).toBe('queued')
    expect(getTask(db, child2!.id)?.status).toBe('queued')

    // 切换用户技能源；释放并发槽后先启动的子任务仍应同步 v2，另一个仍 queued 的兄弟不阻止同步
    fs.rmSync(userSkills, { recursive: true, force: true })
    putSkill('v2')
    spawned[1].emitExit(0)
    expect(spawned).toHaveLength(3)
    const child1Status = getTask(db, child1!.id)?.status
    const child2Status = getTask(db, child2!.id)?.status
    expect([child1Status, child2Status].sort()).toEqual(['queued', 'running'])
    expect(fs.existsSync(path.join(home, 'skills', 'v1'))).toBe(false)
    expect(fs.existsSync(path.join(home, 'skills', 'v2', 'SKILL.md'))).toBe(true)
  })

  it('codex 恢复任务以旧会话文件为基线，只解析注册后追加的新内容', () => {
    const base = Date.now()
    const { svc, db, spawned } = makeSvc({ now: () => base })
    const [orig] = svc.createTasks([input('codex resume baseline', { agent: 'codex' })])
    const home = getTask(db, orig.id)!.codexHome!
    spawned[0].emitExit(0)
    updateTask(db, orig.id, { cliSessionId: 'sid-codex-baseline' })

    const rollout = path.join(home, 'sessions', '2026', '12', '25', 'rollout-old.jsonl')
    fs.mkdirSync(path.dirname(rollout), { recursive: true })
    const toolLine = (cmd: string): string =>
      JSON.stringify({
        type: 'event_msg',
        payload: {
          type: 'item_completed',
          item: { type: 'CommandExecution', command: ['echo', cmd] }
        }
      }) + '\n'
    fs.writeFileSync(rollout, toolLine('stale'))
    const oldTime = base - 30 * 24 * 3600 * 1000
    fs.utimesSync(rollout, oldTime / 1000, oldTime / 1000)

    // 旧文件 mtime 很旧：按当前时间筛选为 null，startedAt=0 才能命中并作为基线
    expect(locateCodexTranscript({ codexHome: home, startedAt: base })).toBeNull()
    expect(locateCodexTranscript({ codexHome: home, startedAt: 0 })).toBe(rollout)

    const child = svc.resumeTask(orig.id, '继续')
    expect(child).not.toBeNull()
    expect(spawned).toHaveLength(2)
    fs.appendFileSync(rollout, toolLine('fresh'))
    svc.poll()
    const summaries = listEvents(db, child!.id).map((e) => e.summary)
    expect(summaries).toContain('运行 echo fresh')
    expect(summaries).not.toContain('运行 echo stale')
  })

  it('keeps shared codexHome until the last task is deleted and refuses outside paths', () => {
    const { svc, db, dir, spawned } = makeSvc()
    svc.saveSettings({ ...DEFAULT_SETTINGS, maxConcurrent: 1 })
    const [orig] = svc.createTasks([input('codex-orig', { agent: 'codex' })])
    const origHome = getTask(db, orig.id)?.codexHome
    expect(origHome).toBeTruthy()
    expect(path.resolve(origHome!)).toBe(path.resolve(dir, 'codex-homes', orig.id))
    const placeholder = path.join(origHome!, 'placeholder.txt')
    fs.writeFileSync(placeholder, 'keep')
    spawned[0].emitExit(0)
    updateTask(db, orig.id, { cliSessionId: 'sid-codex' })
    const child = svc.resumeTask(orig.id, '继续')
    expect(child).not.toBeNull()
    expect(getTask(db, child!.id)?.codexHome).toBe(origHome)
    expect(spawned).toHaveLength(2)

    svc.deleteTask(child!.id)
    expect(fs.existsSync(origHome!)).toBe(true)
    expect(fs.existsSync(placeholder)).toBe(true)
    svc.deleteTask(orig.id)
    expect(fs.existsSync(origHome!)).toBe(false)

    // 不在 appData/codex-homes 下的异常 codexHome 既不会被删除，也不会被启动使用
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-outside-'))
    dirs.push(outside)
    const outsideMarker = path.join(outside, 'keep.txt')
    fs.writeFileSync(outsideMarker, 'outside')
    const s2 = makeSvc()
    saveAppSettings(s2.db, { ...DEFAULT_SETTINGS, maxConcurrent: 0 })
    const [evil] = s2.svc.createTasks([input('codex-evil', { agent: 'codex' })])
    updateTask(s2.db, evil.id, { codexHome: outside })
    s2.svc.deleteTask(evil.id)
    expect(fs.existsSync(outside)).toBe(true)
    expect(fs.existsSync(outsideMarker)).toBe(true)

    const [evil2] = s2.svc.createTasks([input('codex-evil-2', { agent: 'codex' })])
    updateTask(s2.db, evil2.id, { codexHome: outside })
    s2.svc.saveSettings({ ...DEFAULT_SETTINGS, maxConcurrent: 1 })
    expect(s2.spawned).toHaveLength(1)
    const usedHome = path.resolve(s2.spawned[0].opts.env.CODEX_HOME)
    expect(usedHome).toBe(path.resolve(s2.dir, 'codex-homes', evil2.id))
    expect(fs.existsSync(outsideMarker)).toBe(true)
  })

  it('does not treat a sibling codex-homes-evil directory as a managed codexHome', () => {
    const { svc, db, dir, spawned } = makeSvc()
    saveAppSettings(db, { ...DEFAULT_SETTINGS, maxConcurrent: 0 })
    const evilHome = path.join(dir, 'codex-homes-evil', 'task')
    fs.mkdirSync(evilHome, { recursive: true })
    const marker = path.join(evilHome, 'keep.txt')
    fs.writeFileSync(marker, 'evil')
    const [t1] = svc.createTasks([input('codex-prefix-1', { agent: 'codex' })])
    updateTask(db, t1.id, { codexHome: evilHome })
    svc.deleteTask(t1.id)
    expect(fs.existsSync(evilHome)).toBe(true)
    expect(fs.existsSync(marker)).toBe(true)

    const [t2] = svc.createTasks([input('codex-prefix-2', { agent: 'codex' })])
    updateTask(db, t2.id, { codexHome: evilHome })
    svc.saveSettings({ ...DEFAULT_SETTINGS, maxConcurrent: 1 })
    expect(spawned).toHaveLength(1)
    expect(path.resolve(spawned[0]!.opts.env.CODEX_HOME)).toBe(path.resolve(dir, 'codex-homes', t2.id))
    expect(fs.existsSync(marker)).toBe(true)
  })

  it('archived running tasks still count toward maxConcurrent; archived queued tasks wait until unarchived', () => {
    const { svc, db, spawned } = makeSvc()
    svc.saveSettings({ ...DEFAULT_SETTINGS, maxConcurrent: 1 })
    const [a] = svc.createTasks([input('a')])
    expect(getTask(db, a.id)?.status).toBe('running')
    svc.archiveTask(a.id, true)
    const [b] = svc.createTasks([input('b')])
    expect(spawned).toHaveLength(1)
    expect(getTask(db, b.id)?.status).toBe('queued')

    svc.archiveTask(b.id, true)
    spawned[0].emitExit(0)
    expect(getTask(db, a.id)?.status).toBe('closed')
    expect(spawned).toHaveLength(1)
    expect(getTask(db, b.id)?.status).toBe('queued')

    svc.archiveTask(b.id, false)
    expect(spawned).toHaveLength(2)
    expect(spawned[1].args.at(-1)).toBe('b')
    expect(getTask(db, b.id)?.status).toBe('running')
  })

  it('caps logs by UTF-8 bytes and truncates even a single oversized chunk', () => {
    const { svc, db, spawned } = makeSvc()
    const [t] = svc.createTasks([input('log')])
    const logFile = svc.logFilePath(t.id)
    const headerBytes = Buffer.byteLength(TRUNCATION_NOTICE, 'utf8')
    const big = '中'.repeat(700_000) // 2.1MB UTF-8
    const chunks = ['A', 'B', 'C', 'D', 'E'].map((s) => big + s)
    spawned[0].emitData(chunks[0]!)
    spawned[0].emitData(chunks[1]!)
    spawned[0].emitData(chunks[2]!)
    let stat = fs.statSync(logFile)
    expect(stat.size).toBeGreaterThanOrEqual(MAX_LOG_BYTES / 2)
    expect(stat.size).toBeLessThanOrEqual(MAX_LOG_BYTES)
    let content = fs.readFileSync(logFile)
    expect(content.subarray(0, headerBytes).equals(Buffer.from(TRUNCATION_NOTICE, 'utf8'))).toBe(true)
    expect(content.subarray(content.length - 1).toString('utf8')).toBe('C')
    // 截断后应保留上一块数据的尾部，而非只剩本次新块
    expect(content.toString('utf8')).toContain('B')
    expect(content.toString('utf8')).not.toContain('\uFFFD')
    spawned[0].emitData(chunks[3]!)
    stat = fs.statSync(logFile)
    expect(stat.size).toBeLessThanOrEqual(MAX_LOG_BYTES)
    content = fs.readFileSync(logFile)
    expect(content.subarray(0, headerBytes).equals(Buffer.from(TRUNCATION_NOTICE, 'utf8'))).toBe(true)
    expect(content.subarray(content.length - 1).toString('utf8')).toBe('D')
    spawned[0].emitData(chunks[4]!)
    stat = fs.statSync(logFile)
    expect(stat.size).toBeGreaterThanOrEqual(MAX_LOG_BYTES / 2)
    expect(stat.size).toBeLessThanOrEqual(MAX_LOG_BYTES)
    content = fs.readFileSync(logFile)
    expect(content.subarray(0, headerBytes).equals(Buffer.from(TRUNCATION_NOTICE, 'utf8'))).toBe(true)
    expect(content.subarray(content.length - 1).toString('utf8')).toBe('E')
    expect(content.toString('utf8')).toContain('D')
    expect(content.toString('utf8')).not.toContain('\uFFFD')
    const history = svc.getTerminalHistory(t.id)
    expect(history).toContain('日志已截断')
    expect(history.endsWith('E')).toBe(true)
    expect(history).not.toContain('\uFFFD')

    const [t2] = svc.createTasks([input('single')])
    const original = '文'.repeat(2_000_000) + 'TAIL'
    expect(Buffer.byteLength(original, 'utf8')).toBeGreaterThan(MAX_LOG_BYTES)
    spawned[1].emitData(original)
    const file2 = svc.logFilePath(t2.id)
    const stat2 = fs.statSync(file2)
    expect(stat2.size).toBeGreaterThanOrEqual(MAX_LOG_BYTES / 2)
    expect(stat2.size).toBeLessThanOrEqual(MAX_LOG_BYTES)
    expect(stat2.size).toBeLessThan(Buffer.byteLength(original, 'utf8'))
    const content2 = fs.readFileSync(file2)
    expect(content2.subarray(0, headerBytes).equals(Buffer.from(TRUNCATION_NOTICE, 'utf8'))).toBe(true)
    expect(content2.subarray(content2.length - 4).toString('utf8')).toBe('TAIL')
    const history2 = svc.getTerminalHistory(t2.id)
    expect(history2).toContain('日志已截断')
    expect(history2.endsWith('TAIL')).toBe(true)
    expect(getTask(db, t2.id)?.status).toBe('running')
  })

  it('updates recentWorkdirs on createTasks without broadcasting settings-changed', () => {
    const { svc, events } = makeSvc()
    const workdir = 'C:\\Projects\\brand-new'
    svc.createTasks([input('w', { workdir })])
    expect(svc.getSettings().recentWorkdirs[0]).toBe(workdir)
    expect(events.some((e) => e.type === 'settings-changed')).toBe(false)
    expect(events.some((e) => e.type === 'tasks-changed')).toBe(true)
  })

  it('keeps UTF-8 characters intact when tail truncation starts mid-character', () => {
    const HISTORY_TAIL_BYTES = 256 * 1024
    const { svc, spawned } = makeSvc()
    const [t1, t2] = svc.createTasks([input('utf8-history'), input('utf8-trunc')])
    const file1 = svc.logFilePath(t1.id)
    fs.mkdirSync(path.dirname(file1), { recursive: true })
    // 尾部起点（total - HISTORY_TAIL_BYTES）正好落在“中”的第二个字节
    const crafted = Buffer.concat([
      Buffer.from('a'.repeat(10), 'utf8'),
      Buffer.from('中', 'utf8'),
      Buffer.from('b'.repeat(HISTORY_TAIL_BYTES - 2), 'utf8')
    ])
    fs.writeFileSync(file1, crafted)
    const history1 = svc.getTerminalHistory(t1.id)
    expect(history1).not.toContain('\uFFFD')
    expect(history1).toBe('b'.repeat(HISTORY_TAIL_BYTES - 2))

    // 日志截断后的尾部起点同样可能落在多字节字符中间
    spawned[1]!.emitData('A')
    const bigChunk = '中'.repeat(1_750_000) + 'END'
    spawned[1]!.emitData(bigChunk)
    const file2 = svc.logFilePath(t2.id)
    const content2 = fs.readFileSync(file2)
    expect(content2.toString('utf8')).not.toContain('\uFFFD')
    expect(content2.toString('utf8')).toContain('END')
    const history2 = svc.getTerminalHistory(t2.id)
    expect(history2).not.toContain('\uFFFD')
    expect(history2.endsWith('END')).toBe(true)
  })

  it('start failure during callback registration kills synchronously without duplicate alerts', () => {
    const { svc, db, spawned, toasts } = makeSvc({
      syncExitOnKill: true,
      failOnExitRegister: (attempt) => attempt === 1
    })
    svc.saveSettings({ ...DEFAULT_SETTINGS, maxConcurrent: 1 })
    const [a, b] = svc.createTasks([input('a'), input('b')])
    expect(getTask(db, a.id)?.status).toBe('failed')
    expect(getTask(db, b.id)?.status).toBe('running')
    expect(spawned).toHaveLength(2)
    expect(spawned[0]!.killed).toBe(true)
    expect(spawned[1]!.args.at(-1)).toBe('b')
    const failedAlerts = listAlerts(db).filter((x) => x.taskId === a.id && x.type === 'failed')
    expect(failedAlerts).toHaveLength(1)
    expect(toasts.filter((x) => x.type === 'failed')).toHaveLength(1)
    expect(listEvents(db, a.id).filter((e) => e.kind === 'error')).toHaveLength(1)
    expect(listEvents(db, a.id).some((e) => e.summary.includes('进程退出'))).toBe(false)
  })

  it('start failure marks task failed once, truncates details, and schedules the next task even if callbacks throw', () => {
    const { svc, db, spawned, toasts } = makeSvc({
      spawnError: (attempt) => (attempt === 1 ? new Error(`spawn boom ${'x'.repeat(600)}`) : null)
    })
    svc.saveSettings({ ...DEFAULT_SETTINGS, maxConcurrent: 1 })
    const [a, b] = svc.createTasks([input('a'), input('b')])
    expect(getTask(db, a.id)?.status).toBe('failed')
    expect(getTask(db, b.id)?.status).toBe('running')
    expect(spawned).toHaveLength(1)
    expect(spawned[0].args.at(-1)).toBe('b')
    const failedAlerts = listAlerts(db).filter((x) => x.taskId === a.id && x.type === 'failed')
    expect(failedAlerts).toHaveLength(1)
    expect(toasts.filter((x) => x.type === 'failed')).toHaveLength(1)
    expect(failedAlerts[0].message.length).toBeLessThanOrEqual(500)
    expect(getTask(db, a.id)?.errorMessage?.length ?? 0).toBeLessThanOrEqual(500)
    expect(listEvents(db, a.id).some((e) => e.kind === 'error' && e.summary.length <= 500)).toBe(true)

    const s2 = makeSvc({
      spawnError: (attempt) => (attempt === 1 ? new Error('boom') : null),
      toastThrows: true,
      emitThrows: true
    })
    s2.svc.saveSettings({ ...DEFAULT_SETTINGS, maxConcurrent: 1 })
    const [a2, b2] = s2.svc.createTasks([input('a'), input('b')])
    expect(getTask(s2.db, a2.id)?.status).toBe('failed')
    expect(getTask(s2.db, b2.id)?.status).toBe('running')
    expect(s2.spawned).toHaveLength(1)
    expect(s2.spawned[0].args.at(-1)).toBe('b')
    expect(listAlerts(s2.db).filter((x) => x.type === 'failed')).toHaveLength(1)
  })

  it('toast failure does not block exit status update or scheduling', () => {
    const { svc, db, spawned, toasts } = makeSvc({ toastThrows: true })
    svc.saveSettings({ ...DEFAULT_SETTINGS, maxConcurrent: 1 })
    const [a, b] = svc.createTasks([input('a'), input('b')])
    expect(spawned).toHaveLength(1)
    spawned[0].emitExit(1)
    expect(getTask(db, a.id)?.status).toBe('failed')
    expect(getTask(db, b.id)?.status).toBe('running')
    expect(spawned).toHaveLength(2)
    expect(spawned[1].args.at(-1)).toBe('b')
    expect(toasts).toHaveLength(0)
    expect(listAlerts(db).filter((x) => x.taskId === a.id && x.type === 'failed')).toHaveLength(1)
  })

  it('interrupt ignores Stop hook completion and finishes as cancelled on exit', () => {
    const { svc, db, spawned, toasts } = makeSvc()
    svc.saveSettings({ ...DEFAULT_SETTINGS, maxConcurrent: 1 })
    const [a, b] = svc.createTasks([input('a'), input('b')])
    svc.interruptTask(a.id)
    expect(spawned[0].writes).toEqual(['\x03'])
    svc.handleHook({ taskId: a.id, source: 'claude', payload: { hook_event_name: 'Stop' } })
    expect(getTask(db, a.id)?.status).toBe('running')
    expect(getTask(db, b.id)?.status).toBe('queued')
    expect(spawned).toHaveLength(1)
    expect(listAlerts(db)).toHaveLength(0)
    expect(toasts).toHaveLength(0)

    spawned[0].emitExit(1)
    expect(getTask(db, a.id)?.status).toBe('cancelled')
    expect(listAlerts(db)).toHaveLength(0)
    expect(toasts).toHaveLength(0)
    expect(spawned).toHaveLength(2)
    expect(getTask(db, b.id)?.status).toBe('running')
  })

  it('starts a runNow batch in input order', () => {
    const { svc, db, spawned } = makeSvc()
    svc.saveSettings({ ...DEFAULT_SETTINGS, maxConcurrent: 1 })
    const [a, b, c] = svc.createTasks([
      input('a', { runNow: true }),
      input('b', { runNow: true }),
      input('c', { runNow: true })
    ])
    expect(getTask(db, a.id)!.queueOrder).toBeLessThan(getTask(db, b.id)!.queueOrder)
    expect(getTask(db, b.id)!.queueOrder).toBeLessThan(getTask(db, c.id)!.queueOrder)
    expect(spawned).toHaveLength(1)
    expect(spawned[0].args.at(-1)).toBe('a')
    spawned[0].emitExit(0)
    expect(spawned).toHaveLength(2)
    expect(spawned[1].args.at(-1)).toBe('b')
    spawned[1].emitExit(0)
    expect(spawned).toHaveLength(3)
    expect(spawned[2].args.at(-1)).toBe('c')
  })

  it('runs a 4-task runNow batch before existing queued tasks, in input order', () => {
    const { svc, db, spawned } = makeSvc()
    svc.saveSettings({ ...DEFAULT_SETTINGS, maxConcurrent: 1 })
    const old = svc.createTasks([input('old-1'), input('old-2'), input('old-3')])
    expect(getTask(db, old[1].id)?.status).toBe('queued')
    expect(getTask(db, old[2].id)?.status).toBe('queued')
    const oldMin = Math.min(getTask(db, old[1].id)!.queueOrder, getTask(db, old[2].id)!.queueOrder)
    const [a, b, c, d] = svc.createTasks([
      input('a', { runNow: true }),
      input('b', { runNow: true }),
      input('c', { runNow: true }),
      input('d', { runNow: true })
    ])
    const runOrders = [a, b, c, d].map((t) => getTask(db, t.id)!.queueOrder)
    for (const o of runOrders) expect(o).toBeLessThan(oldMin)
    expect(runOrders[0]).toBeLessThan(runOrders[1]!)
    expect(runOrders[1]).toBeLessThan(runOrders[2]!)
    expect(runOrders[2]).toBeLessThan(runOrders[3]!)
    expect(new Set(runOrders).size).toBe(4)

    expect(spawned.map((s) => s.args.at(-1))).toEqual(['old-1'])
    for (const [i, expected] of ['a', 'b', 'c', 'd', 'old-2', 'old-3'].entries()) {
      spawned[spawned.length - 1]!.emitExit(0)
      expect(spawned).toHaveLength(i + 2)
      expect(spawned.at(-1)!.args.at(-1)).toBe(expected)
    }
  })

  it('places all runNow tasks before normal tasks in mixed batches', () => {
    const cases: { inputs: Parameters<TaskService['createTasks']>[0]; spawnOrder: string[] }[] = [
      {
        inputs: [input('x'), input('a', { runNow: true }), input('b', { runNow: true })],
        spawnOrder: ['a', 'b', 'x']
      },
      {
        inputs: [input('a', { runNow: true }), input('x'), input('b', { runNow: true })],
        spawnOrder: ['a', 'b', 'x']
      }
    ]
    for (const c of cases) {
      const { svc, db, spawned } = makeSvc()
      svc.saveSettings({ ...DEFAULT_SETTINGS, maxConcurrent: 1 })
      const tasks = svc.createTasks(c.inputs)
      const byPrompt = new Map(tasks.map((t) => [t.prompt, t]))
      const orderOf = (p: string) => getTask(db, byPrompt.get(p)!.id)!.queueOrder
      const runA = orderOf('a')
      const runB = orderOf('b')
      const normalX = orderOf('x')
      expect(runA).toBeLessThan(runB)
      expect(runB).toBeLessThan(normalX)
      expect(new Set([runA, runB, normalX]).size).toBe(3)
      expect(spawned[0]!.args.at(-1)).toBe(c.spawnOrder[0])
      for (let i = 1; i < c.spawnOrder.length; i++) {
        spawned[spawned.length - 1]!.emitExit(0)
        expect(spawned.at(-1)!.args.at(-1)).toBe(c.spawnOrder[i])
      }
    }
  })

  it('reorderQueue normalizes all queued tasks without duplicates', () => {
    const { svc, db } = makeSvc()
    svc.saveSettings({ ...DEFAULT_SETTINGS, maxConcurrent: 1 })
    const [a, b, c] = svc.createTasks([input('a'), input('b'), input('c')])
    expect(getTask(db, a.id)?.status).toBe('running')
    svc.reorderQueue([b.id])
    expect(getTask(db, b.id)?.queueOrder).toBe(1)
    expect(getTask(db, c.id)?.queueOrder).toBe(2)

    svc.reorderQueue([c.id, a.id, c.id, 'missing'])
    const bOrder = getTask(db, b.id)!.queueOrder
    const cOrder = getTask(db, c.id)!.queueOrder
    expect(cOrder).toBe(1)
    expect(bOrder).toBe(2)
    expect(new Set([bOrder, cOrder]).size).toBe(2)
  })

  it('recoverOnStartup starts existing queued tasks when slots are available', () => {
    const { svc, db, spawned } = makeSvc()
    const t = createTask(
      db,
      { title: 'q', prompt: 'q', workdir: 'C:\\demo', agent: 'claude', providerId: 'c1', providerName: null, model: null },
      { queueOrder: 1, now: 1 }
    )
    svc.recoverOnStartup()
    expect(spawned).toHaveLength(1)
    expect(spawned[0].args.at(-1)).toBe('q')
    expect(getTask(db, t.id)?.status).toBe('running')
  })

  it('pi 新任务：启动 omp、写入隔离目录并持久化 cliSessionId/codexHome', () => {
    const { svc, db, dir, spawned } = makeSvc({ seed: seedPiProvider })
    const saved = process.env.PI_CODING_AGENT_DIR
    delete process.env.PI_CODING_AGENT_DIR
    try {
      const [t] = svc.createTasks([input('pi task', { agent: 'pi', providerId: 'p1' })])
      expect(spawned).toHaveLength(1)
      expect(spawned[0].file).toBe('omp')
      const args = spawned[0].args
      expect(args[args.indexOf('--model') + 1]).toBe('pi-demo/m1')
      expect(args).toContain('--session-id')
      expect(args).toContain('--session-dir')
      expect(args.at(-1)).toBe('pi task')

      const persisted = getTask(db, t.id)!
      expect(persisted.status).toBe('running')
      expect(persisted.cliSessionId).toBeTruthy()
      expect(args[args.indexOf('--session-id') + 1]).toBe(persisted.cliSessionId)
      expect(persisted.codexHome).toBe(path.resolve(dir, 'omp-homes', t.id))
      expect(spawned[0].opts.env.PI_CODING_AGENT_DIR).toBe(persisted.codexHome)
      expect(args[args.indexOf('--session-dir') + 1]).toBe(path.join(persisted.codexHome!, 'sessions'))

      const models = JSON.parse(fs.readFileSync(path.join(persisted.codexHome!, 'models.json'), 'utf8'))
      expect(models.providers['pi-demo']).toMatchObject({
        name: 'pi-demo',
        baseUrl: 'https://pi.example/v1',
        api: 'openai-completions',
        apiKey: 'dummy-key'
      })
      expect(models.providers['pi-demo'].models).toEqual([
        { id: 'm1', name: 'M1' },
        { id: 'm2', name: 'M2' }
      ])
      expect(fs.readFileSync(path.join(persisted.codexHome!, 'config.yml'), 'utf8')).toBe(
        'skills:\n  enableClaudeUser: true\n'
      )
    } finally {
      if (saved === undefined) delete process.env.PI_CODING_AGENT_DIR
      else process.env.PI_CODING_AGENT_DIR = saved
    }
  })

  it('pi 启动：复制 homeDir/.omp/agent/skills 到 omp-homes/<taskId>/skills，源缺失时清理旧副本', () => {
    const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tasksvc-home-'))
    dirs.push(homeDir)
    const userSkills = path.join(homeDir, '.omp', 'agent', 'skills')
    fs.mkdirSync(path.join(userSkills, 'pi-skill'), { recursive: true })
    fs.writeFileSync(
      path.join(userSkills, 'pi-skill', 'SKILL.md'),
      '---\nname: pi-skill\n---\n'
    )
    const saved = process.env.PI_CODING_AGENT_DIR
    delete process.env.PI_CODING_AGENT_DIR
    try {
      const { svc, db, dir, spawned } = makeSvc({ seed: seedPiProvider, homeDir })
      const [t] = svc.createTasks([input('pi skills', { agent: 'pi', providerId: 'p1' })])
      expect(spawned).toHaveLength(1)
      const persisted = getTask(db, t.id)!
      expect(persisted.codexHome).toBe(path.resolve(dir, 'omp-homes', t.id))
      expect(
        fs.readFileSync(path.join(persisted.codexHome!, 'skills', 'pi-skill', 'SKILL.md'), 'utf8')
      ).toContain('name: pi-skill')
      expect(spawned[0].opts.env.PI_CODING_AGENT_DIR).toBe(persisted.codexHome)

      spawned[0].emitExit(0)
      updateTask(db, t.id, { cliSessionId: 'sid-pi-skills' })
      fs.rmSync(userSkills, { recursive: true, force: true })
      const child = svc.resumeTask(t.id, '继续')
      expect(child).not.toBeNull()
      expect(spawned).toHaveLength(2)
      expect(getTask(db, child!.id)?.codexHome).toBe(persisted.codexHome)
      expect(fs.existsSync(path.join(persisted.codexHome!, 'skills'))).toBe(false)
    } finally {
      if (saved === undefined) delete process.env.PI_CODING_AGENT_DIR
      else process.env.PI_CODING_AGENT_DIR = saved
    }
  })

  it('pi 启动：共享 home 的兄弟任务未终止时跳过 skills 同步，无共享时正常同步', () => {
    const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tasksvc-home-'))
    dirs.push(homeDir)
    const userSkills = path.join(homeDir, '.omp', 'agent', 'skills')
    const putSkill = (dirName: string): void => {
      fs.mkdirSync(path.join(userSkills, dirName), { recursive: true })
      fs.writeFileSync(path.join(userSkills, dirName, 'SKILL.md'), `---\nname: ${dirName}\n---\n`)
    }
    putSkill('v1')
    const saved = process.env.PI_CODING_AGENT_DIR
    delete process.env.PI_CODING_AGENT_DIR
    try {
      const { svc, db, spawned } = makeSvc({ seed: seedPiProvider, homeDir })
      const [orig] = svc.createTasks([input('pi shared', { agent: 'pi', providerId: 'p1' })])
      const home = getTask(db, orig.id)!.codexHome!
      expect(fs.existsSync(path.join(home, 'skills', 'v1', 'SKILL.md'))).toBe(true)

      spawned[0].emitExit(0)
      updateTask(db, orig.id, { cliSessionId: 'sid-pi-shared' })
      fs.rmSync(userSkills, { recursive: true, force: true })
      putSkill('v2')
      // 无其它未终止任务共享 home：正常同步
      const child1 = svc.resumeTask(orig.id, '继续')
      expect(child1).not.toBeNull()
      expect(spawned).toHaveLength(2)
      expect(fs.existsSync(path.join(home, 'skills', 'v1'))).toBe(false)
      expect(fs.existsSync(path.join(home, 'skills', 'v2', 'SKILL.md'))).toBe(true)

      // child1 保持未终止状态（idle）共享 home：第二个恢复任务跳过同步
      updateTask(db, child1!.id, { status: 'idle' })
      fs.rmSync(userSkills, { recursive: true, force: true })
      putSkill('v3')
      const child2 = svc.resumeTask(orig.id, '再来')
      expect(child2).not.toBeNull()
      expect(spawned).toHaveLength(3)
      expect(fs.existsSync(path.join(home, 'skills', 'v2', 'SKILL.md'))).toBe(true)
      expect(fs.existsSync(path.join(home, 'skills', 'v3'))).toBe(false)
    } finally {
      if (saved === undefined) delete process.env.PI_CODING_AGENT_DIR
      else process.env.PI_CODING_AGENT_DIR = saved
    }
  })

  it('pi 启动：优先使用 PI_CODING_AGENT_DIR 下的 skills 作为源', () => {
    const envAgentDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tasksvc-env-omp-'))
    dirs.push(envAgentDir)
    const envSkills = path.join(envAgentDir, 'skills')
    fs.mkdirSync(path.join(envSkills, 'env-skill'), { recursive: true })
    fs.writeFileSync(path.join(envSkills, 'env-skill', 'SKILL.md'), '---\nname: env-skill\n---\n')
    const saved = process.env.PI_CODING_AGENT_DIR
    process.env.PI_CODING_AGENT_DIR = envAgentDir
    try {
      // 复制源与扫描器共用同一个目录解析函数
      expect(resolvePiAgentDir(path.join(envAgentDir, 'unused-home'), process.env)).toBe(envAgentDir)
      const { svc, db } = makeSvc({ seed: seedPiProvider })
      const [t] = svc.createTasks([input('pi env skills', { agent: 'pi', providerId: 'p1' })])
      const persisted = getTask(db, t.id)!
      expect(
        fs.readFileSync(path.join(persisted.codexHome!, 'skills', 'env-skill', 'SKILL.md'), 'utf8')
      ).toContain('name: env-skill')
    } finally {
      if (saved === undefined) delete process.env.PI_CODING_AGENT_DIR
      else process.env.PI_CODING_AGENT_DIR = saved
    }
  })

  it('pi 无 provider：不设 PI 环境变量，日志从注入 homeDir 的 .omp/agent 定位', () => {
    const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tasksvc-home-'))
    dirs.push(homeDir)
    const saved = process.env.PI_CODING_AGENT_DIR
    delete process.env.PI_CODING_AGENT_DIR
    try {
      const { svc, db, spawned } = makeSvc({ homeDir })
      const [t] = svc.createTasks([input('pi default', { agent: 'pi', providerId: '' })])
      expect(spawned).toHaveLength(1)
      expect(spawned[0].file).toBe('omp')
      expect(spawned[0].opts.env).not.toHaveProperty('PI_CODING_AGENT_DIR')
      expect(spawned[0].args).not.toContain('--model')
      expect(spawned[0].args).not.toContain('--session-dir')
      expect(spawned[0].args).toContain('--session-id')

      const persisted = getTask(db, t.id)!
      expect(persisted.codexHome).toBeNull()
      expect(persisted.cliSessionId).toBeTruthy()
      expect(spawned[0].args[spawned[0].args.indexOf('--session-id') + 1]).toBe(persisted.cliSessionId)

      const ts = '2026-12-25T10:00:00.000Z'
      const dir = path.join(homeDir, '.omp', 'agent', 'sessions', 'C--Projects-demo')
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(
        path.join(dir, `2026-12-25T10-00-00_${persisted.cliSessionId}.jsonl`),
        [
          JSON.stringify({ type: 'session', id: persisted.cliSessionId, cwd: 'C:\\Projects\\demo', timestamp: ts }),
          JSON.stringify({ type: 'message', id: 'u1', timestamp: ts, message: { role: 'user', content: 'hi' } }),
          JSON.stringify({
            type: 'message',
            id: 'a1',
            timestamp: ts,
            message: {
              role: 'assistant',
              model: 'pi-demo/m1',
              stopReason: 'stop',
              usage: { input: 42, output: 7 },
              content: []
            }
          })
        ].join('\n') + '\n'
      )
      svc.poll()
      expect(getUsage(db, t.id)).toMatchObject({ inputTokens: 42, outputTokens: 7 })
      expect(getTask(db, t.id)?.status).toBe('idle')
    } finally {
      if (saved === undefined) delete process.env.PI_CODING_AGENT_DIR
      else process.env.PI_CODING_AGENT_DIR = saved
    }
  })

  it('pi 恢复任务：复用原 cliSessionId 与 omp home，传入 --resume', () => {
    const { svc, db, spawned } = makeSvc({ seed: seedPiProvider })
    const [orig] = svc.createTasks([input('pi orig', { agent: 'pi', providerId: 'p1' })])
    const origTask = getTask(db, orig.id)!
    const origHome = origTask.codexHome!
    const origSid = origTask.cliSessionId!
    spawned[0].emitExit(0)

    const child = svc.resumeTask(orig.id, '继续')
    expect(child).not.toBeNull()
    expect(getTask(db, child!.id)?.codexHome).toBe(origHome)
    expect(getTask(db, child!.id)?.cliSessionId).toBe(origSid)
    expect(spawned).toHaveLength(2)
    const args = spawned[1].args
    expect(spawned[1].file).toBe('omp')
    expect(args[args.indexOf('--resume') + 1]).toBe(origSid)
    expect(args).not.toContain('--session-id')
    expect(args.at(-1)).toBe('继续')
    expect(spawned[1].opts.env.PI_CODING_AGENT_DIR).toBe(origHome)
  })

  it('pi 恢复时 provider 已不存在：复用原目录且跳过 models 重写', () => {
    const { svc, db, spawned } = makeSvc({ seed: seedPiProvider })
    const [orig] = svc.createTasks([input('pi orig', { agent: 'pi', providerId: 'p1' })])
    const origHome = getTask(db, orig.id)!.codexHome!
    fs.writeFileSync(path.join(origHome, 'models.json'), '{"keep":true}')
    spawned[0].emitExit(0)
    updateTask(db, orig.id, { providerId: 'gone' })

    const child = svc.resumeTask(orig.id, '继续')
    expect(child).not.toBeNull()
    expect(spawned).toHaveLength(2)
    expect(fs.readFileSync(path.join(origHome, 'models.json'), 'utf8')).toBe('{"keep":true}')
    expect(spawned[1].opts.env.PI_CODING_AGENT_DIR).toBe(origHome)
    expect(spawned[1].args).not.toContain('--model')
  })

  it('opencode 新任务：命令 opencode run、prompt 为位置参数、不写 cliSessionId 且无 transcript', () => {
    const { svc, db, spawned } = makeSvc()
    const [t] = svc.createTasks([input('oc task', { agent: 'opencode', providerId: '' })])
    expect(spawned).toHaveLength(1)
    expect(spawned[0].file).toBe('opencode')
    expect(spawned[0].args).toEqual(['run', 'oc task'])
    expect(spawned[0].opts.env).not.toHaveProperty('OPENCODE_CONFIG_CONTENT')
    const persisted = getTask(db, t.id)!
    expect(persisted.providerId).toBeNull()
    expect(persisted.cliSessionId).toBeNull()
    expect(persisted.codexHome).toBeNull()
    const locate = (svc as unknown as { locateTranscript(task: Task): string | null }).locateTranscript.bind(svc)
    expect(locate(persisted)).toBeNull()
  })

  it('opencode 以 - 开头的 prompt 前加空格作为位置参数', () => {
    const { svc, spawned } = makeSvc()
    svc.createTasks([input('-m evil', { agent: 'opencode', providerId: '' })])
    expect(spawned).toHaveLength(1)
    expect(spawned[0].file).toBe('opencode')
    expect(spawned[0].args).toEqual(['run', ' -m evil'])
    expect(spawned[0].args).not.toContain('--prompt')
  })

  it('opencode 带 provider 时注入 OPENCODE_CONFIG_CONTENT 与模型参数', () => {
    const { svc, spawned } = makeSvc({
      seed: (db) => {
        seedProvider(db, {
          id: 'o1',
          appType: 'opencode',
          name: 'demo-oc',
          config: {
            config: JSON.stringify({
              provider: { acme: { options: { baseURL: 'https://oc.example/v1', apiKey: 'dummy-key' }, models: { m1: {} } } }
            }),
            model: 'acme/m1'
          }
        })
      }
    })
    const provider = svc.getSnapshot().providers.find((p) => p.id === 'o1')!
    // provider.models 限定后与 -m 一致
    expect(provider.models).toEqual(['acme/m1'])
    svc.createTasks([input('oc with provider', { agent: 'opencode', providerId: 'o1', model: provider.models[0] })])
    expect(spawned).toHaveLength(1)
    expect(spawned[0].file).toBe('opencode')
    expect(spawned[0].args).toEqual(['run', '-m', 'acme/m1', 'oc with provider'])
    expect(JSON.parse(spawned[0].opts.env.OPENCODE_CONFIG_CONTENT)).toEqual({
      provider: { acme: { options: { baseURL: 'https://oc.example/v1', apiKey: 'dummy-key' }, models: { m1: {} } } },
      model: 'acme/m1'
    })
  })

  it('opencode 进程退出码 0 时发出 completed 告警并释放并发槽', () => {
    const { svc, db, spawned, toasts } = makeSvc()
    svc.saveSettings({ ...DEFAULT_SETTINGS, maxConcurrent: 1 })
    const [a, b] = svc.createTasks([
      input('oc first', { agent: 'opencode', providerId: '' }),
      input('oc second', { agent: 'opencode', providerId: '' })
    ])
    expect(spawned).toHaveLength(1)
    expect(getTask(db, a.id)?.status).toBe('running')
    expect(getTask(db, b.id)?.status).toBe('queued')

    spawned[0].emitExit(0)
    expect(getTask(db, a.id)?.status).toBe('closed')
    expect(spawned).toHaveLength(2)
    expect(spawned[1].file).toBe('opencode')
    expect(spawned[1].args).toEqual(['run', 'oc second'])
    expect(getTask(db, b.id)?.status).toBe('running')
    const completed = toasts.filter((x) => x.type === 'completed')
    expect(completed).toHaveLength(1)
    expect(completed[0].taskId).toBe(a.id)
    expect(completed[0].level).toBe('normal')
    expect(completed[0].message).toContain('已完成本轮任务')
    expect(listAlerts(db).filter((x) => x.taskId === a.id && x.type === 'completed')).toHaveLength(1)
  })

  it('opencode 被用户中断后取消退出不产生 completed 告警', () => {
    const { svc, db, spawned, toasts } = makeSvc()
    const [a] = svc.createTasks([input('oc cancel', { agent: 'opencode', providerId: '' })])
    svc.interruptTask(a.id)
    expect(spawned[0].writes).toEqual(['\x03'])
    spawned[0].emitExit(1)
    expect(getTask(db, a.id)?.status).toBe('cancelled')
    expect(toasts.filter((x) => x.type === 'completed')).toHaveLength(0)
    expect(listAlerts(db).filter((x) => x.type === 'completed')).toHaveLength(0)
  })

  it('opencode 终端输出会刷新活动并抑制 stuck 告警（handleTerminalData → noteTerminalActivity）', () => {
    let now = 1_000_000
    const { svc, db, spawned } = makeSvc({ now: () => now })
    const [t] = svc.createTasks([input('oc active', { agent: 'opencode', providerId: '' })])

    // 1 分钟后有终端输出：活动时间被刷新
    now = 1_000_000 + 60_000
    spawned[0].emitData('working...')
    // 距首次启动已超过 stuck 阈值，但距最近终端输出不足 5 分钟 → 不告警
    now = 1_000_000 + 5 * 60_000 + 30_000
    svc.tickAlerts()
    expect(listAlerts(db).filter((x) => x.taskId === t.id && x.type === 'stuck')).toHaveLength(0)

    // 再推进到距最近终端输出满 5 分钟 → 触发 stuck 告警
    now = 1_000_000 + 60_000 + 5 * 60_000
    svc.tickAlerts()
    expect(listAlerts(db).filter((x) => x.taskId === t.id && x.type === 'stuck')).toHaveLength(1)
  })

  it('pi 忽略越界 codexHome 并生成任务专属 omp-homes 目录', () => {
    const { svc, db, dir, spawned } = makeSvc({ seed: seedPiProvider })
    saveAppSettings(db, { ...DEFAULT_SETTINGS, maxConcurrent: 0 })
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'omp-outside-'))
    dirs.push(outside)
    const marker = path.join(outside, 'keep.txt')
    fs.writeFileSync(marker, 'outside')

    const [t1] = svc.createTasks([input('pi evil', { agent: 'pi', providerId: 'p1' })])
    updateTask(db, t1.id, { codexHome: outside })
    svc.deleteTask(t1.id)
    expect(fs.existsSync(marker)).toBe(true)

    const [t2] = svc.createTasks([input('pi evil 2', { agent: 'pi', providerId: 'p1' })])
    updateTask(db, t2.id, { codexHome: outside })
    svc.saveSettings({ ...DEFAULT_SETTINGS, maxConcurrent: 1 })
    expect(spawned).toHaveLength(1)
    expect(path.resolve(spawned[0].opts.env.PI_CODING_AGENT_DIR)).toBe(
      path.resolve(dir, 'omp-homes', t2.id)
    )
    expect(fs.existsSync(marker)).toBe(true)
  })

  it('pi 恢复任务共享 omp-homes，删除子任务保留直到最后一个删除', () => {
    const { svc, db, spawned } = makeSvc({ seed: seedPiProvider })
    const [orig] = svc.createTasks([input('pi orig', { agent: 'pi', providerId: 'p1' })])
    const origHome = getTask(db, orig.id)!.codexHome!
    const marker = path.join(origHome, 'models.json')
    expect(fs.existsSync(marker)).toBe(true)
    spawned[0].emitExit(0)

    const child = svc.resumeTask(orig.id, '继续')
    expect(child).not.toBeNull()
    expect(getTask(db, child!.id)?.codexHome).toBe(origHome)
    expect(spawned).toHaveLength(2)

    svc.deleteTask(child!.id)
    expect(fs.existsSync(origHome)).toBe(true)
    expect(fs.existsSync(marker)).toBe(true)
    svc.deleteTask(orig.id)
    expect(fs.existsSync(origHome)).toBe(false)
  })

  it('getTerminalHistory rejects unknown/illegal task ids and logFilePath guards traversal', () => {
    const { svc, dir } = makeSvc()
    fs.writeFileSync(path.join(dir, 'secret.log'), 'TOP-SECRET')
    expect(svc.getTerminalHistory('../secret')).toBe('')
    expect(svc.getTerminalHistory('a/b')).toBe('')
    expect(svc.getTerminalHistory('unknown-task-id')).toBe('')
    expect(svc.logFilePath('abc-DEF_123')).toBe(path.resolve(dir, 'logs', 'abc-DEF_123.log'))
    expect(() => svc.logFilePath('../secret')).toThrow()
    expect(() => svc.logFilePath('a/b')).toThrow()
    expect(() => svc.logFilePath('')).toThrow()
  })

  it('saveProvider/deleteProvider 更新快照、脱敏并广播 providers-changed', () => {
    const { svc, db, events } = makeSvc()
    const saved = svc.saveProvider({
      agent: 'claude',
      name: 'Demo',
      baseUrl: 'https://demo.example',
      apiKey: 'sk-demo-secret',
      defaultModel: 'claude-demo',
      models: ['claude-demo']
    })
    expect(saved.ok).toBe(true)
    const provider = saved.provider!
    expect(provider.defaultModel).toBe('claude-demo')
    expect(provider.settingsConfig).toEqual({})
    expect(provider.maskedConfig).toBeDefined()
    expect(JSON.stringify(saved)).not.toContain('sk-demo-secret')
    expect(svc.getSnapshot().providers.find((p) => p.id === provider.id)?.settingsConfig).toMatchObject({
      env: { ANTHROPIC_AUTH_TOKEN: 'sk-demo-secret' }
    })

    const firstEvent = events.filter((e) => e.type === 'providers-changed').at(-1)
    expect(firstEvent?.type).toBe('providers-changed')
    if (firstEvent?.type === 'providers-changed') {
      expect(firstEvent.snapshot.providers.map((p) => p.id)).toContain(provider.id)
      expect(JSON.stringify(firstEvent.snapshot)).not.toContain('sk-demo-secret')
    }

    const updated = svc.saveProvider({ id: provider.id, agent: 'claude', name: 'Renamed', defaultModel: 'claude-2' })
    expect(updated.ok).toBe(true)
    expect(updated.provider!.name).toBe('Renamed')
    expect(svc.getSnapshot().providers.find((p) => p.id === provider.id)?.name).toBe('Renamed')

    const countBeforeDelete = events.filter((e) => e.type === 'providers-changed').length
    expect(svc.deleteProvider(provider.id)).toEqual({ ok: true })
    expect(svc.getSnapshot().providers.some((p) => p.id === provider.id)).toBe(false)
    expect(events.filter((e) => e.type === 'providers-changed').length).toBe(countBeforeDelete + 1)

    expect(svc.deleteProvider(provider.id).ok).toBe(false)
    expect(svc.saveProvider({ agent: 'claude', name: '' }).ok).toBe(false)
    expect((db.prepare('SELECT COUNT(*) AS c FROM providers').get() as { c: number }).c).toBe(0)
  })

  it('setDefaultProvider 写入全局配置、更新默认并广播，失败时默认不变', () => {
    const { svc, dir, events } = makeSvc()
    const saved = svc.saveProvider({
      agent: 'claude',
      name: 'Demo',
      baseUrl: 'https://demo.example',
      apiKey: 'sk-demo-key',
      defaultModel: 'claude-demo',
      models: ['claude-demo']
    }).provider!
    const settingsPath = path.join(dir, 'home', '.claude', 'settings.json')
    expect(fs.existsSync(settingsPath)).toBe(false)

    const r = svc.setDefaultProvider('claude', saved.id)
    expect(r.ok).toBe(true)
    expect(r.backupDir).toBe(path.join(dir, 'backups', 'config-50000'))
    expect(fs.existsSync(r.backupDir!)).toBe(true)
    const claude = JSON.parse(fs.readFileSync(settingsPath, 'utf8')) as { env: Record<string, string> }
    expect(claude.env).toMatchObject({
      ANTHROPIC_BASE_URL: 'https://demo.example',
      ANTHROPIC_AUTH_TOKEN: 'sk-demo-key',
      ANTHROPIC_MODEL: 'claude-demo'
    })
    expect(svc.getSnapshot().defaults.claude).toBe(saved.id)
    const changedEvent = events.filter((e) => e.type === 'providers-changed').at(-1)
    expect(changedEvent?.type).toBe('providers-changed')
    if (changedEvent?.type === 'providers-changed') {
      expect(changedEvent.snapshot.defaults.claude).toBe(saved.id)
    }

    // 全局配置为坏 JSON：写全局失败 → 返回错误、面板默认不变、不广播
    fs.writeFileSync(settingsPath, '{ broken json')
    const other = svc.saveProvider({
      agent: 'claude',
      name: 'Other',
      baseUrl: 'https://other.example',
      apiKey: 'sk-demo-2'
    }).provider!
    const eventsBefore = events.filter((e) => e.type === 'providers-changed').length
    const bad = svc.setDefaultProvider('claude', other.id)
    expect(bad.ok).toBe(false)
    expect(bad.error).toContain('不是合法 JSON')
    expect(svc.getSnapshot().defaults.claude).toBe(saved.id)
    expect(events.filter((e) => e.type === 'providers-changed').length).toBe(eventsBefore)

    expect(svc.setDefaultProvider('claude', 'missing').ok).toBe(false)
    expect(svc.setDefaultProvider('codex', saved.id).ok).toBe(false)
  })

  it('saveModelPrice/deleteModelPrice 按新价格重算已有用量成本并广播 tasks-changed', () => {
    const { svc, db, events } = makeSvc()
    const t = createTask(
      db,
      { title: 'price', prompt: 'p', workdir: 'C:\\demo', agent: 'claude', providerId: null, providerName: null, model: null },
      { queueOrder: 1 }
    )
    addUsageDelta(db, t.id, { input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0, model: 'demo-model' }, 1000)
    expect(getUsage(db, t.id)?.costUsd).toBeNull()
    expect(svc.listModelPrices()).toEqual([])

    const changedBefore = events.filter((e) => e.type === 'tasks-changed').length
    const saved = svc.saveModelPrice({
      modelId: 'demo-model',
      inputPerMillion: 2,
      outputPerMillion: 3,
      cacheReadPerMillion: 0,
      cacheCreationPerMillion: 0
    })
    expect(saved.ok).toBe(true)
    expect(svc.listModelPrices()).toHaveLength(1)
    expect(getUsage(db, t.id)).toMatchObject({ costUsd: 2, costUnknown: false })
    expect(events.filter((e) => e.type === 'tasks-changed').length).toBe(changedBefore + 1)

    const updated = svc.saveModelPrice({
      modelId: 'demo-model',
      inputPerMillion: 5,
      outputPerMillion: 0,
      cacheReadPerMillion: 0,
      cacheCreationPerMillion: 0
    })
    expect(updated.ok).toBe(true)
    expect(getUsage(db, t.id)?.costUsd).toBeCloseTo(5, 6)

    const del = svc.deleteModelPrice('demo-model')
    expect(del).toEqual({ ok: true })
    expect(getUsage(db, t.id)).toMatchObject({ costUsd: null, costUnknown: true })
    expect(events.filter((e) => e.type === 'tasks-changed').length).toBe(changedBefore + 3)

    expect(
      svc.saveModelPrice({ modelId: '', inputPerMillion: 1, outputPerMillion: 1, cacheReadPerMillion: 0, cacheCreationPerMillion: 0 }).ok
    ).toBe(false)
    expect(svc.deleteModelPrice('missing').ok).toBe(false)
  })

  it('saveModelPrice 跨日重算历史成本时归属用量发生日，不计入今天', () => {
    const day1 = new Date(2026, 11, 24, 10, 0, 0).getTime()
    const day2 = new Date(2026, 11, 25, 10, 0, 0).getTime()
    const { svc, db } = makeSvc({ now: () => day2 })
    const t = createTask(
      db,
      { title: 'cross-day', prompt: 'p', workdir: 'C:\\demo', agent: 'claude', providerId: null, providerName: null, model: null },
      { queueOrder: 1 }
    )
    addUsageDelta(db, t.id, { input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0, model: 'cross-day-model' }, day1)

    const price = (inputPerMillion: number) =>
      svc.saveModelPrice({
        modelId: 'cross-day-model',
        inputPerMillion,
        outputPerMillion: 0,
        cacheReadPerMillion: 0,
        cacheCreationPerMillion: 0
      })

    expect(price(2).ok).toBe(true)
    expect(getUsage(db, t.id)?.costUsd).toBeCloseTo(2, 6)
    expect(getDailyTotals(db, dayKey(day1)).costUsd).toBeCloseTo(2, 6)
    expect(getDailyTotals(db, dayKey(day2)).costUsd).toBeCloseTo(0, 6)

    expect(price(5).ok).toBe(true)
    expect(getUsage(db, t.id)?.costUsd).toBeCloseTo(5, 6)
    expect(getDailyTotals(db, dayKey(day1)).costUsd).toBeCloseTo(5, 6)
    expect(getDailyTotals(db, dayKey(day2)).costUsd).toBeCloseTo(0, 6)

    expect(svc.deleteModelPrice('cross-day-model')).toEqual({ ok: true })
    expect(getDailyTotals(db, dayKey(day1)).costUsd).toBeCloseTo(0, 6)
    expect(getDailyTotals(db, dayKey(day2)).costUsd).toBeCloseTo(0, 6)
  })

  it('Pi 默认 Provider 全局写入遵循 TaskServiceDeps.env 中的 PI_CODING_AGENT_DIR', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tasksvc-pi-env-'))
    dirs.push(root)
    const customAgentDir = path.join(root, 'custom-pi-agent')
    const home = path.join(root, 'home')
    const { svc } = makeSvc({ homeDir: home, env: { PI_CODING_AGENT_DIR: customAgentDir } })
    const saved = svc.saveProvider({
      agent: 'pi',
      name: 'Pi Env',
      baseUrl: 'https://pi.example/v1',
      apiKey: 'sk-demo-pi',
      api: 'openai-completions',
      defaultModel: 'pm1',
      models: ['pm1']
    }).provider!
    expect(svc.setDefaultProvider('pi', saved.id).ok).toBe(true)
    expect(fs.existsSync(path.join(customAgentDir, 'models.json'))).toBe(true)
    expect(fs.existsSync(path.join(customAgentDir, 'config.yml'))).toBe(true)
    expect(fs.existsSync(path.join(home, '.omp'))).toBe(false)
  })

  it('startTask 在 task.model 为空时使用 provider.defaultModel，显式模型优先', () => {
    const { svc, spawned } = makeSvc()
    const saved = svc.saveProvider({
      agent: 'claude',
      name: 'Demo',
      baseUrl: 'https://demo.example',
      apiKey: 'sk-demo-key',
      defaultModel: 'claude-default-model'
    }).provider!
    svc.createTasks([input('use default', { providerId: saved.id })])
    expect(spawned).toHaveLength(1)
    expect(spawned[0].args).toContain('--model')
    expect(spawned[0].args[spawned[0].args.indexOf('--model') + 1]).toBe('claude-default-model')

    svc.createTasks([input('override', { providerId: saved.id, model: 'explicit-model' })])
    expect(spawned).toHaveLength(2)
    expect(spawned[1].args[spawned[1].args.indexOf('--model') + 1]).toBe('explicit-model')
  })

  it('更新默认 Provider 自动重写全局配置；写全局失败时回滚 DB 与快照；非默认不写全局', () => {
    let now = 50_000
    const { svc, db, dir, events } = makeSvc({ now: () => now })
    const saved = svc.saveProvider({
      agent: 'claude',
      name: 'Default One',
      baseUrl: 'https://one.example',
      apiKey: 'sk-demo-one',
      defaultModel: 'model-one',
      models: ['model-one']
    }).provider!
    const settingsPath = path.join(dir, 'home', '.claude', 'settings.json')
    const backupsRoot = path.join(dir, 'backups')
    const backupDirs = (): string[] => (fs.existsSync(backupsRoot) ? fs.readdirSync(backupsRoot) : [])

    expect(svc.setDefaultProvider('claude', saved.id).ok).toBe(true)
    expect(backupDirs()).toEqual(['config-50000'])
    const claudeBefore = JSON.parse(fs.readFileSync(settingsPath, 'utf8')) as { env: Record<string, string> }
    expect(claudeBefore.env.ANTHROPIC_BASE_URL).toBe('https://one.example')

    now = 60_000
    const updated = svc.saveProvider({
      id: saved.id,
      agent: 'claude',
      name: 'Default One',
      baseUrl: 'https://two.example',
      apiKey: 'sk-demo-two',
      defaultModel: 'model-two',
      models: ['model-one', 'model-two']
    })
    expect(updated.ok).toBe(true)
    expect(updated.provider?.defaultModel).toBe('model-two')
    const claudeAfter = JSON.parse(fs.readFileSync(settingsPath, 'utf8')) as { env: Record<string, string> }
    expect(claudeAfter.env).toMatchObject({
      ANTHROPIC_BASE_URL: 'https://two.example',
      ANTHROPIC_AUTH_TOKEN: 'sk-demo-two',
      ANTHROPIC_MODEL: 'model-two'
    })
    expect(backupDirs()).toEqual(['config-50000', 'config-60000'])
    expect(svc.getSnapshot().providers.find((p) => p.id === saved.id)?.defaultModel).toBe('model-two')

    // 非默认 provider 保存不写全局配置、不新增备份
    const backupsBefore = backupDirs().length
    const settingsRawBefore = fs.readFileSync(settingsPath, 'utf8')
    const other = svc.saveProvider({
      agent: 'claude',
      name: 'Other',
      baseUrl: 'https://other.example',
      apiKey: 'sk-demo-other',
      defaultModel: 'other-model'
    })
    expect(other.ok).toBe(true)
    expect(backupDirs().length).toBe(backupsBefore)
    expect(fs.readFileSync(settingsPath, 'utf8')).toBe(settingsRawBefore)

    // 全局写入失败：回滚 DB 原值并广播恢复后的快照
    fs.writeFileSync(settingsPath, '{ broken json')
    now = 70_000
    const eventsBefore = events.filter((e) => e.type === 'providers-changed').length
    const failed = svc.saveProvider({
      id: saved.id,
      agent: 'claude',
      name: 'Default Should Rollback',
      baseUrl: 'https://broken.example',
      apiKey: 'sk-demo-broken',
      defaultModel: 'model-broken'
    })
    expect(failed.ok).toBe(false)
    expect(failed.error).toContain('保存失败，已恢复原配置')
    expect(failed.error).not.toContain('sk-demo-broken')
    expect(failed.provider).toBeUndefined()
    expect(backupDirs()).toEqual(['config-50000', 'config-60000'])

    const raw = db.prepare('SELECT * FROM providers WHERE id = ?').get(saved.id) as {
      name: string
      default_model: string
      settings_config: string
      cost_multiplier: number
      is_default: number
      updated_at: number
    }
    expect(raw.name).toBe('Default One')
    expect(raw.default_model).toBe('model-two')
    expect(raw.settings_config).toContain('https://two.example')
    expect(raw.settings_config).toContain('sk-demo-two')
    expect(raw.settings_config).not.toContain('broken.example')
    expect(raw.is_default).toBe(1)
    expect(raw.updated_at).toBe(60_000)
    const snapProvider = svc.getSnapshot().providers.find((p) => p.id === saved.id)!
    expect(snapProvider.name).toBe('Default One')
    expect(snapProvider.baseUrl).toBe('https://two.example')
    expect(snapProvider.defaultModel).toBe('model-two')
    expect(snapProvider.settingsConfig).toMatchObject({ env: { ANTHROPIC_AUTH_TOKEN: 'sk-demo-two' } })
    expect(events.filter((e) => e.type === 'providers-changed').length).toBe(eventsBefore + 1)
    expect(fs.readFileSync(settingsPath, 'utf8')).toBe('{ broken json')
  })

  it('recomputeCost 在 usage.model 与 task.model 均为空时回退到 provider.defaultModel', () => {
    const { svc, db } = makeSvc({
      seed: (db) =>
        seedProvider(db, {
          id: 'c1',
          appType: 'claude',
          name: 'Claude Default',
          config: {
            env: { ANTHROPIC_BASE_URL: 'https://demo.example', ANTHROPIC_AUTH_TOKEN: 'sk-demo' }
          },
          defaultModel: 'claude-fallback',
          isDefault: true,
          costMultiplier: 2
        })
    })
    const t = createTask(
      db,
      {
        title: 'fallback',
        prompt: 'p',
        workdir: 'C:\\demo',
        agent: 'claude',
        providerId: 'c1',
        providerName: 'Claude Default',
        model: null
      },
      { queueOrder: 1 }
    )
    addUsageDelta(db, t.id, { input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 }, 1000)
    const r = svc.saveModelPrice({
      modelId: 'claude-fallback',
      inputPerMillion: 3,
      outputPerMillion: 0,
      cacheReadPerMillion: 0,
      cacheCreationPerMillion: 0
    })
    expect(r.ok).toBe(true)
    expect(getUsage(db, t.id)).toMatchObject({ costUsd: 6, costUnknown: false })
  })

  it('opencode 使用 provider.defaultModel 并自动补全 provider key 前缀', () => {
    const { svc, spawned } = makeSvc()
    const saved = svc.saveProvider({
      agent: 'opencode',
      name: 'Acme',
      baseUrl: 'https://oc.example/v1',
      apiKey: 'sk-demo-oc',
      npm: '@ai-sdk/openai-compatible',
      defaultModel: 'oc-m1',
      models: ['oc-m1']
    }).provider!
    svc.createTasks([input('oc default', { agent: 'opencode', providerId: saved.id })])
    expect(spawned).toHaveLength(1)
    expect(spawned[0].args).toEqual(['run', '-m', 'acme/oc-m1', 'oc default'])

    svc.createTasks([input('oc explicit prefixed', { agent: 'opencode', providerId: saved.id, model: 'acme/oc-m2' })])
    expect(spawned).toHaveLength(2)
    expect(spawned[1].args).toEqual(['run', '-m', 'acme/oc-m2', 'oc explicit prefixed'])

    svc.createTasks([input('oc explicit bare', { agent: 'opencode', providerId: saved.id, model: 'oc-m3' })])
    expect(spawned).toHaveLength(3)
    expect(spawned[2].args).toEqual(['run', '-m', 'acme/oc-m3', 'oc explicit bare'])
  })

  it('codex models 清空后保存默认 Provider 会移除 catalog 引用与文件', () => {
    const { svc, dir } = makeSvc()
    const saved = svc.saveProvider({
      agent: 'codex',
      name: 'Codex One',
      baseUrl: 'https://codex.example/v1',
      apiKey: 'sk-demo-codex',
      defaultModel: 'gpt-m1',
      models: ['gpt-m1']
    }).provider!
    const configPath = path.join(dir, 'home', '.codex', 'config.toml')
    const catalogPath = path.join(dir, 'home', '.codex', 'agent-panel-model-catalog.json')
    expect(svc.setDefaultProvider('codex', saved.id).ok).toBe(true)
    expect(JSON.parse(fs.readFileSync(catalogPath, 'utf8'))).toEqual({
      models: [{ model: 'gpt-m1', displayName: 'gpt-m1' }]
    })
    const first = parseToml(fs.readFileSync(configPath, 'utf8')) as Record<string, unknown>
    expect(first.model_catalog_json).toBe('agent-panel-model-catalog.json')

    const updated = svc.saveProvider({
      id: saved.id,
      agent: 'codex',
      name: 'Codex One',
      defaultModel: '',
      models: []
    })
    expect(updated.ok).toBe(true)
    expect(updated.provider).toBeDefined()
    const snapshotProvider = svc.getSnapshot().providers.find((p) => p.id === saved.id)!
    expect(snapshotProvider.models).toEqual([])
    expect(snapshotProvider.settingsConfig.modelCatalog).toBeUndefined()

    const second = parseToml(fs.readFileSync(configPath, 'utf8')) as Record<string, unknown>
    expect(second.model_catalog_json).toBeUndefined()
    expect(fs.existsSync(catalogPath)).toBe(false)
    expect(
      fs.readFileSync(path.join(dir, 'backups', 'config-50000-1', 'codex-model-catalog.json'), 'utf8')
    ).toContain('gpt-m1')
  })

  it('startTask/recomputeCost 在 defaultModel 为空时回退到 provider.models[0]', () => {
    const { svc, db, spawned } = makeSvc({
      seed: (db) => {
        // opencode raw config 只有 provider models、无 model 字段：列与推导 defaultModel 均为 null
        seedProvider(db, {
          id: 'o1',
          appType: 'opencode',
          name: 'foo',
          config: {
            config: JSON.stringify({
              provider: {
                foo: {
                  options: { baseURL: 'https://oc.example/v1' },
                  models: { m1: { name: 'M1' } }
                }
              }
            })
          },
          isDefault: true
        })
      }
    })
    const seeded = svc.getSnapshot().providers.find((p) => p.id === 'o1')!
    expect(seeded.defaultModel).toBeNull()
    expect(seeded.models).toEqual(['foo/m1'])

    svc.createTasks([input('oc list fallback', { agent: 'opencode', providerId: 'o1' })])
    expect(spawned).toHaveLength(1)
    expect(spawned[0].args).toEqual(['run', '-m', 'foo/m1', 'oc list fallback'])

    const t = createTask(
      db,
      { title: 'oc cost', prompt: 'p', workdir: 'C:\\demo', agent: 'opencode', providerId: 'o1', providerName: 'foo', model: null },
      { queueOrder: 10 }
    )
    addUsageDelta(db, t.id, { input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 }, 1000)
    const priced = svc.saveModelPrice({
      modelId: 'foo/m1',
      inputPerMillion: 4,
      outputPerMillion: 0,
      cacheReadPerMillion: 0,
      cacheCreationPerMillion: 0
    })
    expect(priced.ok).toBe(true)
    expect(getUsage(db, t.id)).toMatchObject({ costUsd: 4, costUnknown: false })
  })
})
