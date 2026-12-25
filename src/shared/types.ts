import type { ThemeId } from './themes'

export type AgentKind = 'claude' | 'codex' | 'opencode' | 'pi'

export interface SkillInfo {
  name: string
  description: string
  scope: 'project' | 'user'
}

export type TaskStatus =
  | 'queued'
  | 'running'
  | 'waiting_permission'
  | 'idle'
  | 'closed'
  | 'interrupted'
  | 'failed'
  | 'cancelled'

export interface Task {
  id: string
  title: string
  prompt: string
  workdir: string
  agent: AgentKind
  providerId: string | null
  providerName: string | null
  model: string | null
  status: TaskStatus
  queueOrder: number
  queuedAt: number
  startedAt: number | null
  endedAt: number | null
  exitCode: number | null
  cliSessionId: string | null
  codexHome: string | null
  resumeOf: string | null
  notes: string
  archived: boolean
  errorMessage: string | null
}

export type TaskEventKind = 'tool_use' | 'todo_update' | 'turn_end' | 'waiting' | 'error'

export interface TaskEvent {
  id?: number
  taskId: string
  ts: number
  kind: TaskEventKind
  summary: string
}

export interface TodoItem {
  content: string
  status: 'pending' | 'in_progress' | 'completed'
}

export interface TaskProgress {
  taskId: string
  currentAction: string | null
  toolCallCount: number
  todos: TodoItem[]
  updatedAt: number
}

export interface Usage {
  taskId: string
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  model: string | null
  costUsd: number | null
  costUnknown: boolean
  updatedAt: number
}

export interface UsageDelta {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  model?: string | null
}

export type AlertType = 'interrupted' | 'waiting_timeout' | 'failed' | 'stuck' | 'completed'
export type AlertLevel = 'strong' | 'normal'
export type AlertChannel = 'toast' | 'tray' | 'sound' | 'webhook'
export type DeliveryMap = Partial<Record<AlertChannel, { ok: boolean; error?: string }>>

export interface AlertRuleConfig {
  waitingPermissionMinutes: number
  stuckMinutes: number
  dedupeMinutes: number
  channels: Record<AlertType, Record<AlertChannel, boolean>>
}

export interface WebhookConfig {
  type: 'dingtalk' | 'feishu' | 'wecom' | null
  url: string
  secret: string
}

export interface Alert {
  id: number
  taskId: string
  type: AlertType
  level: AlertLevel
  message: string
  ts: number
  read: boolean
  deliveries: DeliveryMap
}

export interface AppSettings {
  maxConcurrent: number
  closeToTray: boolean
  launchOnStartup: boolean
  soundEnabled: boolean
  theme: ThemeId
  claudeHooksMode: 'flag' | 'global'
  recentWorkdirs: string[]
  alertRules: AlertRuleConfig
  webhook: WebhookConfig
}

export interface ProviderInfo {
  id: string
  appType: AgentKind
  name: string
  settingsConfig: Record<string, unknown>
  category: string | null
  websiteUrl: string | null
  notes: string | null
  costMultiplier: number
  isCurrent: boolean
  endpoints: string[]
  models: string[]
}

export interface ProviderSnapshot {
  fetchedAt: number
  fromCache: boolean
  providers: ProviderInfo[]
  defaults: Record<AgentKind, string | null>
}

export interface VersionInfo {
  agent: AgentKind
  packageName: string
  localVersion: string | null
  latestVersion: string | null
  updateAvailable: boolean
  error: string | null
  checkedAt: number
}

export interface NewTaskInput {
  title?: string
  prompt: string
  workdir: string
  agent: AgentKind
  providerId: string
  model?: string
  runNow?: boolean
}

export interface TerminalDataMessage {
  taskId: string
  data: string
}

export interface TerminalExitMessage {
  taskId: string
  exitCode: number | null
}

export interface TaskView {
  task: Task
  progress: TaskProgress | null
  usage: Usage | null
}

export interface DailyTotals {
  day: string
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  totalTokens: number
  costUsd: number
}

export interface AppInfo {
  paths: {
    appData: string
    dbFile: string
    hookReporterPath: string
    pricingFallbackPath: string
    ccSwitchDir: string
    homeDir: string
  }
  hookUrl: string
  hooksMode: 'flag' | 'global'
  registry: string
  nodeAvailable: boolean
}
