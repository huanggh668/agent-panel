import { memo, useEffect, useRef, useState } from 'react'
import type { Alert, AlertType } from '../../../shared/types'
import { formatIpcError, isImeComposing } from '../utils'

const TYPE_LABELS: Record<AlertType, string> = {
  interrupted: '异常中断',
  waiting_timeout: '等待确认超时',
  failed: '任务失败',
  stuck: '疑似卡住',
  completed: '任务完成'
}

export const AlertCenter = memo(function AlertCenter({
  alerts,
  onClose,
  onOpenTask,
  embedded = false
}: {
  alerts: Alert[]
  onClose: () => void
  onOpenTask: (taskId: string) => void
  embedded?: boolean
}): JSX.Element {
  const [error, setError] = useState<string | null>(null)
  const [markingAll, setMarkingAll] = useState(false)
  const [readingIds, setReadingIds] = useState<Set<number>>(() => new Set())
  // 同步记录在途标记请求，避免同一 tick 内的重复点击绕过 state 守卫
  const readingRef = useRef<Set<number>>(new Set())
  const markingAllRef = useRef(false)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    if (embedded) return
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      if (isImeComposing({ isComposing: e.isComposing, keyCode: e.keyCode })) return
      onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [embedded, onClose])

  const allRead = alerts.every((a) => a.read)

  const markRead = async (id: number): Promise<void> => {
    if (readingRef.current.has(id)) return
    readingRef.current.add(id)
    setReadingIds(new Set(readingRef.current))
    setError(null)
    try {
      await window.panel.markAlertRead(id)
    } catch (e) {
      if (mountedRef.current) setError(formatIpcError(e))
    } finally {
      readingRef.current.delete(id)
      if (mountedRef.current) setReadingIds(new Set(readingRef.current))
    }
  }

  const markAllRead = async (): Promise<void> => {
    if (markingAllRef.current) return
    markingAllRef.current = true
    setError(null)
    setMarkingAll(true)
    try {
      await window.panel.markAllAlertsRead()
    } catch (e) {
      if (mountedRef.current) setError(formatIpcError(e))
    } finally {
      markingAllRef.current = false
      if (mountedRef.current) setMarkingAll(false)
    }
  }

  const unreadCount = alerts.filter((a) => !a.read).length

  const content = (
    <>
      <div className="row" style={{ marginBottom: 8 }}>
        <h2 style={{ margin: 0 }}>告警中心</h2>
        {embedded && <span className="dim">未读 {unreadCount} / 共 {alerts.length}</span>}
        <button
          className="btn"
          style={{ marginLeft: 'auto' }}
          disabled={markingAll || allRead}
          onClick={() => void markAllRead()}
        >
          {markingAll ? '处理中…' : '全部标为已读'}
        </button>
      </div>
      {embedded && <div className="page-hint">告警触发规则与通知渠道可在「设置 → 告警」中调整。</div>}
      {error && <div style={{ color: 'var(--danger-text)', fontSize: 12, marginBottom: 8 }}>{error}</div>}
      {alerts.length === 0 && <div className="dim">暂无告警</div>}
      <div className={embedded ? 'alert-list-embedded' : ''}>
        {alerts.map((a) => (
          <div key={a.id} className={`alert-row ${a.read ? '' : 'unread'}`}>
            <span
              className="dot"
              style={{
                background: a.level === 'strong' ? 'var(--danger)' : 'var(--warning)',
                marginTop: 4
              }}
            />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div>
                <b>[{TYPE_LABELS[a.type] ?? a.type}]</b> {a.message}
              </div>
              <div className="dim">{new Date(a.ts).toLocaleString()}</div>
            </div>
            {!a.read && <span className="unread-dot" title="未读" />}
            <button className="btn sm" onClick={() => onOpenTask(a.taskId)}>
              查看
            </button>
            {!a.read && (
              <button
                className="btn sm"
                disabled={readingIds.has(a.id)}
                onClick={() => void markRead(a.id)}
              >
                {readingIds.has(a.id) ? '处理中…' : '已读'}
              </button>
            )}
          </div>
        ))}
      </div>
      {!embedded && (
        <div className="row" style={{ justifyContent: 'flex-end', marginTop: 12 }}>
          <button className="btn" onClick={onClose}>
            关闭
          </button>
        </div>
      )}
    </>
  )

  if (embedded) return <div className="alert-embedded">{content}</div>

  return (
    <div
      className="overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="modal" style={{ width: 720 }} onMouseDown={(e) => e.stopPropagation()}>
        {content}
      </div>
    </div>
  )
})
