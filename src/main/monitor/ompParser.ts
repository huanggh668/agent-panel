import { eventTs, type ParsedEvent } from './parsedEvent'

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

function summarizeOmpTool(name: string, args: Record<string, unknown>): string {
  const path =
    typeof args.path === 'string'
      ? args.path
      : typeof args.file_path === 'string'
        ? args.file_path
        : typeof args.file === 'string'
          ? args.file
          : ''
  const command = typeof args.command === 'string' ? args.command : ''
  const pattern = typeof args.pattern === 'string' ? args.pattern : ''
  switch (name.toLowerCase()) {
    case 'bash':
      return truncate(`运行 ${command}`)
    case 'read':
      return truncate(`读取 ${path}`)
    case 'write':
      return truncate(`写入 ${path}`)
    case 'edit':
      return truncate(`正在编辑 ${path}`)
    case 'grep':
      return truncate(`搜索 ${pattern}`)
    case 'glob':
      return truncate(`查找 ${pattern}`)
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

  if (o.type !== 'message' || !isPlainObject(o.message)) return []
  const msg = o.message
  if (msg.role === 'user') return [{ kind: 'turn_start', ts }]
  if (msg.role !== 'assistant') return []

  const events: ParsedEvent[] = []
  const model = typeof msg.model === 'string' && msg.model ? msg.model : null
  if (model) events.push({ kind: 'model', model, ts })

  if (typeof o.id === 'string' && o.id.length > 0 && isPlainObject(msg.usage)) {
    const usage = msg.usage
    const input = finiteField(usage, USAGE_FIELDS.input)
    const output = finiteField(usage, USAGE_FIELDS.output)
    const cacheRead = finiteField(usage, USAGE_FIELDS.cacheRead)
    const cacheWrite = finiteField(usage, USAGE_FIELDS.cacheWrite)
    if (input !== undefined || output !== undefined || cacheRead !== undefined || cacheWrite !== undefined) {
      events.push({
        kind: 'usage',
        messageId: o.id,
        model,
        input: finiteNonNeg(input),
        output: finiteNonNeg(output),
        cacheRead: finiteNonNeg(cacheRead),
        cacheWrite: finiteNonNeg(cacheWrite),
        ts
      })
    }
  }

  const content = Array.isArray(msg.content) ? msg.content : []
  for (const block of content) {
    if (!isPlainObject(block) || block.type !== 'toolCall') continue
    const name = typeof block.name === 'string' && block.name ? block.name : 'tool'
    const args = parseToolArguments(block.arguments)
    events.push({ kind: 'tool_use', tool: name, summary: summarizeOmpTool(name, args), ts })
  }

  if (typeof msg.stop === 'string' && msg.stop) {
    if (msg.stop === 'toolUse') {
      // 工具调用尚未结束本轮，不产生收尾事件
    } else if (msg.stop === 'aborted') {
      events.push({ kind: 'turn_aborted', ts })
    } else {
      events.push({ kind: 'assistant_final', ts })
    }
  }

  return events
}
