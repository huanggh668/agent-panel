import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parseClaudeLine, summarizeToolUse } from '../../src/main/monitor/claudeParser'
import { parseCodexLine } from '../../src/main/monitor/codexParser'
import { parseOmpLine, type OmpTodoState } from '../../src/main/monitor/ompParser'
import { LogTailer } from '../../src/main/monitor/logTailer'
import {
  claudeTranscriptPath,
  encodeClaudeProjectDir,
  findNewestJsonl,
  locateClaudeTranscript,
  locateCodexTranscript,
  locateOmpTranscript
} from '../../src/main/monitor/transcriptLocator'

const tmpDirs: string[] = []

function makeTmpDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tmpDirs.push(dir)
  return dir
}

function setMtime(file: string, ms: number): void {
  const t = new Date(ms)
  fs.utimesSync(file, t, t)
}

function writeFile(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content, 'utf8')
}

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('claudeParser', () => {
  const ts = '2026-12-25T10:00:00.000Z'
  const tsMs = Date.parse(ts)

  it('提取 usage、model 与 tool_use，并生成 Edit 摘要', () => {
    const line = JSON.stringify({
      type: 'assistant',
      timestamp: ts,
      message: {
        id: 'msg_1',
        model: 'claude-opus-4-5',
        stop_reason: null,
        usage: {
          input_tokens: 120,
          output_tokens: 30,
          cache_read_input_tokens: 10,
          cache_creation_input_tokens: 5
        },
        content: [
          { type: 'text', text: 'Let me edit the file.' },
          {
            type: 'tool_use',
            id: 'tu_1',
            name: 'Edit',
            input: { file_path: 'C:\\demo\\src\\auth.ts' }
          }
        ]
      }
    })
    const events = parseClaudeLine(line)
    expect(events).toContainEqual({
      kind: 'usage',
      messageId: 'msg_1',
      model: 'claude-opus-4-5',
      input: 120,
      output: 30,
      cacheRead: 10,
      cacheWrite: 5,
      ts: tsMs
    })
    expect(events).toContainEqual({ kind: 'model', model: 'claude-opus-4-5', ts: tsMs })
    expect(events).toContainEqual({
      kind: 'tool_use',
      tool: 'Edit',
      summary: '正在编辑 C:\\demo\\src\\auth.ts',
      ts: tsMs
    })
  })

  it('解析 TodoWrite 进度，并在 end_turn 且有文本时发出 assistant_final', () => {
    const line = JSON.stringify({
      type: 'assistant',
      timestamp: ts,
      message: {
        id: 'msg_2',
        model: 'claude-sonnet-4-5',
        stop_reason: 'end_turn',
        usage: { input_tokens: 1, output_tokens: 2 },
        content: [
          { type: 'tool_use', name: 'TodoWrite', input: { todos: [
            { content: '读代码', status: 'completed' },
            { content: '改代码', status: 'in_progress' },
            { content: '跑测试', status: 'pending' },
            { content: '脏数据', status: 'weird' },
            { noContent: true }
          ] } },
          { type: 'text', text: '已完成一阶段。' }
        ]
      }
    })
    const events = parseClaudeLine(line)
    expect(events).toContainEqual({ kind: 'tool_use', tool: 'TodoWrite', summary: '更新任务清单', ts: tsMs })
    expect(events).toContainEqual({
      kind: 'todo_update',
      todos: [
        { content: '读代码', status: 'completed' },
        { content: '改代码', status: 'in_progress' },
        { content: '跑测试', status: 'pending' },
        { content: '脏数据', status: 'pending' }
      ],
      ts: tsMs
    })
    expect(events).toContainEqual({ kind: 'assistant_final', ts: tsMs })
  })

  it('stop_reason=stop_sequence 且含文本时也发出 assistant_final', () => {
    const line = JSON.stringify({
      type: 'assistant',
      timestamp: ts,
      message: {
        id: 'msg_3',
        model: 'claude-sonnet-4-5',
        stop_reason: 'stop_sequence',
        usage: { input_tokens: 1, output_tokens: 2 },
        content: [{ type: 'text', text: 'done' }]
      }
    })
    expect(parseClaudeLine(line)).toContainEqual({ kind: 'assistant_final', ts: tsMs })
  })

  it('text-only 且 stop_reason=tool_use 时不发出 assistant_final', () => {
    const line = JSON.stringify({
      type: 'assistant',
      timestamp: ts,
      message: {
        id: 'msg_4',
        model: 'claude-sonnet-4-5',
        stop_reason: 'tool_use',
        usage: { input_tokens: 1, output_tokens: 2 },
        content: [{ type: 'text', text: 'I will call a tool.' }]
      }
    })
    const events = parseClaudeLine(line)
    expect(events.some((e) => e.kind === 'assistant_final')).toBe(false)
  })

  it('end_turn 但没有 text（仅 tool_use）时不发出 assistant_final', () => {
    const line = JSON.stringify({
      type: 'assistant',
      timestamp: ts,
      message: {
        id: 'msg_5',
        model: 'claude-sonnet-4-5',
        stop_reason: 'end_turn',
        usage: { input_tokens: 1, output_tokens: 2 },
        content: [{ type: 'tool_use', name: 'Read', input: { file_path: 'a.ts' } }]
      }
    })
    expect(parseClaudeLine(line).some((e) => e.kind === 'assistant_final')).toBe(false)
  })

  it('容错：坏行、非 assistant 行、缺 usage 的行', () => {
    expect(parseClaudeLine('{not json')).toEqual([])
    expect(parseClaudeLine('null')).toEqual([])
    expect(parseClaudeLine(JSON.stringify({ type: 'user', message: { content: 'hi' } }))).toEqual([])
    const noUsage = JSON.stringify({
      type: 'assistant',
      timestamp: ts,
      message: {
        model: 'claude-sonnet-4-5',
        content: [{ type: 'tool_use', name: 'Read', input: { file_path: 'C:\\a.ts' } }]
      }
    })
    const events = parseClaudeLine(noUsage)
    expect(events.some((e) => e.kind === 'usage')).toBe(false)
    expect(events).toContainEqual({ kind: 'tool_use', tool: 'Read', summary: '读取 C:\\a.ts', ts: tsMs })
  })

  it('summarizeToolUse 覆盖各工具摘要', () => {
    expect(summarizeToolUse('Bash', { command: 'npm test' })).toBe('运行 npm test')
    expect(summarizeToolUse('PowerShell', { command: 'Get-ChildItem' })).toBe('运行 Get-ChildItem')
    expect(summarizeToolUse('Read', { file_path: 'C:\\a.ts' })).toBe('读取 C:\\a.ts')
    expect(summarizeToolUse('Write', { file_path: 'C:\\b.ts' })).toBe('写入 C:\\b.ts')
    expect(summarizeToolUse('MultiEdit', { file_path: 'C:\\c.ts' })).toBe('正在编辑 C:\\c.ts')
    expect(summarizeToolUse('Grep', { pattern: 'foo' })).toBe('搜索 foo')
    expect(summarizeToolUse('Glob', { pattern: '**/*.ts' })).toBe('查找 **/*.ts')
    expect(summarizeToolUse('WebSearch', { query: 'vitest' })).toBe('搜索 vitest')
    expect(summarizeToolUse('WebFetch', { url: 'https://example.com' })).toBe('访问 https://example.com')
    expect(summarizeToolUse('TodoWrite', {})).toBe('更新任务清单')
    expect(summarizeToolUse('UnknownTool', {})).toBe('调用 UnknownTool')
  })

  it('summarizeToolUse 压缩空白并截断过长命令', () => {
    const summary = summarizeToolUse('Bash', { command: `  echo\n\t${'a'.repeat(200)}  ` })
    expect(summary).toBe(`运行 echo ${'a'.repeat(71)}…`)
    expect(summary.length).toBe(80)
    expect(summary.endsWith('…')).toBe(true)
    expect(summarizeToolUse('Bash', { command: 'echo   a\n b' })).toBe('运行 echo a b')
  })

  it('summarizeToolUse 截断超长路径与未知工具名', () => {
    const readSummary = summarizeToolUse('Read', { file_path: `C:\\${'a'.repeat(200)}.ts` })
    expect(readSummary.startsWith('读取 ')).toBe(true)
    expect(readSummary.endsWith('…')).toBe(true)
    expect(readSummary.length).toBeLessThanOrEqual(80)

    const unknownSummary = summarizeToolUse('X'.repeat(200), {})
    expect(unknownSummary.startsWith('调用 ')).toBe(true)
    expect(unknownSummary.endsWith('…')).toBe(true)
    expect(unknownSummary.length).toBeLessThanOrEqual(80)

    expect(summarizeToolUse('Edit', { file_path: 'a\nb.ts' })).toBe('正在编辑 a b.ts')
  })

  it('空 model、空 messageId 或空 usage 不产出 usage/model 事件', () => {
    const mk = (message: Record<string, unknown>) =>
      JSON.stringify({ type: 'assistant', timestamp: ts, message })

    const noModel = parseClaudeLine(
      mk({ id: 'm1', model: '', usage: { input_tokens: 1, output_tokens: 2 }, content: [] })
    )
    expect(noModel.some((e) => e.kind === 'model')).toBe(false)
    expect(noModel).toContainEqual({
      kind: 'usage',
      messageId: 'm1',
      model: null,
      input: 1,
      output: 2,
      cacheRead: 0,
      cacheWrite: 0,
      ts: tsMs
    })

    const noId = parseClaudeLine(
      mk({ id: '', model: 'claude-opus-4-5', usage: { input_tokens: 1 }, content: [] })
    )
    expect(noId.some((e) => e.kind === 'usage')).toBe(false)
    expect(noId).toContainEqual({ kind: 'model', model: 'claude-opus-4-5', ts: tsMs })

    const emptyUsage = parseClaudeLine(
      mk({ id: 'm2', model: 'claude-opus-4-5', usage: {}, content: [] })
    )
    expect(emptyUsage.some((e) => e.kind === 'usage')).toBe(false)

    const nonNumericUsage = parseClaudeLine(
      mk({ id: 'm3', usage: { input_tokens: '10', output_tokens: null }, content: [] })
    )
    expect(nonNumericUsage.some((e) => e.kind === 'usage')).toBe(false)
  })
})

describe('codexParser', () => {
  const ts = '2026-12-25T11:00:00.000Z'
  const tsMs = Date.parse(ts)

  function line(type: string, payload: Record<string, unknown>): string {
    return JSON.stringify({ timestamp: ts, type, payload })
  }

  it('token_count 转成累计 usage_total', () => {
    const events = parseCodexLine(
      line('event_msg', {
        type: 'token_count',
        info: {
          total_token_usage: {
            input_tokens: 1000,
            output_tokens: 50,
            cached_input_tokens: 200,
            cache_write_input_tokens: null
          }
        }
      })
    )
    expect(events).toEqual([
      { kind: 'usage_total', input: 1000, output: 50, cacheRead: 200, cacheWrite: 0, ts: tsMs }
    ])
  })

  it('task_complete 与 turn_aborted 分别映射 turn_end / turn_aborted', () => {
    expect(parseCodexLine(line('event_msg', { type: 'task_complete' }))).toEqual([
      { kind: 'turn_end', ts: tsMs }
    ])
    expect(parseCodexLine(line('event_msg', { type: 'turn_aborted' }))).toEqual([
      { kind: 'turn_aborted', ts: tsMs }
    ])
  })

  it('turn_context 与 thread_settings_applied 提取 model', () => {
    expect(parseCodexLine(line('turn_context', { model: 'gpt-5-codex' }))).toEqual([
      { kind: 'model', model: 'gpt-5-codex', ts: tsMs }
    ])
    expect(
      parseCodexLine(line('event_msg', { type: 'thread_settings_applied', thread_settings: { model: 'gpt-5' } }))
    ).toEqual([{ kind: 'model', model: 'gpt-5', ts: tsMs }])
  })

  it('item_completed/CommandExecution 生成 shell tool_use', () => {
    const events = parseCodexLine(
      line('event_msg', {
        type: 'item_completed',
        item: { id: 'item_1', type: 'CommandExecution', command: ['bash', '-lc', 'npm test'], status: 'completed' }
      })
    )
    expect(events).toEqual([
      { kind: 'tool_use', tool: 'shell', summary: '运行 bash -lc npm test', ts: tsMs }
    ])
  })

  it('response_item/function_call(exec_command) 不产出事件（避免双计数）', () => {
    const events = parseCodexLine(
      line('response_item', {
        type: 'function_call',
        name: 'exec_command',
        arguments: JSON.stringify({ cmd: 'npm test' })
      })
    )
    expect(events).toEqual([])
  })

  it('AgentMessage 仅 final_answer 或缺失 phase 时发 assistant_final', () => {
    const mk = (phase?: string) =>
      line('event_msg', {
        type: 'item_completed',
        item: { type: 'AgentMessage', content: 'hi', ...(phase === undefined ? {} : { phase }) }
      })
    expect(parseCodexLine(mk('final_answer'))).toEqual([{ kind: 'assistant_final', ts: tsMs }])
    expect(parseCodexLine(mk('commentary'))).toEqual([])
    expect(parseCodexLine(mk())).toEqual([{ kind: 'assistant_final', ts: tsMs }])
    const nullPhase = JSON.stringify({
      timestamp: ts,
      type: 'event_msg',
      payload: { type: 'item_completed', item: { type: 'AgentMessage', content: 'hi', phase: null } }
    })
    expect(parseCodexLine(nullPhase)).toEqual([{ kind: 'assistant_final', ts: tsMs }])
  })

  it('McpToolCall 与 FileChange 生成摘要', () => {
    expect(
      parseCodexLine(
        line('event_msg', {
          type: 'item_completed',
          item: { type: 'McpToolCall', tool: 'web_search', name: 'ignored' }
        })
      )
    ).toEqual([{ kind: 'tool_use', tool: 'mcp', summary: '调用 MCP web_search', ts: tsMs }])
    expect(
      parseCodexLine(
        line('event_msg', {
          type: 'item_completed',
          item: { type: 'McpToolCall', name: 'fetch_docs' }
        })
      )
    ).toEqual([{ kind: 'tool_use', tool: 'mcp', summary: '调用 MCP fetch_docs', ts: tsMs }])
    expect(
      parseCodexLine(line('event_msg', { type: 'item_completed', item: { type: 'FileChange' } }))
    ).toEqual([{ kind: 'tool_use', tool: 'file_change', summary: '修改文件', ts: tsMs }])
  })

  it('空模型不产出 model 事件，McpToolCall 名称缺失/为空时回退 mcp', () => {
    expect(parseCodexLine(line('turn_context', { model: '' }))).toEqual([])
    expect(
      parseCodexLine(line('event_msg', { type: 'thread_settings_applied', thread_settings: { model: '' } }))
    ).toEqual([])
    expect(
      parseCodexLine(
        line('event_msg', {
          type: 'item_completed',
          item: { type: 'McpToolCall', tool: '', name: '' }
        })
      )
    ).toEqual([{ kind: 'tool_use', tool: 'mcp', summary: '调用 MCP mcp', ts: tsMs }])
  })

  it('task_started 映射为 turn_start，未知 event_msg 忽略', () => {
    expect(parseCodexLine(line('event_msg', { type: 'task_started' }))).toEqual([
      { kind: 'turn_start', ts: tsMs }
    ])
    expect(parseCodexLine(line('event_msg', { type: 'turn_started' }))).toEqual([])
  })

  it('token_count 非有限值、非数字字符串、负数与空值统一归零', () => {
    const raw = `{"timestamp":"${ts}","type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":1e999,"output_tokens":"abc","cached_input_tokens":null,"cache_write_input_tokens":-5}}}}`
    expect(parseCodexLine(raw)).toEqual([
      { kind: 'usage_total', input: 0, output: 0, cacheRead: 0, cacheWrite: 0, ts: tsMs }
    ])
  })

  it('容错：坏行、缺 payload、未知类型', () => {
    expect(parseCodexLine('not json')).toEqual([])
    expect(parseCodexLine(JSON.stringify({ timestamp: ts, type: 'event_msg' }))).toEqual([])
    expect(parseCodexLine(line('event_msg', { type: 'unknown_event' }))).toEqual([])
    expect(parseCodexLine(line('response_item', { type: 'reasoning' }))).toEqual([])
  })
})

describe('ompParser', () => {
  const ts = '2026-12-25T12:00:00.000Z'
  const tsMs = Date.parse(ts)

  function messageEntry(role: string, message: Record<string, unknown>, extra: Record<string, unknown> = {}) {
    return JSON.stringify({ type: 'message', id: 'entry-1', timestamp: ts, message: { role, ...message }, ...extra })
  }

  it('maps user messages to turn_start and skips synthetic user messages', () => {
    expect(parseOmpLine(messageEntry('user', { content: 'hi' }))).toEqual([
      { kind: 'turn_start', ts: tsMs }
    ])
    expect(parseOmpLine(messageEntry('user', { content: 'auto', synthetic: true }))).toEqual([])
  })

  it('extracts model, usage, toolCall summary and skips terminal event on toolUse', () => {
    const line = messageEntry('assistant', {
      model: 'pi-demo/m1',
      stopReason: 'toolUse',
      usage: { input: 120, output: 30, cacheRead: 10, cacheWrite: 5, totalTokens: 165, cost: 0.01 },
      content: [
        { type: 'text', text: 'Let me run tests.' },
        { type: 'toolCall', id: 'tc1', name: 'bash', arguments: { command: 'npm test' } }
      ]
    })
    const events = parseOmpLine(line)
    expect(events).toEqual([
      { kind: 'model', model: 'pi-demo/m1', ts: tsMs },
      {
        kind: 'usage', messageId: 'entry-1', model: 'pi-demo/m1',
        input: 120, output: 30, cacheRead: 10, cacheWrite: 5, ts: tsMs
      },
      { kind: 'tool_use', tool: 'bash', summary: '运行 npm test', ts: tsMs }
    ])
  })

  it('uses entry id (not message.id) as usage dedupe key', () => {
    const line = messageEntry('assistant', {
      id: 'inner-id',
      usage: { input: 1, output: 2 },
      content: []
    })
    const usage = parseOmpLine(line).find((e) => e.kind === 'usage')
    expect(usage).toMatchObject({ messageId: 'entry-1', model: null, input: 1, output: 2, cacheRead: 0, cacheWrite: 0 })
  })

  it('supports snake_case usage fields and clamps invalid numbers', () => {
    const snake = messageEntry('assistant', {
      usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 3, cache_creation_input_tokens: 2 },
      content: []
    })
    expect(parseOmpLine(snake)).toContainEqual({
      kind: 'usage', messageId: 'entry-1', model: null,
      input: 10, output: 5, cacheRead: 3, cacheWrite: 2, ts: tsMs
    })
    const clamped = messageEntry('assistant', {
      usage: { input: -5, output: 1e999, cacheRead: 'abc', cacheWrite: 2 },
      content: []
    })
    expect(parseOmpLine(clamped)).toContainEqual({
      kind: 'usage', messageId: 'entry-1', model: null,
      input: 0, output: 0, cacheRead: 0, cacheWrite: 2, ts: tsMs
    })
    const nonNumeric = messageEntry('assistant', { usage: { input: '10', output: null }, content: [] })
    expect(parseOmpLine(nonNumeric).some((e) => e.kind === 'usage')).toBe(false)
  })

  it('omits usage when entry id is missing or empty', () => {
    const raw = JSON.stringify({
      type: 'message', timestamp: ts,
      message: { role: 'assistant', model: 'm', usage: { input: 1, output: 2 }, content: [] }
    })
    const events = parseOmpLine(raw)
    expect(events.some((e) => e.kind === 'usage')).toBe(false)
    expect(events).toContainEqual({ kind: 'model', model: 'm', ts: tsMs })
    const emptyId = JSON.stringify({
      type: 'message', id: '', timestamp: ts,
      message: { role: 'assistant', usage: { input: 1 }, content: [] }
    })
    expect(parseOmpLine(emptyId).some((e) => e.kind === 'usage')).toBe(false)
  })

  it('maps stopReason values to terminal events', () => {
    const final = messageEntry('assistant', { stopReason: 'stop', content: [] })
    expect(parseOmpLine(final)).toEqual([{ kind: 'assistant_final', ts: tsMs }])
    const aborted = messageEntry('assistant', { stopReason: 'aborted', content: [] })
    expect(parseOmpLine(aborted)).toEqual([{ kind: 'turn_aborted', ts: tsMs }])
    const error = messageEntry('assistant', { stopReason: 'error', content: [] })
    expect(parseOmpLine(error)).toEqual([])
    const toolUse = messageEntry('assistant', { stopReason: 'toolUse', content: [] })
    expect(parseOmpLine(toolUse)).toEqual([])
    const noStop = messageEntry('assistant', { content: [] })
    expect(parseOmpLine(noStop)).toEqual([])
    const emptyStop = messageEntry('assistant', { stopReason: '', content: [] })
    expect(parseOmpLine(emptyStop)).toEqual([])
  })

  it('length stopReason depends on whether content has a toolCall', () => {
    const withTools = messageEntry('assistant', {
      stopReason: 'length',
      content: [{ type: 'toolCall', name: 'read', arguments: { path: 'a.ts' } }]
    })
    const events = parseOmpLine(withTools)
    expect(events.some((e) => e.kind === 'assistant_final')).toBe(false)
    expect(events).toContainEqual({ kind: 'tool_use', tool: 'read', summary: '读取 a.ts', ts: tsMs })

    const noTools = messageEntry('assistant', { stopReason: 'length', content: [{ type: 'text', text: 'x' }] })
    expect(parseOmpLine(noTools)).toEqual([{ kind: 'assistant_final', ts: tsMs }])
  })

  it('falls back to legacy message.stop when stopReason is absent', () => {
    expect(parseOmpLine(messageEntry('assistant', { stop: 'stop', content: [] }))).toEqual([
      { kind: 'assistant_final', ts: tsMs }
    ])
    expect(parseOmpLine(messageEntry('assistant', { stop: 'aborted', content: [] }))).toEqual([
      { kind: 'turn_aborted', ts: tsMs }
    ])
    // stopReason 优先于旧 stop 字段
    expect(parseOmpLine(messageEntry('assistant', { stopReason: 'error', stop: 'stop', content: [] }))).toEqual([])
  })

  it('summarizes omp tool calls and truncates long values', () => {
    const summaries = [
      ['read', { path: 'src/a.ts' }, '读取 src/a.ts'],
      ['read', { file_path: 'src/b.ts' }, '读取 src/b.ts'],
      ['read', { file: 'src/c.ts' }, '读取 src/c.ts'],
      ['write', { path: 'src/d.ts' }, '写入 src/d.ts'],
      ['edit', { path: 'src/e.ts' }, '正在编辑 src/e.ts'],
      ['edit', { i: 'a', input: '[C:/Projects/demo/src/f.ts#AB12]\n-old\n+new' }, '正在编辑 C:/Projects/demo/src/f.ts'],
      ['edit', { path: 'src/g.ts', input: '[C:/other/h.ts#FF]\n-x' }, '正在编辑 src/g.ts'],
      ['edit', { input: 'no header' }, '正在编辑'],
      ['grep', { pattern: 'TODO' }, '搜索 TODO'],
      ['grep', { path: 'src' }, '搜索 src'],
      ['glob', { pattern: '**/*.ts' }, '查找 **/*.ts'],
      ['glob', { path: '**/*.md' }, '查找 **/*.md'],
      ['glob', { path: 'src', pattern: '*.ts' }, '查找 *.ts'],
      ['bash', { command: 'npm test' }, '运行 npm test'],
      ['custom_tool', {}, '调用 custom_tool']
    ] as const
    for (const [name, args, expected] of summaries) {
      const events = parseOmpLine(
        messageEntry('assistant', { content: [{ type: 'toolCall', name, arguments: args }] })
      )
      expect(events, `${name} ${JSON.stringify(args)}`).toEqual([
        { kind: 'tool_use', tool: name, summary: expected, ts: tsMs }
      ])
    }
    const longPath = 'a'.repeat(200)
    const truncated = parseOmpLine(
      messageEntry('assistant', { content: [{ type: 'toolCall', name: 'READ', arguments: { path: longPath } }] })
    )
    expect(truncated).toHaveLength(1)
    const tool = truncated[0]
    expect(tool.kind).toBe('tool_use')
    if (tool.kind === 'tool_use') {
      expect(tool.tool).toBe('READ')
      expect(tool.summary.length).toBe(80)
      expect(tool.summary.endsWith('…')).toBe(true)
    }
    const missingName = parseOmpLine(
      messageEntry('assistant', { content: [{ type: 'toolCall', arguments: {} }] })
    )
    expect(missingName).toEqual([{ kind: 'tool_use', tool: 'tool', summary: '调用 tool', ts: tsMs }])
  })

  it('handles todo init with string items, wrappers and objects and emits todo_update', () => {
    const state: OmpTodoState = { todos: [] }
    const events = parseOmpLine(
      messageEntry('assistant', {
        stopReason: 'toolUse',
        content: [
          {
            type: 'toolCall',
            name: 'todo',
            arguments: {
              op: 'init',
              items: [
                'read code',
                { items: ['write test', 'run test'], phase: 'phase-1' },
                { content: 'done thing', status: 'completed' },
                { content: 'doing thing', status: 'in_progress' },
                { content: 'weird thing', status: 'weird' }
              ]
            }
          }
        ]
      }),
      state
    )
    expect(events).toEqual([
      { kind: 'tool_use', tool: 'todo', summary: '更新任务清单', ts: tsMs },
      {
        kind: 'todo_update',
        todos: [
          { content: 'read code', status: 'pending' },
          { content: 'write test', status: 'pending' },
          { content: 'run test', status: 'pending' },
          { content: 'done thing', status: 'completed' },
          { content: 'doing thing', status: 'in_progress' },
          { content: 'weird thing', status: 'pending' }
        ],
        ts: tsMs
      }
    ])
    expect(state.todos).toHaveLength(6)
    // 输出为拷贝：外部修改不得污染内部状态
    const update = events[1]
    if (update.kind === 'todo_update') update.todos[0].content = 'tampered'
    expect(state.todos[0].content).toBe('read code')
  })

  it('todo init supports list and op-less items and empty init emits only tool_use', () => {
    const state: OmpTodoState = { todos: [{ content: 'old', status: 'pending' }] }
    const events = parseOmpLine(
      messageEntry('assistant', {
        content: [{ type: 'toolCall', name: 'todo', arguments: { list: ['a', { content: 'b', status: 'completed' }] } }]
      }),
      state
    )
    expect(events).toContainEqual({
      kind: 'todo_update',
      todos: [
        { content: 'a', status: 'pending' },
        { content: 'b', status: 'completed' }
      ],
      ts: tsMs
    })
    const emptyEvents = parseOmpLine(
      messageEntry('assistant', { content: [{ type: 'toolCall', name: 'todo', arguments: { op: 'init', items: [] } }] }),
      state
    )
    expect(emptyEvents).toEqual([{ kind: 'tool_use', tool: 'todo', summary: '更新任务清单', ts: tsMs }])
    expect(state.todos).toEqual([])
  })

  it('todo done matches exact/substring/first pending and view returns current state', () => {
    const state: OmpTodoState = {
      todos: [
        { content: 'read code', status: 'pending' },
        { content: 'write test', status: 'pending' },
        { content: 'run tests', status: 'pending' }
      ]
    }
    const done = (task: string) =>
      parseOmpLine(
        messageEntry('assistant', {
          content: [{ type: 'toolCall', name: 'todo', arguments: { op: 'done', task } }]
        }),
        state
      )
    // 精确匹配
    expect(done('read code')).toContainEqual({
      kind: 'todo_update',
      todos: [
        { content: 'read code', status: 'completed' },
        { content: 'write test', status: 'pending' },
        { content: 'run tests', status: 'pending' }
      ],
      ts: tsMs
    })
    // 子串匹配（content 包含 task）
    expect(done('write')).toContainEqual({
      kind: 'todo_update',
      todos: [
        { content: 'read code', status: 'completed' },
        { content: 'write test', status: 'completed' },
        { content: 'run tests', status: 'pending' }
      ],
      ts: tsMs
    })
    // 无法匹配任何 content 时落到第一个 pending
    expect(done('unknown task')).toContainEqual({
      kind: 'todo_update',
      todos: [
        { content: 'read code', status: 'completed' },
        { content: 'write test', status: 'completed' },
        { content: 'run tests', status: 'completed' }
      ],
      ts: tsMs
    })
    // 状态全完成且无法匹配：仅 tool_use
    expect(done('still unknown')).toEqual([
      { kind: 'tool_use', tool: 'todo', summary: '更新任务清单', ts: tsMs }
    ])
    // view 返回当前状态
    const view = parseOmpLine(
      messageEntry('assistant', { content: [{ type: 'toolCall', name: 'todo', arguments: { op: 'view' } }] }),
      state
    )
    expect(view).toContainEqual({ kind: 'todo_update', todos: state.todos.map((t) => ({ ...t })), ts: tsMs })

    const emptyState: OmpTodoState = { todos: [] }
    expect(
      parseOmpLine(
        messageEntry('assistant', { content: [{ type: 'toolCall', name: 'todo', arguments: { op: 'view' } }] }),
        emptyState
      )
    ).toEqual([{ kind: 'tool_use', tool: 'todo', summary: '更新任务清单', ts: tsMs }])
    expect(
      parseOmpLine(
        messageEntry('assistant', { content: [{ type: 'toolCall', name: 'todo', arguments: { op: 'done', task: 'x' } }] }),
        emptyState
      )
    ).toEqual([{ kind: 'tool_use', tool: 'todo', summary: '更新任务清单', ts: tsMs }])
  })

  it('extracts model from top-level model_change and ignores other entry types', () => {
    expect(
      parseOmpLine(JSON.stringify({ type: 'model_change', timestamp: ts, model: 'pi-demo/m2' }))
    ).toEqual([{ kind: 'model', model: 'pi-demo/m2', ts: tsMs }])
    expect(parseOmpLine(JSON.stringify({ type: 'model_change', timestamp: ts, model: '  ' }))).toEqual([])
    expect(parseOmpLine(JSON.stringify({ type: 'model_change', timestamp: ts, model: 5 }))).toEqual([])
    expect(parseOmpLine(JSON.stringify({ type: 'session', id: 's', timestamp: ts }))).toEqual([])
    expect(parseOmpLine(JSON.stringify({ type: 'title', title: 't', timestamp: ts }))).toEqual([])
    expect(parseOmpLine(JSON.stringify({ type: 'model_usage', usage: {}, timestamp: ts }))).toEqual([])
  })

  it('extracts usage from top-level model_usage entries', () => {
    const line = JSON.stringify({
      type: 'model_usage',
      id: 'mu-1',
      model: 'pi-demo/judge',
      role: 'judge',
      purpose: 'auto-thinking',
      stopReason: 'stop',
      usage: { input: 30, output: 10, cacheRead: 2, cacheWrite: 1, totalTokens: 43 },
      timestamp: ts
    })
    expect(parseOmpLine(line)).toEqual([
      {
        kind: 'usage',
        messageId: 'mu-1',
        model: 'pi-demo/judge',
        input: 30,
        output: 10,
        cacheRead: 2,
        cacheWrite: 1,
        ts: tsMs
      }
    ])
    const snake = JSON.stringify({
      type: 'model_usage',
      id: 'mu-2',
      usage: { input_tokens: 5, output_tokens: 6, cache_read_input_tokens: -1, inputTokens: 99 },
      timestamp: ts
    })
    expect(parseOmpLine(snake)).toEqual([
      {
        kind: 'usage',
        messageId: 'mu-2',
        model: null,
        input: 5,
        output: 6,
        cacheRead: 0,
        cacheWrite: 0,
        ts: tsMs
      }
    ])
    expect(
      parseOmpLine(JSON.stringify({ type: 'model_usage', id: '', usage: { input: 1 }, timestamp: ts }))
    ).toEqual([])
    expect(
      parseOmpLine(JSON.stringify({ type: 'model_usage', id: 'mu-3', usage: { input: 'x' }, timestamp: ts }))
    ).toEqual([])
    expect(
      parseOmpLine(JSON.stringify({ type: 'model_usage', id: 'mu-4', usage: null, timestamp: ts }))
    ).toEqual([])
  })

  it('ignores toolResult and unknown roles', () => {
    expect(parseOmpLine(messageEntry('toolResult', { content: 'ok' }))).toEqual([])
    expect(parseOmpLine(messageEntry('system', { content: 'x' }))).toEqual([])
  })

  it('tolerates malformed lines and non-object JSON', () => {
    expect(parseOmpLine('not json')).toEqual([])
    expect(parseOmpLine('null')).toEqual([])
    expect(parseOmpLine('[]')).toEqual([])
    expect(parseOmpLine('42')).toEqual([])
    expect(parseOmpLine(JSON.stringify({ type: 'message', timestamp: ts, message: 'nope' }))).toEqual([])
  })
})

describe('LogTailer', () => {
  it('增量读取追加的行且不重复', () => {
    const dir = makeTmpDir('tailer-')
    const file = path.join(dir, 'log.jsonl')
    fs.writeFileSync(file, 'line1\n', 'utf8')
    const lines: string[] = []
    const tailer = new LogTailer(file, (l) => lines.push(l))

    tailer.poll()
    expect(lines).toEqual(['line1'])
    tailer.poll()
    expect(lines).toEqual(['line1'])

    fs.appendFileSync(file, 'line2\nline3\n', 'utf8')
    tailer.poll()
    expect(lines).toEqual(['line1', 'line2', 'line3'])
    tailer.poll()
    expect(lines).toEqual(['line1', 'line2', 'line3'])
  })

  it('半行等待写完后作为完整一行输出', () => {
    const dir = makeTmpDir('tailer-')
    const file = path.join(dir, 'log.jsonl')
    fs.writeFileSync(file, '{"a":', 'utf8')
    const lines: string[] = []
    const tailer = new LogTailer(file, (l) => lines.push(l))

    tailer.poll()
    expect(lines).toEqual([])

    fs.appendFileSync(file, '1}\n', 'utf8')
    tailer.poll()
    expect(lines).toEqual(['{"a":1}'])
  })

  it('文件被截断（size < offset）时从头读取并重置 partial', () => {
    const dir = makeTmpDir('tailer-')
    const file = path.join(dir, 'log.jsonl')
    fs.writeFileSync(file, 'one\ntwo\n', 'utf8')
    const lines: string[] = []
    const tailer = new LogTailer(file, (l) => lines.push(l))

    tailer.poll()
    expect(lines).toEqual(['one', 'two'])

    fs.writeFileSync(file, 'three\n', 'utf8')
    tailer.poll()
    expect(lines).toEqual(['one', 'two', 'three'])

    fs.appendFileSync(file, 'four\n', 'utf8')
    tailer.poll()
    expect(lines).toEqual(['one', 'two', 'three', 'four'])
  })

  it('文件不存在时不抛错，创建后仍能读', () => {
    const dir = makeTmpDir('tailer-')
    const file = path.join(dir, 'missing.jsonl')
    const lines: string[] = []
    const tailer = new LogTailer(file, (l) => lines.push(l))

    expect(() => tailer.poll()).not.toThrow()
    expect(lines).toEqual([])

    fs.writeFileSync(file, 'later\n', 'utf8')
    tailer.poll()
    expect(lines).toEqual(['later'])
  })

  it('reset 后从文件头重新读取', () => {
    const dir = makeTmpDir('tailer-')
    const file = path.join(dir, 'log.jsonl')
    fs.writeFileSync(file, 'a\nb\n', 'utf8')
    const lines: string[] = []
    const tailer = new LogTailer(file, (l) => lines.push(l))

    tailer.poll()
    tailer.reset()
    tailer.poll()
    expect(lines).toEqual(['a', 'b', 'a', 'b'])
  })

  it('多字节 UTF-8 字符跨 poll 边界时不输出损坏文本', () => {
    const dir = makeTmpDir('tailer-')
    const file = path.join(dir, 'log.jsonl')
    const text = Buffer.from('中文', 'utf8')
    fs.writeFileSync(file, text.subarray(0, 2))
    const lines: string[] = []
    const tailer = new LogTailer(file, (l) => lines.push(l))

    tailer.poll()
    expect(lines).toEqual([])

    fs.appendFileSync(file, Buffer.concat([text.subarray(2), Buffer.from('\n', 'utf8')]))
    tailer.poll()
    expect(lines).toEqual(['中文'])
  })

  it('多字节 UTF-8 字符跨块边界时所有行完整无 U+FFFD', () => {
    const dir = makeTmpDir('tailer-')
    const file = path.join(dir, 'log.jsonl')
    const expected = ['第一行中文', '第二行测试', 'abc中文def', '末尾汉字']
    fs.writeFileSync(file, `${expected.join('\n')}\n`, 'utf8')
    const lines: string[] = []
    const tailer = new LogTailer(file, (l) => lines.push(l), { chunkSize: 4 })

    tailer.poll()
    expect(lines).toEqual(expected)
    expect(lines.some((l) => l.includes('\uFFFD'))).toBe(false)
  })

  it('大文件按小分块读取时所有行完整且不重复', () => {
    const dir = makeTmpDir('tailer-')
    const file = path.join(dir, 'log.jsonl')
    const expected: string[] = []
    for (let i = 0; i < 500; i++) {
      expected.push(i % 50 === 0 ? `long-${i}-${'x'.repeat(100)}` : `line-${i}-中文`)
    }
    fs.writeFileSync(file, `${expected.join('\n')}\n`, 'utf8')
    const lines: string[] = []
    const tailer = new LogTailer(file, (l) => lines.push(l), { chunkSize: 16 })

    tailer.poll()
    expect(lines).toEqual(expected)
    expect(lines.some((l) => l.includes('\uFFFD'))).toBe(false)

    tailer.poll()
    expect(lines).toEqual(expected)
  })

  it('startAtEnd 跳过已有内容，仅读之后追加的行', () => {
    const dir = makeTmpDir('tailer-')
    const file = path.join(dir, 'log.jsonl')
    fs.writeFileSync(file, 'old1\nold2\n', 'utf8')
    const lines: string[] = []
    const tailer = new LogTailer(file, (l) => lines.push(l), { startAtEnd: true })

    tailer.poll()
    expect(lines).toEqual([])

    fs.appendFileSync(file, 'new1\nnew2\n', 'utf8')
    tailer.poll()
    expect(lines).toEqual(['new1', 'new2'])
  })

  it('seek 定位到指定偏移并清理半行状态，非有限偏移按 0 处理', () => {
    const dir = makeTmpDir('tailer-')
    const file = path.join(dir, 'log.jsonl')
    fs.writeFileSync(file, 'old1\nold2\n', 'utf8')
    const lines: string[] = []
    const tailer = new LogTailer(file, (l) => lines.push(l))

    tailer.seek(Number.NaN)
    tailer.poll()
    expect(lines).toEqual(['old1', 'old2'])
    lines.length = 0

    tailer.seek(-10)
    tailer.poll()
    expect(lines).toEqual(['old1', 'old2'])
    lines.length = 0

    // 偏移 5 落在 old1\n 之后、old2 之前
    tailer.seek(5)
    tailer.poll()
    expect(lines).toEqual(['old2'])
  })

  it('seekToEnd 跳过已有内容，追加后可读且清理半行状态', () => {
    const dir = makeTmpDir('tailer-')
    const file = path.join(dir, 'log.jsonl')
    fs.writeFileSync(file, 'old1\nold2\nstale-partial', 'utf8')
    const lines: string[] = []
    const tailer = new LogTailer(file, (l) => lines.push(l))

    tailer.seekToEnd()
    tailer.poll()
    expect(lines).toEqual([])

    fs.appendFileSync(file, 'new\n', 'utf8')
    tailer.poll()
    expect(lines).toEqual(['new'])
  })

  it('maxBytesPerPoll 限制单次读取预算，循环 poll 后所有行按序完整不重复', () => {
    const dir = makeTmpDir('tailer-')
    const file = path.join(dir, 'log.jsonl')
    const expected = ['line-1', 'line-2-中文', 'line-3', 'line-4-测试', 'line-5', 'line-6-结束']
    fs.writeFileSync(file, `${expected.join('\n')}\n`, 'utf8')
    const lines: string[] = []
    const tailer = new LogTailer(file, (l) => lines.push(l), { chunkSize: 4, maxBytesPerPoll: 12 })

    tailer.poll()
    expect(lines).toEqual(['line-1'])
    expect(lines.length).toBeLessThan(expected.length)

    for (let i = 0; i < 200 && lines.length < expected.length; i++) tailer.poll()
    expect(lines).toEqual(expected)

    tailer.poll()
    expect(lines).toEqual(expected)
  })

  it('超过 maxLineChars 的行整行丢弃，跨 poll 丢弃且后续行正常输出', () => {
    const dir = makeTmpDir('tailer-')
    const file = path.join(dir, 'log.jsonl')
    fs.writeFileSync(file, `ok1\n${'x'.repeat(40)}\nok2\n${'y'.repeat(100)}`, 'utf8')
    const lines: string[] = []
    const tailer = new LogTailer(file, (l) => lines.push(l), { chunkSize: 4, maxLineChars: 16 })

    tailer.poll()
    expect(lines).toEqual(['ok1', 'ok2'])

    fs.appendFileSync(file, '\nok3\n', 'utf8')
    tailer.poll()
    expect(lines).toEqual(['ok1', 'ok2', 'ok3'])
  })

  it('onLine 抛错时同一块后续行仍输出，并通过 onError 通知', () => {
    const dir = makeTmpDir('tailer-')
    const file = path.join(dir, 'log.jsonl')
    fs.writeFileSync(file, 'a\nboom\nb\nc\n', 'utf8')
    const lines: string[] = []
    const errors: unknown[] = []
    const tailer = new LogTailer(
      file,
      (l) => {
        if (l === 'boom') throw new Error('boom')
        lines.push(l)
      },
      { onError: (e) => errors.push(e) }
    )

    tailer.poll()
    expect(lines).toEqual(['a', 'b', 'c'])
    expect(errors).toHaveLength(1)
    expect((errors[0] as Error).message).toBe('boom')

    fs.appendFileSync(file, 'later\n', 'utf8')
    tailer.poll()
    expect(lines).toEqual(['a', 'b', 'c', 'later'])
    expect(errors).toHaveLength(1)
  })
})

describe('transcriptLocator', () => {
  it('encodeClaudeProjectDir 将非字母数字替换为 -', () => {
    expect(encodeClaudeProjectDir('C:\\Projects\\demo')).toBe('C--Projects-demo')
    expect(encodeClaudeProjectDir('D:/a b/c_d')).toBe('D--a-b-c-d')
  })

  it('claudeTranscriptPath 拼接标准路径', () => {
    const home = 'C:\\Users\\me'
    const p = claudeTranscriptPath('C:\\Projects\\demo', 'sess-1', home)
    expect(p).toBe(path.join(home, '.claude', 'projects', 'C--Projects-demo', 'sess-1.jsonl'))
  })

  it('按 sessionId 精确命中 Claude 日志', () => {
    const home = makeTmpDir('home-')
    const encodedDir = path.join(home, '.claude', 'projects', 'C--Projects-demo')
    const exact = path.join(encodedDir, 'sess-1.jsonl')
    const other = path.join(encodedDir, 'sess-2.jsonl')
    writeFile(other, '{}\n')
    writeFile(exact, '{}\n')
    const now = Date.now()
    setMtime(other, now)
    setMtime(exact, now - 1000)

    expect(
      locateClaudeTranscript({ workdir: 'C:\\Projects\\demo', sessionId: 'sess-1', startedAt: now - 5000, home })
    ).toBe(exact)
  })

  it('无 sessionId 时回退扫描一级目录最新 jsonl，且忽略 subagents 子目录', () => {
    const home = makeTmpDir('home-')
    const encodedDir = path.join(home, '.claude', 'projects', 'C--Projects-demo')
    const topOld = path.join(encodedDir, 'old.jsonl')
    const topNew = path.join(encodedDir, 'new.jsonl')
    const subagent = path.join(encodedDir, 'sess-1', 'subagents', 'agent-x.jsonl')
    writeFile(topOld, '{}\n')
    writeFile(topNew, '{}\n')
    writeFile(subagent, '{}\n')

    const now = Date.now()
    setMtime(topOld, now - 2000)
    setMtime(topNew, now)
    setMtime(subagent, now + 60_000)

    const found = locateClaudeTranscript({
      workdir: 'C:\\Projects\\demo',
      sessionId: null,
      startedAt: now - 1000,
      home
    })
    expect(found).toBe(topNew)
    expect(found).not.toBe(subagent)
  })

  it('sessionId 路径不存在或日志过旧时返回 null', () => {
    const home = makeTmpDir('home-')
    const encodedDir = path.join(home, '.claude', 'projects', 'C--Projects-demo')
    const stale = path.join(encodedDir, 'stale.jsonl')
    writeFile(stale, '{}\n')
    const now = Date.now()
    setMtime(stale, now - 60_000)

    expect(
      locateClaudeTranscript({ workdir: 'C:\\Projects\\demo', sessionId: null, startedAt: now, home })
    ).toBeNull()
    expect(
      locateClaudeTranscript({ workdir: 'C:\\Projects\\demo', sessionId: 'missing', startedAt: now, home })
    ).toBeNull()
  })

  it('无 sessionId 时 mtime 早于 startedAt 的文件（即便在 5s 内）不再被选中', () => {
    const home = makeTmpDir('home-')
    const encodedDir = path.join(home, '.claude', 'projects', 'C--Projects-demo')
    const near = path.join(encodedDir, 'near.jsonl')
    writeFile(near, '{}\n')
    const now = Date.now()
    // 旧实现用 startedAt - 5000 作为窗口，会误选上一任务的日志
    setMtime(near, now - 2000)
    expect(
      locateClaudeTranscript({ workdir: 'C:\\Projects\\demo', sessionId: null, startedAt: now - 1, home })
    ).toBeNull()

    // 同目录存在 startedAt 之后更新的文件时才命中
    const fresh = path.join(encodedDir, 'fresh.jsonl')
    writeFile(fresh, '{}\n')
    setMtime(fresh, now)
    expect(
      locateClaudeTranscript({ workdir: 'C:\\Projects\\demo', sessionId: null, startedAt: now - 1, home })
    ).toBe(fresh)
  })

  it('excludePaths 排除被占用文件后返回次新合格文件，全部排除时返回 null', () => {
    const home = makeTmpDir('home-')
    const encodedDir = path.join(home, '.claude', 'projects', 'C--Projects-demo')
    const newest = path.join(encodedDir, 'newest.jsonl')
    const second = path.join(encodedDir, 'second.jsonl')
    const stale = path.join(encodedDir, 'stale.jsonl')
    writeFile(newest, '{}\n')
    writeFile(second, '{}\n')
    writeFile(stale, '{}\n')
    const now = Date.now()
    setMtime(newest, now)
    setMtime(second, now - 1000)
    setMtime(stale, now - 10_000)

    const base = { workdir: 'C:\\Projects\\demo', sessionId: null, startedAt: now - 5000, home }
    // 未规范化路径（含 ./）也应能匹配排除项
    const unnormalized = `${encodedDir}${path.sep}.${path.sep}newest.jsonl`
    expect(locateClaudeTranscript({ ...base, excludePaths: new Set([unnormalized]) })).toBe(second)
    expect(locateClaudeTranscript({ ...base, excludePaths: new Set([newest, second]) })).toBeNull()
    expect(locateClaudeTranscript({ ...base, excludePaths: new Set([stale]) })).toBe(newest)
    if (process.platform === 'win32') {
      expect(locateClaudeTranscript({ ...base, excludePaths: new Set([newest.toUpperCase()]) })).toBe(second)
    }
  })

  it('findNewestJsonl 按 sinceMs 过滤并跳过 excludePaths 中的文件', () => {
    const dir = makeTmpDir('newest-')
    const a = path.join(dir, 'a.jsonl')
    const b = path.join(dir, 'b.jsonl')
    writeFile(a, '{}\n')
    writeFile(b, '{}\n')
    const now = Date.now()
    setMtime(a, now)
    setMtime(b, now - 5000)

    expect(findNewestJsonl([a, b], now - 6000)).toBe(a)
    expect(findNewestJsonl([a, b], now - 6000, new Set([a]))).toBe(b)
    expect(findNewestJsonl([a, b], now - 1000)).toBe(a)
    expect(findNewestJsonl([a, b], now + 1)).toBeNull()
    expect(findNewestJsonl([a, b], now - 6000, new Set([a, b]))).toBeNull()
  })

  it('已知 sessionId 但精确文件不存在时返回 null，不回退扫描同目录其它会话', () => {
    const home = makeTmpDir('home-')
    const encodedDir = path.join(home, '.claude', 'projects', 'C--Projects-demo')
    const other = path.join(encodedDir, 'other-fresh.jsonl')
    writeFile(other, '{}\n')
    const now = Date.now()
    setMtime(other, now)

    expect(
      locateClaudeTranscript({
        workdir: 'C:\\Projects\\demo',
        sessionId: 'sess-missing',
        startedAt: now - 5000,
        home
      })
    ).toBeNull()
  })

  it('不安全的 sessionId 直接返回 null，防止路径穿越', () => {
    const home = makeTmpDir('home-')
    writeFile(path.join(home, '.claude', 'projects', 'evil.jsonl'), '{}\n')
    const now = Date.now()
    for (const bad of ['../evil', 'a/b', '..', '.', 'a\\b', 'a b']) {
      expect(
        locateClaudeTranscript({
          workdir: 'C:\\Projects\\demo',
          sessionId: bad,
          startedAt: now - 5000,
          home
        })
      ).toBeNull()
    }
  })

  it('sessionId 为空串时回退扫描最新 jsonl', () => {
    const home = makeTmpDir('home-')
    const encodedDir = path.join(home, '.claude', 'projects', 'C--Projects-demo')
    const fresh = path.join(encodedDir, 'fresh.jsonl')
    writeFile(fresh, '{}\n')
    const now = Date.now()
    setMtime(fresh, now)

    expect(
      locateClaudeTranscript({ workdir: 'C:\\Projects\\demo', sessionId: '', startedAt: now - 5000, home })
    ).toBe(fresh)
  })

  it('codex 日志递归 sessions 目录并筛选 sinceMs 内最新文件', () => {
    const codexHome = makeTmpDir('codex-')
    const newer = path.join(codexHome, 'sessions', '2026', '12', '25', 'rollout-new.jsonl')
    const older = path.join(codexHome, 'sessions', '2026', '12', '24', 'rollout-old.jsonl')
    const stale = path.join(codexHome, 'sessions', '2026', '11', '01', 'rollout-stale.jsonl')
    writeFile(newer, '{}\n')
    writeFile(older, '{}\n')
    writeFile(stale, '{}\n')

    const now = Date.now()
    setMtime(newer, now)
    setMtime(older, now - 10_000)
    setMtime(stale, now - 600_000)

    expect(locateCodexTranscript({ codexHome, startedAt: now - 5000 })).toBe(newer)
    // sinceMs = startedAt - 5000，older 也进入候选时仍选最新
    expect(locateCodexTranscript({ codexHome, startedAt: now - 20_000 })).toBe(newer)
    // 只有 stale 超过窗口时返回 null
    expect(locateCodexTranscript({ codexHome, startedAt: now + 600_000 })).toBeNull()
  })

  it('codex sessions 目录不存在时返回 null', () => {
    const codexHome = makeTmpDir('codex-')
    expect(locateCodexTranscript({ codexHome, startedAt: Date.now() })).toBeNull()
  })

  it('locateOmpTranscript 递归匹配 <timestamp>_<uuid>.jsonl 与 <uuid>.jsonl 并取最新', () => {
    const agentDir = makeTmpDir('omp-')
    const sessionId = '11111111-2222-3333-4444-555555555555'
    const dirA = path.join(agentDir, 'sessions', 'C--Projects-demo')
    const dirB = path.join(agentDir, 'sessions', 'D--Projects-other')
    const stamped = path.join(dirA, `2026-12-25T10-00-00_${sessionId}.jsonl`)
    const exact = path.join(dirB, `${sessionId}.jsonl`)
    const wrong = path.join(dirA, '2026-12-25T10-00-00_other-session.jsonl')
    writeFile(stamped, '{}\n')
    writeFile(exact, '{}\n')
    writeFile(wrong, '{}\n')
    const now = Date.now()
    setMtime(exact, now - 2000)
    setMtime(stamped, now)
    setMtime(wrong, now + 60_000)

    expect(locateOmpTranscript({ agentDir, sessionId })).toBe(stamped)
    expect(locateOmpTranscript({ agentDir, sessionId: null })).toBeNull()
    expect(locateOmpTranscript({ agentDir, sessionId: '' })).toBeNull()
    expect(locateOmpTranscript({ agentDir, sessionId, excludePaths: new Set([stamped]) })).toBe(exact)
    expect(locateOmpTranscript({ agentDir, sessionId, excludePaths: new Set([stamped, exact]) })).toBeNull()
  })

  it('locateOmpTranscript 拒绝不安全 sessionId 且目录缺失时返回 null', () => {
    const agentDir = makeTmpDir('omp-')
    writeFile(path.join(agentDir, 'sessions', 'evil.jsonl'), '{}\n')
    for (const bad of ['../evil', 'a/b', '..', '.', 'a\\b', 'a b']) {
      expect(locateOmpTranscript({ agentDir, sessionId: bad }), bad).toBeNull()
    }
    expect(locateOmpTranscript({ agentDir, sessionId: 'missing-id' })).toBeNull()
    expect(locateOmpTranscript({ agentDir: makeTmpDir('omp-empty-'), sessionId: 'missing-id' })).toBeNull()
  })
})
