import { eventTs, type ParsedEvent } from './parsedEvent'
import type { TodoItem } from '../../shared/types'

function truncate(s: string, n = 80): string {
  const one = s.replace(/\s+/g, ' ').trim()
  return one.length > n ? one.slice(0, n - 1) + '…' : one
}

export function summarizeToolUse(tool: string, input: Record<string, unknown>): string {
  const fp = typeof input.file_path === 'string' ? input.file_path : typeof input.path === 'string' ? input.path : ''
  switch (tool) {
    case 'Read': return `读取 ${fp}`
    case 'Edit':
    case 'MultiEdit': return `正在编辑 ${fp}`
    case 'Write': return `写入 ${fp}`
    case 'Bash':
    case 'PowerShell': return truncate(`运行 ${typeof input.command === 'string' ? input.command : ''}`)
    case 'Grep': return truncate(`搜索 ${typeof input.pattern === 'string' ? input.pattern : ''}`)
    case 'Glob': return truncate(`查找 ${typeof input.pattern === 'string' ? input.pattern : ''}`)
    case 'WebSearch': return truncate(`搜索 ${typeof input.query === 'string' ? input.query : ''}`)
    case 'WebFetch': return truncate(`访问 ${typeof input.url === 'string' ? input.url : ''}`)
    case 'TodoWrite': return '更新任务清单'
    default: return `调用 ${tool}`
  }
}

export function parseClaudeLine(line: string): ParsedEvent[] {
  let o: Record<string, any>
  try { o = JSON.parse(line) } catch { return [] }
  if (!o || o.type !== 'assistant' || !o.message || typeof o.message !== 'object') return []
  const msg = o.message
  const ts = eventTs(o)
  const events: ParsedEvent[] = []
  const usage = msg.usage
  if (typeof msg.id === 'string' && usage && typeof usage === 'object') {
    events.push({
      kind: 'usage', messageId: msg.id, model: typeof msg.model === 'string' ? msg.model : null,
      input: Number(usage.input_tokens) || 0, output: Number(usage.output_tokens) || 0,
      cacheRead: Number(usage.cache_read_input_tokens) || 0, cacheWrite: Number(usage.cache_creation_input_tokens) || 0, ts
    })
  }
  if (typeof msg.model === 'string' && msg.model) events.push({ kind: 'model', model: msg.model, ts })
  const content = Array.isArray(msg.content) ? msg.content : []
  let hasText = false
  for (const b of content) {
    if (!b || typeof b !== 'object') continue
    if (b.type === 'text' && typeof b.text === 'string' && b.text.trim()) hasText = true
    if (b.type === 'tool_use') {
      const name = String(b.name ?? 'tool')
      const input = (b.input && typeof b.input === 'object' ? b.input : {}) as Record<string, unknown>
      events.push({ kind: 'tool_use', tool: name, summary: summarizeToolUse(name, input), ts })
      if (name === 'TodoWrite' && Array.isArray(input.todos)) {
        const todos: TodoItem[] = (input.todos as any[])
          .filter((x) => x && typeof x.content === 'string')
          .map((x) => ({ content: x.content, status: x.status === 'completed' ? 'completed' : x.status === 'in_progress' ? 'in_progress' : 'pending' }))
        events.push({ kind: 'todo_update', todos, ts })
      }
    }
  }
  // 实测：同一 message.id 的内容拆成多条 assistant 行，text-only 行也可能带 stop_reason='tool_use'，
  // 因此只在 end_turn / stop_sequence 时判定回合收尾（兜底用）
  if (hasText && (msg.stop_reason === 'end_turn' || msg.stop_reason === 'stop_sequence')) events.push({ kind: 'assistant_final', ts })
  return events
}
