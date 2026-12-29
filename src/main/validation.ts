import { AGENT_META, DEFAULT_ALERT_RULES, DEFAULT_WEBHOOK, isAgentKind } from '../shared/defaults'
import { isThemeId, normalizeTheme } from '../shared/themes'
import type {
  AlertChannel,
  AlertRuleConfig,
  AlertType,
  AppSettings,
  NewTaskInput,
  WebhookConfig
} from '../shared/types'

const ALERT_TYPES: AlertType[] = ['interrupted', 'waiting_timeout', 'failed', 'stuck', 'completed']
const ALERT_CHANNELS: AlertChannel[] = ['toast', 'tray', 'sound', 'webhook']
const WEBHOOK_TYPES: Array<WebhookConfig['type']> = ['dingtalk', 'feishu', 'wecom', null]

const MAX_TASKS_PER_CREATE = 100
export const MAX_PROMPT_LENGTH = 20_000
const MAX_WORKDIR_LENGTH = 1024
const MAX_PROVIDER_ID_LENGTH = 128
const MAX_TITLE_LENGTH = 200
const MAX_MODEL_LENGTH = 200
const MAX_WEBHOOK_URL_LENGTH = 2048
const MAX_WEBHOOK_SECRET_LENGTH = 512
const MAX_WORKSPACES = 20
export const MAX_WORKSPACES_LENGTH = 1024
const MAX_TERMINAL_DATA_LENGTH = 256 * 1024
const SAFE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/
const PROVIDER_ID_RE = /^[^\x00-\x1f]{1,128}$/
const WEBHOOK_URL_RE = /^https?:\/\//i

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

/** 仅接受有限 number，四舍五入后夹紧到 [min, max]；否则返回 fallback。 */
export function clampInt(v: unknown, min: number, max: number, fallback: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback
  return Math.min(max, Math.max(min, Math.round(v)))
}

function boolOr(v: unknown, fallback: boolean): boolean {
  return typeof v === 'boolean' ? v : fallback
}

function isValidWebhookUrl(v: string): boolean {
  return v === '' || (v.length <= MAX_WEBHOOK_URL_LENGTH && WEBHOOK_URL_RE.test(v))
}

function sanitizeChannels(raw: unknown, prev: AlertRuleConfig['channels']): AlertRuleConfig['channels'] {
  const rawChannels = isPlainObject(raw) ? raw : {}
  const channels = {} as AlertRuleConfig['channels']
  for (const t of ALERT_TYPES) {
    const rawType = isPlainObject(rawChannels[t]) ? (rawChannels[t] as Record<string, unknown>) : {}
    const prevType = isPlainObject(prev?.[t]) ? prev[t] : DEFAULT_ALERT_RULES.channels[t]
    const out = {} as Record<AlertChannel, boolean>
    for (const ch of ALERT_CHANNELS) {
      const prevVal = typeof prevType?.[ch] === 'boolean' ? prevType[ch] : DEFAULT_ALERT_RULES.channels[t][ch]
      out[ch] = boolOr(rawType[ch], prevVal)
    }
    channels[t] = out
  }
  return channels
}

function sanitizeAlertRules(raw: unknown, prev: AlertRuleConfig): AlertRuleConfig {
  const rawRules = isPlainObject(raw) ? raw : {}
  const prevRules: AlertRuleConfig = isPlainObject(prev) ? prev : DEFAULT_ALERT_RULES
  return {
    waitingPermissionMinutes: clampInt(rawRules.waitingPermissionMinutes, 1, 120, prevRules.waitingPermissionMinutes),
    stuckMinutes: clampInt(rawRules.stuckMinutes, 1, 240, prevRules.stuckMinutes),
    dedupeMinutes: clampInt(rawRules.dedupeMinutes, 1, 240, prevRules.dedupeMinutes),
    channels: sanitizeChannels(isPlainObject(raw) ? raw.channels : undefined, prevRules.channels)
  }
}

function sanitizeWebhookField(raw: unknown, prev: WebhookConfig): WebhookConfig {
  const prevWebhook: WebhookConfig = isPlainObject(prev) ? prev : DEFAULT_WEBHOOK
  const rawWebhook = isPlainObject(raw) ? raw : {}
  const rawType = rawWebhook.type
  const type: WebhookConfig['type'] = WEBHOOK_TYPES.includes(rawType as WebhookConfig['type'])
    ? (rawType as WebhookConfig['type'])
    : prevWebhook.type
  const rawUrl = rawWebhook.url
  const url =
    typeof rawUrl === 'string' && isValidWebhookUrl(rawUrl) ? rawUrl : prevWebhook.url
  const rawSecret = rawWebhook.secret
  const secret =
    typeof rawSecret === 'string' && rawSecret.length <= MAX_WEBHOOK_SECRET_LENGTH
      ? rawSecret
      : prevWebhook.secret
  return { type, url, secret }
}

/** 清洗工作区列表：忽略非字符串/空串/含控制字符/超长项，去重后最多 20 项。 */
export function sanitizeWorkspaces(raw: unknown, prev: string[]): string[] {
  if (!Array.isArray(raw)) return [...prev]
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (out.length >= MAX_WORKSPACES) break
    if (typeof item !== 'string') continue
    const trimmed = item.trim()
    if (!trimmed || trimmed.length > MAX_WORKSPACES_LENGTH) continue
    if (/[\u0000-\u001F\u007F-\u009F]/.test(trimmed)) continue
    if (seen.has(trimmed)) continue
    seen.add(trimmed)
    out.push(trimmed)
  }
  return out
}

/**
 * 主进程边界清洗渲染层提交的设置。
 * recentWorkdirs 由主进程维护，始终保留 prev 中的值，避免渲染层旧设置回退刚创建的目录。
 */
export function sanitizeSettings(input: unknown, prev: AppSettings): AppSettings {
  if (!isPlainObject(input)) return prev
  const prevRules = isPlainObject(prev.alertRules) ? prev.alertRules : DEFAULT_ALERT_RULES
  return {
    maxConcurrent: clampInt(input.maxConcurrent, 1, 20, prev.maxConcurrent),
    closeToTray: boolOr(input.closeToTray, prev.closeToTray),
    launchOnStartup: boolOr(input.launchOnStartup, prev.launchOnStartup),
    soundEnabled: boolOr(input.soundEnabled, prev.soundEnabled),
    theme: isThemeId(input.theme) ? input.theme : normalizeTheme(prev.theme),
    claudeHooksMode:
      input.claudeHooksMode === 'flag' || input.claudeHooksMode === 'global'
        ? input.claudeHooksMode
        : prev.claudeHooksMode,
    recentWorkdirs: [...prev.recentWorkdirs],
    workspaces: sanitizeWorkspaces(input.workspaces, prev.workspaces ?? []),
    alertRules: sanitizeAlertRules(input.alertRules, prevRules),
    webhook: sanitizeWebhookField(input.webhook, prev.webhook)
  }
}

function validateOptionalText(
  value: unknown,
  field: string,
  maxLength: number
): { ok: true; value: string | undefined } | { ok: false; error: string } {
  if (value === undefined) return { ok: true, value: undefined }
  if (typeof value !== 'string') return { ok: false, error: `${field} 必须为字符串` }
  const trimmed = value.trim()
  if (trimmed.length === 0) return { ok: false, error: `${field} 不能为空` }
  if (trimmed.length > maxLength) return { ok: false, error: `${field} 长度不能超过 ${maxLength}` }
  return { ok: true, value: trimmed }
}

export type TaskInputsValidation =
  | { ok: true; inputs: NewTaskInput[] }
  | { ok: false; error: string }

/** 校验并规范化批量创建任务的入参。 */
export function validateTaskInputs(raw: unknown): TaskInputsValidation {
  if (!Array.isArray(raw)) return { ok: false, error: '任务列表格式无效' }
  if (raw.length > MAX_TASKS_PER_CREATE) {
    return { ok: false, error: `一次最多创建 ${MAX_TASKS_PER_CREATE} 条任务` }
  }
  const inputs: NewTaskInput[] = []
  for (let i = 0; i < raw.length; i++) {
    const fail = (msg: string): TaskInputsValidation => ({ ok: false, error: `第 ${i + 1} 条任务：${msg}` })
    const item = raw[i]
    if (!isPlainObject(item)) return fail('格式无效')
    if (typeof item.prompt !== 'string') return fail('prompt 必须为字符串')
    const prompt = item.prompt.trim()
    if (prompt.length === 0) return fail('prompt 不能为空')
    if (prompt.length > MAX_PROMPT_LENGTH) return fail(`prompt 长度不能超过 ${MAX_PROMPT_LENGTH}`)
    if (typeof item.workdir !== 'string') return fail('workdir 必须为字符串')
    const workdir = item.workdir.trim()
    if (workdir.length === 0) return fail('workdir 不能为空')
    if (workdir.length > MAX_WORKDIR_LENGTH) return fail(`workdir 长度不能超过 ${MAX_WORKDIR_LENGTH}`)
    if (!isAgentKind(item.agent)) {
      return fail('agent 必须为 claude、codex、opencode 或 pi')
    }
    const agent = item.agent
    if (typeof item.providerId !== 'string') return fail('providerId 必须为字符串')
    const providerId = item.providerId.trim()
    if (providerId.length === 0) {
      if (AGENT_META[agent].supportsDefaultSwitch) return fail('providerId 不能为空')
    } else {
      if (providerId.length > MAX_PROVIDER_ID_LENGTH) {
        return fail(`providerId 长度不能超过 ${MAX_PROVIDER_ID_LENGTH}`)
      }
      if (!PROVIDER_ID_RE.test(providerId)) return fail('providerId 含非法字符')
    }
    const titleRes = validateOptionalText(item.title, 'title', MAX_TITLE_LENGTH)
    if (!titleRes.ok) return fail(titleRes.error)
    const modelRes = validateOptionalText(item.model, 'model', MAX_MODEL_LENGTH)
    if (!modelRes.ok) return fail(modelRes.error)
    if (item.runNow !== undefined && typeof item.runNow !== 'boolean') return fail('runNow 必须为布尔值')

    const input: NewTaskInput = { prompt, workdir, agent, providerId }
    if (titleRes.value !== undefined) input.title = titleRes.value
    if (modelRes.value !== undefined) input.model = modelRes.value
    if (item.runNow !== undefined) input.runNow = item.runNow
    inputs.push(input)
  }
  return { ok: true, inputs }
}

/** 任务 ID 白名单：仅字母数字下划线连字符，长度 1..64。 */
export function isSafeId(id: unknown): id is string {
  return typeof id === 'string' && SAFE_ID_RE.test(id)
}

/** Provider ID 校验：trim 后非空、长度 ≤ 128、不含控制字符。 */
export function isSafeProviderId(id: unknown): id is string {
  if (typeof id !== 'string') return false
  const t = id.trim()
  return t.length > 0 && t.length <= MAX_PROVIDER_ID_LENGTH && PROVIDER_ID_RE.test(t)
}

/** 校验并规范化单条 Webhook 配置；非法返回 null。 */
export function sanitizeWebhookConfig(raw: unknown): WebhookConfig | null {
  if (!isPlainObject(raw)) return null
  if (!WEBHOOK_TYPES.includes(raw.type as WebhookConfig['type'])) return null
  if (typeof raw.url !== 'string' || !isValidWebhookUrl(raw.url)) return null
  if (typeof raw.secret !== 'string' || raw.secret.length > MAX_WEBHOOK_SECRET_LENGTH) return null
  return {
    type: raw.type as WebhookConfig['type'],
    url: raw.url,
    secret: raw.secret
  }
}

/** 终端输入数据校验：字符串且不超过 256 KiB。 */
export function isValidTerminalData(data: unknown): data is string {
  return typeof data === 'string' && data.length <= MAX_TERMINAL_DATA_LENGTH
}
