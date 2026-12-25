import { eventTs, type ParsedEvent } from './parsedEvent'
import type { TodoItem } from '../../shared/types'

function truncate(s: string, n = 80): string {
  const one = s.replace(/\s+/g, ' ').trim()
  return one.length > n ? one.slice(0, n - 1) + '…' : one
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

function finiteNonNeg(v: unknown): number {
  const n = Number(v)
  return Number.isFinite(n) && n > 0 ? n : 0
}

function finiteField(obj: Record<string, unknown>, keys: readonly string[]): number | undefined {
  for (const k of keys) {
    const v = obj[k]
    if (typeof v === 'number' && Number.isFinite(v)) return v
  }
  return undefined
}

const USAGE_FIELDS = {
  input: ['input', 'input_tokens', 'inputTokens'],
  output: ['output', 'output_tokens', 'outputTokens'],
  cacheRead: ['cacheRead', 'cache_read_input_tokens', 'cacheReadTokens', 'cache_read'],
  cacheWrite: ['cacheWrite', 'cache_creation_input_tokens', 'cacheWriteTokens', 'cache_creation']
} as const

function pickDisplay(...values: unknown[]): string {
  for (const v of values) {
    if (v === undefined || v === null) continue
    return typeof v === 'string' ? v : String(v)
  }
  return ''
}

function editPathFromInput(input: unknown): string {
  if (typeof input !== 'string') return ''
  const firstLine = input.split(/\r?\n/, 1)[0] ?? ''
  const match = firstLine.match(/^\s*\[([^\]]+)\]/)
  if (!match) return ''
  const inner = match[1]
  const hash = inner.indexOf('#')
  return (hash >= 0 ? inner.slice(0, hash) : inner).trim()
}

function parseUsageEvent(
  o: Record<string, unknown>,
  rawUsage: unknown,
  model: string | null,
  ts: number,
  aux = false
): ParsedEvent | null {
  if (typeof o.id !== 'string' || o.id.length === 0 || !isPlainObject(rawUsage)) return null
  const input = finiteField(rawUsage, USAGE_FIELDS.input)
  const output = finiteField(rawUsage, USAGE_FIELDS.output)
  const cacheRead = finiteField(rawUsage, USAGE_FIELDS.cacheRead)
  const cacheWrite = finiteField(rawUsage, USAGE_FIELDS.cacheWrite)
  if (input === undefined && output === undefined && cacheRead === undefined && cacheWrite === undefined) {
    return null
  }
  return {
    kind: 'usage',
    messageId: o.id,
    model,
    input: finiteNonNeg(input),
    output: finiteNonNeg(output),
    cacheRead: finiteNonNeg(cacheRead),
    cacheWrite: finiteNonNeg(cacheWrite),
    ts,
    ...(aux ? { aux: true } : {})
  }
}

// todo toolResult 的 details.phases 是权威状态；未知状态（abandoned/dropped 等）跳过该项
function parseTodoPhases(details: unknown): TodoItem[] | null {
  if (!isPlainObject(details) || !Array.isArray(details.phases)) return null
  const todos: TodoItem[] = []
  for (const phase of details.phases) {
    if (!isPlainObject(phase) || !Array.isArray(phase.tasks)) continue
    for (const task of phase.tasks) {
      if (!isPlainObject(task)) continue
      const content = typeof task.content === 'string' ? task.content.trim() : ''
      if (!content) continue
      const status = task.status
      if (status !== 'pending' && status !== 'in_progress' && status !== 'completed') continue
      todos.push({ content, status })
    }
  }
  return todos
}

function summarizeOmpTool(name: string, args: Record<string, unknown>): string {
  const filePath = pickDisplay(args.path, args.file_path, args.file)
  const command = pickDisplay(args.command)
  const patternOrPath = pickDisplay(args.pattern, args.path)
  switch (name.toLowerCase()) {
    case 'bash':
      return truncate(`运行 ${command}`)
    case 'read':
      return truncate(`读取 ${filePath}`)
    case 'write':
      return truncate(`写入 ${filePath}`)
    case 'edit': {
      const explicitPath = typeof args.path === 'string' && args.path ? args.path : ''
      const path = explicitPath || editPathFromInput(args.input)
      return truncate(`正在编辑 ${path}`)
    }
    case 'grep':
      return truncate(`搜索 ${patternOrPath}`)
    case 'glob':
      return truncate(`查找 ${patternOrPath}`)
    case 'todo':
      return '更新任务清单'
    default:
      return truncate(`调用 ${name}`)
  }
}

function parseToolArguments(raw: unknown): Record<string, unknown> {
  if (isPlainObject(raw)) return raw
  if (typeof raw === 'string') {
    try {
      const parsed: unknown = JSON.parse(raw)
      if (isPlainObject(parsed)) return parsed
    } catch {
      // ignore unparseable arguments
    }
  }
  return {}
}

function terminalStopOf(msg: Record<string, unknown>): string {
  // 真实 omp v19 使用 message.stopReason；兼容旧字段 message.stop
  if (typeof msg.stopReason === 'string' && msg.stopReason) return msg.stopReason
  if (typeof msg.stop === 'string' && msg.stop) return msg.stop
  return ''
}

export function parseOmpLine(line: string): ParsedEvent[] {
  let raw: unknown
  try {
    raw = JSON.parse(line)
  } catch {
    return []
  }
  if (!isPlainObject(raw)) return []
  const o = raw
  const ts = eventTs(o)

  if (o.type === 'model_change') {
    const model = typeof o.model === 'string' ? o.model.trim() : ''
    return model ? [{ kind: 'model', model, ts }] : []
  }

  if (o.type === 'model_usage') {
    const model = typeof o.model === 'string' && o.model ? o.model : null
    const usageEvent = parseUsageEvent(o, o.usage, model, ts, true)
    return usageEvent ? [usageEvent] : []
  }

  if (o.type !== 'message' || !isPlainObject(o.message)) return []
  const msg = o.message
  if (msg.role === 'user') {
    if (msg.synthetic) return []
    return [{ kind: 'turn_start', ts }]
  }
  if (msg.role === 'toolResult') {
    if (typeof msg.toolName !== 'string' || msg.toolName.toLowerCase() !== 'todo') return []
    if (msg.isError === true) return []
    const todos = parseTodoPhases(msg.details)
    if (!todos) return []
    return [{ kind: 'todo_update', todos, ts }]
  }
  if (msg.role !== 'assistant') return []

  const events: ParsedEvent[] = []
  const model = typeof msg.model === 'string' && msg.model ? msg.model : null
  if (model) events.push({ kind: 'model', model, ts })

  const usageEvent = parseUsageEvent(o, msg.usage, model, ts)
  if (usageEvent) events.push(usageEvent)

  const content = Array.isArray(msg.content) ? msg.content : []
  for (const block of content) {
    if (!isPlainObject(block) || block.type !== 'toolCall') continue
    const name = typeof block.name === 'string' && block.name ? block.name : 'tool'
    const args = parseToolArguments(block.arguments)
    events.push({ kind: 'tool_use', tool: name, summary: summarizeOmpTool(name, args), ts })
  }

  const stop = terminalStopOf(msg)
  switch (stop) {
    case 'stop':
      events.push({ kind: 'assistant_final', ts })
      break
    case 'aborted':
      events.push({ kind: 'turn_aborted', ts })
      break
    case 'error':
      // 可能随后重试；由 monitor 延迟收敛为 idle，避免重试期间误报完成
      events.push({ kind: 'turn_error_pending', ts })
      break
    case 'toolUse':
    case 'length':
    case '':
    default:
      break
  }

  return events
}
