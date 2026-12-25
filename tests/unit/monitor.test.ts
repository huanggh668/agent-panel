import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MonitorService, type MonitorCallbacks } from '../../src/main/monitor/monitorService'
import type { Task, TaskStatus, UsageDelta } from '../../src/shared/types'

const dirs: string[] = []
const tmpDir = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'mon-'))
  dirs.push(d)
  return d
}
const tmpFile = () => {
  const d = tmpDir()
  return path.join(d, 'session.jsonl')
}
afterEach(() => {
  vi.restoreAllMocks()
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

function task(over: Partial<Task> = {}): Task {
  return {
    id: 't1', title: '测试任务', prompt: 'p', workdir: 'C:\\demo', agent: 'claude',
    providerId: 'p', providerName: 'n', model: 'm', status: 'running', queueOrder: 1, queuedAt: 0,
    startedAt: 1000, endedAt: null, exitCode: null, cliSessionId: null, codexHome: null, resumeOf: null,
    notes: '', archived: false, errorMessage: null, ...over
  }
}

function setup(
  t: Task,
  fileOrLocate: string | (() => string | null),
  opts: { now?: () => number; cb?: Partial<MonitorCallbacks> } = {}
) {
  const log = {
    statuses: [] as [string, TaskStatus][],
    usage: [] as UsageDelta[],
    sessionIds: [] as string[],
    turnEnds: 0,
    tools: [] as string[],
    progresses: [] as any[],
    activities: 0
  }
  const svc = new MonitorService(
    {
      onStatus: (id, s) => log.statuses.push([id, s]),
      onProgress: (p) => log.progresses.push(p),
      onUsageDelta: (id, d) => log.usage.push(d),
      onSessionId: (id, sid) => log.sessionIds.push(sid),
      onTurnEnd: () => log.turnEnds++,
      onToolEvent: (id, ts, summary) => log.tools.push(summary),
      onTodoEvent: () => {},
      onActivity: () => log.activities++,
      ...opts.cb
    },
    { now: opts.now ?? (() => 10_000) }
  )
  svc.registerTask(t, typeof fileOrLocate === 'string' ? () => fileOrLocate : fileOrLocate)
  return { svc, log }
}

const claudeLine = (id: string, input = 100) =>
  JSON.stringify({
    type: 'assistant',
    timestamp: '2026-12-25T10:00:00.000Z',
    message: { id, model: 'deepseek-v4-flash', stop_reason: null, usage: { input_tokens: input, output_tokens: 10 }, content: [{ type: 'tool_use', name: 'Bash', input: { command: 'npm test' } }] }
  }) + '\n'

describe('MonitorService (claude)', () => {
  it('aggregates usage idempotently, progress, and transitions via hooks', () => {
    const file = tmpFile()
    fs.writeFileSync(file, '')
    const { svc, log } = setup(task(), file)

    svc.handleHook({ taskId: 't1', source: 'claude', payload: { hook_event_name: 'SessionStart', session_id: 'sess-1' } })
    expect(log.sessionIds).toEqual(['sess-1'])

    fs.appendFileSync(file, claudeLine('m1'))
    svc.poll()
    svc.poll()
    svc.handleHook({ taskId: 't1', source: 'claude', payload: { hook_event_name: 'SessionStart', session_id: 'sess-1' } })
    expect(log.usage).toHaveLength(1)
    expect(log.usage[0]).toMatchObject({ input: 100, output: 10, model: 'deepseek-v4-flash' })
    expect(log.tools).toEqual(['运行 npm test'])
    expect(log.progresses.at(-1)).toMatchObject({ currentAction: '运行 npm test', toolCallCount: 1 })

    svc.handleHook({ taskId: 't1', source: 'claude', payload: { hook_event_name: 'Notification', notification_type: 'permission_prompt' } })
    expect(log.statuses.at(-1)).toEqual(['t1', 'waiting_permission'])

    fs.appendFileSync(file, claudeLine('m2', 50))
    svc.poll()
    expect(log.statuses.at(-1)).toEqual(['t1', 'running'])
    expect(log.usage).toHaveLength(2)

    svc.handleHook({ taskId: 't1', source: 'claude', payload: { hook_event_name: 'Stop' } })
    expect(log.statuses.at(-1)).toEqual(['t1', 'idle'])
    expect(log.turnEnds).toBe(1)
    expect(svc.getLastActivityAt('t1')).toBe(10_000)
  })

  it('falls back to assistant_final when Stop hook is absent', () => {
    const file = tmpFile()
    fs.writeFileSync(file, '')
    const { svc, log } = setup(task(), file)
    const finalLine = JSON.stringify({
      type: 'assistant', timestamp: '2026-12-25T10:00:00.000Z',
      message: { id: 'm9', model: 'm', stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 }, content: [{ type: 'text', text: 'done' }] }
    })
    fs.appendFileSync(file, finalLine + '\n')
    svc.poll()
    expect(log.statuses.at(-1)).toEqual(['t1', 'idle'])
    expect(log.turnEnds).toBe(1)
  })

  it('handles codex cumulative usage, model and task_complete', () => {
    const file = tmpFile()
    fs.writeFileSync(file, '')
    const { svc, log } = setup(task({ agent: 'codex' }), file)
    const tok = (i: number, o: number) =>
      JSON.stringify({ type: 'event_msg', timestamp: '2026-12-25T10:00:00.000Z', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: i, output_tokens: o, cached_input_tokens: 5, cache_write_input_tokens: 0 } } } }) + '\n'
    fs.appendFileSync(file, JSON.stringify({ type: 'turn_context', payload: { model: 'deepseek-flash' } }) + '\n')
    fs.appendFileSync(file, tok(1000, 50))
    svc.poll()
    fs.appendFileSync(file, tok(1600, 70))
    svc.poll()
    expect(log.usage).toHaveLength(2)
    expect(log.usage[0]).toMatchObject({ input: 1000, output: 50, cacheRead: 5, model: 'deepseek-flash' })
    expect(log.usage[1]).toMatchObject({ input: 600, output: 20, cacheRead: 0 })

    svc.handleHook({ taskId: 't1', source: 'codex', payload: { type: 'agent-turn-complete', 'thread-id': 'th1' } })
    expect(log.sessionIds).toEqual(['th1'])
    expect(log.statuses.at(-1)).toEqual(['t1', 'idle'])
    expect(log.turnEnds).toBe(1)

    fs.appendFileSync(file, JSON.stringify({ type: 'event_msg', payload: { type: 'task_complete' } }) + '\n')
    svc.poll()
    expect(log.turnEnds).toBe(1)
  })

  it('resume tasks skip historical transcript and codex baseline', () => {
    const claudeFile = tmpFile()
    fs.writeFileSync(claudeFile, claudeLine('old', 999))
    const c = setup(task({ resumeOf: 't0' }), claudeFile)
    c.svc.poll()
    expect(c.log.usage).toEqual([])
    expect(c.log.tools).toEqual([])
    fs.appendFileSync(claudeFile, claudeLine('new', 50))
    c.svc.poll()
    expect(c.log.usage).toHaveLength(1)
    expect(c.log.usage[0]).toMatchObject({ input: 50, output: 10 })

    const codexFile = tmpFile()
    const tok = (i: number, o: number) =>
      JSON.stringify({ type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: i, output_tokens: o, cached_input_tokens: 0, cache_write_input_tokens: 0 } } } }) + '\n'
    fs.writeFileSync(codexFile, tok(1000, 50))
    const x = setup(task({ agent: 'codex', resumeOf: 't0' }), codexFile)
    x.svc.poll()
    fs.appendFileSync(codexFile, tok(1600, 70))
    x.svc.poll()
    expect(x.log.usage).toEqual([]) // 恢复后首个累计用量作为基线，不计入本任务
    fs.appendFileSync(codexFile, tok(1800, 80))
    x.svc.poll()
    expect(x.log.usage).toHaveLength(1)
    expect(x.log.usage[0]).toMatchObject({ input: 200, output: 10 })
  })

  it('waiting_permission 解除只认晚于权限请求的事件，旧日志行仍正常处理', () => {
    const now = Date.parse('2026-12-25T10:00:05.000Z')
    const file = tmpFile()
    fs.writeFileSync(file, '')
    const { svc, log } = setup(task(), file, { now: () => now })

    fs.appendFileSync(
      file,
      JSON.stringify({
        type: 'assistant',
        timestamp: '2026-12-25T10:00:00.000Z',
        message: {
          id: 'old-msg',
          model: 'm',
          stop_reason: null,
          usage: { input_tokens: 30, output_tokens: 5 },
          content: [{ type: 'tool_use', name: 'Bash', input: { command: 'ls' } }]
        }
      }) + '\n'
    )
    svc.handleHook({ taskId: 't1', source: 'claude', payload: { hook_event_name: 'Notification', notification_type: 'permission_prompt' } })
    expect(log.statuses.at(-1)).toEqual(['t1', 'waiting_permission'])

    svc.poll()
    expect(log.statuses.at(-1)).toEqual(['t1', 'waiting_permission'])
    expect(log.usage).toHaveLength(1)
    expect(log.tools).toEqual(['运行 ls'])

    fs.appendFileSync(
      file,
      JSON.stringify({
        type: 'assistant',
        timestamp: '2026-12-25T10:00:06.000Z',
        message: {
          id: 'new-msg',
          model: 'm',
          stop_reason: null,
          usage: { input_tokens: 10, output_tokens: 2 },
          content: [{ type: 'tool_use', name: 'Read', input: { file_path: 'a.ts' } }]
        }
      }) + '\n'
    )
    svc.poll()
    expect(log.statuses.at(-1)).toEqual(['t1', 'running'])
    expect(log.usage).toHaveLength(2)
  })

  it('PostToolUse 在 waiting_permission 时解除为 running', () => {
    const file = tmpFile()
    fs.writeFileSync(file, '')
    const { svc, log } = setup(task(), file)
    svc.handleHook({ taskId: 't1', source: 'claude', payload: { hook_event_name: 'Notification', notification_type: 'permission_prompt' } })
    expect(log.statuses.at(-1)).toEqual(['t1', 'waiting_permission'])

    svc.handleHook({ taskId: 't1', source: 'claude', payload: { hook_event_name: 'PostToolUse' } })
    expect(log.statuses.at(-1)).toEqual(['t1', 'running'])

    const count = log.statuses.length
    svc.handleHook({ taskId: 't1', source: 'claude', payload: { hook_event_name: 'PostToolUse' } })
    expect(log.statuses).toHaveLength(count)
  })

  it('waiting_permission 下 Stop 回到 idle 并触发 turnEnd', () => {
    const file = tmpFile()
    fs.writeFileSync(file, '')
    const { svc, log } = setup(task(), file)
    svc.handleHook({ taskId: 't1', source: 'claude', payload: { hook_event_name: 'Notification', notification_type: 'permission_prompt' } })
    expect(log.statuses.at(-1)).toEqual(['t1', 'waiting_permission'])

    svc.handleHook({ taskId: 't1', source: 'claude', payload: { hook_event_name: 'Stop' } })
    expect(log.statuses.at(-1)).toEqual(['t1', 'idle'])
    expect(log.turnEnds).toBe(1)
  })

  it('turn_aborted 回到 idle 但不触发 turnEnd', () => {
    const file = tmpFile()
    fs.writeFileSync(file, '')
    const { svc, log } = setup(task({ agent: 'codex' }), file)
    fs.appendFileSync(file, JSON.stringify({ type: 'event_msg', payload: { type: 'turn_aborted' } }) + '\n')
    svc.poll()
    expect(log.statuses.at(-1)).toEqual(['t1', 'idle'])
    expect(log.turnEnds).toBe(0)
  })

  it('回调异常隔离：同行后续事件、其它任务与 locate 异常互不影响', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const file1 = tmpFile()
    const file2 = tmpFile()
    fs.writeFileSync(file1, '')
    fs.writeFileSync(file2, '')
    const thrown = [] as string[]
    const tools = [] as string[]
    const { svc } = setup(task({ id: 't1' }), file1, {
      cb: {
        onUsageDelta: (id) => {
          thrown.push(id)
          throw new Error('usage boom')
        },
        onToolEvent: (id, ts, summary) => tools.push(`${id}:${summary}`)
      }
    })
    svc.registerTask(task({ id: 't3' }), () => {
      throw new Error('locate boom')
    })
    svc.registerTask(task({ id: 't2' }), () => file2)

    fs.appendFileSync(file1, claudeLine('m1'))
    fs.appendFileSync(file2, claudeLine('m2'))
    expect(() => svc.poll()).not.toThrow()

    expect(thrown).toEqual(['t1', 't2'])
    expect(tools).toEqual(['t1:运行 npm test', 't2:运行 npm test'])
  })

  it('unregisterTask 后 poll 与 handleHook 不再触发回调', () => {
    const file = tmpFile()
    fs.writeFileSync(file, '')
    const { svc, log } = setup(task(), file)
    fs.appendFileSync(file, claudeLine('m1'))
    svc.unregisterTask('t1')
    svc.poll()
    svc.handleHook({ taskId: 't1', source: 'claude', payload: { hook_event_name: 'Stop' } })
    expect(log.usage).toEqual([])
    expect(log.tools).toEqual([])
    expect(log.statuses).toEqual([])
    expect(log.activities).toBe(0)
  })

  it('重复 registerTask 同一任务不重置日志读取状态，不重复计入历史 usage', () => {
    const file = tmpFile()
    fs.writeFileSync(file, '')
    const { svc, log } = setup(task(), file)
    fs.appendFileSync(file, claudeLine('m1'))
    svc.poll()
    expect(log.usage).toHaveLength(1)
    expect(log.tools).toHaveLength(1)

    svc.registerTask(task(), () => file)
    svc.poll()
    expect(log.usage).toHaveLength(1)
    expect(log.tools).toHaveLength(1)

    fs.appendFileSync(file, claudeLine('m2', 50))
    svc.poll()
    expect(log.usage).toHaveLength(2)
  })

  it('Codex 累计用量回退时重新建立基线，非有限值归零不产生 NaN', () => {
    const file = tmpFile()
    fs.writeFileSync(file, '')
    const { svc, log } = setup(task({ agent: 'codex' }), file)
    const tok = (i: unknown, o: unknown) =>
      JSON.stringify({
        type: 'event_msg',
        timestamp: '2026-12-25T10:00:00.000Z',
        payload: { type: 'token_count', info: { total_token_usage: { input_tokens: i, output_tokens: o, cached_input_tokens: 0, cache_write_input_tokens: 0 } } }
      }) + '\n'
    fs.appendFileSync(file, tok(1000, 0))
    svc.poll()
    fs.appendFileSync(file, tok(200, 0))
    svc.poll()
    fs.appendFileSync(file, tok(300, 0))
    svc.poll()
    expect(log.usage.map((u) => u.input)).toEqual([1000, 200, 100])

    const nonFinite =
      '{"type":"event_msg","timestamp":"2026-12-25T10:00:00.000Z","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":1e999,"output_tokens":"abc","cached_input_tokens":0,"cache_write_input_tokens":0}}}}\n'
    fs.appendFileSync(file, nonFinite)
    svc.poll()
    expect(log.usage).toHaveLength(3)
    expect(log.usage.every((u) => Number.isFinite(u.input) && Number.isFinite(u.output))).toBe(true)

    fs.appendFileSync(file, tok(500, 5))
    svc.poll()
    expect(log.usage.at(-1)).toMatchObject({ input: 500, output: 5 })
  })

  it('Codex 多回合：task_complete 后 idle，task_started 回到 running', () => {
    const file = tmpFile()
    fs.writeFileSync(file, '')
    const { svc, log } = setup(task({ agent: 'codex' }), file)
    const ev = (type: string) => JSON.stringify({ type: 'event_msg', timestamp: '2026-12-25T10:00:00.000Z', payload: { type } }) + '\n'

    fs.appendFileSync(file, ev('task_started'))
    fs.appendFileSync(file, ev('task_complete'))
    svc.poll()
    expect(log.statuses.at(-1)).toEqual(['t1', 'idle'])
    expect(log.turnEnds).toBe(1)

    fs.appendFileSync(file, ev('task_started'))
    svc.poll()
    expect(log.statuses.at(-1)).toEqual(['t1', 'running'])

    fs.appendFileSync(file, ev('task_complete'))
    svc.poll()
    expect(log.statuses.at(-1)).toEqual(['t1', 'idle'])
    expect(log.turnEnds).toBe(2)
  })

  it('todos 快照隔离，progressUpdatedAt 随 tool_use/todo_update 更新', () => {
    const file = tmpFile()
    fs.writeFileSync(file, '')
    let now = 1_000_000
    const { svc } = setup(task(), file, { now: () => now })

    fs.appendFileSync(
      file,
      JSON.stringify({
        type: 'assistant',
        timestamp: '2026-12-25T10:00:00.000Z',
        message: {
          id: 'm1',
          model: 'm',
          stop_reason: null,
          usage: { input_tokens: 1, output_tokens: 1 },
          content: [{ type: 'tool_use', name: 'TodoWrite', input: { todos: [{ content: 'a', status: 'pending' }] } }]
        }
      }) + '\n'
    )
    svc.poll()
    const p1 = svc.getProgress('t1')!
    expect(p1.updatedAt).toBe(1_000_000)
    p1.todos[0].status = 'completed'
    p1.todos.push({ content: 'extra', status: 'pending' })
    expect(svc.getProgress('t1')!.todos).toEqual([{ content: 'a', status: 'pending' }])

    now = 1_000_500
    fs.appendFileSync(
      file,
      JSON.stringify({
        type: 'assistant',
        timestamp: '2026-12-25T10:00:01.000Z',
        message: {
          id: 'm2',
          model: 'm',
          stop_reason: null,
          usage: { input_tokens: 1, output_tokens: 1 },
          content: [{ type: 'tool_use', name: 'Read', input: { file_path: 'a.ts' } }]
        }
      }) + '\n'
    )
    svc.poll()
    expect(svc.getProgress('t1')!.updatedAt).toBe(1_000_500)
  })

  it('resume 基线固定于注册时刻：注册后追加的新内容首次 poll 即处理', () => {
    const file = tmpFile()
    fs.writeFileSync(file, claudeLine('old', 999))
    const { svc, log } = setup(task({ resumeOf: 't0' }), file)
    fs.appendFileSync(file, claudeLine('new', 50))
    svc.poll()
    expect(log.usage).toHaveLength(1)
    expect(log.usage[0]).toMatchObject({ input: 50 })
    expect(log.tools).toEqual(['运行 npm test'])
  })

  it('resume 任务 locate 暂时返回 null 时不崩，文件出现后用 startAtEnd 跳过历史', () => {
    const file = tmpFile()
    let available = false
    const { svc, log } = setup(task({ resumeOf: 't0' }), () => (available ? file : null))
    expect(() => svc.poll()).not.toThrow()

    available = true
    fs.writeFileSync(file, claudeLine('old', 999))
    svc.poll()
    expect(log.usage).toEqual([])
    expect(log.tools).toEqual([])

    fs.appendFileSync(file, claudeLine('new', 50))
    svc.poll()
    expect(log.usage).toHaveLength(1)
    expect(log.usage[0]).toMatchObject({ input: 50 })
  })

  it('resume 任务 locate 返回尚未存在的文件时跳过，文件出现后跳过历史', () => {
    const file = tmpFile()
    const { svc, log } = setup(task({ resumeOf: 't0' }), () => file)
    expect(() => svc.poll()).not.toThrow()

    fs.writeFileSync(file, claudeLine('old', 999))
    svc.poll()
    expect(log.usage).toEqual([])

    fs.appendFileSync(file, claudeLine('new', 50))
    svc.poll()
    expect(log.usage).toHaveLength(1)
    expect(log.usage[0]).toMatchObject({ input: 50 })
  })

  it('跨任务占用：locate 不支持 exclude 时 monitor 防御跳过已被其它 Claude 任务绑定的文件', () => {
    const fileA = tmpFile()
    fs.writeFileSync(fileA, '')
    const { svc, log } = setup(task({ id: 't1' }), fileA)
    let bLocateCalls = 0
    svc.registerTask(task({ id: 't2' }), () => {
      bLocateCalls++
      return fileA
    })
    fs.appendFileSync(fileA, claudeLine('ma', 100))
    svc.poll()
    expect(bLocateCalls).toBe(1)
    expect(log.usage).toHaveLength(1)
    expect(log.usage[0]).toMatchObject({ input: 100 })
    expect(svc.getProgress('t1')!.toolCallCount).toBe(1)
    expect(svc.getProgress('t2')!.toolCallCount).toBe(0)

    // 后续轮询仍不绑定被占用的 fileA
    fs.appendFileSync(fileA, claudeLine('mb', 50))
    svc.poll()
    expect(log.usage.map((u) => u.input)).toEqual([100, 50])
    expect(svc.getProgress('t2')!.toolCallCount).toBe(0)
  })

  it('跨任务占用：exclude 传入已占用文件后，第二个 Claude 任务绑定次新文件', () => {
    const dir = tmpDir()
    const fileA = path.join(dir, 'a.jsonl')
    const fileB = path.join(dir, 'b.jsonl')
    fs.writeFileSync(fileA, '')
    fs.writeFileSync(fileB, '')
    const seenExcludes: (ReadonlySet<string> | undefined)[] = []
    const { svc, log } = setup(task({ id: 't1' }), fileA)
    svc.registerTask(task({ id: 't2' }), (exclude) => {
      seenExcludes.push(exclude)
      if (exclude && [...exclude].some((p) => path.resolve(p) === path.resolve(fileA))) return fileB
      return fileA
    })
    fs.appendFileSync(fileA, claudeLine('mA', 100))
    fs.appendFileSync(fileB, claudeLine('mB', 30))
    svc.poll()
    expect(seenExcludes).toHaveLength(1)
    expect([...(seenExcludes[0] ?? [])].some((p) => path.resolve(p) === path.resolve(fileA))).toBe(true)
    expect(log.usage.map((u) => u.input)).toEqual([100, 30])
    expect(svc.getProgress('t1')!.toolCallCount).toBe(1)
    expect(svc.getProgress('t2')!.toolCallCount).toBe(1)
  })

  it('会话 ID 到达后从模糊文件切换到精确文件并从 0 读取，不再读取旧文件', () => {
    const dir = tmpDir()
    const fuzzy = path.join(dir, 'fuzzy.jsonl')
    const exact = path.join(dir, 'sess-b.jsonl')
    fs.writeFileSync(fuzzy, claudeLine('fuzzy-initial', 100))
    fs.writeFileSync(exact, '')
    let phase: 'fuzzy' | 'exact' = 'fuzzy'
    const { svc, log } = setup(task({ id: 'tb', cliSessionId: null }), () => (phase === 'fuzzy' ? fuzzy : exact))
    fs.appendFileSync(fuzzy, claudeLine('fuzzy-second', 111))
    svc.poll()
    expect(log.usage.map((u) => u.input)).toEqual([100, 111])
    expect(svc.getProgress('tb')!.toolCallCount).toBe(2)

    svc.handleHook({ taskId: 'tb', source: 'claude', payload: { hook_event_name: 'SessionStart', session_id: 'sess-b' } })
    expect(log.sessionIds).toEqual(['sess-b'])

    // 精确文件在切换前已有内容：切换后应从 0 读取
    fs.writeFileSync(exact, claudeLine('exact-old', 50))
    phase = 'exact'
    svc.poll()
    expect(log.usage.map((u) => u.input)).toEqual([100, 111, 50])
    expect(svc.getProgress('tb')!.toolCallCount).toBe(3)

    // 原模糊文件之后新增的行不再被读取
    fs.appendFileSync(fuzzy, claudeLine('fuzzy-late', 999))
    fs.appendFileSync(exact, claudeLine('exact-new', 70))
    svc.poll()
    expect(log.usage.map((u) => u.input)).toEqual([100, 111, 50, 70])
    expect(svc.getProgress('tb')!.toolCallCount).toBe(4)
  })

  it('会话 ID 到达但精确文件暂不存在时停止读取模糊文件并等待', () => {
    const dir = tmpDir()
    const fuzzy = path.join(dir, 'fuzzy.jsonl')
    const exact = path.join(dir, 'sess-b.jsonl')
    fs.writeFileSync(fuzzy, claudeLine('fuzzy-initial', 100))
    let phase: 'fuzzy' | 'missing' | 'exact' = 'fuzzy'
    const { svc, log } = setup(task({ id: 'tb', cliSessionId: null }), () => {
      if (phase === 'fuzzy') return fuzzy
      if (phase === 'exact') return exact
      return null
    })
    svc.poll()
    expect(log.usage.map((u) => u.input)).toEqual([100])

    svc.handleHook({ taskId: 'tb', source: 'claude', payload: { hook_event_name: 'SessionStart', session_id: 'sess-b' } })
    phase = 'missing'
    fs.appendFileSync(fuzzy, claudeLine('fuzzy-late', 999))
    svc.poll()
    expect(log.usage.map((u) => u.input)).toEqual([100])
    expect(svc.getProgress('tb')!.toolCallCount).toBe(1)

    // 精确文件出现后从 0 读取
    phase = 'exact'
    fs.writeFileSync(exact, claudeLine('exact-1', 50))
    svc.poll()
    expect(log.usage.map((u) => u.input)).toEqual([100, 50])
    expect(svc.getProgress('tb')!.toolCallCount).toBe(2)

    // 旧模糊文件仍不被读取
    fs.appendFileSync(fuzzy, claudeLine('fuzzy-late-2', 888))
    svc.poll()
    expect(log.usage.map((u) => u.input)).toEqual([100, 50])
    expect(svc.getProgress('tb')!.toolCallCount).toBe(2)
  })

  it('opencode 任务跳过日志轮询，不产生任何副作用', () => {
    const file = tmpFile()
    fs.writeFileSync(file, '')
    let locateCalls = 0
    const { svc, log } = setup(task({ agent: 'opencode' }), () => {
      locateCalls++
      return file
    })
    fs.appendFileSync(
      file,
      JSON.stringify({
        type: 'message',
        id: 'e1',
        timestamp: '2026-12-25T10:00:00.000Z',
        message: { role: 'user' }
      }) + '\n'
    )
    expect(() => svc.poll()).not.toThrow()
    expect(locateCalls).toBe(0)
    expect(log.usage).toEqual([])
    expect(log.tools).toEqual([])
    expect(log.statuses).toEqual([])
    expect(log.activities).toBe(0)
  })

  it('noteTerminalActivity 仅对 opencode 生效并按 1 秒节流', () => {
    let now = 10_000
    const open = setup(task({ agent: 'opencode' }), () => null, { now: () => now })
    open.svc.noteTerminalActivity('t1')
    expect(open.log.activities).toBe(1)
    expect(open.svc.getLastActivityAt('t1')).toBe(10_000)

    now = 10_999
    open.svc.noteTerminalActivity('t1')
    expect(open.log.activities).toBe(1)

    now = 11_000
    open.svc.noteTerminalActivity('t1')
    expect(open.log.activities).toBe(2)
    expect(open.svc.getLastActivityAt('t1')).toBe(11_000)

    open.svc.noteTerminalActivity('missing-task')
    expect(open.log.activities).toBe(2)

    const claude = setup(task(), () => null, { now: () => now })
    claude.svc.noteTerminalActivity('t1')
    expect(claude.log.activities).toBe(0)
    expect(claude.svc.getLastActivityAt('t1')).toBe(now)

    const pi = setup(task({ agent: 'pi' }), () => null, { now: () => now })
    pi.svc.noteTerminalActivity('t1')
    expect(pi.log.activities).toBe(0)
  })

  it('opencode 任务在 unregister 后 noteTerminalActivity 不再触发活动回调', () => {
    const open = setup(task({ agent: 'opencode' }), () => null)
    open.svc.unregisterTask('t1')
    open.svc.noteTerminalActivity('t1')
    expect(open.log.activities).toBe(0)
  })
})

describe('MonitorService (pi / omp)', () => {
  const ompTs = '2026-12-25T10:00:00.000Z'
  const ompEntry = (entry: Record<string, unknown>) => JSON.stringify({ timestamp: ompTs, ...entry }) + '\n'

  it('解析 omp 日志产生用量、工具进度与回合结束', () => {
    const file = tmpFile()
    fs.writeFileSync(file, '')
    const { svc, log } = setup(task({ agent: 'pi', cliSessionId: 'sid-pi' }), file)

    fs.appendFileSync(
      file,
      ompEntry({ type: 'session', id: 'sid-pi', cwd: 'C:\\demo' }) +
        ompEntry({ type: 'message', id: 'u1', message: { role: 'user', content: [{ type: 'text', text: 'hi' }] } }) +
        ompEntry({
          type: 'message',
          id: 'a1',
          message: {
            role: 'assistant',
            model: 'pi-demo/m1',
            stopReason: 'toolUse',
            usage: { input: 100, output: 20, cacheRead: 5, cacheWrite: 0, totalTokens: 125 },
            content: [{ type: 'toolCall', name: 'read', arguments: { path: 'src/a.ts' } }]
          }
        })
    )
    svc.poll()
    expect(log.statuses).toEqual([])
    expect(log.usage).toEqual([
      { input: 100, output: 20, cacheRead: 5, cacheWrite: 0, model: 'pi-demo/m1' }
    ])
    expect(log.tools).toEqual(['读取 src/a.ts'])
    expect(log.progresses.at(-1)).toMatchObject({ currentAction: '读取 src/a.ts', toolCallCount: 1 })

    // 同一 entry id 的重复 usage 不应重复计入；stop=stop 由 assistant_final 触发 turn_end
    fs.appendFileSync(
      file,
      ompEntry({
        type: 'message',
        id: 'a1',
        message: {
          role: 'assistant',
          model: 'pi-demo/m1',
          stopReason: 'stop',
          usage: { input: 50, output: 5 },
          content: []
        }
      })
    )
    svc.poll()
    expect(log.usage).toHaveLength(1)
    expect(log.statuses.at(-1)).toEqual(['t1', 'idle'])
    expect(log.turnEnds).toBe(1)
  })

  it('stopReason=aborted 回到 idle 但不触发 turnEnd', () => {
    const file = tmpFile()
    fs.writeFileSync(file, '')
    const { svc, log } = setup(task({ agent: 'pi', cliSessionId: 'sid-pi' }), file)
    fs.appendFileSync(
      file,
      ompEntry({
        type: 'message',
        id: 'a-abort',
        message: { role: 'assistant', model: 'm', stopReason: 'aborted', content: [] }
      })
    )
    svc.poll()
    expect(log.statuses.at(-1)).toEqual(['t1', 'idle'])
    expect(log.turnEnds).toBe(0)
  })

  it('stopReason=length 永不结束回合，只有 stop 才触发 turn_end', () => {
    const file = tmpFile()
    fs.writeFileSync(file, '')
    const { svc, log } = setup(task({ agent: 'pi', cliSessionId: 'sid-pi' }), file)
    fs.appendFileSync(
      file,
      ompEntry({
        type: 'message',
        id: 'a-len-tool',
        message: {
          role: 'assistant',
          model: 'm',
          stopReason: 'length',
          content: [{ type: 'toolCall', name: 'bash', arguments: { command: 'ls' } }]
        }
      }) +
        ompEntry({
          type: 'message',
          id: 'a-len-text',
          message: { role: 'assistant', model: 'm', stopReason: 'length', content: [{ type: 'text', text: 'x' }] }
        })
    )
    svc.poll()
    expect(log.statuses).toEqual([])
    expect(log.turnEnds).toBe(0)
    expect(log.tools).toEqual(['运行 ls'])

    fs.appendFileSync(
      file,
      ompEntry({
        type: 'message',
        id: 'a-stop',
        message: { role: 'assistant', model: 'm', stopReason: 'stop', content: [] }
      })
    )
    svc.poll()
    expect(log.statuses.at(-1)).toEqual(['t1', 'idle'])
    expect(log.turnEnds).toBe(1)
  })

  it('stopReason=error 60 秒无后续活动静默转 idle；重试活动清 pending', () => {
    const errorLine = ompEntry({
      type: 'message',
      id: 'a-error',
      message: { role: 'assistant', model: 'm', stopReason: 'error', content: [] }
    })

    // Case A：error 后无任何续接，60s 后静默 idle（不触发 onTurnEnd/完成告警）
    let now = 1_000_000
    const fileA = tmpFile()
    fs.writeFileSync(fileA, '')
    const a = setup(task({ agent: 'pi', cliSessionId: 'sid-pi' }), fileA, { now: () => now })
    fs.appendFileSync(fileA, errorLine)
    a.svc.poll()
    expect(a.log.statuses).toEqual([])
    now += 59_999
    a.svc.poll()
    expect(a.log.statuses).toEqual([])
    now += 1
    a.svc.poll()
    expect(a.log.statuses).toEqual([['t1', 'idle']])
    expect(a.log.turnEnds).toBe(0)
    // pending 已清，继续推进时间不会重复触发状态变化
    now += 60_000
    a.svc.poll()
    expect(a.log.statuses).toHaveLength(1)

    // Case B：60s 内收到重试 tool_use + usage，pending 清除，61s 后仍 running
    now = 2_000_000
    const fileB = tmpFile()
    fs.writeFileSync(fileB, '')
    const b = setup(task({ agent: 'pi', cliSessionId: 'sid-pi' }), fileB, { now: () => now })
    fs.appendFileSync(fileB, errorLine)
    b.svc.poll()
    now += 10_000
    fs.appendFileSync(
      fileB,
      ompEntry({
        type: 'message',
        id: 'a-retry',
        message: {
          role: 'assistant',
          stopReason: 'toolUse',
          usage: { input: 5, output: 1 },
          content: [{ type: 'toolCall', name: 'bash', arguments: { command: 'ls' } }]
        }
      })
    )
    b.svc.poll()
    expect(b.log.tools).toEqual(['运行 ls'])
    expect(b.log.usage).toHaveLength(1)
    now += 51_000 // 距 error 已 61s，但 pending 已清除
    b.svc.poll()
    expect(b.log.statuses).toEqual([])
    expect(b.log.turnEnds).toBe(0)

    // Case C：aux usage 不算真实续接活动，不能清除 pending
    now = 3_000_000
    const fileC = tmpFile()
    fs.writeFileSync(fileC, '')
    const c = setup(task({ agent: 'pi', cliSessionId: 'sid-pi' }), fileC, { now: () => now })
    fs.appendFileSync(fileC, errorLine)
    c.svc.poll()
    now += 10_000
    fs.appendFileSync(
      fileC,
      ompEntry({
        type: 'model_usage',
        id: 'mu-aux',
        model: 'pi-demo/judge',
        usage: { input: 3, output: 1 }
      })
    )
    c.svc.poll()
    expect(c.log.usage).toHaveLength(1)
    now += 50_000 // 距 error 60s
    c.svc.poll()
    expect(c.log.statuses.at(-1)).toEqual(['t1', 'idle'])
    expect(c.log.turnEnds).toBe(0)
  })

  it('error 静默收敛 idle 后，迟到的重试活动静默恢复 running 并正常完成一次', () => {
    let now = 4_000_000
    const file = tmpFile()
    fs.writeFileSync(file, '')
    const { svc, log } = setup(task({ agent: 'pi', cliSessionId: 'sid-pi' }), file, { now: () => now })

    fs.appendFileSync(
      file,
      ompEntry({
        type: 'message',
        id: 'a-err',
        message: { role: 'assistant', model: 'm', stopReason: 'error', content: [] }
      })
    )
    svc.poll()
    now += 60_000
    svc.poll()
    expect(log.statuses).toEqual([['t1', 'idle']])
    expect(log.turnEnds).toBe(0)

    // aux usage 不算真实活动，不能把 idle 恢复为 running
    now += 100_000
    fs.appendFileSync(
      file,
      ompEntry({ type: 'model_usage', id: 'mu-1', model: 'judge', usage: { input: 1, output: 1 } })
    )
    svc.poll()
    expect(log.statuses).toEqual([['t1', 'idle']])

    // 很久之后（489s）迟到的重试 tool_use：静默恢复 running
    now += 489_000
    fs.appendFileSync(
      file,
      ompEntry({
        type: 'message',
        id: 'a-retry',
        message: {
          role: 'assistant',
          stopReason: 'toolUse',
          content: [{ type: 'toolCall', name: 'bash', arguments: { command: 'npm test' } }]
        }
      })
    )
    svc.poll()
    expect(log.statuses).toEqual([
      ['t1', 'idle'],
      ['t1', 'running']
    ])
    expect(log.turnEnds).toBe(0)
    expect(log.tools).toEqual(['运行 npm test'])

    // 随后 assistant_final：running → idle 并恰好触发一次 onTurnEnd
    now += 1_000
    fs.appendFileSync(
      file,
      ompEntry({
        type: 'message',
        id: 'a-final',
        message: { role: 'assistant', stopReason: 'stop', content: [] }
      })
    )
    svc.poll()
    expect(log.statuses).toEqual([
      ['t1', 'idle'],
      ['t1', 'running'],
      ['t1', 'idle']
    ])
    expect(log.turnEnds).toBe(1)
  })

  it('error 收敛 idle 后迟到 turn_start 也会恢复 running', () => {
    let now = 5_000_000
    const file = tmpFile()
    fs.writeFileSync(file, '')
    const { svc, log } = setup(task({ agent: 'pi', cliSessionId: 'sid-pi' }), file, { now: () => now })
    fs.appendFileSync(
      file,
      ompEntry({
        type: 'message',
        id: 'u-err',
        message: { role: 'assistant', stopReason: 'error', content: [] }
      })
    )
    svc.poll()
    now += 60_000
    svc.poll()
    expect(log.statuses).toEqual([['t1', 'idle']])

    now += 200_000
    fs.appendFileSync(
      file,
      ompEntry({ type: 'message', id: 'u-retry', message: { role: 'user', content: 'continue' } })
    )
    svc.poll()
    expect(log.statuses).toEqual([
      ['t1', 'idle'],
      ['t1', 'running']
    ])
    expect(log.turnEnds).toBe(0)
  })

  it('pi 的 todo 由 toolResult phases 更新进度，忽略错误结果并支持清空', () => {
    const file = tmpFile()
    fs.writeFileSync(file, '')
    const { svc, log } = setup(task({ agent: 'pi', cliSessionId: 'sid-pi' }), file)
    const toolResult = (id: string, extra: Record<string, unknown>) =>
      ompEntry({
        type: 'message',
        id,
        message: { role: 'toolResult', toolName: 'todo', ...extra }
      })

    fs.appendFileSync(
      file,
      ompEntry({
        type: 'message',
        id: 'a-todo-call',
        message: {
          role: 'assistant',
          model: 'm',
          stopReason: 'toolUse',
          content: [
            { type: 'toolCall', name: 'todo', arguments: { op: 'init', items: ['read code', 'write test'] } }
          ]
        }
      })
    )
    svc.poll()
    expect(log.tools).toEqual(['更新任务清单'])
    expect(svc.getProgress('t1')!.todos).toEqual([])

    fs.appendFileSync(
      file,
      toolResult('r-todo-1', {
        isError: false,
        details: {
          phases: [
            {
              name: 'phase1',
              tasks: [
                { content: 'read code', status: 'completed' },
                { content: 'write test', status: 'in_progress' }
              ]
            }
          ]
        }
      })
    )
    svc.poll()
    expect(svc.getProgress('t1')!.todos).toEqual([
      { content: 'read code', status: 'completed' },
      { content: 'write test', status: 'in_progress' }
    ])

    // 失败结果不得改动状态
    fs.appendFileSync(
      file,
      toolResult('r-todo-err', {
        isError: true,
        details: { phases: [{ name: 'p', tasks: [{ content: 'x', status: 'completed' }] }] }
      })
    )
    svc.poll()
    expect(svc.getProgress('t1')!.todos).toEqual([
      { content: 'read code', status: 'completed' },
      { content: 'write test', status: 'in_progress' }
    ])

    // 空 phases 清空清单
    fs.appendFileSync(file, toolResult('r-todo-clear', { isError: false, details: { phases: [] } }))
    svc.poll()
    expect(svc.getProgress('t1')!.todos).toEqual([])
  })

  it('辅助 model_usage 计入用量但不覆盖主模型', () => {
    const file = tmpFile()
    fs.writeFileSync(file, '')
    const { svc, log } = setup(task({ agent: 'pi', cliSessionId: 'sid-pi', model: null }), file)
    const mainLine = (id: string, model: string | undefined, input: number) =>
      ompEntry({
        type: 'message',
        id,
        message: {
          role: 'assistant',
          ...(model ? { model } : {}),
          stopReason: 'toolUse',
          usage: { input, output: 1 },
          content: []
        }
      })
    const auxLine = (id: string, model: string, input: number) =>
      ompEntry({
        type: 'model_usage',
        id,
        model,
        usage: { input, output: 1, cacheRead: 0, cacheWrite: 0 }
      })

    fs.appendFileSync(file, mainLine('m1', 'model-A', 10))
    svc.poll()
    expect(log.usage).toEqual([{ input: 10, output: 1, cacheRead: 0, cacheWrite: 0, model: 'model-A' }])

    fs.appendFileSync(file, auxLine('mu1', 'model-B', 5))
    svc.poll()
    expect(log.usage).toHaveLength(2)
    expect(log.usage[1].model).toBeNull()

    // 后续主用量（未声明 model）仍沿用 model-A
    fs.appendFileSync(file, mainLine('m2', undefined, 2))
    svc.poll()
    expect(log.usage[2]).toMatchObject({ input: 2, model: 'model-A' })

    // aux 先到再主用量：主用量后续照常写入自身模型
    const file2 = tmpFile()
    fs.writeFileSync(file2, '')
    const s2 = setup(task({ agent: 'pi', cliSessionId: 'sid-pi', model: null }), file2)
    fs.appendFileSync(file2, auxLine('mu0', 'model-B', 3))
    s2.svc.poll()
    expect(s2.log.usage[0]).toMatchObject({ input: 3, model: null })
    fs.appendFileSync(file2, mainLine('m3', 'model-A', 7))
    s2.svc.poll()
    expect(s2.log.usage[1]).toMatchObject({ input: 7, model: 'model-A' })
  })

  it('pi resume 任务跳过历史日志并从基线后追加内容继续解析', () => {
    const file = tmpFile()
    fs.writeFileSync(
      file,
      ompEntry({
        type: 'message',
        id: 'old',
        message: { role: 'assistant', stopReason: 'stop', usage: { input: 999, output: 999 }, content: [] }
      })
    )
    const { svc, log } = setup(task({ agent: 'pi', resumeOf: 't0', cliSessionId: 'sid-pi' }), file)
    svc.poll()
    expect(log.usage).toEqual([])
    fs.appendFileSync(
      file,
      ompEntry({
        type: 'message',
        id: 'new',
        message: { role: 'assistant', stopReason: 'stop', usage: { input: 12, output: 3 }, content: [] }
      })
    )
    svc.poll()
    expect(log.usage).toHaveLength(1)
    expect(log.usage[0]).toMatchObject({ input: 12, output: 3 })
    expect(log.turnEnds).toBe(1)
  })

  it('pi 使用旧 stop 字段的日志仍可回退识别回合结束', () => {
    const file = tmpFile()
    fs.writeFileSync(file, '')
    const { svc, log } = setup(task({ agent: 'pi', cliSessionId: 'sid-pi' }), file)
    fs.appendFileSync(
      file,
      ompEntry({
        type: 'message',
        id: 'legacy',
        message: { role: 'assistant', model: 'm', stop: 'stop', content: [] }
      })
    )
    svc.poll()
    expect(log.statuses.at(-1)).toEqual(['t1', 'idle'])
    expect(log.turnEnds).toBe(1)
  })
})
