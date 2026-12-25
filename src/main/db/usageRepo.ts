import type { DB } from './db'
import type { DailyTotals, Usage, UsageDelta } from '../../shared/types'

interface UsageRow {
  task_id: string
  input_tokens: number
  output_tokens: number
  cache_read_tokens: number
  cache_write_tokens: number
  model: string | null
  cost_usd: number | null
  cost_unknown: number
  updated_at: number
}

interface DailyRow {
  day: string
  input_tokens: number
  output_tokens: number
  cache_read_tokens: number
  cache_write_tokens: number
  cost_usd: number
}

export function dayKey(ts: number): string {
  const d = new Date(ts)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

export function getUsage(db: DB, taskId: string): Usage | null {
  const r = db.prepare<[string], UsageRow>('SELECT * FROM usage WHERE task_id = ?').get(taskId)
  if (!r) return null
  return {
    taskId: r.task_id,
    inputTokens: r.input_tokens,
    outputTokens: r.output_tokens,
    cacheReadTokens: r.cache_read_tokens,
    cacheWriteTokens: r.cache_write_tokens,
    model: r.model,
    costUsd: r.cost_usd,
    costUnknown: !!r.cost_unknown,
    updatedAt: r.updated_at
  }
}

export function addUsageDelta(db: DB, taskId: string, d: UsageDelta, now = Date.now()): Usage {
  const tx = db.transaction(() => {
    db.prepare<[Record<string, unknown>]>(
      `INSERT INTO usage (task_id, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, model, updated_at)
       VALUES (@taskId, @input, @output, @cacheRead, @cacheWrite, @model, @now)
       ON CONFLICT(task_id) DO UPDATE SET
         input_tokens = input_tokens + excluded.input_tokens,
         output_tokens = output_tokens + excluded.output_tokens,
         cache_read_tokens = cache_read_tokens + excluded.cache_read_tokens,
         cache_write_tokens = cache_write_tokens + excluded.cache_write_tokens,
         model = COALESCE(excluded.model, usage.model),
         updated_at = excluded.updated_at`
    ).run({
      taskId,
      input: d.input,
      output: d.output,
      cacheRead: d.cacheRead,
      cacheWrite: d.cacheWrite,
      model: d.model ?? null,
      now
    })
    const day = dayKey(now)
    db.prepare<[Record<string, unknown>]>(
      `INSERT INTO usage_daily (day, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens)
       VALUES (@day, @input, @output, @cacheRead, @cacheWrite)
       ON CONFLICT(day) DO UPDATE SET
         input_tokens = input_tokens + excluded.input_tokens,
         output_tokens = output_tokens + excluded.output_tokens,
         cache_read_tokens = cache_read_tokens + excluded.cache_read_tokens,
         cache_write_tokens = cache_write_tokens + excluded.cache_write_tokens`
    ).run({ day, input: d.input, output: d.output, cacheRead: d.cacheRead, cacheWrite: d.cacheWrite })
  })
  tx()
  return getUsage(db, taskId)!
}

/**
 * Records the total cost of a task and adjusts the daily cost total accordingly.
 *
 * Precondition: the task must already have a `usage` row (created by `addUsageDelta`);
 * otherwise the per-task update is a no-op while the daily total still changes.
 *
 * Known limitation: the cost delta is attributed to the day of `now` (the call time).
 * If the cost is lowered on a later day, the historical day's total is not reversed.
 */
export function setUsageCost(db: DB, taskId: string, costUsd: number | null, costUnknown: boolean, now = Date.now()): void {
  const tx = db.transaction(() => {
    const prev = db.prepare<[string], { cost_usd: number | null }>('SELECT cost_usd FROM usage WHERE task_id = ?').get(taskId)
    const prevCost = prev?.cost_usd ?? 0
    const nextCost = costUsd ?? 0
    db.prepare<[number | null, number, string]>(
      'UPDATE usage SET cost_usd = ?, cost_unknown = ? WHERE task_id = ?'
    ).run(costUsd, costUnknown ? 1 : 0, taskId)
    const day = dayKey(now)
    db.prepare<[string, number, number, number]>(
      `INSERT INTO usage_daily (day, cost_usd) VALUES (?, ?)
       ON CONFLICT(day) DO UPDATE SET cost_usd = MAX(0, cost_usd - ? + ?)`
    ).run(day, nextCost, prevCost, nextCost)
  })
  tx()
}

export function getDailyTotals(db: DB, day: string): DailyTotals {
  const r = db.prepare<[string], DailyRow>('SELECT * FROM usage_daily WHERE day = ?').get(day)
  if (!r) {
    return { day, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 0, costUsd: 0 }
  }
  return {
    day,
    inputTokens: r.input_tokens,
    outputTokens: r.output_tokens,
    cacheReadTokens: r.cache_read_tokens,
    cacheWriteTokens: r.cache_write_tokens,
    totalTokens: r.input_tokens + r.output_tokens + r.cache_read_tokens + r.cache_write_tokens,
    costUsd: r.cost_usd
  }
}
