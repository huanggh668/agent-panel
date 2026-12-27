import type { AgentKind, AlertChannel, AlertRuleConfig, AlertType, AppSettings, WebhookConfig } from './types'

export const AGENT_KINDS: readonly AgentKind[] = ['claude', 'codex', 'opencode', 'pi']

export function isAgentKind(v: unknown): v is AgentKind {
  return typeof v === 'string' && (AGENT_KINDS as readonly string[]).includes(v)
}

export interface AgentMeta {
  label: string
  shortLabel: string
  command: string
  packageName: string
  skillPrefix: string
  supportsDefaultSwitch: boolean
}

export const AGENT_META: Record<AgentKind, AgentMeta> = {
  claude: {
    label: 'Claude Code',
    shortLabel: 'Claude',
    command: 'claude',
    packageName: '@anthropic-ai/claude-code',
    skillPrefix: '/',
    supportsDefaultSwitch: true
  },
  codex: {
    label: 'Codex',
    shortLabel: 'Codex',
    command: 'codex',
    packageName: '@openai/codex',
    skillPrefix: '$',
    supportsDefaultSwitch: true
  },
  opencode: {
    label: 'OpenCode',
    shortLabel: 'OpenCode',
    command: 'opencode',
    packageName: 'opencode-ai',
    skillPrefix: '/',
    supportsDefaultSwitch: false
  },
  pi: {
    label: 'Pi (omp)',
    shortLabel: 'Pi',
    command: 'omp',
    packageName: '@oh-my-pi/pi-coding-agent',
    skillPrefix: '/skill:',
    supportsDefaultSwitch: false
  }
}

export const AGENT_PACKAGES: Record<AgentKind, string> = {
  claude: AGENT_META.claude.packageName,
  codex: AGENT_META.codex.packageName,
  opencode: AGENT_META.opencode.packageName,
  pi: AGENT_META.pi.packageName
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
export const SETTINGS_KEY_CCSWITCH_MIGRATED = 'ccswitch_migrated'

/** 发往渲染层的 Provider 配置中，敏感值的固定占位符。 */
export const PROVIDER_SECRET_MASK = '••••••••'

export const ALERT_STRONG_TYPES: AlertType[] = ['interrupted', 'waiting_timeout', 'failed']
