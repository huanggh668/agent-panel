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
 * Records the total cost of a task and rebuilds per-day cost totals from the usage table.
 *
 * Cost is attributed to the day each usage row was last updated (usage.updated_at), so
 * recomputing historical task costs after price edits adjusts the historical day's total
 * instead of attributing the delta to the day of the call.
 */
export function setUsageCost(
  db: DB,
  taskId: string,
  costUsd: number | null,
  costUnknown: boolean,
  _now = Date.now()
): void {
  const tx = db.transaction(() => {
    db.prepare<[number | null, number, string]>(
      'UPDATE usage SET cost_usd = ?, cost_unknown = ? WHERE task_id = ?'
    ).run(costUsd, costUnknown ? 1 : 0, taskId)
    const costRows = db
      .prepare<[], { cost_usd: number; updated_at: number }>(
        'SELECT cost_usd, updated_at FROM usage WHERE cost_usd IS NOT NULL'
      )
      .all()
    const totals = new Map<string, number>()
    for (const row of costRows) {
      const day = dayKey(row.updated_at)
      totals.set(day, (totals.get(day) ?? 0) + row.cost_usd)
    }
    db.prepare('UPDATE usage_daily SET cost_usd = 0').run()
    const upsert = db.prepare<[string, number]>(
      `INSERT INTO usage_daily (day, cost_usd) VALUES (?, ?)
       ON CONFLICT(day) DO UPDATE SET cost_usd = excluded.cost_usd`
    )
    for (const [day, total] of totals) {
      upsert.run(day, Math.max(0, total))
    }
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

/** 返回最近 days 个自然日（含当天，旧→新）的用量汇总，缺日补零。 */
export function getDailyRange(db: DB, days = 30, now = Date.now()): DailyTotals[] {
  const n = Number.isFinite(days) ? Math.min(366, Math.max(1, Math.floor(days))) : 30
  const keys: string[] = []
  const cursor = new Date(now)
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate() - i)
    keys.push(dayKey(d.getTime()))
  }
  const first = keys[0]
  const last = keys[keys.length - 1]
  const rows = db
    .prepare<[string, string], DailyRow>('SELECT * FROM usage_daily WHERE day >= ? AND day <= ?')
    .all(first, last)
  const byDay = new Map<string, DailyTotals>()
  for (const r of rows) {
    byDay.set(r.day, {
      day: r.day,
      inputTokens: r.input_tokens,
      outputTokens: r.output_tokens,
      cacheReadTokens: r.cache_read_tokens,
      cacheWriteTokens: r.cache_write_tokens,
      totalTokens: r.input_tokens + r.output_tokens + r.cache_read_tokens + r.cache_write_tokens,
      costUsd: r.cost_usd
    })
  }
  return keys.map(
    (day) =>
      byDay.get(day) ?? {
        day,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        totalTokens: 0,
        costUsd: 0
      }
  )
}
