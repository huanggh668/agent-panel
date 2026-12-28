import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { TaskService } from '../../src/main/queue/taskService'
import type { PtyLike, PtySpawner } from '../../src/main/sessions/sessionManager'
import { openDb, type DB } from '../../src/main/db/db'
import { getTask, listEvents, listTasks } from '../../src/main/db/taskRepo'
import { getUsage } from '../../src/main/db/usageRepo'
import { saveAppSettings } from '../../src/main/db/settingsRepo'
import { DEFAULT_SETTINGS } from '../../src/shared/defaults'

const NOW = 2_000_000_000_000
const OLD = new Date(NOW - 120_000)
const RECENT = new Date(NOW - 10_000)
const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

interface SpawnRec {
  file: string
  args: string[]
  opts: { cwd: string; env: Record<string, string>; cols: number; rows: number }
  killed: boolean
  emitExit: (c: number | null) => void
  emitData: (d: string) => void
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

function makeSvc(options: { seed?: (db: DB) => void; homeDir?: string; appData?: string; env?: NodeJS.ProcessEnv } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'adopt-svc-'))
  dirs.push(root)
  const appData = options.appData ?? root
  const homeDir = options.homeDir ?? path.join(root, 'home')
  fs.mkdirSync(homeDir, { recursive: true })
  const db = openDb(':memory:')
  options.seed?.(db)
  const spawned: SpawnRec[] = []
  const spawner: PtySpawner = (file, args, opts) => {
    let dataCb: (d: string) => void = () => {}
    let exitCb: (e: { exitCode: number | null }) => void = () => {}
    const rec: SpawnRec = {
      file,
      args,
      opts,
      killed: false,
      emitExit: (c) => exitCb({ exitCode: c }),
      emitData: (d) => dataCb(d)
    }
    spawned.push(rec)
    const pty: PtyLike = {
      pid: 2000 + spawned.length,
      onData: (cb) => {
        dataCb = cb
      },
      onExit: (cb) => {
        exitCb = cb
      },
      write: () => {},
      resize: () => {},
      kill: () => {
        rec.killed = true
      }
    }
    return pty
  }
  const svc = new TaskService({
    db,
    appData,
    backupRoot: path.join(appData, 'backups'),
    hookReporterPath: 'C:\\app\\hook-reporter.cjs',
    homeDir,
    hookUrl: 'http://127.0.0.1:1/hook',
    hookToken: 'tok',
    notifier: {
      toast: () => {},
      trayUpdate: () => {},
      sound: () => {},
      webhook: async () => ({ ok: true })
    },
    emit: () => {},
    spawnPty: spawner,
    now: () => NOW,
    env: options.env
  })
  return { svc, db, root, appData, homeDir, spawned }
}

function touchOld(file: string, mtime = OLD): void {
  fs.utimesSync(file, mtime, mtime)
}

function writeJsonl(file: string, lines: unknown[], mtime = OLD): string {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
  touchOld(file, mtime)
  return file
}

function claudeToolLine(cmd: string, withUsage = false): string {
  return (
    JSON.stringify({
      type: 'assistant',
      timestamp: '2026-12-27T10:00:00.000Z',
      message: {
        id: withUsage ? `m-${cmd}` : undefined,
        model: 'claude-x',
        stop_reason: null,
        usage: withUsage ? { input_tokens: 12, output_tokens: 3 } : undefined,
        content: [{ type: 'tool_use', name: 'Bash', input: { command: cmd } }]
      }
    }) + '\n'
  )
}

function makeClaudeFixtures(root: string) {
  const homeDir = path.join(root, 'home')
  const workdir = path.join(root, 'proj')
  fs.mkdirSync(workdir, { recursive: true })
  const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  const file = path.join(
    homeDir,
    '.claude',
    'projects',
    workdir.replace(/[^a-zA-Z0-9]/g, '-'),
    `${id}.jsonl`
  )
  writeJsonl(file, [
    { type: 'summary', summary: '外部 Claude 会话', leafUuid: id },
    { type: 'user', cwd: workdir, sessionId: id, message: { role: 'user', content: '开始修复' } },
    {
      type: 'assistant',
      cwd: workdir,
      sessionId: id,
      message: {
        id: 'old-m1',
        model: 'claude-prev',
        stop_reason: null,
        usage: { input_tokens: 5, output_tokens: 1 },
        content: [{ type: 'tool_use', name: 'Bash', input: { command: 'old-cmd' } }]
      }
    }
  ])
  return { homeDir, workdir, id, file }
}

function seedClaude(db: DB): void {
  seedProvider(db, {
    id: 'c1',
    appType: 'claude',
    name: 'Claude Demo',
    config: { env: { ANTHROPIC_BASE_URL: 'https://claude.example' } },
    isDefault: true
  })
}

describe('TaskService external adoption (Claude)', () => {
  it('adopts a Claude session, resumes it, and monitors only new transcript lines', () => {
    const { homeDir, workdir, id, file } = makeClaudeFixtures(
      fs.mkdtempSync(path.join(os.tmpdir(), 'adopt-claude-'))
    )
    const cleanupRoot = path.dirname(homeDir)
    dirs.push(cleanupRoot)
    const { svc, db, spawned } = makeSvc({ homeDir, seed: seedClaude })

    const listed = svc.listExternalSessions()
    expect(listed.idleThresholdMs).toBe(60_000)
    expect(listed.sessions).toHaveLength(1)
    expect(listed.sessions[0]).toMatchObject({
      agent: 'claude',
      sessionId: id,
      workdir,
      title: '外部 Claude 会话',
      active: false,
      existingTaskId: null
    })

    const res = svc.adoptExternalSession({
      agent: 'claude',
      sessionId: id,
      filePath: file,
      providerId: 'c1',
      title: '接管测试'
    })
    expect(res.ok).toBe(true)
    const task = res.task!
    expect(task).toMatchObject({
      title: '接管测试',
      prompt: '',
      workdir,
      agent: 'claude',
      providerId: 'c1',
      providerName: 'Claude Demo',
      model: 'claude-prev',
      cliSessionId: id,
      adoptedFrom: path.resolve(file),
      resumeOf: null,
      status: 'running'
    })
    expect(spawned).toHaveLength(1)
    expect(spawned[0].file).toBe('claude')
    expect(spawned[0].args).toContain('--resume')
    expect(spawned[0].args[spawned[0].args.indexOf('--resume') + 1]).toBe(id)
    // 未显式指定模型时带入会话记录中最后使用的模型
    expect(spawned[0].args[spawned[0].args.indexOf('--model') + 1]).toBe('claude-prev')
    expect(spawned[0].opts.env.ANTHROPIC_BASE_URL).toBe('https://claude.example')
    expect(spawned[0].args.filter((a) => a === '--')).toHaveLength(0)
    expect(svc.getSettings().recentWorkdirs[0]).toBe(workdir)

    // old transcript lines must not be replayed
    svc.poll()
    expect(listEvents(db, task.id).map((e) => e.summary)).not.toContain('运行 old-cmd')
    expect(getUsage(db, task.id)).toBeNull()

    fs.appendFileSync(file, claudeToolLine('new-cmd', true))
    svc.poll()
    expect(listEvents(db, task.id).map((e) => e.summary)).toContain('运行 new-cmd')
    expect(getUsage(db, task.id)).toMatchObject({ inputTokens: 12, outputTokens: 3 })

    // now marked as existing and cannot be adopted twice
    const listedAfter = svc.listExternalSessions()
    expect(listedAfter.sessions[0].existingTaskId).toBe(task.id)
    const again = svc.adoptExternalSession({ agent: 'claude', sessionId: id, filePath: file, providerId: 'c1' })
    expect(again).toEqual({ ok: false, error: '该外部会话已在面板任务中' })
  })

  it('rejects active sessions, mismatched ids, missing providers and wrong-agent providers', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'adopt-claude-'))
    dirs.push(root)
    const { homeDir, id, file } = makeClaudeFixtures(root)
    const { svc, db } = makeSvc({ homeDir, seed: seedClaude })

    touchOld(file, RECENT)
    const activeList = svc.listExternalSessions()
    expect(activeList.sessions[0].active).toBe(true)
    expect(
      svc.adoptExternalSession({ agent: 'claude', sessionId: id, filePath: file, providerId: 'c1' })
    ).toMatchObject({ ok: false, error: expect.stringContaining('仍在活动') })

    touchOld(file, OLD)
    expect(
      svc.adoptExternalSession({ agent: 'claude', sessionId: 'other-id', filePath: file, providerId: 'c1' })
    ).toEqual({ ok: false, error: '会话 ID 与文件不匹配' })
    expect(
      svc.adoptExternalSession({ agent: 'claude', sessionId: id, filePath: file })
    ).toEqual({ ok: false, error: '接管 Claude / Codex 会话需要选择对应 Provider' })
    expect(
      svc.adoptExternalSession({ agent: 'claude', sessionId: id, filePath: file, providerId: 'missing' })
    ).toEqual({ ok: false, error: '所选 Provider 不存在或不属于该 Agent' })
    expect(listTasks(db)).toHaveLength(0)
  })

  it('allows clearing the model and messages through inspectAdoptDrop', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'adopt-claude-'))
    dirs.push(root)
    const { homeDir, id, file } = makeClaudeFixtures(root)
    const { svc } = makeSvc({ homeDir, seed: seedClaude })

    const drop = svc.inspectAdoptDrop({ paths: [file] })
    expect(drop.sessions.map((s) => s.sessionId)).toEqual([id])
    expect(drop.sessions[0].existingTaskId).toBeNull()

    const res = svc.adoptExternalSession({
      agent: 'claude',
      sessionId: id,
      filePath: file,
      providerId: 'c1',
      model: null
    })
    expect(res.ok).toBe(true)
    expect(res.task?.model).toBeNull()
    expect(svc.inspectAdoptDrop({ paths: [file] }).sessions[0].existingTaskId).toBe(res.task!.id)
  })
})

function makeCodexFixtures(root: string) {
  const homeDir = path.join(root, 'home')
  const workdir = path.join(root, 'proj')
  fs.mkdirSync(workdir, { recursive: true })
  const id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
  const rel = path.join('2026', '12', '27', `rollout-2026-12-27T10-00-00-${id}.jsonl`)
  const file = path.join(homeDir, '.codex', 'sessions', rel)
  const toolLine = (cmd: string): string =>
    JSON.stringify({
      type: 'event_msg',
      payload: { type: 'item_completed', item: { type: 'CommandExecution', command: ['echo', cmd] } }
    }) + '\n'
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(
    file,
    [
      JSON.stringify({
        timestamp: '2026-12-27T10:00:00.000Z',
        type: 'session_meta',
        payload: { id, cwd: workdir, cli_version: '0.179.0', model_provider: 'custom' }
      }),
      JSON.stringify({
        timestamp: '2026-12-27T10:00:01.000Z',
        type: 'event_msg',
        payload: { type: 'user_message', message: 'Codex 外部任务' }
      }),
      JSON.stringify({
        timestamp: '2026-12-27T10:00:02.000Z',
        type: 'turn_context',
        payload: { model: 'gpt-5-codex' }
      })
    ].join('\n') +
      '\n' +
      toolLine('old-codex')
  )
  touchOld(file)
  return { homeDir, workdir, id, file, rel, toolLine }
}

function seedCodex(db: DB): void {
  seedProvider(db, {
    id: 'x1',
    appType: 'codex',
    name: 'Codex Demo',
    config: {
      auth: { OPENAI_API_KEY: 'test-key' },
      config:
        'model = "gpt-5-codex"\nmodel_provider = "custom"\n[model_providers.custom]\nname = "custom"\nbase_url = "https://codex.example/v1"\n'
    },
    isDefault: true
  })
}

describe('TaskService external adoption (Codex)', () => {
  it('stages the rollout into isolated CODEX_HOME, resumes, and cleans up on delete', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'adopt-codex-'))
    dirs.push(root)
    const { homeDir, workdir, id, file, rel, toolLine } = makeCodexFixtures(root)
    const { svc, db, appData, spawned } = makeSvc({ homeDir, seed: seedCodex })

    const res = svc.adoptExternalSession({ agent: 'codex', sessionId: id, filePath: file, providerId: 'x1' })
    expect(res.ok).toBe(true)
    const task = res.task!
    expect(task).toMatchObject({
      title: 'Codex 外部任务',
      workdir,
      agent: 'codex',
      providerId: 'x1',
      model: 'gpt-5-codex',
      cliSessionId: id,
      adoptedFrom: path.resolve(file),
      status: 'running'
    })
    const expectedHome = path.resolve(appData, 'codex-homes', task.id)
    expect(task.codexHome).toBe(expectedHome)
    const copied = path.join(expectedHome, 'sessions', rel)
    expect(fs.existsSync(copied)).toBe(true)
    expect(fs.readFileSync(copied, 'utf8')).toBe(fs.readFileSync(file, 'utf8'))
    expect(spawned).toHaveLength(1)
    expect(spawned[0].file).toBe('codex')
    const args = spawned[0].args
    expect(args.slice(args.indexOf('resume'), args.indexOf('resume') + 2)).toEqual(['resume', id])
    expect(args).toContain('-m')
    expect(spawned[0].opts.env.CODEX_HOME).toBe(expectedHome)

    svc.poll()
    expect(listEvents(db, task.id).map((e) => e.summary)).not.toContain('运行 echo old-codex')
    fs.appendFileSync(copied, toolLine('new-codex'))
    svc.poll()
    expect(listEvents(db, task.id).map((e) => e.summary)).toContain('运行 echo new-codex')

    // deleting only removes the panel copy, not the external source
    svc.deleteTask(task.id)
    expect(fs.existsSync(expectedHome)).toBe(false)
    expect(fs.existsSync(file)).toBe(true)
  })

  it('rolls back the created task when staging fails', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'adopt-codex-'))
    dirs.push(root)
    const { homeDir, id, file } = makeCodexFixtures(root)
    const appData = path.join(root, 'appdata')
    fs.mkdirSync(appData, { recursive: true })
    // make codex-homes a file so mkdir under it fails
    fs.writeFileSync(path.join(appData, 'codex-homes'), 'blocked')
    const { svc, db } = makeSvc({ homeDir, appData, seed: seedCodex })
    const res = svc.adoptExternalSession({ agent: 'codex', sessionId: id, filePath: file, providerId: 'x1' })
    expect(res.ok).toBe(false)
    expect(res.error).toContain('复制外部会话文件失败')
    expect(listTasks(db)).toHaveLength(0)
  })
})

function makePiFixtures(root: string, opts: { id?: string; mtime?: Date } = {}) {
  const homeDir = path.join(root, 'home')
  const workdir = path.join(root, 'proj')
  fs.mkdirSync(workdir, { recursive: true })
  const id = opts.id ?? 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
  const file = path.join(
    homeDir,
    '.omp',
    'agent',
    'sessions',
    workdir.replace(/[^a-zA-Z0-9]/g, '-'),
    `2026-12-27T10-00-00_${id}.jsonl`
  )
  writeJsonl(
    file,
    [
      { type: 'session', id, cwd: workdir, timestamp: '2026-12-27T10:00:00.000Z' },
      {
        type: 'message',
        id: 'u1',
        timestamp: '2026-12-27T10:00:01.000Z',
        message: { role: 'user', content: 'Pi 外部任务' }
      },
      {
        type: 'message',
        id: 'a1',
        timestamp: '2026-12-27T10:00:02.000Z',
        message: { role: 'assistant', model: 'pi-demo/m1', stopReason: 'stop', content: [] }
      }
    ],
    opts.mtime
  )
  return { homeDir, workdir, id, file }
}

function seedPi(db: DB): void {
  seedProvider(db, {
    id: 'p1',
    appType: 'pi',
    name: 'Pi Demo',
    config: {
      name: 'pi-demo',
      baseUrl: 'https://pi.example/v1',
      api: 'openai-completions',
      apiKey: 'dummy-key',
      models: [{ id: 'm1', name: 'M1' }, { id: 'm2', name: 'M2' }]
    },
    isDefault: true
  })
}

describe('TaskService external adoption (Pi)', () => {
  it('stages into isolated omp home when a panel provider is selected and resumes', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'adopt-pi-'))
    dirs.push(root)
    const { homeDir, workdir, id, file } = makePiFixtures(root)
    const { svc, db, appData, spawned } = makeSvc({ homeDir, seed: seedPi })

    const res = svc.adoptExternalSession({ agent: 'pi', sessionId: id, filePath: file, providerId: 'p1' })
    expect(res.ok).toBe(true)
    const task = res.task!
    expect(task).toMatchObject({
      title: 'Pi 外部任务',
      workdir,
      agent: 'pi',
      providerId: 'p1',
      // 未显式指定模型时，Pi 不沿用外部旧 provider 前缀模型，回退 Provider 默认模型
      model: null,
      cliSessionId: id,
      adoptedFrom: path.resolve(file),
      status: 'running'
    })
    const expectedHome = path.resolve(appData, 'omp-homes', task.id)
    expect(task.codexHome).toBe(expectedHome)
    const copied = path.join(
      expectedHome,
      'sessions',
      workdir.replace(/[^a-zA-Z0-9]/g, '-'),
      `2026-12-27T10-00-00_${id}.jsonl`
    )
    expect(fs.existsSync(copied)).toBe(true)
    expect(fs.existsSync(path.join(expectedHome, 'models.json'))).toBe(true)
    expect(spawned).toHaveLength(1)
    expect(spawned[0].file).toBe('omp')
    const args = spawned[0].args
    expect(args[args.indexOf('--resume') + 1]).toBe(id)
    expect(args).not.toContain('--session-id')
    expect(spawned[0].opts.env.PI_CODING_AGENT_DIR).toBe(expectedHome)

    svc.deleteTask(task.id)
    expect(fs.existsSync(expectedHome)).toBe(false)
    expect(fs.existsSync(file)).toBe(true)
  })

  it('uses the user omp agent dir when no provider is selected', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'adopt-pi-'))
    dirs.push(root)
    const { homeDir, workdir, id, file } = makePiFixtures(root)
    const { svc, db, spawned } = makeSvc({ homeDir, env: {} })

    const res = svc.adoptExternalSession({ agent: 'pi', sessionId: id, filePath: file, providerId: null })
    expect(res.ok).toBe(true)
    const task = res.task!
    expect(task.providerId).toBeNull()
    expect(task.codexHome).toBeNull()
    expect(task.model).toBeNull()
    expect(task.workdir).toBe(workdir)
    expect(spawned).toHaveLength(1)
    expect(spawned[0].file).toBe('omp')
    const args = spawned[0].args
    expect(args[args.indexOf('--resume') + 1]).toBe(id)
    expect(args).not.toContain('--session-dir')
    expect(args).not.toContain('--model')
  })

  it('rejects Pi sessions that are still active', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'adopt-pi-'))
    dirs.push(root)
    const { homeDir, id, file } = makePiFixtures(root, { mtime: RECENT })
    const { svc } = makeSvc({ homeDir, env: {} })
    expect(svc.listExternalSessions().sessions.find((s) => s.sessionId === id)?.active).toBe(true)
    expect(
      svc.adoptExternalSession({ agent: 'pi', sessionId: id, filePath: file, providerId: null })
    ).toMatchObject({ ok: false, error: expect.stringContaining('仍在活动') })
  })
})

describe('TaskService external adoption guards', () => {
  it('rejects non-adoptable agents, invalid paths and missing files', () => {
    const { svc } = makeSvc({ appData: fs.mkdtempSync(path.join(os.tmpdir(), 'adopt-guard-')) })
    expect(
      svc.adoptExternalSession({ agent: 'opencode', sessionId: 'sid', filePath: 'C:\\x.jsonl' })
    ).toEqual({ ok: false, error: '仅支持接管 Claude / Codex / Pi 外部会话' })
    expect(
      svc.adoptExternalSession({ agent: 'claude', sessionId: '../bad', filePath: 'C:\\x.jsonl' })
    ).toEqual({ ok: false, error: '会话 ID 无效' })
    expect(
      svc.adoptExternalSession({ agent: 'claude', sessionId: 'sid-ok', filePath: '', providerId: 'c1' })
    ).toEqual({ ok: false, error: '会话文件路径无效' })
    expect(
      svc.adoptExternalSession({
        agent: 'claude',
        sessionId: 'sid-ok',
        filePath: path.join(os.tmpdir(), 'does-not-exist-adopt.jsonl'),
        providerId: 'c1'
      })
    ).toEqual({ ok: false, error: '无法识别外部会话文件（需位于标准会话目录且格式有效）' })
  })

  it('save settings maxConcurrent=0 keeps adopted task queued until slot opens', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'adopt-queue-'))
    dirs.push(root)
    const { homeDir, id, file } = makeClaudeFixtures(root)
    const { svc, db, spawned } = makeSvc({ homeDir, seed: seedClaude })
    saveAppSettings(db, { ...DEFAULT_SETTINGS, maxConcurrent: 0 })
    const res = svc.adoptExternalSession({ agent: 'claude', sessionId: id, filePath: file, providerId: 'c1' })
    expect(res.ok).toBe(true)
    expect(res.task?.status).toBe('queued')
    expect(spawned).toHaveLength(0)
    svc.saveSettings({ ...DEFAULT_SETTINGS, maxConcurrent: 1 })
    expect(spawned).toHaveLength(1)
    expect(getTask(db, res.task!.id)?.status).toBe('running')
  })
})
