import fs from 'node:fs'
import path from 'node:path'

export interface ModelPrice {
  inputPerMillion: number
  outputPerMillion: number
  cacheReadPerMillion: number
  cacheCreationPerMillion: number
}

export interface TokenCounts {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
}

/** Parse a price value: finite number or non-empty numeric string, >= 0. */
function parsePriceValue(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) && v >= 0 ? v : null
  if (typeof v === 'string') {
    const s = v.trim()
    if (!s) return null
    const n = Number(s)
    return Number.isFinite(n) && n >= 0 ? n : null
  }
  return null
}

export function parsePricing(json: unknown): Map<string, ModelPrice> {
  const map = new Map<string, ModelPrice>()
  const models = (json as { models?: unknown } | null)?.models
  if (!Array.isArray(models)) return map
  for (const m of models) {
    if (!m || typeof m !== 'object') continue
    const row = m as Record<string, unknown>
    const id = typeof row.modelId === 'string' ? row.modelId : null
    if (!id) continue
    const input = parsePriceValue(row.inputCostPerMillion)
    const output = parsePriceValue(row.outputCostPerMillion)
    // input/output are required; an entry with either invalid is skipped.
    if (input === null || output === null) continue
    // cache fields are optional; invalid values fall back to 0.
    map.set(id, {
      inputPerMillion: input,
      outputPerMillion: output,
      cacheReadPerMillion: parsePriceValue(row.cacheReadCostPerMillion) ?? 0,
      cacheCreationPerMillion: parsePriceValue(row.cacheCreationCostPerMillion) ?? 0
    })
  }
  return map
}

export function findPrice(prices: Map<string, ModelPrice>, model: string | null): ModelPrice | null {
  if (!model) return null
  if (prices.has(model)) return prices.get(model)!
  const stripped = model.replace(/\[[^\]]*\]$/, '')
  if (prices.has(stripped)) return prices.get(stripped)!
  const lower = model.toLowerCase()
  const strippedLower = stripped.toLowerCase()
  for (const [k, v] of prices) {
    const kl = k.toLowerCase()
    if (kl === lower || kl === strippedLower) return v
  }
  // Forward prefix: model starts with a pricing key; prefer the longest key
  // (e.g. "gpt-5-mini" wins over "gpt-5" for "gpt-5-mini-2026").
  const candidates = [lower, strippedLower]
  let best: ModelPrice | null = null
  let bestLen = -1
  for (const [k, v] of prices) {
    const kl = k.toLowerCase()
    if (!kl) continue
    if (candidates.some((c) => c.startsWith(kl)) && kl.length > bestLen) {
      best = v
      bestLen = kl.length
    }
  }
  if (best) return best
  // Reverse prefix: a pricing key starts with the model; only accept a unique
  // candidate so ambiguous matches never depend on Map insertion order.
  if (strippedLower !== '') {
    const matches: ModelPrice[] = []
    for (const [k, v] of prices) {
      const kl = k.toLowerCase()
      if (kl && kl.startsWith(strippedLower)) matches.push(v)
    }
    if (matches.length === 1) return matches[0]
  }
  return null
}

export function computeCost(
  t: TokenCounts,
  model: string | null,
  prices: Map<string, ModelPrice>,
  costMultiplier: number
): { costUsd: number | null; costUnknown: boolean } {
  const p = findPrice(prices, model)
  if (!p) return { costUsd: null, costUnknown: true }
  const base =
    (t.input * p.inputPerMillion +
      t.output * p.outputPerMillion +
      t.cacheRead * p.cacheReadPerMillion +
      t.cacheWrite * p.cacheCreationPerMillion) /
    1_000_000
  const mult = Number.isFinite(costMultiplier) && costMultiplier > 0 ? costMultiplier : 1
  return { costUsd: base * mult, costUnknown: false }
}

export function loadPricing(ccSwitchDir: string, fallbackPath: string): Map<string, ModelPrice> {
  const file = path.join(ccSwitchDir, 'model-pricing.json')
  for (const f of [file, fallbackPath]) {
    if (!f) continue
    try {
      if (!fs.existsSync(f)) continue
      const parsed = parsePricing(JSON.parse(fs.readFileSync(f, 'utf8')))
      if (parsed.size > 0) return parsed
    } catch {
      // try next
    }
  }
  return new Map()
}
