import type { AgentKind, AlertChannel, AlertRuleConfig, AlertType, AppSettings, WebhookConfig } from './types'

export const AGENT_PACKAGES: Record<AgentKind, string> = {
  claude: '@anthropic-ai/claude-code',
  codex: '@openai/codex'
}

const strongAll: Record<AlertChannel, boolean> = { toast: true, tray: true, sound: true, webhook: true }
const normalLite: Record<AlertChannel, boolean> = { toast: true, tray: true, sound: false, webhook: false }

const channels: Record<AlertType, Record<AlertChannel, boolean>> = {
  interrupted: { ...strongAll },
  waiting_timeout: { ...strongAll },
  failed: { ...strongAll },
  stuck: { ...normalLite },
  completed: { ...normalLite }
}

export const DEFAULT_ALERT_RULES: AlertRuleConfig = {
  waitingPermissionMinutes: 2,
  stuckMinutes: 5,
  dedupeMinutes: 10,
  channels
}

export const DEFAULT_WEBHOOK: WebhookConfig = { type: null, url: '', secret: '' }

export const DEFAULT_SETTINGS: AppSettings = {
  maxConcurrent: 3,
  closeToTray: true,
  launchOnStartup: false,
  soundEnabled: true,
  theme: 'dark',
  claudeHooksMode: 'flag',
  recentWorkdirs: [],
  alertRules: DEFAULT_ALERT_RULES,
  webhook: DEFAULT_WEBHOOK
}

export const SETTINGS_KEY_APP = 'app'
export const SETTINGS_KEY_CCSWITCH = 'ccswitch_snapshot'

export const ALERT_STRONG_TYPES: AlertType[] = ['interrupted', 'waiting_timeout', 'failed']
