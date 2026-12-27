import { randomUUID } from 'node:crypto'
import type { DB } from '../db/db'
import type { AgentKind, ProviderInfo, ProviderInput, ProviderSnapshot } from '../../shared/types'
import { AGENT_KINDS, isAgentKind } from '../../shared/defaults'
import {
  buildProviderConfig,
  extractModels,
  extractProviderFields,
  inferDefaultModel,
  maskSecrets,
  validateProviderInput
} from './providerConfig'

interface ProviderRow {
  id: string
  agent: string
  name: string
  default_model: string | null
  settings_config: string
  cost_multiplier: number
  is_default: number
  sort_order: number
  created_at: number
  updated_at: number
}

const AGENT_ORDER: Map<string, number> = new Map(AGENT_KINDS.map((a, i) => [a, i]))

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

function parseSettingsConfigText(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    return isPlainObject(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

function normalizeMultiplier(v: unknown): number {
  const n = Number(v)
  return Number.isFinite(n) && n > 0 ? n : 1
}

function rowToProvider(row: ProviderRow): ProviderInfo | null {
  if (!isAgentKind(row.agent)) return null
  const agent = row.agent
  const raw = parseSettingsConfigText(row.settings_config)
  const fields = extractProviderFields(agent, raw, row.id)
  return {
    id: row.id,
    appType: agent,
    name: row.name,
    settingsConfig: raw,
    category: null,
    websiteUrl: null,
    notes: null,
    costMultiplier: normalizeMultiplier(row.cost_multiplier),
    isCurrent: row.is_default === 1,
    endpoints: [],
    models: extractModels(agent, raw),
    defaultModel: row.default_model ?? inferDefaultModel(agent, raw),
    baseUrl: fields.baseUrl,
    hasApiKey: fields.hasApiKey,
    api: fields.api,
    npm: fields.npm
  }
}

function sortRows(rows: ProviderRow[]): ProviderRow[] {
  return rows.slice().sort((a, b) => {
    const ao = AGENT_ORDER.get(a.agent) ?? Number.MAX_SAFE_INTEGER
    const bo = AGENT_ORDER.get(b.agent) ?? Number.MAX_SAFE_INTEGER
    if (ao !== bo) return ao - bo
    if (a.sort_order !== b.sort_order) return a.sort_order - b.sort_order
    if (a.created_at !== b.created_at) return a.created_at - b.created_at
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
  })
}

export function loadProviderSnapshot(db: DB, now = Date.now()): ProviderSnapshot {
  const rows = db.prepare('SELECT * FROM providers').all() as ProviderRow[]
  const providers: ProviderInfo[] = []
  for (const row of sortRows(rows)) {
    const provider = rowToProvider(row)
    if (provider) providers.push(provider)
  }
  const defaults: Record<AgentKind, string | null> = { claude: null, codex: null, opencode: null, pi: null }
  for (const p of providers) {
    if (p.isCurrent && defaults[p.appType] === null) defaults[p.appType] = p.id
  }
  return { fetchedAt: now, fromCache: false, providers, defaults }
}

export function redactProvider(provider: ProviderInfo): ProviderInfo {
  return {
    ...provider,
    settingsConfig: {},
    maskedConfig: maskSecrets(provider.appType, provider.settingsConfig)
  }
}

export function redactSnapshot(snapshot: ProviderSnapshot): ProviderSnapshot {
  return {
    ...snapshot,
    providers: snapshot.providers.map(redactProvider),
    defaults: { ...snapshot.defaults }
  }
}

export function getProviderRaw(db: DB, id: string): ProviderInfo | null {
  if (typeof id !== 'string' || !id) return null
  const row = db.prepare('SELECT * FROM providers WHERE id = ?').get(id) as ProviderRow | undefined
  if (!row) return null
  return rowToProvider(row)
}

/** 保存前的原始行快照，用于默认 Provider 写全局失败时回滚（不触碰 is_default/sort_order/created_at）。 */
export interface ProviderRowState {
  id: string
  name: string
  defaultModel: string | null
  settingsConfig: string
  costMultiplier: number
  updatedAt: number
}

export function getProviderRowState(db: DB, id: string): ProviderRowState | null {
  if (typeof id !== 'string' || !id) return null
  const row = db.prepare('SELECT * FROM providers WHERE id = ?').get(id) as ProviderRow | undefined
  if (!row) return null
  return {
    id: row.id,
    name: row.name,
    defaultModel: row.default_model,
    settingsConfig: row.settings_config,
    costMultiplier: row.cost_multiplier,
    updatedAt: row.updated_at
  }
}

export function restoreProviderRowState(db: DB, state: ProviderRowState): void {
  db.prepare(
    'UPDATE providers SET name = ?, default_model = ?, settings_config = ?, cost_multiplier = ?, updated_at = ? WHERE id = ?'
  ).run(
    state.name,
    state.defaultModel,
    state.settingsConfig,
    state.costMultiplier,
    state.updatedAt,
    state.id
  )
}

export interface SaveProviderResult {
  ok: boolean
  error?: string
  provider?: ProviderInfo
}

export function saveProvider(db: DB, input: ProviderInput, now = Date.now()): SaveProviderResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, error: '参数无效' }
  if (!isAgentKind(input.agent)) return { ok: false, error: 'agent 无效' }
  const validationError = validateProviderInput(input)
  if (validationError) return { ok: false, error: validationError }

  let existingRow: ProviderRow | undefined
  if (input.id !== undefined) {
    if (typeof input.id !== 'string' || !input.id) return { ok: false, error: 'Provider 不存在' }
    existingRow = db.prepare('SELECT * FROM providers WHERE id = ?').get(input.id) as ProviderRow | undefined
    if (!existingRow || existingRow.agent !== input.agent) return { ok: false, error: 'Provider 不存在' }
  }

  const id = existingRow ? existingRow.id : randomUUID()
  const existingRaw = existingRow ? parseSettingsConfigText(existingRow.settings_config) : null
  const name = input.name.trim()
  const firstListedModel = (input.models ?? []).map((m) => m.trim()).filter(Boolean)[0] ?? ''
  const defaultModel =
    input.defaultModel !== undefined
      ? input.defaultModel.trim() || firstListedModel || null
      : existingRow
        ? existingRow.default_model ?? null
        : null
  const configInput: ProviderInput =
    input.defaultModel !== undefined ? { ...input, defaultModel: defaultModel ?? '' } : input
  const settingsConfig = buildProviderConfig({
    agent: input.agent,
    id,
    name,
    existing: existingRaw,
    input: configInput
  })
  const costMultiplier =
    input.costMultiplier !== undefined
      ? input.costMultiplier
      : existingRow
        ? normalizeMultiplier(existingRow.cost_multiplier)
        : 1
  const settingsJson = JSON.stringify(settingsConfig)

  db.transaction(() => {
    if (existingRow) {
      db.prepare(
        'UPDATE providers SET name = ?, default_model = ?, settings_config = ?, cost_multiplier = ?, updated_at = ? WHERE id = ?'
      ).run(name, defaultModel, settingsJson, costMultiplier, now, id)
    } else {
      const maxRow = db.prepare('SELECT MAX(sort_order) AS m FROM providers WHERE agent = ?').get(input.agent) as
        | { m: number | null }
        | undefined
      const sortOrder = maxRow && typeof maxRow.m === 'number' ? maxRow.m + 1 : 0
      db.prepare(
        `INSERT INTO providers (id, agent, name, default_model, settings_config, cost_multiplier, is_default, sort_order, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`
      ).run(id, input.agent, name, defaultModel, settingsJson, costMultiplier, sortOrder, now, now)
    }
  })()

  const provider = getProviderRaw(db, id)
  if (!provider) return { ok: false, error: 'Provider 不存在' }
  return { ok: true, provider }
}

export function deleteProvider(db: DB, id: string): { ok: boolean; error?: string } {
  if (typeof id !== 'string' || !id) return { ok: false, error: 'Provider 不存在' }
  const info = db.prepare('DELETE FROM providers WHERE id = ?').run(id)
  if (info.changes === 0) return { ok: false, error: 'Provider 不存在' }
  return { ok: true }
}

export function setDefaultProviderId(
  db: DB,
  agent: AgentKind,
  providerId: string | null
): { ok: boolean; error?: string } {
  if (!isAgentKind(agent)) return { ok: false, error: 'agent 无效' }
  if (providerId !== null) {
    if (typeof providerId !== 'string' || !providerId) return { ok: false, error: 'Provider 不存在' }
    const row = db.prepare('SELECT id, agent FROM providers WHERE id = ?').get(providerId) as
      | { id: string; agent: string }
      | undefined
    if (!row || row.agent !== agent) return { ok: false, error: 'Provider 不存在' }
  }
  db.transaction(() => {
    if (providerId === null) {
      db.prepare('UPDATE providers SET is_default = 0 WHERE agent = ?').run(agent)
    } else {
      db.prepare('UPDATE providers SET is_default = CASE WHEN id = ? THEN 1 ELSE 0 END WHERE agent = ?').run(
        providerId,
        agent
      )
    }
  })()
  return { ok: true }
}
