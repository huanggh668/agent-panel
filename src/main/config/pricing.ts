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

export function parsePricing(json: unknown): Map<string, ModelPrice> {
  const map = new Map<string, ModelPrice>()
  const models = (json as { models?: Record<string, unknown>[] } | null)?.models
  if (!Array.isArray(models)) return map
  for (const m of models) {
    if (!m || typeof m !== 'object') continue
    const id = typeof m.modelId === 'string' ? m.modelId : null
    if (!id) continue
    const num = (v: unknown) => {
      const n = Number(v)
      return Number.isFinite(n) ? n : 0
    }
    map.set(id, {
      inputPerMillion: num(m.inputCostPerMillion),
      outputPerMillion: num(m.outputCostPerMillion),
      cacheReadPerMillion: num(m.cacheReadCostPerMillion),
      cacheCreationPerMillion: num(m.cacheCreationCostPerMillion)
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
  // Prefix match, preferring the longest pricing key that the model starts with
  // (e.g. "gpt-5-mini" wins over "gpt-5"), then a pricing key that starts with the model.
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
  for (const [k, v] of prices) {
    const kl = k.toLowerCase()
    if (kl && strippedLower !== '' && kl.startsWith(strippedLower)) return v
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
  return { costUsd: base * (costMultiplier > 0 ? costMultiplier : 1), costUnknown: false }
}

export function loadPricing(ccSwitchDir: string, fallbackPath: string): Map<string, ModelPrice> {
  const file = path.join(ccSwitchDir, 'model-pricing.json')
  for (const f of [file, fallbackPath]) {
    try {
      if (fs.existsSync(f)) return parsePricing(JSON.parse(fs.readFileSync(f, 'utf8')))
    } catch {
      // try next
    }
  }
  return new Map()
}
