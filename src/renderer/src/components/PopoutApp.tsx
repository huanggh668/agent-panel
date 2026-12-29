import { useEffect, useMemo, useState } from 'react'
import { getTheme, normalizeTheme } from '../../../shared/themes'
import { usePanelData } from '../usePanelData'
import { applyTheme, ThemeContext } from '../theme'
import { STATUS_META, elapsedLabel } from '../utils'
import { TerminalPane } from './TerminalPane'

export default function PopoutApp({ taskId }: { taskId: string }): JSX.Element {
  const { tasks, settings } = usePanelData()
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(t)
  }, [])
  const taskTheme = normalizeTheme(settings?.theme)
  const palette = useMemo(() => getTheme(taskTheme), [taskTheme])

  useEffect(() => {
    applyTheme(taskTheme)
  }, [taskTheme])

  const view = tasks.find((v) => v.task.id === taskId)
  const task = view?.task
  const meta = task ? STATUS_META[task.status] : null

  return (
    <ThemeContext.Provider value={palette}>
      <div className="popout-app">
        <header className="popout-head">
          <span className="popout-brand" aria-hidden="true">
            ◆
          </span>
          {task && meta ? (
            <>
              <b className="popout-title" title={task.title}>
                {task.title}
              </b>
              <span className={`badge badge-${task.agent}`}>{task.agent}</span>
              <span className="status-pill">
                <span className="status-dot" style={{ background: meta.color }} />
                {meta.label}
              </span>
              <span className="popout-elapsed" title="耗时">
                {elapsedLabel(view!, now)}
              </span>
            </>
          ) : (
            <b className="popout-title">会话 {taskId}</b>
          )}
          <span className="popout-tag">独立窗口</span>
          <button type="button" className="btn sm popout-close" onClick={() => window.close()}>
            关闭
          </button>
        </header>
        <div className="popout-body">
          {view ? (
            <>
              {task?.status === 'waiting_permission' && (
                <div className="banner banner-wait">⚠ 正在等待权限确认——请到下方终端中处理</div>
              )}
              {task?.status === 'idle' && (
                <div className="banner banner-idle">已完成本轮任务，终端仍在线，可直接在终端中继续输入。</div>
              )}
              <div className="popout-term">
                <TerminalPane taskId={taskId} interactive />
              </div>
            </>
          ) : (
            <div className="empty">
              <div className="empty-title">任务加载中或已不存在</div>
            </div>
          )}
        </div>
      </div>
    </ThemeContext.Provider>
  )
}
