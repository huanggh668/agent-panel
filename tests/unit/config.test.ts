import { describe, expect, it } from 'vitest'
import { computeCost, findPrice, parsePricing } from '../../src/main/config/pricing'

describe('pricing', () => {
  const prices = parsePricing({
    models: [
      { modelId: 'deepseek-v4-flash', inputCostPerMillion: '1', outputCostPerMillion: '4', cacheReadCostPerMillion: '0.1', cacheCreationCostPerMillion: '1' },
      { modelId: 'claude-fable-5-1', inputCostPerMillion: '10', outputCostPerMillion: '50', cacheReadCostPerMillion: '0.25', cacheCreationCostPerMillion: '12.5' }
    ]
  })

  it('computes cost with multiplier and stripped model suffix', () => {
    const r = computeCost({ input: 1_000_000, output: 500_000, cacheRead: 1_000_000, cacheWrite: 0 }, 'deepseek-v4-flash[1M]', prices, 2)
    expect(r.costUnknown).toBe(false)
    expect(r.costUsd).toBeCloseTo((1 * 1 + 0.5 * 4 + 1 * 0.1) * 2, 5)
  })

  it('marks unknown models', () => {
    expect(computeCost({ input: 10, output: 10, cacheRead: 0, cacheWrite: 0 }, 'nope', prices, 1)).toEqual({ costUsd: null, costUnknown: true })
    expect(computeCost({ input: 10, output: 10, cacheRead: 0, cacheWrite: 0 }, null, prices, 1).costUnknown).toBe(true)
  })

  it('falls back to multiplier 1 for non-positive or non-finite multipliers', () => {
    const base = computeCost({ input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 }, 'deepseek-v4-flash', prices, 1).costUsd!
    expect(base).toBeCloseTo(1, 5)
    for (const m of [0, -2, NaN, Infinity, -Infinity]) {
      const r = computeCost({ input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 }, 'deepseek-v4-flash', prices, m)
      expect(r.costUnknown).toBe(false)
      expect(r.costUsd).toBeCloseTo(base, 5)
    }
  })

  it('matches prices case-insensitively, strips suffixes and prefers the longest forward prefix', () => {
    const p = parsePricing({
      models: [
        { modelId: 'DeepSeek-V4-Flash', inputCostPerMillion: 1, outputCostPerMillion: 2 },
        { modelId: 'gpt-5', inputCostPerMillion: 1.25, outputCostPerMillion: 10 },
        { modelId: 'gpt-5-mini', inputCostPerMillion: 0.25, outputCostPerMillion: 2 }
      ]
    })
    expect(findPrice(p, 'deepseek-v4-flash[1M]')?.inputPerMillion).toBe(1)
    expect(findPrice(p, 'DEEPSEEK-V4-FLASH')?.inputPerMillion).toBe(1)
    expect(findPrice(p, 'gpt-5-mini-2026')?.inputPerMillion).toBe(0.25)
    expect(findPrice(p, 'gpt-5-2026')?.inputPerMillion).toBe(1.25)
    expect(findPrice(p, 'nope')).toBeNull()
    expect(findPrice(p, '')).toBeNull()
    expect(findPrice(p, null)).toBeNull()
  })

  it('uses reverse prefix only when the candidate is unique', () => {
    const unique = parsePricing({
      models: [{ modelId: 'claude-sonnet-4-20250514', inputCostPerMillion: 3, outputCostPerMillion: 15 }]
    })
    expect(findPrice(unique, 'claude-sonnet-4')?.inputPerMillion).toBe(3)

    const ambiguous = parsePricing({
      models: [
        { modelId: 'gpt-5-mini', inputCostPerMillion: 0.25, outputCostPerMillion: 2 },
        { modelId: 'gpt-5-luna', inputCostPerMillion: 0.5, outputCostPerMillion: 4 }
      ]
    })
    expect(findPrice(ambiguous, 'gpt-5')).toBeNull()
  })

  it('validates price entries and fields', () => {
    const p = parsePricing({
      models: [
        { modelId: 'valid-num', inputCostPerMillion: 1, outputCostPerMillion: 2, cacheReadCostPerMillion: 0.5, cacheCreationCostPerMillion: 3 },
        { modelId: 'valid-str', inputCostPerMillion: '1.5', outputCostPerMillion: ' 2 ', cacheReadCostPerMillion: 'bad', cacheCreationCostPerMillion: -1 },
        { modelId: 'missing-output', inputCostPerMillion: 1 },
        { modelId: 'bad-input', inputCostPerMillion: 'abc', outputCostPerMillion: 2 },
        { modelId: 'neg-input', inputCostPerMillion: -1, outputCostPerMillion: 2 },
        { modelId: 'bool-input', inputCostPerMillion: true, outputCostPerMillion: 2 },
        { modelId: 'null-input', inputCostPerMillion: null, outputCostPerMillion: 2 },
        { modelId: 'empty-input', inputCostPerMillion: '', outputCostPerMillion: 2 },
        { modelId: 'nan-input', inputCostPerMillion: 'NaN', outputCostPerMillion: 2 },
        { modelId: '', inputCostPerMillion: 1, outputCostPerMillion: 2 },
        { inputCostPerMillion: 1, outputCostPerMillion: 2 },
        null,
        'string-entry'
      ]
    })
    expect([...p.keys()].sort()).toEqual(['valid-num', 'valid-str'])
    expect(p.get('valid-num')).toEqual({ inputPerMillion: 1, outputPerMillion: 2, cacheReadPerMillion: 0.5, cacheCreationPerMillion: 3 })
    expect(p.get('valid-str')).toEqual({ inputPerMillion: 1.5, outputPerMillion: 2, cacheReadPerMillion: 0, cacheCreationPerMillion: 0 })
    expect(parsePricing(null).size).toBe(0)
    expect(parsePricing({ models: 'x' }).size).toBe(0)
    expect(parsePricing({}).size).toBe(0)
  })
})
