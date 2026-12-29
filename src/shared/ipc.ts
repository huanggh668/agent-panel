export const IPC = {
  tasksList: 'tasks:list',
  tasksCreate: 'tasks:create',
  tasksInterrupt: 'tasks:interrupt',
  tasksCancelQueued: 'tasks:cancel-queued',
  tasksResume: 'tasks:resume',
  tasksRename: 'tasks:rename',
  tasksArchive: 'tasks:archive',
  tasksDelete: 'tasks:delete',
  tasksReorderQueue: 'tasks:reorder-queue',
  tasksHistory: 'tasks:history',
  tasksOpenLog: 'tasks:open-log',
  tasksPopout: 'tasks:popout',
  dailyTotals: 'usage:daily',
  usageDailyRange: 'usage:daily-range',
  eventsRecent: 'events:recent',
  terminalWrite: 'terminal:write',
  terminalResize: 'terminal:resize',
  adoptList: 'adopt:list',
  adoptInspectDrop: 'adopt:inspect-drop',
  adoptCreate: 'adopt:create',
  providersGet: 'providers:get',
  providersRefresh: 'providers:refresh',
  providersSetDefault: 'providers:set-default',
  providersSave: 'providers:save',
  providersDelete: 'providers:delete',
  pricingList: 'pricing:list',
  pricingSave: 'pricing:save',
  pricingDelete: 'pricing:delete',
  settingsGet: 'settings:get',
  settingsSave: 'settings:save',
  alertsList: 'alerts:list',
  alertsMarkRead: 'alerts:mark-read',
  alertsMarkAllRead: 'alerts:mark-all-read',
  webhookTest: 'webhook:test',
  versionsGet: 'versions:get',
  versionsCheck: 'versions:check',
  versionsUpgrade: 'versions:upgrade',
  appInfo: 'app:info',
  skillsList: 'skills:list',
  skillsCatalog: 'skills:catalog',
  skillsDetail: 'skills:detail',
  specFilesList: 'spec-files:list',
  specFilesRead: 'spec-files:read',
  specFilesSave: 'spec-files:save',
  mcpList: 'mcp:list',
  mcpSave: 'mcp:save',
  mcpToggle: 'mcp:toggle',
  mcpDelete: 'mcp:delete',
  pickDirectory: 'app:pick-directory',
  revealPath: 'app:reveal-path'
} as const

export type PanelEvent =
  | { type: 'tasks-changed' }
  | { type: 'progress'; progress: import('./types').TaskProgress }
  | { type: 'usage'; taskId: string }
  | { type: 'terminal-data'; taskId: string; data: string }
  | { type: 'terminal-exit'; taskId: string; exitCode: number | null }
  | { type: 'alerts-changed' }
  | { type: 'versions-changed'; versions: import('./types').VersionInfo[] }
  | { type: 'settings-changed'; settings: import('./types').AppSettings }
  | { type: 'providers-changed'; snapshot: import('./types').ProviderSnapshot }
  | { type: 'open-task'; taskId: string }
  | { type: 'new-task' }
  | { type: 'play-sound'; sound: 'strong' | 'normal' }
  | { type: 'upgrade-output'; agent: import('./types').AgentKind; chunk: string }
  | { type: 'upgrade-done'; agent: import('./types').AgentKind; ok: boolean; error?: string }
