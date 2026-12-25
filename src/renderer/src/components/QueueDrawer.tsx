import { useEffect, useState } from 'react'
import type { AppSettings, TaskView } from '../../../shared/types'

export function QueueDrawer({
  tasks,
  settings,
  onClose
}: {
  tasks: TaskView[]
  settings: AppSettings | null
  onClose: () => void
}): JSX.Element {
  // 已归档的排队任务不会被调度，也不应出现在队列抽屉中
  const queued = tasks
    .filter((v) => v.task.status === 'queued' && !v.task.archived)
    .sort((a, b) => a.task.queueOrder - b.task.queueOrder)
  const [max, setMax] = useState(settings?.maxConcurrent ?? 3)

  useEffect(() => {
    if (settings) setMax(settings.maxConcurrent)
  }, [settings])

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      if (e.isComposing || e.keyCode === 229) return
      onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  const ids = queued.map((v) => v.task.id)
  const reorder = (fn: (arr: string[]) => string[]): void => {
    void window.panel.reorderQueue(fn([...ids])).catch(() => {
      // 重排失败时忽略，界面由任务事件刷新
    })
  }
  const saveMax = async (): Promise<void> => {
    if (!settings) return
    const clamped = Math.min(20, Math.max(1, Math.round(Number(max)) || 1))
    setMax(clamped)
    try {
      await window.panel.saveSettings({ ...settings, maxConcurrent: clamped })
    } catch {
      // 保存失败时忽略，设置由事件刷新
    }
  }

  return (
    <div className="overlay" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h2>任务队列</h2>
        <div className="row" style={{ marginBottom: 10 }}>
          <span>并发上限</span>
          <input
            className="input"
            type="number"
            min={1}
            max={20}
            value={max}
            onChange={(e) => setMax(Number(e.target.value))}
            style={{ width: 80 }}
          />
          <button className="btn" onClick={() => void saveMax()}>
            保存并发
          </button>
          <span className="dim" style={{ marginLeft: 'auto' }}>
            排队 {queued.length} 个
          </span>
        </div>
        {queued.length === 0 && <div className="dim">队列为空</div>}
        {queued.map((v, idx) => (
          <div
            key={v.task.id}
            className="row"
            style={{ padding: '5px 0', borderBottom: '1px solid #21262d' }}
          >
            <span className="dim">{idx + 1}.</span>
            <span className={`badge badge-${v.task.agent}`}>{v.task.agent}</span>
            <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {v.task.title}
            </span>
            <button
              className="btn"
              title="置顶"
              disabled={idx === 0}
              onClick={() =>
                reorder((a) => {
                  const [x] = a.splice(idx, 1)
                  if (x !== undefined) a.unshift(x)
                  return a
                })
              }
            >
              置顶
            </button>
            <button
              className="btn"
              title="上移"
              disabled={idx === 0}
              onClick={() =>
                reorder((a) => {
                  const t = a[idx - 1]
                  a[idx - 1] = a[idx]
                  a[idx] = t
                  return a
                })
              }
            >
              ↑
            </button>
            <button
              className="btn"
              title="下移"
              disabled={idx === queued.length - 1}
              onClick={() =>
                reorder((a) => {
                  const t = a[idx + 1]
                  a[idx + 1] = a[idx]
                  a[idx] = t
                  return a
                })
              }
            >
              ↓
            </button>
            <button
              className="btn danger"
              title="取消排队"
              onClick={() => {
                void window.panel.cancelQueuedTask(v.task.id).catch(() => {
                  // 取消失败时忽略
                })
              }}
            >
              取消
            </button>
          </div>
        ))}
        <div className="row" style={{ justifyContent: 'flex-end', marginTop: 12 }}>
          <button className="btn" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>
    </div>
  )
}
