import type { DragEvent as ReactDragEvent } from 'react'
import type { TaskView } from '../../../shared/types'
import { STATUS_META, elapsedLabel, fmtCost, fmtTokens, totalTokens } from '../utils'
import { workspaceName } from '../pages'
import { TerminalPane } from './TerminalPane'

interface Props {
  view: TaskView
  now: number
  pinned: boolean
  dragging?: boolean
  onOpen: (id: string) => void
  onTogglePin: (id: string) => void
  onArchive: (id: string) => void
  onDragStart?: (e: ReactDragEvent<HTMLDivElement>) => void
  onDragOver?: (e: ReactDragEvent<HTMLDivElement>) => void
  onDrop?: (e: ReactDragEvent<HTMLDivElement>) => void
  onDragEnd?: () => void
}

export function SessionCard({
  view,
  now,
  pinned,
  dragging,
  onOpen,
  onTogglePin,
  onArchive,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd
}: Props): JSX.Element {
  const { task, progress, usage } = view
  const meta = STATUS_META[task.status]
  const done = progress?.todos.filter((t) => t.status === 'completed').length ?? 0
  const total = progress?.todos.length ?? 0
  const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0
  const elapsed = elapsedLabel(view, now)
  const action = progress?.currentAction ?? task.errorMessage ?? ''
  const usageText = usage
    ? `${fmtTokens(totalTokens(usage))} tok · ${fmtCost(usage.costUsd, usage.costUnknown)}`
    : '0 tok'
  const stateClass =
    task.status === 'waiting_permission'
      ? 'sc-wait'
      : task.status === 'failed' || task.status === 'interrupted'
        ? 'sc-err'
        : task.status === 'running'
          ? 'sc-running'
          : ''
  const open = (): void => onOpen(task.id)

  return (
    <div
      className={`session-card ${stateClass} ${pinned ? 'sc-pinned' : ''} ${dragging ? 'sc-dragging' : ''}`}
      role="button"
      tabIndex={0}
      draggable
      aria-label={`${task.title}，${meta.label}，${task.agent}，耗时 ${elapsed}，${usageText}`}
      onClick={open}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          open()
        }
      }}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDrop={onDrop}
      onDragEnd={onDragEnd}
    >
      <div className="sc-head">
        <span className="sc-dot" style={{ background: meta.color }} aria-hidden="true" />
        <span className="sc-title" title={task.title}>
          {task.title}
        </span>
        <span className="status-pill sc-status">
          <span className="status-dot" style={{ background: meta.color }} />
          {meta.label}
        </span>
        <button
          type="button"
          className={`sc-icon-btn sc-pin ${pinned ? 'active' : ''}`}
          title={pinned ? '取消置顶' : '置顶'}
          aria-label={pinned ? '取消置顶' : '置顶'}
          aria-pressed={pinned}
          onClick={(e) => {
            e.stopPropagation()
            onTogglePin(task.id)
          }}
        >
          {pinned ? '★' : '☆'}
        </button>
      </div>

      <div className="sc-meta">
        <span className={`badge badge-${task.agent}`}>{task.agent}</span>
        <span className="sc-ws" title={task.workdir}>
          {workspaceName(task.workdir)}
        </span>
        <span className="sc-model" title={`${task.providerName ?? '—'}${task.model ? ` / ${task.model}` : ''}`}>
          {task.providerName ?? '—'}
          {task.model ? ` · ${task.model}` : ''}
        </span>
        <span className="sc-elapsed" title="耗时">
          {elapsed}
        </span>
      </div>

      <div className="sc-term">
        <TerminalPane taskId={task.id} interactive={false} />
      </div>

      <div className="sc-foot">
        <span className="sc-action" title={action || undefined}>
          {action || '暂无当前动作'}
        </span>
        <span className="sc-id" title={`任务 ID：${task.id}`}>
          #{task.id.slice(0, 8)}
        </span>
      </div>
      <div className="sc-foot-row">
        <span className="sc-usage" title={usageText}>
          {usageText}
        </span>
        {total > 0 && (
          <span className="sc-progress" title={`清单 ${done}/${total}`}>
            <span className="sc-progress-track">
              <span className="sc-progress-fill" style={{ width: `${pct}%` }} />
            </span>
            {done}/{total}
          </span>
        )}
        <button
          type="button"
          className="btn sc-archive"
          onClick={(e) => {
            e.stopPropagation()
            onArchive(task.id)
          }}
        >
          归档
        </button>
      </div>
    </div>
  )
}
