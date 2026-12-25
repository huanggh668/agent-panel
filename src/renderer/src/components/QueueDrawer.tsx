import { useEffect, useRef, useState } from 'react'
import type { AppSettings, TaskView } from '../../../shared/types'
import { formatIpcError, isImeComposing, reconcileQueueOrder } from '../utils'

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
  const queuedIds = queued.map((v) => v.task.id)
  const queuedKey = queuedIds.join('\u0000')

  // order 为乐观显示顺序；渲染时与当前 queuedIds 合并，保证新增/移除立即生效
  const [order, setOrder] = useState<string[]>(() => queuedIds)
  const [maxInput, setMaxInput] = useState(() => String(settings?.maxConcurrent ?? 3))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const orderRef = useRef<string[]>(queuedIds)
  // 同步最新的可见队列 id，供异步失败回滚读取
  const queuedIdsRef = useRef<string[]>(queuedIds)
  const pendingRef = useRef<string[] | null>(null)
  const flushingRef = useRef(false)
  const savingRef = useRef(false)

  const maxConcurrent = settings?.maxConcurrent
  useEffect(() => {
    if (maxConcurrent === undefined || savingRef.current) return
    setMaxInput(String(maxConcurrent))
  }, [maxConcurrent])

  useEffect(() => {
    queuedIdsRef.current = queuedIds
    const prev = orderRef.current
    const next = reconcileQueueOrder(prev, queuedIds)
    if (next.length !== prev.length || next.some((id, i) => id !== prev[i])) {
      orderRef.current = next
      setOrder(next)
    }
    // queuedKey 为 queuedIds 的签名，仅在可见队列变化时同步
  }, [queuedKey])

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      if (isImeComposing({ isComposing: e.isComposing, keyCode: e.keyCode })) return
      onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  const displayIds = reconcileQueueOrder(order, queuedIds)
  const byId = new Map(queued.map((v) => [v.task.id, v]))
  const display = displayIds
    .map((id) => byId.get(id))
    .filter((v): v is TaskView => v !== undefined)

  const flush = async (): Promise<void> => {
    if (flushingRef.current) return
    flushingRef.current = true
    try {
      while (pendingRef.current) {
        const target = pendingRef.current
        pendingRef.current = null
        try {
          await window.panel.reorderQueue(target)
        } catch (err) {
          pendingRef.current = null
          setError(formatIpcError(err))
          const reset = [...queuedIdsRef.current]
          orderRef.current = reset
          setOrder(reset)
          break
        }
      }
    } finally {
      flushingRef.current = false
    }
  }

  const reorder = (fn: (arr: string[]) => string[]): void => {
    const base = reconcileQueueOrder(orderRef.current, queuedIds)
    const next = fn([...base])
    orderRef.current = next
    setOrder(next)
    pendingRef.current = next
    setError(null)
    void flush()
  }

  const saveMax = async (): Promise<void> => {
    if (!settings || savingRef.current) return
    const trimmed = maxInput.trim()
    const n = Number(trimmed)
    if (trimmed === '' || !Number.isFinite(n)) {
      setError('并发上限需为 1–20 的数字')
      return
    }
    const clamped = Math.min(20, Math.max(1, Math.round(n)))
    setError(null)
    savingRef.current = true
    setSaving(true)
    try {
      await window.panel.saveSettings({ ...settings, maxConcurrent: clamped })
      setMaxInput(String(clamped))
    } catch (err) {
      setError(formatIpcError(err))
      setMaxInput(String(settings.maxConcurrent))
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  const cancelQueued = async (id: string): Promise<void> => {
    if (!window.confirm('确定取消该排队任务？')) return
    setError(null)
    try {
      await window.panel.cancelQueuedTask(id)
    } catch (err) {
      setError(formatIpcError(err))
    }
  }

  return (
    <div
      className="overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="modal" onMouseDown={(e) => e.stopPropagation()}>
        <h2>任务队列</h2>
        <div className="row" style={{ marginBottom: 10 }}>
          <span>并发上限</span>
          <input
            className="input"
            type="number"
            min={1}
            max={20}
            value={maxInput}
            disabled={!settings || saving}
            onChange={(e) => setMaxInput(e.target.value)}
            style={{ width: 80 }}
          />
          <button className="btn" disabled={!settings || saving} onClick={() => void saveMax()}>
            {saving ? '保存中…' : '保存并发'}
          </button>
          <span className="dim" style={{ marginLeft: 'auto' }}>
            排队 {display.length} 个
          </span>
        </div>
        {error && <div style={{ color: 'var(--danger-text)', fontSize: 12, marginBottom: 8 }}>{error}</div>}
        {display.length === 0 && <div className="dim">队列为空</div>}
        {display.map((v, idx) => (
          <div
            key={v.task.id}
            className="row"
            style={{ padding: '5px 0', borderBottom: '1px solid var(--border)' }}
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
              disabled={idx === display.length - 1}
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
              onClick={() => void cancelQueued(v.task.id)}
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
