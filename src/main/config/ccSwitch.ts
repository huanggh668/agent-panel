import fs from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3'
import type { DB } from '../db/db'
import { getSetting, setSetting } from '../db/settingsRepo'
import { SETTINGS_KEY_CCSWITCH } from '../../shared/defaults'
import type { AgentKind, ProviderInfo, ProviderSnapshot } from '../../shared/types'

interface ProviderRow {
  id: string
  app_type: string
  name: string
  settings_config: string | null
  website_url: string | null
  category: string | null
  notes: string | null
  cost_multiplier: string | number | null
  is_current: number | null
}

interface EndpointRow {
  provider_id: string
  app_type: string | null
  url: string
}

const AGENTS: AgentKind[] = ['claude', 'codex']

function parseJsonObject(raw: string | null): Record<string, unknown> {
  if (!raw) return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

export function extractModels(appType: AgentKind, cfg: Record<string, unknown>): string[] {
  const out = new Set<string>()
  if (appType === 'claude') {
    const env = (cfg.env && typeof cfg.env === 'object' ? cfg.env : {}) as Record<string, unknown>
    for (const [k, v] of Object.entries(env)) {
      if (typeof v === 'string' && v && k.endsWith('_MODEL') && !k.endsWith('_NAME')) out.add(v)
    }
  } else {
    const catalog = cfg.modelCatalog as { models?: { model?: unknown }[] } | undefined
    for (const m of Array.isArray(catalog?.models) ? catalog.models : []) {
      if (m && typeof m.model === 'string' && m.model) out.add(m.model)
    }
    const config = typeof cfg.config === 'string' ? cfg.config : ''
    const match = config.match(/^\s*model\s*=\s*"([^"]+)"/m)
    if (match) out.add(match[1])
  }
  return [...out]
}

export function readProviderSnapshot(ccSwitchDir: string, now = Date.now()): ProviderSnapshot {
  const dbFile = path.join(ccSwitchDir, 'cc-switch.db')
  if (!fs.existsSync(dbFile)) throw new Error(`cc-switch 数据库不存在: ${dbFile}`)
  const db = new Database(dbFile, { readonly: true, fileMustExist: true })
  try {
    db.pragma('busy_timeout = 1000')
    let settings: Record<string, unknown> = {}
    try {
      const parsed: unknown = JSON.parse(fs.readFileSync(path.join(ccSwitchDir, 'settings.json'), 'utf8'))
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) settings = parsed as Record<string, unknown>
    } catch {
      settings = {}
    }
    const defaults: Record<AgentKind, string | null> = {
      claude: typeof settings.currentProviderClaude === 'string' ? settings.currentProviderClaude : null,
      codex: typeof settings.currentProviderCodex === 'string' ? settings.currentProviderCodex : null
    }
    const rows = db
      .prepare("SELECT * FROM providers WHERE app_type IN ('claude','codex')")
      .all() as ProviderRow[]
    const eps = db.prepare('SELECT provider_id, app_type, url FROM provider_endpoints').all() as EndpointRow[]
    const providers: ProviderInfo[] = rows.map((r) => {
      const cfg = parseJsonObject(r.settings_config)
      const appType = r.app_type as AgentKind
      const isCurrent = defaults[appType] ? defaults[appType] === r.id : !!r.is_current
      const mult = Number(r.cost_multiplier)
      return {
        id: r.id,
        appType,
        name: r.name,
        settingsConfig: cfg,
        category: r.category ?? null,
        websiteUrl: r.website_url ?? null,
        notes: r.notes ?? null,
        costMultiplier: Number.isFinite(mult) && mult > 0 ? mult : 1,
        isCurrent,
        endpoints: eps.filter((e) => e.provider_id === r.id && (!e.app_type || e.app_type === appType)).map((e) => e.url),
        models: extractModels(appType, cfg)
      }
    })
    for (const app of AGENTS) {
      if (!defaults[app]) defaults[app] = providers.find((p) => p.appType === app && p.isCurrent)?.id ?? null
    }
    return { fetchedAt: now, fromCache: false, providers, defaults }
  } finally {
    db.close()
  }
}

export function loadProviderSnapshot(db: DB, ccSwitchDir: string, now = Date.now()): ProviderSnapshot {
  try {
    const snap = readProviderSnapshot(ccSwitchDir, now)
    setSetting(db, SETTINGS_KEY_CCSWITCH, snap)
    return snap
  } catch {
    const cached = getSetting<ProviderSnapshot | null>(db, SETTINGS_KEY_CCSWITCH, null)
    if (cached) return { ...cached, fromCache: true }
    return { fetchedAt: 0, fromCache: true, providers: [], defaults: { claude: null, codex: null } }
  }
}
