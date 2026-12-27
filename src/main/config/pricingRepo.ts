import type { DB } from '../db/db'
import type { ModelPrice } from './pricing'
import type { ModelPriceInput, ModelPriceRow } from '../../shared/types'

interface PriceRow {
  model_id: string
  input_per_million: number
  output_per_million: number
  cache_read_per_million: number
  cache_creation_per_million: number
  updated_at: number
}

const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F-\u009F]/

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

function parsePriceField(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) && v >= 0 ? v : null
  if (typeof v === 'string') {
    const s = v.trim()
    if (!s) return null
    const n = Number(s)
    return Number.isFinite(n) && n >= 0 ? n : null
  }
  return null
}

function rowToPrice(row: PriceRow): ModelPriceRow {
  return {
    modelId: row.model_id,
    inputPerMillion: row.input_per_million,
    outputPerMillion: row.output_per_million,
    cacheReadPerMillion: row.cache_read_per_million,
    cacheCreationPerMillion: row.cache_creation_per_million,
    updatedAt: row.updated_at
  }
}

export function loadPricingFromDb(db: DB): Map<string, ModelPrice> {
  const rows = db.prepare('SELECT * FROM model_prices').all() as PriceRow[]
  const map = new Map<string, ModelPrice>()
  for (const row of rows) {
    map.set(row.model_id, {
      inputPerMillion: row.input_per_million,
      outputPerMillion: row.output_per_million,
      cacheReadPerMillion: row.cache_read_per_million,
      cacheCreationPerMillion: row.cache_creation_per_million
    })
  }
  return map
}

export function listModelPrices(db: DB): ModelPriceRow[] {
  const rows = db.prepare('SELECT * FROM model_prices').all() as PriceRow[]
  return rows.map(rowToPrice).sort((a, b) => {
    const al = a.modelId.toLowerCase()
    const bl = b.modelId.toLowerCase()
    if (al !== bl) return al < bl ? -1 : 1
    return a.modelId < b.modelId ? -1 : a.modelId > b.modelId ? 1 : 0
  })
}

export function validateModelPriceInput(
  input: unknown
): { ok: true; value: ModelPriceInput } | { ok: false; error: string } {
  if (!isPlainObject(input)) return { ok: false, error: '参数无效' }

  if (typeof input.modelId !== 'string') return { ok: false, error: 'modelId 必须为字符串' }
  const modelId = input.modelId.trim()
  if (!modelId) return { ok: false, error: 'modelId 不能为空' }
  if (modelId.length > 128) return { ok: false, error: 'modelId 不能超过 128 个字符' }
  if (CONTROL_CHAR_RE.test(modelId)) return { ok: false, error: 'modelId 不能包含控制字符' }

  const inputVal = parsePriceField(input.inputPerMillion)
  if (inputVal === null) return { ok: false, error: 'inputPerMillion 必须为不小于 0 的有限数' }
  const outputVal = parsePriceField(input.outputPerMillion)
  if (outputVal === null) return { ok: false, error: 'outputPerMillion 必须为不小于 0 的有限数' }

  const cacheReadVal = input.cacheReadPerMillion === undefined ? 0 : parsePriceField(input.cacheReadPerMillion)
  if (cacheReadVal === null) return { ok: false, error: 'cacheReadPerMillion 必须为不小于 0 的有限数' }
  const cacheCreationVal =
    input.cacheCreationPerMillion === undefined ? 0 : parsePriceField(input.cacheCreationPerMillion)
  if (cacheCreationVal === null) {
    return { ok: false, error: 'cacheCreationPerMillion 必须为不小于 0 的有限数' }
  }

  return {
    ok: true,
    value: {
      modelId,
      inputPerMillion: inputVal,
      outputPerMillion: outputVal,
      cacheReadPerMillion: cacheReadVal,
      cacheCreationPerMillion: cacheCreationVal
    }
  }
}

export function saveModelPrice(
  db: DB,
  input: unknown,
  now = Date.now()
): { ok: boolean; error?: string; row?: ModelPriceRow } {
  const checked = validateModelPriceInput(input)
  if (!checked.ok) return { ok: false, error: checked.error }
  const v = checked.value
  db.prepare(
    `INSERT INTO model_prices (model_id, input_per_million, output_per_million, cache_read_per_million, cache_creation_per_million, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(model_id) DO UPDATE SET
       input_per_million = excluded.input_per_million,
       output_per_million = excluded.output_per_million,
       cache_read_per_million = excluded.cache_read_per_million,
       cache_creation_per_million = excluded.cache_creation_per_million,
       updated_at = excluded.updated_at`
  ).run(v.modelId, v.inputPerMillion, v.outputPerMillion, v.cacheReadPerMillion, v.cacheCreationPerMillion, now)
  return { ok: true, row: { ...v, updatedAt: now } }
}

export function deleteModelPrice(db: DB, modelId: string): { ok: boolean; error?: string } {
  if (typeof modelId !== 'string') return { ok: false, error: '价格不存在' }
  const id = modelId.trim()
  if (!id) return { ok: false, error: '价格不存在' }
  const info = db.prepare('DELETE FROM model_prices WHERE model_id = ?').run(id)
  if (info.changes === 0) return { ok: false, error: '价格不存在' }
  return { ok: true }
}
