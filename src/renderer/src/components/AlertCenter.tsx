import { useEffect, useState } from 'react'
import type { Alert, AlertType } from '../../../shared/types'
import { formatIpcError, isImeComposing } from '../utils'

const TYPE_LABELS: Record<AlertType, string> = {
  interrupted: '异常中断',
  waiting_timeout: '等待确认超时',
  failed: '任务失败',
  stuck: '疑似卡住',
  completed: '任务完成'
}

export function AlertCenter({
  alerts,
  onClose,
  onOpenTask
}: {
  alerts: Alert[]
  onClose: () => void
  onOpenTask: (taskId: string) => void
}): JSX.Element {
  const [error, setError] = useState<string | null>(null)
  const [markingAll, setMarkingAll] = useState(false)

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      if (isImeComposing({ isComposing: e.isComposing, keyCode: e.keyCode })) return
      onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  const allRead = alerts.every((a) => a.read)

  const markRead = async (id: number): Promise<void> => {
    setError(null)
    try {
      await window.panel.markAlertRead(id)
    } catch (e) {
      setError(formatIpcError(e))
    }
  }

  const markAllRead = async (): Promise<void> => {
    if (markingAll) return
    setError(null)
    setMarkingAll(true)
    try {
      await window.panel.markAllAlertsRead()
    } catch (e) {
      setError(formatIpcError(e))
    } finally {
      setMarkingAll(false)
    }
  }

  return (
    <div
      className="overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="modal" style={{ width: 720 }} onMouseDown={(e) => e.stopPropagation()}>
        <div className="row" style={{ marginBottom: 8 }}>
          <h2 style={{ margin: 0 }}>告警中心</h2>
          <button
            className="btn"
            style={{ marginLeft: 'auto' }}
            disabled={markingAll || allRead}
            onClick={() => void markAllRead()}
          >
            {markingAll ? '处理中…' : '全部标为已读'}
          </button>
        </div>
        {error && <div style={{ color: '#f85149', fontSize: 12, marginBottom: 8 }}>{error}</div>}
        {alerts.length === 0 && <div className="dim">暂无告警</div>}
        {alerts.map((a) => (
          <div key={a.id} className={`alert-row ${a.read ? '' : 'unread'}`}>
            <span
              className="dot"
              style={{ background: a.level === 'strong' ? '#f85149' : '#d29922', marginTop: 4 }}
            />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div>
                <b>[{TYPE_LABELS[a.type] ?? a.type}]</b> {a.message}
              </div>
              <div className="dim">{new Date(a.ts).toLocaleString()}</div>
            </div>
            <button
              className="btn"
              onClick={() => {
                onOpenTask(a.taskId)
                onClose()
              }}
            >
              查看
            </button>
            {!a.read && (
              <button className="btn" onClick={() => void markRead(a.id)}>
                已读
              </button>
            )}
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
