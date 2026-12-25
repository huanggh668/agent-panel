import type { TodoItem } from '../../shared/types'

export type ParsedEvent =
  | { kind: 'usage'; messageId: string; model: string | null; input: number; output: number; cacheRead: number; cacheWrite: number; ts: number; aux?: boolean }
  | { kind: 'usage_total'; input: number; output: number; cacheRead: number; cacheWrite: number; ts: number }
  | { kind: 'tool_use'; tool: string; summary: string; ts: number }
  | { kind: 'todo_update'; todos: TodoItem[]; ts: number }
  | { kind: 'model'; model: string; ts: number }
  | { kind: 'turn_start'; ts: number }
  | { kind: 'assistant_final'; ts: number }
  | { kind: 'turn_end'; ts: number }
  | { kind: 'turn_aborted'; ts: number }
  | { kind: 'turn_error_pending'; ts: number }

export function eventTs(o: Record<string, unknown>): number {
  const t = typeof o.timestamp === 'string' ? Date.parse(o.timestamp) : NaN
  return Number.isFinite(t) ? t : Date.now()
}
