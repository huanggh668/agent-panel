import { useEffect, useRef, useState } from 'react'
import type { TaskView } from '../../../shared/types'
import { STATUS_META, fmtDuration, fmtTokens, taskElapsed } from '../utils'

interface Props {
  tasks: TaskView[]
  activeTaskId: string | null
  search: string
  onSelect: (taskId: string) => void
}

const GROUPS: { title: string; filter: (v: TaskView) => boolean }[] = [
  { title: '待确认', filter: (v) => v.task.status === 'waiting_permission' && !v.task.archived },
  { title: '运行中', filter: (v) => v.task.status === 'running' && !v.task.archived },
  { title: '排队中', filter: (v) => v.task.status === 'queued' && !v.task.archived },
  { title: '空闲/已完成', filter: (v) => (v.task.status === 'idle' || v.task.status === 'closed') && !v.task.archived },
  { title: '异常/中断', filter: (v) => (v.task.status === 'interrupted' || v.task.status === 'failed') && !v.task.archived },
  { title: '已取消', filter: (v) => v.task.status === 'cancelled' && !v.task.archived },
  { title: '已归档', filter: (v) => v.task.archived }
]

export function Sidebar({ tasks, activeTaskId, search, onSelect }: Props): JSX.Element {
  const [menu, setMenu] = useState<{ x: number; y: number; id: string } | null>(null)
  const [editing, setEditing] = useState<{ id: string; title: string } | null>(null)
  const [now, setNow] = useState(() => Date.now())
  // 标记当前编辑已提交/取消，防止 Enter 与 blur 重复提交
  const renameDoneRef = useRef(false)

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => {
    if (!menu) return
    const close = (): void => setMenu(null)
    window.addEventListener('click', close)
    return () => window.removeEventListener('click', close)
  }, [menu])

  const q = search.trim().toLowerCase()
  const filtered = tasks.filter(
    (v) =>
      !q ||
      v.task.title.toLowerCase().includes(q) ||
      v.task.prompt.toLowerCase().includes(q)
  )

  const isActive = (s: string): boolean => s === 'running' || s === 'waiting_permission'

  const commitRename = async (): Promise<void> => {
    if (!editing || renameDoneRef.current) return
    renameDoneRef.current = true
    const { id, title } = editing
    try {
      await window.panel.renameTask(id, title)
    } catch {
      // 重命名失败时保留原状态，由任务刷新还原
    } finally {
      setEditing((cur) => (cur && cur.id === id ? null : cur))
    }
  }

  return (
    <aside className="sidebar">
      {GROUPS.map((g) => {
        const items = filtered.filter(g.filter)
        if (items.length === 0) return null
        return (
          <section key={g.title}>
            <div className="group-title">
              {g.title} ({items.length})
            </div>
            {items.map((v) => {
              const t = v.task
              const meta = STATUS_META[t.status]
              const editingThis = editing?.id === t.id
              return (
                <div
                  key={t.id}
                  className={`side-item ${activeTaskId === t.id ? 'active' : ''}`}
                  onClick={() => !editingThis && onSelect(t.id)}
                  onContextMenu={(e) => {
                    e.preventDefault()
                    setMenu({ x: e.clientX, y: e.clientY, id: t.id })
                  }}
                >
                  <span className="dot" style={{ background: meta.color }} />
                  {editingThis ? (
                    <input
                      className="input xs"
                      autoFocus
                      value={editing.title}
                      onChange={(e) => setEditing({ id: t.id, title: e.target.value })}
                      onBlur={() => void commitRename()}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') void commitRename()
                        if (e.key === 'Escape') {
                          renameDoneRef.current = true
                          setEditing(null)
                        }
                      }}
                      onClick={(e) => e.stopPropagation()}
                    />
                  ) : (
                    <span className="side-title">{t.title}</span>
                  )}
                  <span className="dim side-meta">
                    {fmtDuration(taskElapsed(v, now))}
                    {v.usage ? ` · ${fmtTokens(v.usage.inputTokens + v.usage.outputTokens)}` : ''}
                  </span>
                </div>
              )
            })}
          </section>
        )
      })}
      {menu && (
        <div className="ctx-menu" style={{ left: menu.x, top: menu.y }} onClick={(e) => e.stopPropagation()}>
          <div
            className="ctx-item"
            onClick={() => {
              const t = tasks.find((x) => x.task.id === menu.id)?.task
              setMenu(null)
              if (t) {
                renameDoneRef.current = false
                setEditing({ id: t.id, title: t.title })
              }
            }}
          >
            重命名
          </div>
          <div
            className="ctx-item"
            onClick={() => {
              const v = tasks.find((x) => x.task.id === menu.id)
              const id = menu.id
              setMenu(null)
              if (v && v.task.cliSessionId && !isActive(v.task.status)) {
                void window.panel
                  .resumeTask(id)
                  .then((r) => {
                    if (r) onSelect(r.id)
                  })
                  .catch(() => {
                    // 恢复失败时忽略，界面由任务事件刷新
                  })
              }
            }}
          >
            恢复
          </div>
          <div
            className="ctx-item"
            onClick={() => {
              const v = tasks.find((x) => x.task.id === menu.id)
              const id = menu.id
              setMenu(null)
              if (v) {
                void window.panel.archiveTask(id, !v.task.archived).catch(() => {
                  // 归档失败时忽略
                })
              }
            }}
          >
            {tasks.find((x) => x.task.id === menu.id)?.task.archived ? '取消归档' : '归档'}
          </div>
          <div
            className="ctx-item danger"
            onClick={() => {
              const id = menu.id
              setMenu(null)
              if (window.confirm('确定删除该任务及其日志？此操作不可撤销。')) {
                void window.panel.deleteTask(id).catch(() => {
                  // 删除失败时忽略
                })
              }
            }}
          >
            删除
          </div>
        </div>
      )}
    </aside>
  )
}
