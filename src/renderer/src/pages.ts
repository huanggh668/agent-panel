export type PageId =
  | 'overview'
  | 'sessions'
  | 'skills'
  | 'specs'
  | 'mcp'
  | 'alerts'
  | 'models'
  | 'settings'

export const PAGE_ORDER: PageId[] = [
  'overview',
  'sessions',
  'skills',
  'specs',
  'mcp',
  'alerts',
  'models',
  'settings'
]

export const PAGE_LABELS: Record<PageId, string> = {
  overview: '总览',
  sessions: '会话',
  skills: '技能',
  specs: '规范文件',
  mcp: 'MCP',
  alerts: '告警',
  models: '模型配置',
  settings: '设置'
}

export const PAGE_ICONS: Record<PageId, string> = {
  overview: '⊞',
  sessions: '☰',
  skills: '✦',
  specs: '▤',
  mcp: '⚡',
  alerts: '◬',
  models: '◈',
  settings: '⚙'
}

export const CARD_PREFS_KEY = 'agent-panel:card-prefs'
export const ACTIVE_WORKSPACE_KEY = 'agent-panel:active-workspace'
export const CARD_DRAG_MIME = 'application/x-agent-panel-card'

export function workspaceName(dir: string): string {
  const parts = dir.split(/[\\/]+/).filter(Boolean)
  return parts[parts.length - 1] ?? dir
}
