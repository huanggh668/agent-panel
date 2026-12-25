import type { DailyTotals } from '../../../shared/types'
import { STATUS_META, fmtCost, fmtTokens } from '../utils'

export interface TopBarProps {
  running: number
  waiting: number
  queued: number
  maxConcurrent: number
  daily: DailyTotals | null
  search: string
  onSearch: (v: string) => void
  onNewTask: () => void
  onOpenQueue: () => void
  onOpenSettings: () => void
  onOpenAlerts: () => void
  unreadAlerts: number
  updateAvailable: boolean
  onToggleSidebar: () => void
}

export function TopBar(p: TopBarProps): JSX.Element {
  return (
    <header className="topbar">
      <button className="btn icon" onClick={p.onToggleSidebar} title="折叠/展开侧栏">
        ☰
      </button>
      <b className="brand">Agent Panel</b>
      <span className="chip">运行中 {p.running}</span>
      <span className="chip" style={{ color: STATUS_META.waiting_permission.color }}>
        待确认 {p.waiting}
      </span>
      <button className="chip chip-btn" onClick={p.onOpenQueue}>{`并发 ${p.running + p.waiting}/${p.maxConcurrent} · 排队 ${p.queued}`}</button>
      <span className="dim">
        {p.daily
          ? `今日 ${fmtTokens(p.daily.totalTokens)} tok · ${fmtCost(p.daily.costUsd, false)}`
          : '今日 0 tok'}
      </span>
      <input
        className="input search"
        placeholder="搜索任务…"
        value={p.search}
        onChange={(e) => p.onSearch(e.target.value)}
      />
      <button className="btn primary" onClick={p.onNewTask}>
        ＋ 新建任务
      </button>
      <button className="btn icon" onClick={p.onOpenAlerts} title="告警中心">
        🔔{p.unreadAlerts > 0 ? <span className="count">{p.unreadAlerts}</span> : null}
      </button>
      <button className="btn icon" onClick={p.onOpenSettings} title="设置">
        ⚙{p.updateAvailable ? <span className="count">新</span> : null}
      </button>
    </header>
  )
}
