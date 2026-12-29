import type { TaskView } from '../../../shared/types'
import { workspaceName } from '../pages'
import { PAGE_ICONS, PAGE_LABELS, PAGE_ORDER, type PageId } from '../pages'

interface Props {
  page: PageId
  runningCount: number
  unreadAlerts: number
  tasks: TaskView[]
  workspaces: string[]
  explicitWorkspaces: boolean
  activeWorkspace: string
  version: string
  onNavigate: (page: PageId) => void
  onSelectWorkspace: (dir: string) => void
  onAddWorkspace: () => void
  onRemoveWorkspace: (dir: string) => void
}

export function ConsoleNav({
  page,
  runningCount,
  unreadAlerts,
  tasks,
  workspaces,
  explicitWorkspaces,
  activeWorkspace,
  version,
  onNavigate,
  onSelectWorkspace,
  onAddWorkspace,
  onRemoveWorkspace
}: Props): JSX.Element {
  return (
    <aside className="console-nav">
      <div className="nav-brand">
        <span className="nav-brand-icon" aria-hidden="true">
          ◆
        </span>
        <div>
          <div className="nav-brand-title">
            Agent Panel<span className="nav-brand-dot">.</span>
          </div>
          <div className="nav-brand-sub">Agent 智慧控制台</div>
        </div>
      </div>

      <nav className="nav-list" aria-label="主导航">
        {PAGE_ORDER.map((id) => {
          const active = page === id
          const badge =
            id === 'overview' && runningCount > 0
              ? String(runningCount)
              : id === 'alerts' && unreadAlerts > 0
                ? String(unreadAlerts)
                : ''
          return (
            <button
              key={id}
              type="button"
              className={`nav-item ${active ? 'active' : ''}`}
              aria-current={active ? 'page' : undefined}
              onClick={() => onNavigate(id)}
            >
              <span className="nav-icon" aria-hidden="true">
                {PAGE_ICONS[id]}
              </span>
              <span className="nav-label">{PAGE_LABELS[id]}</span>
              {badge && <span className={`nav-badge ${id === 'alerts' ? 'danger' : ''}`}>{badge}</span>}
            </button>
          )
        })}
      </nav>

      <div className="nav-ws">
        <div className="nav-section-head">
          <span>工作区</span>
          <button type="button" className="nav-ws-add-icon" title="添加工作区" onClick={onAddWorkspace}>
            ＋
          </button>
        </div>
        <div className="nav-ws-list">
          {workspaces.length === 0 && <div className="nav-ws-empty">暂无工作区，点击下方添加</div>}
          {workspaces.map((dir) => {
            const active = dir === activeWorkspace
            const count = tasks.filter((v) => v.task.workdir === dir).length
            const canRemove = explicitWorkspaces
            return (
              <div
                key={dir}
                className={`nav-ws-item ${active ? 'active' : ''}`}
                title={dir}
                role="button"
                tabIndex={0}
                onClick={() => onSelectWorkspace(dir)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    onSelectWorkspace(dir)
                  }
                }}
              >
                <span className="nav-ws-dot" aria-hidden="true" />
                <span className="nav-ws-main">
                  <span className="nav-ws-name">{workspaceName(dir)}</span>
                  <span className="nav-ws-path">{dir}</span>
                </span>
                <span className="nav-ws-count">{count}</span>
                {canRemove && (
                  <button
                    type="button"
                    className="nav-ws-remove"
                    title="从列表移除工作区"
                    aria-label={`移除工作区 ${dir}`}
                    onClick={(e) => {
                      e.stopPropagation()
                      onRemoveWorkspace(dir)
                    }}
                  >
                    ×
                  </button>
                )}
              </div>
            )
          })}
        </div>
        <button type="button" className="nav-ws-add" onClick={onAddWorkspace}>
          ＋ 添加工作区
        </button>
      </div>

      <div className="nav-foot">
        Agent Panel. <span>v{version}</span>
      </div>
    </aside>
  )
}
