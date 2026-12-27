import fs from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3'
import type { DB } from '../db/db'
import { getSetting, setSetting } from '../db/settingsRepo'
import { AGENT_KINDS, SETTINGS_KEY_CCSWITCH } from '../../shared/defaults'
import type { AgentKind, ProviderInfo, ProviderSnapshot } from '../../shared/types'
import { extractModels } from './providerConfig'

export { extractModels }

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

const AGENTS: AgentKind[] = [...AGENT_KINDS]
const DEFAULT_SETTING_KEYS: Record<AgentKind, string> = {
  claude: 'currentProviderClaude',
  codex: 'currentProviderCodex',
  opencode: 'currentProviderOpenCode',
  pi: 'currentProviderPi'
}

function emptyDefaults(): Record<AgentKind, string | null> {
  return { claude: null, codex: null, opencode: null, pi: null }
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

function parseJsonObject(raw: string | null): Record<string, unknown> {
  if (!raw) return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    return isPlainObject(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

function emptySnapshot(): ProviderSnapshot {
  return { fetchedAt: 0, fromCache: true, providers: [], defaults: emptyDefaults() }
}

function isValidSnapshot(v: unknown): v is ProviderSnapshot {
  if (!isPlainObject(v)) return false
  if (typeof v.fetchedAt !== 'number' || !Number.isFinite(v.fetchedAt)) return false
  if (!Array.isArray(v.providers)) return false
  if (!isPlainObject(v.defaults)) return false
  const d = v.defaults
  for (const app of AGENTS) {
    if (!(app in d)) return false
    const val = d[app]
    if (val !== null && typeof val !== 'string') return false
  }
  return true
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
      if (isPlainObject(parsed)) settings = parsed
    } catch {
      settings = {}
    }
    const configured = emptyDefaults()
    for (const app of AGENTS) {
      const raw = settings[DEFAULT_SETTING_KEYS[app]]
      configured[app] = typeof raw === 'string' ? raw : null
    }
    const rows = db
      .prepare("SELECT * FROM providers WHERE app_type IN ('claude','codex','opencode','pi')")
      .all() as ProviderRow[]
    const eps = db.prepare('SELECT provider_id, app_type, url FROM provider_endpoints').all() as EndpointRow[]
    // Only honour a configured default when it still exists for that agent;
    // otherwise fall back to the per-row is_current flag below.
    const validDefaults = emptyDefaults()
    for (const app of AGENTS) {
      const wanted = configured[app]
      if (wanted && rows.some((r) => r.app_type === app && r.id === wanted)) validDefaults[app] = wanted
    }
    const providers: ProviderInfo[] = rows.map((r) => {
      const cfg = parseJsonObject(r.settings_config)
      const appType = r.app_type as AgentKind
      const isCurrent = validDefaults[appType] ? validDefaults[appType] === r.id : !!r.is_current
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
    const defaults = emptyDefaults()
    for (const app of AGENTS) {
      defaults[app] = validDefaults[app] ?? providers.find((p) => p.appType === app && p.isCurrent)?.id ?? null
    }
    return { fetchedAt: now, fromCache: false, providers, defaults }
  } finally {
    db.close()
  }
}

function loadCachedSnapshot(db: DB): ProviderSnapshot {
  try {
    const cached = getSetting<unknown>(db, SETTINGS_KEY_CCSWITCH, null)
    if (isValidSnapshot(cached)) return { ...cached, fromCache: true }
  } catch (err) {
    console.warn('[ccSwitch] 读取快照缓存失败:', err)
  }
  return emptySnapshot()
}

export function loadProviderSnapshot(db: DB, ccSwitchDir: string, now = Date.now()): ProviderSnapshot {
  let snap: ProviderSnapshot
  try {
    snap = readProviderSnapshot(ccSwitchDir, now)
  } catch {
    return loadCachedSnapshot(db)
  }
  try {
    setSetting(db, SETTINGS_KEY_CCSWITCH, snap)
  } catch (err) {
    // A cache write failure must not discard a successfully read live snapshot.
    console.warn('[ccSwitch] 写入快照缓存失败:', err)
  }
  return snap
}

/**
 * Strip provider credentials (env / auth) from a snapshot before returning it
 * across the IPC boundary. Pure: the input snapshot is left untouched.
 */
export function redactSnapshot(snapshot: ProviderSnapshot): ProviderSnapshot {
  return {
    ...snapshot,
    providers: snapshot.providers.map((p) => ({ ...p, settingsConfig: {} })),
    defaults: { ...snapshot.defaults }
  }
}
