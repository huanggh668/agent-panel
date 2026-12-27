import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import Database from 'better-sqlite3'
import type { DB } from '../db/db'
import { getSetting, setSetting } from '../db/settingsRepo'
import { AGENT_KINDS, isAgentKind } from '../../shared/defaults'
import type { AgentKind } from '../../shared/types'
import { parsePricing, type ModelPrice } from './pricing'

export const CCSWITCH_MIGRATED_KEY = 'ccswitch_migrated'

const DEFAULT_SETTING_KEYS: Record<AgentKind, string> = {
  claude: 'currentProviderClaude',
  codex: 'currentProviderCodex',
  opencode: 'currentProviderOpenCode',
  pi: 'currentProviderPi'
}

export interface EnsureCcSwitchMigratedResult {
  imported: boolean
  providers: number
  prices: number
  error?: string
}

interface NormalizedCcProvider {
  ccId: string
  rowIndex: number
  agent: AgentKind
  name: string
  settingsConfig: string
  costMultiplier: number
  isCurrent: boolean
  sortOrder: number
}

interface CcSwitchImportData {
  providers: NormalizedCcProvider[]
  defaultRowIndexes: Set<number>
  prices: Map<string, ModelPrice>
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

function readJsonFile(file: string): unknown {
  try {
    if (!fs.existsSync(file)) return null
    const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')
    return JSON.parse(text)
  } catch {
    return null
  }
}

function normalizeCcId(v: unknown): string | null {
  if (typeof v === 'string' && v.length > 0) return v
  if (typeof v === 'number' && Number.isFinite(v)) return String(v)
  return null
}

function parseSortIndex(v: unknown, fallback: number): number {
  if (typeof v === 'number' && Number.isFinite(v)) return v
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v)
    if (Number.isFinite(n)) return n
  }
  return fallback
}

function normalizeSettingsConfig(v: unknown): string {
  if (typeof v === 'string') return v
  if (isPlainObject(v) || Array.isArray(v)) {
    try {
      return JSON.stringify(v)
    } catch {
      return '{}'
    }
  }
  return '{}'
}

function readCcSwitchData(ccSwitchDir: string, dbFile: string): CcSwitchImportData {
  let rawRows: Record<string, unknown>[] = []
  const ccDb = new Database(dbFile, { readonly: true, fileMustExist: true })
  try {
    ccDb.pragma('busy_timeout = 1000')
    rawRows = ccDb
      .prepare("SELECT * FROM providers WHERE app_type IN ('claude','codex','opencode','pi')")
      .all() as Record<string, unknown>[]
  } finally {
    ccDb.close()
  }

  const providers: NormalizedCcProvider[] = []
  rawRows.forEach((row, index) => {
    if (!isAgentKind(row.app_type)) return
    const ccId = normalizeCcId(row.id)
    if (ccId === null) return
    const mult = Number(row.cost_multiplier)
    const isCurrent = row.is_current === true || row.is_current === 1 || row.is_current === '1'
    providers.push({
      ccId,
      rowIndex: index,
      agent: row.app_type,
      name: typeof row.name === 'string' ? row.name : '',
      settingsConfig: normalizeSettingsConfig(row.settings_config),
      costMultiplier: Number.isFinite(mult) && mult > 0 ? mult : 1,
      isCurrent,
      sortOrder: parseSortIndex(row.sort_index, index)
    })
  })

  const settingsRaw = readJsonFile(path.join(ccSwitchDir, 'settings.json'))
  const settings = isPlainObject(settingsRaw) ? settingsRaw : {}

  const defaultRowIndexes = new Set<number>()
  for (const agent of AGENT_KINDS) {
    const agentRows = providers.filter((p) => p.agent === agent)
    if (agentRows.length === 0) continue
    const configured = settings[DEFAULT_SETTING_KEYS[agent]]
    let chosen: NormalizedCcProvider | undefined
    if (typeof configured === 'string' && configured) {
      chosen = agentRows.find((p) => p.ccId === configured)
    }
    if (!chosen) chosen = agentRows.find((p) => p.isCurrent)
    if (chosen) defaultRowIndexes.add(chosen.rowIndex)
  }

  const pricingRaw = readJsonFile(path.join(ccSwitchDir, 'model-pricing.json'))
  const prices = pricingRaw ? parsePricing(pricingRaw) : new Map<string, ModelPrice>()

  return { providers, defaultRowIndexes, prices }
}

function safeErrorMessage(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err)
  return `导入 cc-switch 配置失败：${msg.slice(0, 300)}`
}

function markMigrated(db: DB): void {
  try {
    setSetting(db, CCSWITCH_MIGRATED_KEY, '1')
  } catch {
    // 迁移标记写入失败不影响本次导入结果，也不抛出
  }
}

export function ensureCcSwitchMigrated(
  db: DB,
  ccSwitchDir: string,
  now = Date.now()
): EnsureCcSwitchMigratedResult {
  let alreadyMigrated = false
  try {
    alreadyMigrated = Boolean(getSetting<unknown>(db, CCSWITCH_MIGRATED_KEY, null))
  } catch {
    alreadyMigrated = false
  }
  // 已迁移：直接 no-op，不访问 cc-switch，也不写 DB
  if (alreadyMigrated) return { imported: false, providers: 0, prices: 0 }

  try {
    const existing = db.prepare('SELECT COUNT(*) AS c FROM providers').get() as { c: number } | undefined
    if (existing && existing.c > 0) {
      // 已有面板 Provider 数据：不导入，避免覆盖用户配置
      markMigrated(db)
      return { imported: false, providers: 0, prices: 0 }
    }

    const dbFile = path.join(ccSwitchDir, 'cc-switch.db')
    if (!fs.existsSync(dbFile)) {
      // 无 cc-switch 数据库属于确定无需导入的情形，写标记避免每次启动重复检查
      markMigrated(db)
      return { imported: false, providers: 0, prices: 0 }
    }

    // 读取 cc-switch 在事务外完成，避免长时间持有写锁
    const data = readCcSwitchData(ccSwitchDir, dbFile)
    if (data.providers.length === 0 && data.prices.size === 0) {
      markMigrated(db)
      return { imported: false, providers: 0, prices: 0 }
    }

    const existingProviderIds = new Set<string>()
    for (const row of db.prepare('SELECT id FROM providers').all() as { id: string }[]) {
      existingProviderIds.add(row.id)
    }
    const idCounts = new Map<string, number>()
    for (const p of data.providers) idCounts.set(p.ccId, (idCounts.get(p.ccId) ?? 0) + 1)

    const counts = db.transaction(() => {
      const insertProvider = db.prepare(
        `INSERT INTO providers (id, agent, name, default_model, settings_config, cost_multiplier, is_default, sort_order, created_at, updated_at)
         VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?)`
      )
      const inserted: { row: NormalizedCcProvider; newId: string }[] = []
      let providerCount = 0
      for (const p of data.providers) {
        // 唯一且不冲突的 cc-switch id 保留原值，便于历史任务 provider_id 直接对应
        const keepOldId = !existingProviderIds.has(p.ccId) && (idCounts.get(p.ccId) ?? 0) === 1
        const newId = keepOldId ? p.ccId : randomUUID()
        insertProvider.run(
          newId,
          p.agent,
          p.name,
          p.settingsConfig,
          p.costMultiplier,
          data.defaultRowIndexes.has(p.rowIndex) ? 1 : 0,
          p.sortOrder,
          now,
          now
        )
        inserted.push({ row: p, newId })
        providerCount += 1
      }

      // 先插 providers 再按 agent 把旧 id 的历史任务指向新 id（保留的行无需改动）
      const remapTasks = db.prepare(
        'UPDATE tasks SET provider_id = ?, provider_name = ? WHERE provider_id = ? AND agent = ?'
      )
      for (const { row, newId } of inserted) {
        if (newId !== row.ccId) remapTasks.run(newId, row.name, row.ccId, row.agent)
      }

      const insertPrice = db.prepare(
        `INSERT OR IGNORE INTO model_prices (model_id, input_per_million, output_per_million, cache_read_per_million, cache_creation_per_million, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      let priceCount = 0
      for (const [modelId, price] of data.prices) {
        const info = insertPrice.run(
          modelId,
          price.inputPerMillion,
          price.outputPerMillion,
          price.cacheReadPerMillion,
          price.cacheCreationPerMillion,
          now
        )
        priceCount += info.changes
      }
      return { providerCount, priceCount }
    })()

    markMigrated(db)
    return {
      imported: counts.providerCount > 0 || counts.priceCount > 0,
      providers: counts.providerCount,
      prices: counts.priceCount
    }
  } catch (err) {
    // 读取/写入异常（锁定、损坏、缺表等）不写迁移标记，下次启动可重试
    return { imported: false, providers: 0, prices: 0, error: safeErrorMessage(err) }
  }
}
