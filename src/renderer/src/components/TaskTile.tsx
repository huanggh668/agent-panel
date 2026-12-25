import type { TaskView } from '../../../shared/types'
import { STATUS_META, elapsedLabel, fmtCost, fmtTokens, totalTokens } from '../utils'
import { TerminalPane } from './TerminalPane'

export function TaskTile({
  view,
  now,
  onOpen
}: {
  view: TaskView
  now: number
  onOpen: (id: string) => void
}): JSX.Element {
  const { task, progress, usage } = view
  const meta = STATUS_META[task.status]
  const done = progress?.todos.filter((t) => t.status === 'completed').length ?? 0
  const total = progress?.todos.length ?? 0
  const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0
  const elapsed = elapsedLabel(view, now)
  const provider = task.providerName ?? '—'
  const model = task.model ?? ''
  const action = progress?.currentAction ?? task.errorMessage ?? ''
  const usageText = usage
    ? `${fmtTokens(totalTokens(usage))} tok · ${fmtCost(usage.costUsd, usage.costUnknown)}`
    : '0 tok'
  const stateClass =
    task.status === 'waiting_permission'
      ? 'tile-wait'
      : task.status === 'failed' || task.status === 'interrupted'
        ? 'tile-err'
        : task.status === 'running'
          ? 'tile-running'
          : ''
  const errorDetail = task.errorMessage && task.errorMessage !== action ? `，错误 ${task.errorMessage}` : ''
  const ariaLabel = `${task.title}，${meta.label}，${task.agent}，provider ${provider}${model ? `，model ${model}` : ''}，耗时 ${elapsed}${action ? `，${action}` : ''}${errorDetail}，${usageText}${total > 0 ? `，清单 ${done}/${total}` : ''}`

  return (
    <div
      className={`tile ${stateClass}`}
      onClick={() => onOpen(task.id)}
      role="button"
      tabIndex={0}
      aria-label={ariaLabel}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onOpen(task.id)
        }
      }}
    >
      <div className="tile-head">
        <span className="tile-dot" style={{ background: meta.color }} aria-hidden="true" />
        <span className="tile-title" title={task.title}>
          {task.title}
        </span>
        <span className={`badge badge-${task.agent}`}>{task.agent}</span>
        <span className="tile-elapsed" title="耗时">
          {elapsed}
        </span>
      </div>
      <div className="tile-meta">
        <span className="tile-pill" title={`Provider：${provider}`}>
          <span className="tile-pill-label">provider</span>
          <span className="tile-pill-value">{provider}</span>
        </span>
        {model && (
          <span className="tile-pill tile-pill-model" title={`模型：${model}`}>
            <span className="tile-pill-label">model</span>
            <span className="tile-pill-value">{model}</span>
          </span>
        )}
      </div>
      <div className="tile-term" aria-hidden="true">
        <TerminalPane taskId={task.id} interactive={false} />
      </div>
      <div className="tile-foot">
        <div className="tile-foot-row">
          <span className="tile-status">
            <span className="tile-status-dot" style={{ background: meta.color }} />
            {meta.label}
          </span>
          <span className="tile-action" title={action || undefined}>
            {action}
          </span>
          <span className="tile-usage" title={usageText}>
            {usageText}
          </span>
        </div>
        {total > 0 && (
          <div className="tile-progress-row">
            <div
              className="tile-progress-track"
              role="progressbar"
              aria-label="任务清单进度"
              aria-valuemin={0}
              aria-valuemax={total}
              aria-valuenow={done}
            >
              <span className="tile-progress-fill" style={{ width: `${pct}%` }} />
            </div>
            <span className="tile-progress-text">
              清单 {done}/{total}
            </span>
          </div>
        )}
      </div>
    </div>
  )
}
