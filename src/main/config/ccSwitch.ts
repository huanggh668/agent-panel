import fs from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3'
import type { DB } from '../db/db'
import { getSetting, setSetting } from '../db/settingsRepo'
import { AGENT_KINDS, SETTINGS_KEY_CCSWITCH } from '../../shared/defaults'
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

function firstNonEmptyModel(v: Record<string, unknown>): string | null {
  for (const key of ['id', 'name', 'model']) {
    const raw = v[key]
    if (typeof raw === 'string' && raw.trim()) return raw.trim()
  }
  return null
}

/** 收集模型 id：支持字符串、字符串/对象数组（id|model|name）以及普通对象键。 */
function collectModelIds(value: unknown, out: Set<string>): void {
  if (typeof value === 'string') {
    const t = value.trim()
    if (t) out.add(t)
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      if (typeof item === 'string') {
        const t = item.trim()
        if (t) out.add(t)
      } else if (isPlainObject(item)) {
        const id = firstNonEmptyModel(item)
        if (id) out.add(id)
      }
    }
    return
  }
  if (isPlainObject(value)) {
    for (const key of Object.keys(value)) {
      const t = key.trim()
      if (t) out.add(t)
    }
  }
}

function parseConfigRecord(v: unknown): Record<string, unknown> | null {
  if (isPlainObject(v)) return v
  if (typeof v === 'string') {
    try {
      const parsed: unknown = JSON.parse(v)
      return isPlainObject(parsed) ? parsed : null
    } catch {
      return null
    }
  }
  return null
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

export function extractModels(appType: AgentKind, cfg: Record<string, unknown>): string[] {
  const out = new Set<string>()
  if (appType === 'claude') {
    const env = isPlainObject(cfg.env) ? cfg.env : {}
    for (const [k, v] of Object.entries(env)) {
      if (typeof v === 'string' && v && k.endsWith('_MODEL')) out.add(v)
    }
  } else if (appType === 'codex') {
    const catalog = cfg.modelCatalog as { models?: { model?: unknown }[] } | undefined
    for (const m of Array.isArray(catalog?.models) ? catalog.models : []) {
      if (m && typeof m.model === 'string' && m.model) out.add(m.model)
    }
    const config = typeof cfg.config === 'string' ? cfg.config : ''
    const match = config.match(/^\s*model\s*=\s*(?:"([^"]+)"|'([^']+)')/m)
    const model = match ? match[1] ?? match[2] : null
    if (model) out.add(model)
  } else if (appType === 'pi') {
    collectModelIds(cfg.models, out)
    if (isPlainObject(cfg.providers)) {
      for (const [key, p] of Object.entries(cfg.providers)) {
        if (!isPlainObject(p)) continue
        const ids = new Set<string>()
        collectModelIds(p.models, ids)
        const prefix = key.trim()
        for (const id of ids) {
          // 多 provider map 下需用 `<key>/<id>` 标识归属；单 provider cfg.models 仍为裸 id
          out.add(!prefix || id.startsWith(`${prefix}/`) ? id : `${prefix}/${id}`)
        }
      }
    }
  } else {
    // opencode：尽力解析内联配置（JSON 字符串或对象）及 cfg 自身的 provider/models/model
    const sources: Record<string, unknown>[] = []
    const embedded = parseConfigRecord(cfg.config)
    if (embedded) sources.push(embedded)
    sources.push(cfg)
    for (const src of sources) {
      if (isPlainObject(src.provider)) {
        for (const [key, p] of Object.entries(src.provider)) {
          if (!isPlainObject(p)) continue
          const ids = new Set<string>()
          collectModelIds(p.models, ids)
          const prefix = key.trim()
          for (const id of ids) {
            // provider 下的模型需带 `<key>/` 前缀；仅当已以 `<key>/` 开头时原样保留
            out.add(!prefix || id.startsWith(`${prefix}/`) ? id : `${prefix}/${id}`)
          }
        }
      }
      collectModelIds(src.models, out)
      if (typeof src.model === 'string' && src.model.trim()) out.add(src.model.trim())
    }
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
