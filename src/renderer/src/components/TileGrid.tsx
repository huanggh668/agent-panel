import { useMemo } from 'react'
import type { TaskView } from '../../../shared/types'
import { TaskTile } from './TaskTile'

export function TileGrid({
  tasks,
  search,
  now,
  onOpen,
  onNewTask
}: {
  tasks: TaskView[]
  search: string
  now: number
  onOpen: (id: string) => void
  onNewTask: () => void
}): JSX.Element {
  const { q, visible } = useMemo(() => {
    const q = search.trim().toLowerCase()
    const visible = tasks.filter(
      (v) =>
        !v.task.archived &&
        (!q || v.task.title.toLowerCase().includes(q) || v.task.prompt.toLowerCase().includes(q))
    )
    return { q, visible }
  }, [tasks, search])
  if (visible.length === 0) {
    return (
      <div className="empty">
        <div className="empty-icon" aria-hidden="true">
          {q ? '🔍' : '✦'}
        </div>
        <div className="empty-title">{q ? '没有匹配的任务' : '还没有任务'}</div>
        <div className="empty-desc">
          {q ? '换个关键词试试，或清空搜索框' : '创建一个任务，让 Claude Code / Codex 开始工作'}
        </div>
        <button className="btn primary" onClick={onNewTask}>
          ＋ 新建任务
        </button>
      </div>
    )
  }
  return (
    <div className="grid">
      {visible.map((v) => (
        <TaskTile key={v.task.id} view={v} now={now} onOpen={onOpen} />
      ))}
    </div>
  )
}
