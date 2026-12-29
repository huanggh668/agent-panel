import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AGENT_META } from '../../../shared/defaults'
import type { Alert, AlertType, DailyTotals, RecentEvent, Task, TaskView } from '../../../shared/types'
import {
  STATUS_META,
  fmtCost,
  fmtTokens,
  reconcileQueueOrder,
  totalTokens
} from '../utils'
import { CARD_DRAG_MIME, CARD_PREFS_KEY, workspaceName } from '../pages'
import { SessionCard } from './SessionCard'

interface Props {
  tasks: TaskView[]
  alerts: Alert[]
  daily: DailyTotals | null
  now: number
  activeWorkspace: string
  onOpenTask: (id: string) => void
  onNewTask: () => void
  onAdopt: () => void
  onOpenQueue: () => void
  onOpenAlerts: () => void
  onOpenModels: () => void
  onOpenSettings: () => void
}

type FilterKey = 'all' | 'running' | 'waiting' | 'idle' | 'closed' | 'error' | 'queued' | 'cancelled'

const FILTERS: { key: FilterKey; label: string; match: (t: Task) => boolean }[] = [
  { key: 'all', label: '全部', match: () => true },
  { key: 'running', label: '运行中', match: (t) => t.status === 'running' },
  { key: 'waiting', label: '等待确认', match: (t) => t.status === 'waiting_permission' },
  { key: 'idle', label: '待命', match: (t) => t.status === 'idle' },
  { key: 'closed', label: '已完成', match: (t) => t.status === 'closed' },
  { key: 'error', label: '异常', match: (t) => t.status === 'failed' || t.status === 'interrupted' },
  { key: 'queued', label: '排队', match: (t) => t.status === 'queued' },
  { key: 'cancelled', label: '已取消', match: (t) => t.status === 'cancelled' }
]

const ALERT_LABELS: Record<AlertType, string> = {
  interrupted: '异常中断',
  waiting_timeout: '等待确认超时',
  failed: '任务失败',
  stuck: '疑似卡住',
  completed: '任务完成'
}

interface CardPrefs {
  order: string[]
  pinned: string[]
}

function loadPrefs(): CardPrefs {
  try {
    const raw = localStorage.getItem(CARD_PREFS_KEY)
    if (!raw) return { order: [], pinned: [] }
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return { order: [], pinned: [] }
    const obj = parsed as Record<string, unknown>
    const order = Array.isArray(obj.order) ? obj.order.filter((x): x is string => typeof x === 'string') : []
    const pinned = Array.isArray(obj.pinned) ? obj.pinned.filter((x): x is string => typeof x === 'string') : []
    return { order, pinned }
  } catch {
    return { order: [], pinned: [] }
  }
}

function savePrefs(prefs: CardPrefs): void {
  try {
    localStorage.setItem(CARD_PREFS_KEY, JSON.stringify(prefs))
  } catch {
    // 存储不可用时仅本次会话生效
  }
}

function localDayKey(ts: number): string {
  const d = new Date(ts)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

function timeLabel(ts: number): string {
  const d = new Date(ts)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

interface FeedItem {
  key: string
  ts: number
  tag: string
  tagClass: string
  text: string
  taskId: string
}

export function OverviewPage({
  tasks,
  alerts,
  daily,
  now,
  activeWorkspace,
  onOpenTask,
  onNewTask,
  onAdopt,
  onOpenQueue,
  onOpenAlerts,
  onOpenModels,
  onOpenSettings
}: Props): JSX.Element {
  const [filter, setFilter] = useState<FilterKey>('all')
  const [range, setRange] = useState<DailyTotals[]>([])
  const [events, setEvents] = useState<RecentEvent[]>([])
  const [prefs, setPrefs] = useState<CardPrefs>(loadPrefs)
  const dragIdRef = useRef<string | null>(null)
  const [dragOverId, setDragOverId] = useState<string | null>(null)

  const loadRange = useCallback(async (): Promise<void> => {
    try {
      const list = await window.panel.getDailyRange(30)
      if (Array.isArray(list)) setRange(list)
    } catch {
      // 忽略瞬时刷新失败，下次事件重试
    }
  }, [])

  const loadEvents = useCallback(async (): Promise<void> => {
    try {
      const list = await window.panel.listRecentEvents(20)
      if (Array.isArray(list)) setEvents(list)
    } catch {
      // 忽略瞬时刷新失败
    }
  }, [])

  useEffect(() => {
    void loadRange()
    let rangeTimer: number | null = null
    const off = window.panel.onEvent((e) => {
      if (e.type !== 'usage' && e.type !== 'terminal-exit' && e.type !== 'tasks-changed') return
      if (rangeTimer !== null) window.clearTimeout(rangeTimer)
      rangeTimer = window.setTimeout(() => {
        rangeTimer = null
        void loadRange()
      }, 500)
      if (e.type === 'tasks-changed') void loadEvents()
    })
    return () => {
      off()
      if (rangeTimer !== null) window.clearTimeout(rangeTimer)
    }
  }, [loadRange, loadEvents])

  useEffect(() => {
    void loadEvents()
    const timer = window.setInterval(() => void loadEvents(), 3000)
    return () => window.clearInterval(timer)
  }, [loadEvents])

  const nonArchived = useMemo(() => tasks.filter((v) => !v.task.archived), [tasks])

  const baseIds = useMemo(
    () =>
      [...nonArchived]
        .sort((a, b) => b.task.queuedAt - a.task.queuedAt)
        .map((v) => v.task.id),
    [nonArchived]
  )

  const orderedIds = useMemo(() => reconcileQueueOrder(prefs.order, baseIds), [prefs.order, baseIds])
  const viewById = useMemo(() => {
    const map = new Map<string, TaskView>()
    for (const v of tasks) map.set(v.task.id, v)
    return map
  }, [tasks])

  const filteredIds = useMemo(() => {
    const match = FILTERS.find((f) => f.key === filter)?.match ?? (() => true)
    return orderedIds.filter((id) => {
      const v = viewById.get(id)
      return !!v && match(v.task)
    })
  }, [orderedIds, viewById, filter])

  const counts = useMemo(() => {
    const out = {} as Record<FilterKey, number>
    for (const f of FILTERS) out[f.key] = nonArchived.filter((v) => f.match(v.task)).length
    return out
  }, [nonArchived])

  const updatePrefs = (next: CardPrefs): void => {
    setPrefs(next)
    savePrefs(next)
  }

  const togglePin = (id: string): void => {
    const current = reconcileQueueOrder(prefs.order, baseIds)
    if (prefs.pinned.includes(id)) {
      updatePrefs({ order: current, pinned: prefs.pinned.filter((x) => x !== id) })
    } else {
      updatePrefs({
        order: [id, ...current.filter((x) => x !== id)],
        pinned: [...prefs.pinned, id]
      })
    }
  }

  const archiveTask = (id: string): void => {
    if (!window.confirm('确定归档该任务？归档后可在「会话」页取消归档。')) return
    void window.panel.archiveTask(id, true).catch(() => {})
  }

  const onDragStart = (id: string) => (e: React.DragEvent<HTMLDivElement>): void => {
    dragIdRef.current = id
    e.dataTransfer.effectAllowed = 'move'
    try {
      e.dataTransfer.setData(CARD_DRAG_MIME, id)
      e.dataTransfer.setData('text/plain', '')
    } catch {
      // 某些平台在 dragstart 中禁止 setData，忽略
    }
  }
  const onDragOver = (id: string) => (e: React.DragEvent<HTMLDivElement>): void => {
    if (!dragIdRef.current) return
    e.preventDefault()
    e.stopPropagation()
    e.dataTransfer.dropEffect = 'move'
    if (id !== dragIdRef.current && dragOverId !== id) setDragOverId(id)
  }
  const onDrop = (targetId: string) => (e: React.DragEvent<HTMLDivElement>): void => {
    e.preventDefault()
    e.stopPropagation()
    const dragId =
      dragIdRef.current || (e.dataTransfer.getData(CARD_DRAG_MIME) || '').trim() || null
    dragIdRef.current = null
    setDragOverId(null)
    if (!dragId || dragId === targetId) return
    const current = reconcileQueueOrder(prefs.order, baseIds)
    const from = current.indexOf(dragId)
    const targetIndex = current.indexOf(targetId)
    if (from < 0 || targetIndex < 0) return
    const next = current.filter((x) => x !== dragId)
    const nextTarget = next.indexOf(targetId)
    const insertAt = from < targetIndex ? nextTarget + 1 : nextTarget
    next.splice(insertAt, 0, dragId)
    updatePrefs({ order: next, pinned: prefs.pinned })
  }
  const onDragEnd = (): void => {
    dragIdRef.current = null
    setDragOverId(null)
  }

  const todayKey = localDayKey(now)
  const today = daily ?? range[range.length - 1] ?? null
  const todayTokens = today?.totalTokens ?? 0
  const todayTasks = tasks.filter((v) => localDayKey(v.task.queuedAt) === todayKey).length
  const todayCompleted = tasks.filter(
    (v) =>
      v.task.endedAt != null &&
      localDayKey(v.task.endedAt) === todayKey &&
      (v.task.status === 'idle' || v.task.status === 'closed')
  ).length
  const runningCount = tasks.filter((v) => v.task.status === 'running').length
  const waitingCount = tasks.filter((v) => v.task.status === 'waiting_permission').length
  const inputTokens = today?.inputTokens ?? 0
  const outputTokens = today?.outputTokens ?? 0
  const cacheReadTokens = today?.cacheReadTokens ?? 0
  const cacheWriteTokens = today?.cacheWriteTokens ?? 0
  const denom = inputTokens + cacheReadTokens + cacheWriteTokens
  const cacheHit = denom > 0 ? `${((cacheReadTokens / denom) * 100).toFixed(1)}%` : '—'
  const todayCost = today ? fmtCost(today.costUsd, false) : '$0.00'
  const seg = (n: number): string => (todayTokens > 0 ? `${(n / todayTokens) * 100}%` : '0%')

  const maxBar = Math.max(1, ...range.map((r) => r.totalTokens))
  const rangeSum = range.reduce((s, r) => s + r.totalTokens, 0)
  const rangeCost = range.reduce((s, r) => s + (r.costUsd ?? 0), 0)
  const rangeAvg = range.length > 0 ? rangeSum / range.length : 0

  const feed = useMemo<FeedItem[]>(() => {
    const items: FeedItem[] = []
    for (const e of events) {
      const meta = AGENT_META[e.agent]
      items.push({
        key: `e-${e.id}`,
        ts: e.ts,
        tag: meta?.shortLabel ?? e.agent,
        tagClass: `badge-${e.agent}`,
        text: `${e.taskTitle} · ${e.summary}`,
        taskId: e.taskId
      })
    }
    for (const a of alerts) {
      items.push({
        key: `a-${a.id}`,
        ts: a.ts,
        tag: '告警',
        tagClass: 'live-tag-alert',
        text: `[${ALERT_LABELS[a.type] ?? a.type}] ${a.message}`,
        taskId: a.taskId
      })
    }
    return items.sort((a, b) => b.ts - a.ts).slice(0, 20)
  }, [events, alerts])

  const noTasks = nonArchived.length === 0

  return (
    <div className="page-scroll overview-page">
      <div className="ov-stats">
        <section className="ov-card token-card">
          <div className="ov-card-head">
            <span className="ov-card-title">今日 Token 用量</span>
            <span className="ov-pill">今日任务 {todayTasks}</span>
          </div>
          <div className="token-total">
            <b>{fmtTokens(todayTokens)}</b>
            <span>tokens</span>
          </div>
          <div className="token-bar" aria-label="今日 Token 构成">
            <span className="tb-input" style={{ width: seg(inputTokens) }} title={`输入 ${fmtTokens(inputTokens)}`} />
            <span className="tb-output" style={{ width: seg(outputTokens) }} title={`输出 ${fmtTokens(outputTokens)}`} />
            <span
              className="tb-cache-read"
              style={{ width: seg(cacheReadTokens) }}
              title={`缓存读取 ${fmtTokens(cacheReadTokens)}`}
            />
            <span
              className="tb-cache-write"
              style={{ width: seg(cacheWriteTokens) }}
              title={`缓存写入 ${fmtTokens(cacheWriteTokens)}`}
            />
          </div>
          <div className="token-legend">
            <span>
              <i className="lg-input" /> 输入 {fmtTokens(inputTokens)}
            </span>
            <span>
              <i className="lg-output" /> 输出 {fmtTokens(outputTokens)}
            </span>
            <span>
              <i className="lg-cache-read" /> 缓存读取 {fmtTokens(cacheReadTokens)}
            </span>
            <span>
              <i className="lg-cache-write" /> 缓存写入 {fmtTokens(cacheWriteTokens)}
            </span>
          </div>
          <div className="ov-formula">总计 = 输入 + 输出 + 缓存读取 + 缓存写入</div>
        </section>

        <section className="ov-card profile-card">
          <div className="ov-card-head">
            <span className="ov-card-title">运行画像</span>
            <span className="ov-pill subtle">最近 30 天</span>
          </div>
          <div className="profile-grid">
            <div className="profile-metric">
              <span>今日已完成</span>
              <b>{todayCompleted}</b>
            </div>
            <div className="profile-metric">
              <span>运行中 / 等待确认</span>
              <b>
                {runningCount} <em>/</em> {waitingCount}
              </b>
            </div>
            <div className="profile-metric">
              <span>今日预估费用</span>
              <b>{todayCost}</b>
            </div>
            <div className="profile-metric">
              <span>缓存命中率</span>
              <b>{cacheHit}</b>
            </div>
          </div>
          <div className="ov-chart" aria-label="最近 30 天 Token 用量柱状图">
            {range.map((r) => {
              const h = r.totalTokens > 0 ? Math.max(4, Math.round((r.totalTokens / maxBar) * 100)) : 2
              const isToday = r.day === todayKey
              return (
                <span
                  key={r.day}
                  className={`ov-bar ${isToday ? 'today' : ''}`}
                  title={`${r.day} · ${fmtTokens(r.totalTokens)} tok · ${fmtCost(r.costUsd, false)}`}
                >
                  <span className="ov-bar-fill" style={{ height: `${h}%` }} />
                </span>
              )
            })}
          </div>
          <div className="ov-chart-foot">
            <span>30 天总量 {fmtTokens(rangeSum)} tok</span>
            <span>日均 {fmtTokens(Math.round(rangeAvg))} tok</span>
            <span>费用 {fmtCost(rangeCost, false)}</span>
          </div>
        </section>
      </div>

      <div className="ov-body">
        <div className="ov-main">
          <div className="ov-filter-row">
            <div className="ov-chips" role="tablist" aria-label="按状态筛选会话">
              {FILTERS.map((f) => (
                <button
                  key={f.key}
                  type="button"
                  role="tab"
                  aria-selected={filter === f.key}
                  className={`ov-chip ${filter === f.key ? 'active' : ''}`}
                  onClick={() => setFilter(f.key)}
                >
                  {f.label}
                  <span className="ov-chip-count">{counts[f.key]}</span>
                </button>
              ))}
            </div>
            <span className="ov-hint">点击卡片打开会话 · 拖拽卡片可调整顺序</span>
          </div>

          {noTasks ? (
            <div className="ov-empty">
              <div className="empty-icon" aria-hidden="true">
                ✦
              </div>
              <div className="empty-title">还没有会话</div>
              <div className="empty-desc">创建一个任务，让 Claude Code / Codex / OpenCode / Pi 开始工作</div>
              <button type="button" className="btn primary" onClick={onNewTask}>
                ＋ 新建任务
              </button>
            </div>
          ) : filteredIds.length === 0 ? (
            <div className="ov-empty small">
              <div className="empty-desc">当前筛选条件下没有会话</div>
              <button type="button" className="btn" onClick={() => setFilter('all')}>
                查看全部
              </button>
            </div>
          ) : (
            <div className="ov-cards">
              {filteredIds.map((id) => {
                const v = viewById.get(id)
                if (!v) return null
                return (
                  <SessionCard
                    key={id}
                    view={v}
                    now={now}
                    pinned={prefs.pinned.includes(id)}
                    dragging={dragOverId === id}
                    onOpen={onOpenTask}
                    onTogglePin={togglePin}
                    onArchive={archiveTask}
                    onDragStart={onDragStart(id)}
                    onDragOver={onDragOver(id)}
                    onDrop={onDrop(id)}
                    onDragEnd={onDragEnd}
                  />
                )
              })}
            </div>
          )}
        </div>

        <aside className="ov-side">
          <section className="side-card live-card">
            <div className="side-card-head">
              <span className="ov-card-title">实时动态</span>
              <span className="live-badge">
                <span className="live-dot" aria-hidden="true" />
                LIVE
              </span>
            </div>
            <div className="live-list">
              {feed.length === 0 && <div className="live-empty">暂无动态，任务事件与告警会显示在这里</div>}
              {feed.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  className="live-item"
                  onClick={() => onOpenTask(item.taskId)}
                  title={item.text}
                >
                  <span className="live-time">{timeLabel(item.ts)}</span>
                  <span className={`live-tag ${item.tagClass}`}>{item.tag}</span>
                  <span className="live-text">{item.text}</span>
                </button>
              ))}
            </div>
          </section>

          <section className="side-card quick-card">
            <div className="side-card-head">
              <span className="ov-card-title">快捷操作</span>
            </div>
            <div className="quick-grid">
              <button type="button" className="quick-btn primary-soft" onClick={onNewTask}>
                <span aria-hidden="true">＋</span> 新建任务 <kbd>Ctrl N</kbd>
              </button>
              <button type="button" className="quick-btn" onClick={onAdopt}>
                <span aria-hidden="true">⇩</span> 接管外部会话
              </button>
              <button type="button" className="quick-btn" onClick={onOpenQueue}>
                <span aria-hidden="true">☰</span> 打开队列
              </button>
              <button type="button" className="quick-btn" onClick={onOpenAlerts}>
                <span aria-hidden="true">◬</span> 告警中心
              </button>
              <button type="button" className="quick-btn" onClick={onOpenModels}>
                <span aria-hidden="true">◈</span> 模型配置
              </button>
              <button type="button" className="quick-btn" onClick={onOpenSettings}>
                <span aria-hidden="true">⚙</span> 设置
              </button>
            </div>
            <div className="quick-ws-hint">
              当前工作区：<b>{activeWorkspace ? workspaceName(activeWorkspace) : '未选择'}</b>
              <span>Alt ← / → 切换</span>
            </div>
          </section>
        </aside>
      </div>
    </div>
  )
}
