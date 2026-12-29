import type { DB } from './db'
import { DEFAULT_ALERT_RULES, DEFAULT_SETTINGS, DEFAULT_WEBHOOK, SETTINGS_KEY_APP } from '../../shared/defaults'
import type { AlertChannel, AlertRuleConfig, AlertType, AppSettings, WebhookConfig } from '../../shared/types'

export function getSetting<T>(db: DB, key: string, fallback: T): T {
  const r = db.prepare<[string], { value: string }>('SELECT value FROM settings WHERE key = ?').get(key)
  if (!r) return fallback
  try {
    return JSON.parse(r.value) as T
  } catch {
    return fallback
  }
}

export function setSetting(db: DB, key: string, value: unknown): void {
  db.prepare<[string, string]>(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  ).run(key, JSON.stringify(value))
}

function mergeAlertRules(p: Partial<AlertRuleConfig> | undefined): AlertRuleConfig {
  // Always build fresh channel objects so callers never share references with the defaults.
  const channels = {} as Record<AlertType, Record<AlertChannel, boolean>>
  for (const t of Object.keys(DEFAULT_ALERT_RULES.channels) as AlertType[]) {
    channels[t] = { ...DEFAULT_ALERT_RULES.channels[t], ...(p?.channels?.[t] ?? {}) }
  }
  return {
    waitingPermissionMinutes: p?.waitingPermissionMinutes ?? DEFAULT_ALERT_RULES.waitingPermissionMinutes,
    stuckMinutes: p?.stuckMinutes ?? DEFAULT_ALERT_RULES.stuckMinutes,
    dedupeMinutes: p?.dedupeMinutes ?? DEFAULT_ALERT_RULES.dedupeMinutes,
    channels
  }
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

export function mergeSettings(stored: Partial<AppSettings> | undefined): AppSettings {
  const safe: Partial<AppSettings> | undefined = isPlainObject(stored) ? (stored as Partial<AppSettings>) : undefined
  const webhook: WebhookConfig = { ...DEFAULT_WEBHOOK, ...(isPlainObject(safe?.webhook) ? (safe.webhook as Partial<WebhookConfig>) : {}) }
  const recentWorkdirs = Array.isArray(safe?.recentWorkdirs)
    ? safe.recentWorkdirs.filter((x): x is string => typeof x === 'string')
    : [...DEFAULT_SETTINGS.recentWorkdirs]
  const workspaces = Array.isArray(safe?.workspaces)
    ? safe.workspaces.filter((x): x is string => typeof x === 'string')
    : [...DEFAULT_SETTINGS.workspaces]
  return {
    ...DEFAULT_SETTINGS,
    ...safe,
    recentWorkdirs,
    workspaces,
    alertRules: mergeAlertRules(isPlainObject(safe?.alertRules) ? (safe.alertRules as Partial<AlertRuleConfig>) : undefined),
    webhook
  }
}

export function loadAppSettings(db: DB): AppSettings {
  const stored = getSetting<unknown>(db, SETTINGS_KEY_APP, undefined)
  return mergeSettings(isPlainObject(stored) ? (stored as Partial<AppSettings>) : undefined)
}

export function saveAppSettings(db: DB, s: AppSettings): void {
  setSetting(db, SETTINGS_KEY_APP, s)
}
