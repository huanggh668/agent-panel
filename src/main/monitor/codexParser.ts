import { eventTs, type ParsedEvent } from './parsedEvent'

function truncate(s: string, n = 80): string {
  const one = s.replace(/\s+/g, ' ').trim()
  return one.length > n ? one.slice(0, n - 1) + '…' : one
}

function commandText(v: unknown): string {
  if (Array.isArray(v)) return v.map(String).join(' ')
  return typeof v === 'string' ? v : ''
}

function finiteNonNeg(v: unknown): number {
  const n = Number(v)
  return Number.isFinite(n) && n > 0 ? n : 0
}

export function parseCodexLine(line: string): ParsedEvent[] {
  let o: Record<string, any>
  try { o = JSON.parse(line) } catch { return [] }
  const p = o?.payload
  if (!p || typeof p !== 'object') return []
  const ts = eventTs(o)
  if (o.type === 'turn_context' && typeof p.model === 'string' && p.model.length > 0) return [{ kind: 'model', model: p.model, ts }]
  if (o.type === 'event_msg') {
    if (
      p.type === 'thread_settings_applied' &&
      typeof p.thread_settings?.model === 'string' &&
      p.thread_settings.model.length > 0
    ) {
      return [{ kind: 'model', model: p.thread_settings.model, ts }]
    }
    if (p.type === 'token_count' && p.info?.total_token_usage) {
      const t = p.info.total_token_usage
      return [{
        kind: 'usage_total',
        input: finiteNonNeg(t.input_tokens),
        output: finiteNonNeg(t.output_tokens),
        cacheRead: finiteNonNeg(t.cached_input_tokens),
        cacheWrite: finiteNonNeg(t.cache_write_input_tokens),
        ts
      }]
    }
    if (p.type === 'task_started') return [{ kind: 'turn_start', ts }]
    if (p.type === 'task_complete') return [{ kind: 'turn_end', ts }]
    if (p.type === 'turn_aborted') return [{ kind: 'turn_aborted', ts }]
    if (p.type === 'item_completed' && p.item) {
      const item = p.item
      if (item.type === 'CommandExecution') return [{ kind: 'tool_use', tool: 'shell', summary: truncate(`运行 ${commandText(item.command)}`), ts }]
      if (item.type === 'McpToolCall') {
        const name =
          typeof item.tool === 'string' && item.tool.length > 0
            ? item.tool
            : typeof item.name === 'string' && item.name.length > 0
              ? item.name
              : 'mcp'
        return [{ kind: 'tool_use', tool: 'mcp', summary: truncate(`调用 MCP ${name}`), ts }]
      }
      if (item.type === 'FileChange') return [{ kind: 'tool_use', tool: 'file_change', summary: '修改文件', ts }]
      if (item.type === 'AgentMessage') {
        if (item.phase === undefined || item.phase === null || item.phase === 'final_answer') return [{ kind: 'assistant_final', ts }]
        return []
      }
    }
  }
  // 实测 response_item/function_call(exec_command) 与 item_completed(CommandExecution) 成对出现，
  // 为避免同一条命令产出两个 tool_use 事件，这里不再解析 function_call。
  return []
}
