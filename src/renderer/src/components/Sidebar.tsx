import { useEffect, useRef, useState } from 'react'
import type { Task, TaskView } from '../../../shared/types'
import {
  STATUS_META,
  canResumeTask,
  elapsedLabel,
  fmtTokens,
  isImeComposing,
  totalTokens
} from '../utils'

interface Props {
  tasks: TaskView[]
  activeTaskId: string | null
  search: string
  onSelect: (taskId: string) => void
}

const GROUPS: { title: string; filter: (v: TaskView) => boolean; sort?: (a: TaskView, b: TaskView) => number }[] = [
  { title: '待确认', filter: (v) => v.task.status === 'waiting_permission' && !v.task.archived },
  { title: '运行中', filter: (v) => v.task.status === 'running' && !v.task.archived },
  {
    title: '排队中',
    filter: (v) => v.task.status === 'queued' && !v.task.archived,
    sort: (a, b) => a.task.queueOrder - b.task.queueOrder
  },
  { title: '空闲/已完成', filter: (v) => (v.task.status === 'idle' || v.task.status === 'closed') && !v.task.archived },
  { title: '异常/中断', filter: (v) => (v.task.status === 'interrupted' || v.task.status === 'failed') && !v.task.archived },
  { title: '已取消', filter: (v) => v.task.status === 'cancelled' && !v.task.archived },
  { title: '已归档', filter: (v) => v.task.archived }
]

export function Sidebar({ tasks, activeTaskId, search, onSelect }: Props): JSX.Element {
  const [menu, setMenu] = useState<{ x: number; y: number; id: string } | null>(null)
  const [editing, setEditing] = useState<{ id: string; title: string; original: string } | null>(null)
  const [now, setNow] = useState(() => Date.now())
  // 标记当前编辑已提交/取消，防止 Enter 与 blur 重复提交
  const renameDoneRef = useRef(false)
  // 递增令牌：仅当前编辑的请求返回时才关闭输入框，避免旧请求晚到关闭新编辑
  const editTokenRef = useRef(0)
  const menuRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => {
    if (!menu) return
    const close = (): void => setMenu(null)
    const onMouseDown = (e: MouseEvent): void => {
      // 点击菜单自身不关闭，交给菜单项 onClick 处理
      if (menuRef.current && e.target instanceof Node && menuRef.current.contains(e.target)) return
      close()
    }
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') close()
    }
    window.addEventListener('mousedown', onMouseDown, true)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('mousedown', onMouseDown, true)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [menu])

  const q = search.trim().toLowerCase()
  const filtered = tasks.filter(
    (v) =>
      !q ||
      v.task.title.toLowerCase().includes(q) ||
      v.task.prompt.toLowerCase().includes(q)
  )

  const startEditing = (t: Task): void => {
    editTokenRef.current += 1
    renameDoneRef.current = false
    setEditing({ id: t.id, title: t.title, original: t.title })
  }

  const commitRename = async (): Promise<void> => {
    if (!editing || renameDoneRef.current) return
    renameDoneRef.current = true
    const { id, original } = editing
    const title = editing.title.trim()
    const token = editTokenRef.current
    if (!title || title === original.trim()) {
      setEditing((cur) => (cur && cur.id === id && editTokenRef.current === token ? null : cur))
      return
    }
    try {
      await window.panel.renameTask(id, title)
    } catch {
      // 重命名失败时保留原状态，由任务刷新还原
    } finally {
      setEditing((cur) => (cur && cur.id === id && editTokenRef.current === token ? null : cur))
    }
  }

  const menuTask = menu ? tasks.find((x) => x.task.id === menu.id)?.task : undefined
  const menuCanResume = !!menuTask && canResumeTask(menuTask)

  return (
    <aside className="sidebar">
      {GROUPS.map((g) => {
        const items = filtered.filter(g.filter)
        if (g.sort) items.sort(g.sort)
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
                    setMenu({
                      x: Math.max(0, Math.min(e.clientX, window.innerWidth - 140)),
                      y: Math.max(0, Math.min(e.clientY, window.innerHeight - 130)),
                      id: t.id
                    })
                  }}
                >
                  <div className={`side-item-top ${editingThis ? 'editing' : ''}`}>
                    <span className="dot" style={{ background: meta.color }} />
                    {editingThis ? (
                      <input
                        className="input xs side-edit"
                        autoFocus
                        maxLength={60}
                        value={editing.title}
                        onChange={(e) => {
                          const value = e.target.value
                          setEditing((cur) => (cur && cur.id === t.id ? { ...cur, title: value } : cur))
                        }}
                        onBlur={() => void commitRename()}
                        onKeyDown={(e) => {
                          if (isImeComposing({ isComposing: e.nativeEvent.isComposing, keyCode: e.keyCode })) return
                          if (e.key === 'Enter') {
                            e.preventDefault()
                            void commitRename()
                          } else if (e.key === 'Escape') {
                            renameDoneRef.current = true
                            setEditing(null)
                          }
                        }}
                        onClick={(e) => e.stopPropagation()}
                      />
                    ) : (
                      <span className="side-title" title={t.title}>
                        {t.title}
                      </span>
                    )}
                  </div>
                  <div className="side-item-sub">
                    <span className={`badge badge-${t.agent}`}>{t.agent}</span>
                    <span className="dim side-meta">
                      {elapsedLabel(v, now)}
                      {v.usage ? ` · ${fmtTokens(totalTokens(v.usage))}` : ''}
                    </span>
                  </div>
                </div>
              )
            })}
          </section>
        )
      })}
      {menu && (
        <div
          ref={menuRef}
          className="ctx-menu"
          style={{ left: menu.x, top: menu.y }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <div
            className="ctx-item"
            onClick={() => {
              const t = tasks.find((x) => x.task.id === menu.id)?.task
              setMenu(null)
              if (t) startEditing(t)
            }}
          >
            重命名
          </div>
          <div
            className="ctx-item"
            style={menuCanResume ? undefined : { opacity: 0.45, cursor: 'not-allowed' }}
            title={menuCanResume ? undefined : '仅可恢复已有 CLI 会话且未在运行/排队/等待确认的任务'}
            aria-disabled={!menuCanResume}
            onClick={() => {
              const id = menu.id
              setMenu(null)
              if (!menuCanResume) return
              void window.panel
                .resumeTask(id)
                .then((r) => r && onSelect(r.id))
                .catch(() => {
                  // 恢复失败时忽略，界面由任务事件刷新
                })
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
            {menuTask?.archived ? '取消归档' : '归档'}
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
