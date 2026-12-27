import { describe, expect, it } from 'vitest'
import { openDb } from '../../src/main/db/db'
import {
  deleteModelPrice,
  listModelPrices,
  loadPricingFromDb,
  saveModelPrice,
  validateModelPriceInput
} from '../../src/main/config/pricingRepo'
import { computeCost } from '../../src/main/config/pricing'

function newDb() {
  return openDb(':memory:')
}

describe('validateModelPriceInput', () => {
  it('accepts numbers, numeric strings and defaults cache fields to 0', () => {
    expect(
      validateModelPriceInput({
        modelId: '  gpt-demo  ',
        inputPerMillion: 1.5,
        outputPerMillion: 4,
        cacheReadPerMillion: 0.1,
        cacheCreationPerMillion: 1
      })
    ).toEqual({
      ok: true,
      value: {
        modelId: 'gpt-demo',
        inputPerMillion: 1.5,
        outputPerMillion: 4,
        cacheReadPerMillion: 0.1,
        cacheCreationPerMillion: 1
      }
    })
    expect(
      validateModelPriceInput({
        modelId: 'demo',
        inputPerMillion: ' 2 ',
        outputPerMillion: '6.5'
      })
    ).toEqual({
      ok: true,
      value: {
        modelId: 'demo',
        inputPerMillion: 2,
        outputPerMillion: 6.5,
        cacheReadPerMillion: 0,
        cacheCreationPerMillion: 0
      }
    })
    expect(
      validateModelPriceInput({
        modelId: 'zero',
        inputPerMillion: 0,
        outputPerMillion: '0',
        cacheReadPerMillion: '0',
        cacheCreationPerMillion: 0
      })
    ).toEqual({
      ok: true,
      value: {
        modelId: 'zero',
        inputPerMillion: 0,
        outputPerMillion: 0,
        cacheReadPerMillion: 0,
        cacheCreationPerMillion: 0
      }
    })
  })

  it('rejects invalid shapes, model ids and price values', () => {
    const cases: { input: unknown; keyword: string }[] = [
      { input: null, keyword: '参数' },
      { input: [], keyword: '参数' },
      { input: 'x', keyword: '参数' },
      { input: { inputPerMillion: 1, outputPerMillion: 2 }, keyword: 'modelId' },
      { input: { modelId: 1, inputPerMillion: 1, outputPerMillion: 2 }, keyword: 'modelId' },
      { input: { modelId: '', inputPerMillion: 1, outputPerMillion: 2 }, keyword: 'modelId' },
      { input: { modelId: '   ', inputPerMillion: 1, outputPerMillion: 2 }, keyword: 'modelId' },
      { input: { modelId: 'm'.repeat(129), inputPerMillion: 1, outputPerMillion: 2 }, keyword: 'modelId' },
      { input: { modelId: 'bad\nid', inputPerMillion: 1, outputPerMillion: 2 }, keyword: 'modelId' },
      { input: { modelId: 'm', outputPerMillion: 2 }, keyword: 'inputPerMillion' },
      { input: { modelId: 'm', inputPerMillion: -1, outputPerMillion: 2 }, keyword: 'inputPerMillion' },
      { input: { modelId: 'm', inputPerMillion: NaN, outputPerMillion: 2 }, keyword: 'inputPerMillion' },
      { input: { modelId: 'm', inputPerMillion: Infinity, outputPerMillion: 2 }, keyword: 'inputPerMillion' },
      { input: { modelId: 'm', inputPerMillion: '', outputPerMillion: 2 }, keyword: 'inputPerMillion' },
      { input: { modelId: 'm', inputPerMillion: '  ', outputPerMillion: 2 }, keyword: 'inputPerMillion' },
      { input: { modelId: 'm', inputPerMillion: 'abc', outputPerMillion: 2 }, keyword: 'inputPerMillion' },
      { input: { modelId: 'm', inputPerMillion: true, outputPerMillion: 2 }, keyword: 'inputPerMillion' },
      { input: { modelId: 'm', inputPerMillion: null, outputPerMillion: 2 }, keyword: 'inputPerMillion' },
      { input: { modelId: 'm', inputPerMillion: 1 }, keyword: 'outputPerMillion' },
      { input: { modelId: 'm', inputPerMillion: 1, outputPerMillion: -2 }, keyword: 'outputPerMillion' },
      { input: { modelId: 'm', inputPerMillion: 1, outputPerMillion: NaN }, keyword: 'outputPerMillion' },
      { input: { modelId: 'm', inputPerMillion: 1, outputPerMillion: 'bad' }, keyword: 'outputPerMillion' },
      {
        input: { modelId: 'm', inputPerMillion: 1, outputPerMillion: 2, cacheReadPerMillion: -1 },
        keyword: 'cacheReadPerMillion'
      },
      {
        input: { modelId: 'm', inputPerMillion: 1, outputPerMillion: 2, cacheReadPerMillion: 'x' },
        keyword: 'cacheReadPerMillion'
      },
      {
        input: { modelId: 'm', inputPerMillion: 1, outputPerMillion: 2, cacheReadPerMillion: null },
        keyword: 'cacheReadPerMillion'
      },
      {
        input: { modelId: 'm', inputPerMillion: 1, outputPerMillion: 2, cacheCreationPerMillion: -1 },
        keyword: 'cacheCreationPerMillion'
      },
      {
        input: { modelId: 'm', inputPerMillion: 1, outputPerMillion: 2, cacheCreationPerMillion: NaN },
        keyword: 'cacheCreationPerMillion'
      }
    ]
    for (const c of cases) {
      const result = validateModelPriceInput(c.input)
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.error).toContain(c.keyword)
    }
  })
})

describe('pricingRepo CRUD', () => {
  it('upserts, lists case-insensitively, loads into a map and deletes rows', () => {
    const db = newDb()
    const saved = saveModelPrice(
      db,
      {
        modelId: 'gpt-demo',
        inputPerMillion: 1,
        outputPerMillion: 4,
        cacheReadPerMillion: 0.1,
        cacheCreationPerMillion: 1
      },
      1000
    )
    expect(saved).toEqual({
      ok: true,
      row: {
        modelId: 'gpt-demo',
        inputPerMillion: 1,
        outputPerMillion: 4,
        cacheReadPerMillion: 0.1,
        cacheCreationPerMillion: 1,
        updatedAt: 1000
      }
    })

    const stringInput = saveModelPrice(
      db,
      { modelId: ' Claude-Demo ', inputPerMillion: '10', outputPerMillion: '50' },
      1100
    )
    expect(stringInput.ok).toBe(true)
    expect(stringInput.row).toEqual({
      modelId: 'Claude-Demo',
      inputPerMillion: 10,
      outputPerMillion: 50,
      cacheReadPerMillion: 0,
      cacheCreationPerMillion: 0,
      updatedAt: 1100
    })
    saveModelPrice(db, { modelId: 'a-demo', inputPerMillion: 2, outputPerMillion: 3 }, 1200)

    const list = listModelPrices(db)
    expect(list.map((r) => r.modelId)).toEqual(['a-demo', 'Claude-Demo', 'gpt-demo'])
    expect(list.find((r) => r.modelId === 'Claude-Demo')).toEqual({
      modelId: 'Claude-Demo',
      inputPerMillion: 10,
      outputPerMillion: 50,
      cacheReadPerMillion: 0,
      cacheCreationPerMillion: 0,
      updatedAt: 1100
    })

    const map = loadPricingFromDb(db)
    expect(map.size).toBe(3)
    expect(map.get('gpt-demo')).toEqual({
      inputPerMillion: 1,
      outputPerMillion: 4,
      cacheReadPerMillion: 0.1,
      cacheCreationPerMillion: 1
    })
    const cost = computeCost(
      { input: 1_000_000, output: 1_000_000, cacheRead: 1_000_000, cacheWrite: 1_000_000 },
      'gpt-demo[1M]',
      map,
      2
    )
    expect(cost.costUnknown).toBe(false)
    expect(cost.costUsd).toBeCloseTo((1 + 4 + 0.1 + 1) * 2, 5)
    expect(computeCost({ input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, 'unknown-model', map, 1)).toEqual({
      costUsd: null,
      costUnknown: true
    })

    // 更新覆盖
    const updated = saveModelPrice(
      db,
      {
        modelId: 'gpt-demo',
        inputPerMillion: 2,
        outputPerMillion: 8,
        cacheReadPerMillion: 0.2,
        cacheCreationPerMillion: 2
      },
      2000
    )
    expect(updated.ok).toBe(true)
    expect(updated.row?.updatedAt).toBe(2000)
    expect(loadPricingFromDb(db).get('gpt-demo')).toEqual({
      inputPerMillion: 2,
      outputPerMillion: 8,
      cacheReadPerMillion: 0.2,
      cacheCreationPerMillion: 2
    })
    expect(listModelPrices(db).find((r) => r.modelId === 'gpt-demo')?.updatedAt).toBe(2000)
    expect(listModelPrices(db)).toHaveLength(3)

    expect(deleteModelPrice(db, ' gpt-demo ')).toEqual({ ok: true })
    expect(deleteModelPrice(db, 'gpt-demo')).toEqual({ ok: false, error: '价格不存在' })
    expect(deleteModelPrice(db, '')).toEqual({ ok: false, error: '价格不存在' })
    expect(listModelPrices(db).map((r) => r.modelId)).toEqual(['a-demo', 'Claude-Demo'])
    expect(loadPricingFromDb(db).has('gpt-demo')).toBe(false)
  })

  it('rejects invalid input without writing', () => {
    const db = newDb()
    const result = saveModelPrice(db, { modelId: '', inputPerMillion: 1, outputPerMillion: 2 }, 100)
    expect(result.ok).toBe(false)
    expect(result.error).toContain('modelId')
    expect(listModelPrices(db)).toEqual([])
    const result2 = saveModelPrice(db, { modelId: 'm', inputPerMillion: -1, outputPerMillion: 2 }, 100)
    expect(result2.ok).toBe(false)
    expect(result2.error).toContain('inputPerMillion')
    expect(loadPricingFromDb(db).size).toBe(0)
  })
})
