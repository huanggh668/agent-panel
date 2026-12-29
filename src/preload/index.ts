import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron'
import { IPC } from '../shared/ipc'
import type { PanelEvent } from '../shared/ipc'
import type {
  AdoptDropPayload,
  AdoptDropResult,
  AdoptExternalInput,
  AdoptExternalResult,
  AgentKind,
  Alert,
  AppInfo,
  AppSettings,
  DailyTotals,
  ExternalSessionListResult,
  McpListResult,
  McpMutationResult,
  McpServerInput,
  ModelPriceInput,
  ModelPriceRow,
  NewTaskInput,
  ProviderInfo,
  ProviderInput,
  ProviderSnapshot,
  RecentEvent,
  SkillCatalogEntry,
  SkillDetail,
  SkillInfo,
  SpecFileInfo,
  SpecFileReadResult,
  SpecFileSaveResult,
  Task,
  TaskView,
  VersionInfo,
  WebhookConfig
} from '../shared/types'

const invoke = ipcRenderer.invoke.bind(ipcRenderer)
const EVENT_CHANNEL = 'panel:event'

// 单次监听 + Set 分发：多个组件订阅事件时不会触发 MaxListenersExceededWarning
const eventCallbacks = new Set<(e: PanelEvent) => void>()
let eventDispatcherInstalled = false

const dispatchPanelEvent = (_: IpcRendererEvent, e: PanelEvent): void => {
  for (const cb of [...eventCallbacks]) {
    try {
      cb(e)
    } catch (err) {
      console.error('panel:event callback failed', err)
    }
  }
}

const api = {
  // tasks
  listTasks: (): Promise<TaskView[]> => invoke(IPC.tasksList),
  createTasks: (inputs: NewTaskInput[]): Promise<Task[]> => invoke(IPC.tasksCreate, inputs),
  interruptTask: (id: string): Promise<void> => invoke(IPC.tasksInterrupt, id),
  cancelQueuedTask: (id: string): Promise<void> => invoke(IPC.tasksCancelQueued, id),
  resumeTask: (id: string, prompt?: string): Promise<Task | null> => invoke(IPC.tasksResume, id, prompt),
  renameTask: (id: string, title: string): Promise<void> => invoke(IPC.tasksRename, id, title),
  archiveTask: (id: string, archived: boolean): Promise<void> => invoke(IPC.tasksArchive, id, archived),
  deleteTask: (id: string): Promise<void> => invoke(IPC.tasksDelete, id),
  reorderQueue: (ids: string[]): Promise<void> => invoke(IPC.tasksReorderQueue, ids),
  terminalHistory: (id: string): Promise<string> => invoke(IPC.tasksHistory, id),
  openLog: (id: string): Promise<void> => invoke(IPC.tasksOpenLog, id),
  popoutTask: (id: string): Promise<void> => invoke(IPC.tasksPopout, id),

  // external session adoption
  listExternalSessions: (): Promise<ExternalSessionListResult> => invoke(IPC.adoptList),
  inspectAdoptDrop: (payload: AdoptDropPayload): Promise<AdoptDropResult> =>
    invoke(IPC.adoptInspectDrop, payload),
  adoptExternalSession: (input: AdoptExternalInput): Promise<AdoptExternalResult> =>
    invoke(IPC.adoptCreate, input),
  getDroppedFilePath: (file: File): string => webUtils.getPathForFile(file),

  // usage
  getDailyTotals: (): Promise<DailyTotals> => invoke(IPC.dailyTotals),
  getDailyRange: (days = 30): Promise<DailyTotals[]> => invoke(IPC.usageDailyRange, days),
  listRecentEvents: (limit = 40): Promise<RecentEvent[]> => invoke(IPC.eventsRecent, limit),

  // terminal
  writeTerminal: (id: string, data: string): void => ipcRenderer.send(IPC.terminalWrite, id, data),
  resizeTerminal: (id: string, cols: number, rows: number): void =>
    ipcRenderer.send(IPC.terminalResize, id, cols, rows),

  // providers
  getProviders: (): Promise<ProviderSnapshot> => invoke(IPC.providersGet),
  refreshProviders: (): Promise<ProviderSnapshot> => invoke(IPC.providersRefresh),
  setDefaultProvider: (
    agent: AgentKind,
    providerId: string
  ): Promise<{ ok: boolean; error?: string; backupDir?: string }> =>
    invoke(IPC.providersSetDefault, agent, providerId),
  saveProvider: (
    input: ProviderInput
  ): Promise<{ ok: boolean; error?: string; provider?: ProviderInfo }> =>
    invoke(IPC.providersSave, input),
  deleteProvider: (id: string): Promise<{ ok: boolean; error?: string }> =>
    invoke(IPC.providersDelete, id),

  // pricing
  listModelPrices: (): Promise<ModelPriceRow[]> => invoke(IPC.pricingList),
  saveModelPrice: (
    input: ModelPriceInput
  ): Promise<{ ok: boolean; error?: string; row?: ModelPriceRow }> =>
    invoke(IPC.pricingSave, input),
  deleteModelPrice: (modelId: string): Promise<{ ok: boolean; error?: string }> =>
    invoke(IPC.pricingDelete, modelId),

  // settings
  getSettings: (): Promise<AppSettings> => invoke(IPC.settingsGet),
  saveSettings: (s: AppSettings): Promise<AppSettings> => invoke(IPC.settingsSave, s),

  // alerts
  listAlerts: (): Promise<Alert[]> => invoke(IPC.alertsList),
  markAlertRead: (id: number): Promise<void> => invoke(IPC.alertsMarkRead, id),
  markAllAlertsRead: (): Promise<void> => invoke(IPC.alertsMarkAllRead),
  testWebhook: (cfg: WebhookConfig): Promise<{ ok: boolean; error?: string }> => invoke(IPC.webhookTest, cfg),

  // versions
  getVersions: (): Promise<VersionInfo[]> => invoke(IPC.versionsGet),
  checkVersions: (): Promise<VersionInfo[]> => invoke(IPC.versionsCheck),
  upgradeAgent: (agent: AgentKind): Promise<{ ok: boolean; error?: string }> =>
    invoke(IPC.versionsUpgrade, agent),

  // skills
  listSkills: (agent: AgentKind, workdir: string): Promise<SkillInfo[]> =>
    invoke(IPC.skillsList, agent, workdir),
  getSkillCatalog: (workdir: string): Promise<SkillCatalogEntry[]> => invoke(IPC.skillsCatalog, workdir),
  getSkillDetail: (workdir: string, name: string): Promise<SkillDetail> => invoke(IPC.skillsDetail, workdir, name),

  // spec files
  listSpecFiles: (workspace: string): Promise<SpecFileInfo[]> => invoke(IPC.specFilesList, workspace),
  readSpecFile: (workspace: string, filePath: string): Promise<SpecFileReadResult> =>
    invoke(IPC.specFilesRead, workspace, filePath),
  saveSpecFile: (workspace: string, filePath: string, content: string): Promise<SpecFileSaveResult> =>
    invoke(IPC.specFilesSave, workspace, filePath, content),

  // mcp
  listMcpServers: (): Promise<McpListResult> => invoke(IPC.mcpList),
  saveMcpServer: (input: McpServerInput): Promise<McpMutationResult> => invoke(IPC.mcpSave, input),
  toggleMcpServer: (name: string, enabled: boolean): Promise<McpMutationResult> =>
    invoke(IPC.mcpToggle, name, enabled),
  deleteMcpServer: (name: string): Promise<McpMutationResult> => invoke(IPC.mcpDelete, name),

  // app
  appInfo: (): Promise<AppInfo> => invoke(IPC.appInfo),
  pickDirectory: (): Promise<string | null> => invoke(IPC.pickDirectory),
  revealPath: (p: string): Promise<void> => invoke(IPC.revealPath, p),
  onEvent: (cb: (e: PanelEvent) => void): (() => void) => {
    eventCallbacks.add(cb)
    if (!eventDispatcherInstalled) {
      ipcRenderer.on(EVENT_CHANNEL, dispatchPanelEvent)
      eventDispatcherInstalled = true
    }
    return () => {
      eventCallbacks.delete(cb)
    }
  }
}

export type PanelApi = typeof api

contextBridge.exposeInMainWorld('panel', api)
