import type { TaskView } from '../../../shared/types'
import { STATUS_META, fmtCost, fmtDuration, fmtTokens, taskElapsed, totalTokens } from '../utils'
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
  const elapsed = task.startedAt !== null ? fmtDuration(taskElapsed(view, now)) : '—'
  return (
    <div
      className={`tile ${task.status === 'waiting_permission' ? 'tile-wait' : ''} ${task.status === 'failed' || task.status === 'interrupted' ? 'tile-err' : ''}`}
      onClick={() => onOpen(task.id)}
    >
      <div className="tile-head">
        <span className="dot" style={{ background: meta.color }} />
        <span className="tile-title">{task.title}</span>
        <span className={`badge badge-${task.agent}`}>{task.agent}</span>
        <span className="dim">
          {task.providerName ?? '—'}
          {task.model ? ` / ${task.model}` : ''}
        </span>
        <span className="dim" style={{ marginLeft: 'auto' }}>
          {elapsed}
        </span>
      </div>
      <div className="tile-term">
        <TerminalPane taskId={task.id} interactive={false} />
      </div>
      <div className="tile-foot">
        <span style={{ color: meta.color }}>{meta.label}</span>
        <span className="tile-action">{progress?.currentAction ?? task.errorMessage ?? ''}</span>
        {total > 0 && (
          <span className="dim">
            清单 {done}/{total}
          </span>
        )}
        <span className="dim" style={{ marginLeft: 'auto' }}>
          {usage ? `${fmtTokens(totalTokens(usage))} tok · ${fmtCost(usage.costUsd, usage.costUnknown)}` : '0 tok'}
        </span>
      </div>
    </div>
  )
}
