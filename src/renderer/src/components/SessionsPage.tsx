import { useMemo, useState } from 'react'
import type { Task, TaskView } from '../../../shared/types'
import {
  STATUS_META,
  canResumeTask,
  elapsedLabel,
  fmtCost,
  fmtTokens,
  formatIpcError,
  totalTokens
} from '../utils'
import { workspaceName } from '../pages'

interface Props {
  tasks: TaskView[]
  now: number
  onOpenTask: (id: string) => void
}

type SessionFilter = 'all' | 'running' | 'waiting' | 'idle' | 'closed' | 'error' | 'queued' | 'cancelled' | 'archived'

const FILTERS: { key: SessionFilter; label: string; match: (t: Task) => boolean }[] = [
  { key: 'all', label: '全部', match: () => true },
  { key: 'running', label: '运行中', match: (t) => !t.archived && t.status === 'running' },
  { key: 'waiting', label: '等待确认', match: (t) => !t.archived && t.status === 'waiting_permission' },
  { key: 'idle', label: '待命', match: (t) => !t.archived && t.status === 'idle' },
  { key: 'closed', label: '已完成', match: (t) => !t.archived && t.status === 'closed' },
  {
    key: 'error',
    label: '异常',
    match: (t) => !t.archived && (t.status === 'failed' || t.status === 'interrupted')
  },
  { key: 'queued', label: '排队', match: (t) => !t.archived && t.status === 'queued' },
  { key: 'cancelled', label: '已取消', match: (t) => !t.archived && t.status === 'cancelled' },
  { key: 'archived', label: '已归档', match: (t) => t.archived }
]

export function SessionsPage({ tasks, now, onOpenTask }: Props): JSX.Element {
  const [filter, setFilter] = useState<SessionFilter>('all')
  const [search, setSearch] = useState('')
  const [busyId, setBusyId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const counts = useMemo(() => {
    const out = {} as Record<SessionFilter, number>
    for (const f of FILTERS) out[f.key] = tasks.filter((v) => f.match(v.task)).length
    return out
  }, [tasks])

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase()
    const match = FILTERS.find((f) => f.key === filter)?.match ?? (() => true)
    return tasks
      .filter((v) => {
        if (!match(v.task)) return false
        if (!q) return true
        const t = v.task
        return (
          t.title.toLowerCase().includes(q) ||
          t.workdir.toLowerCase().includes(q) ||
          (t.model ?? '').toLowerCase().includes(q) ||
          (t.providerName ?? '').toLowerCase().includes(q)
        )
      })
      .sort((a, b) => b.task.queuedAt - a.task.queuedAt)
  }, [tasks, filter, search])

  const resume = async (t: Task): Promise<void> => {
    if (busyId) return
    setBusyId(t.id)
    setError(null)
    try {
      const r = await window.panel.resumeTask(t.id)
      if (r) onOpenTask(r.id)
      else setError('任务状态已变化，无法恢复')
    } catch (e) {
      setError(formatIpcError(e))
    } finally {
      setBusyId(null)
    }
  }

  const popout = async (t: Task): Promise<void> => {
    setError(null)
    try {
      await window.panel.popoutTask(t.id)
    } catch (e) {
      setError(formatIpcError(e))
    }
  }

  const archive = async (t: Task): Promise<void> => {
    if (busyId) return
    setBusyId(t.id)
    setError(null)
    try {
      await window.panel.archiveTask(t.id, !t.archived)
    } catch (e) {
      setError(formatIpcError(e))
    } finally {
      setBusyId(null)
    }
  }

  const remove = async (t: Task): Promise<void> => {
    if (busyId) return
    if (!window.confirm(`确定删除会话「${t.title}」及其日志？此操作不可撤销。`)) return
    setBusyId(t.id)
    setError(null)
    try {
      await window.panel.deleteTask(t.id)
    } catch (e) {
      setError(formatIpcError(e))
    } finally {
      setBusyId(null)
    }
  }

  return (
    <div className="page-scroll sessions-page">
      <div className="page-head">
        <div>
          <h1 className="page-title">会话</h1>
          <div className="page-sub">全部任务会话（含已归档），可搜索、恢复、弹出独立窗口或归档删除。</div>
        </div>
      </div>

      <div className="sessions-toolbar">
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
        <input
          className="input sessions-search"
          placeholder="搜索标题 / 目录 / 模型 / Provider…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>

      {error && <div className="page-error">{error}</div>}

      {visible.length === 0 ? (
        <div className="ov-empty small">
          <div className="empty-desc">{tasks.length === 0 ? '暂无会话' : '没有匹配的会话'}</div>
        </div>
      ) : (
        <div className="table-wrap">
          <table className="sessions-table">
            <thead>
              <tr>
                <th>会话</th>
                <th>Agent / 工作区</th>
                <th>工作目录</th>
                <th>Provider / 模型</th>
                <th>耗时</th>
                <th>用量 / 费用</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((v) => {
                const t = v.task
                const meta = STATUS_META[t.status]
                const busy = busyId === t.id
                const usageText = v.usage
                  ? `${fmtTokens(totalTokens(v.usage))} tok · ${fmtCost(v.usage.costUsd, v.usage.costUnknown)}`
                  : '0 tok'
                return (
                  <tr key={t.id} className="session-row" onClick={() => onOpenTask(t.id)}>
                    <td className="cell-title">
                      <div className="st-title-row">
                        <span className="sc-dot" style={{ background: meta.color }} aria-hidden="true" />
                        <b title={t.title}>{t.title}</b>
                      </div>
                      <div className="st-tags">
                        <span className="status-pill">
                          <span className="status-dot" style={{ background: meta.color }} />
                          {meta.label}
                        </span>
                        {t.archived && <span className="badge arch-badge">已归档</span>}
                      </div>
                    </td>
                    <td>
                      <span className={`badge badge-${t.agent}`}>{t.agent}</span>
                      <div className="dim st-ws" title={t.workdir}>
                        {workspaceName(t.workdir)}
                      </div>
                    </td>
                    <td className="cell-path" title={t.workdir}>
                      {t.workdir}
                    </td>
                    <td className="cell-model" title={`${t.providerName ?? '—'}${t.model ? ` / ${t.model}` : ''}`}>
                      {t.providerName ?? '—'}
                      {t.model && <div className="dim">{t.model}</div>}
                    </td>
                    <td className="cell-num">{elapsedLabel(v, now)}</td>
                    <td className="cell-num">{usageText}</td>
                    <td className="cell-actions" onClick={(e) => e.stopPropagation()}>
                      <button type="button" className="btn sm" onClick={() => onOpenTask(t.id)}>
                        打开
                      </button>
                      {canResumeTask(t) && (
                        <button type="button" className="btn sm" disabled={busy} onClick={() => void resume(t)}>
                          恢复
                        </button>
                      )}
                      <button type="button" className="btn sm" onClick={() => void popout(t)}>
                        弹出
                      </button>
                      <button type="button" className="btn sm" disabled={busy} onClick={() => void archive(t)}>
                        {t.archived ? '取消归档' : '归档'}
                      </button>
                      <button type="button" className="btn sm danger" disabled={busy} onClick={() => void remove(t)}>
                        删除
                      </button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
