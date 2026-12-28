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
  adoptedFrom?: string | null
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
  baseUrl?: string | null
  hasApiKey?: boolean
  defaultModel?: string | null
  api?: string | null
  npm?: string | null
  maskedConfig?: Record<string, unknown>
}

export interface ProviderInput {
  id?: string
  agent: AgentKind
  name: string
  baseUrl?: string
  /** undefined / 空串 = 保持已有；null 或 clearApiKey = 清除；非空字符串 = 覆盖 */
  apiKey?: string | null
  clearApiKey?: boolean
  defaultModel?: string
  models?: string[]
  /** Pi 的 api 类型 */
  api?: string
  /** OpenCode 适配器 npm 包 */
  npm?: string
  costMultiplier?: number
  advancedConfig?: Record<string, unknown>
  /** true 时以 advancedConfig（已脱敏）为 raw 基底 */
  useAdvanced?: boolean
}

export interface ModelPriceInput {
  modelId: string
  inputPerMillion: number
  outputPerMillion: number
  cacheReadPerMillion: number
  cacheCreationPerMillion: number
}

export interface ModelPriceRow extends ModelPriceInput {
  updatedAt: number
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

export interface ExternalSessionInfo {
  agent: AgentKind
  sessionId: string
  filePath: string
  workdir: string
  title: string
  model: string | null
  updatedAt: number
  sizeBytes: number
  active: boolean
  existingTaskId: string | null
}

export interface ExternalSessionListResult {
  sessions: ExternalSessionInfo[]
  now: number
  idleThresholdMs: number
}

export interface AdoptDropPayload {
  paths: string[]
  text?: string
}

export interface AdoptDropResult {
  sessions: ExternalSessionInfo[]
  messages: string[]
}

export interface AdoptExternalInput {
  agent: AgentKind
  sessionId: string
  filePath: string
  providerId?: string | null
  model?: string | null
  title?: string
}

export interface AdoptExternalResult {
  ok: boolean
  error?: string
  task?: Task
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
    homeDir: string
  }
  hookUrl: string
  hooksMode: 'flag' | 'global'
  registry: string
  nodeAvailable: boolean
}
