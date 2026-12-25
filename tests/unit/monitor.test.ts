import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { MonitorService } from '../../src/main/monitor/monitorService'
import type { Task, TaskStatus, UsageDelta } from '../../src/shared/types'

const dirs: string[] = []
const tmpFile = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'mon-'))
  dirs.push(d)
  return path.join(d, 'session.jsonl')
}
afterEach(() => {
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

function setup(t: Task, file: string) {
  const log = { statuses: [] as [string, TaskStatus][], usage: [] as UsageDelta[], sessionIds: [] as string[], turnEnds: 0, tools: [] as string[], progresses: [] as any[], activities: 0 }
  const svc = new MonitorService(
    {
      onStatus: (id, s) => log.statuses.push([id, s]),
      onProgress: (p) => log.progresses.push(p),
      onUsageDelta: (id, d) => log.usage.push(d),
      onSessionId: (id, sid) => log.sessionIds.push(sid),
      onTurnEnd: () => log.turnEnds++,
      onToolEvent: (id, ts, summary) => log.tools.push(summary),
      onTodoEvent: () => {},
      onActivity: () => log.activities++
    },
    { now: () => 10_000 }
  )
  svc.registerTask(t, () => file)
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
})
