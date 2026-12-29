import { useEffect, useRef, useState } from 'react'
import { getTheme, THEMES, type ThemeId } from '../../../shared/themes'
import { isImeComposing } from '../utils'

interface Props {
  pageTitle: string
  sessionOpen: boolean
  running: number
  waiting: number
  queued: number
  maxConcurrent: number
  theme: ThemeId
  onThemeChange: (theme: ThemeId) => void
  onOpenQueue: () => void
  onNewTask: () => void
  onAdopt: () => void
}

export function ConsoleHeader(p: Props): JSX.Element {
  const [themeOpen, setThemeOpen] = useState(false)
  const [newOpen, setNewOpen] = useState(false)
  const pickerRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const splitRef = useRef<HTMLDivElement>(null)
  const currentTheme = getTheme(p.theme)

  useEffect(() => {
    if (!themeOpen && !newOpen) return
    const close = (): void => {
      setThemeOpen(false)
      setNewOpen(false)
    }
    const onMouseDown = (e: MouseEvent): void => {
      if (themeOpen && pickerRef.current && e.target instanceof Node && pickerRef.current.contains(e.target)) return
      if (newOpen && splitRef.current && e.target instanceof Node && splitRef.current.contains(e.target)) return
      close()
    }
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      if (isImeComposing({ isComposing: e.isComposing, keyCode: e.keyCode })) return
      e.stopPropagation()
      close()
      if (themeOpen) triggerRef.current?.focus()
    }
    window.addEventListener('mousedown', onMouseDown, true)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('resize', close)
    return () => {
      window.removeEventListener('mousedown', onMouseDown, true)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('resize', close)
    }
  }, [themeOpen, newOpen])

  useEffect(() => {
    if (!themeOpen) return
    const rafId = window.requestAnimationFrame(() => {
      const root = pickerRef.current
      if (!root) return
      const active = root.querySelector<HTMLButtonElement>('.theme-option[aria-pressed="true"]')
      const first = root.querySelector<HTMLButtonElement>('.theme-option')
      ;(active ?? first)?.focus({ preventScroll: true })
    })
    return () => window.cancelAnimationFrame(rafId)
  }, [themeOpen])

  const pickTheme = (id: ThemeId): void => {
    p.onThemeChange(id)
    setThemeOpen(false)
    triggerRef.current?.focus()
  }

  const activeCount = p.running + p.waiting

  return (
    <header className="console-header">
      <div className="ch-crumb" aria-label="面包屑">
        <span className="ch-brand">Agent Panel.</span>
        <span className="ch-sep">/</span>
        <span className="ch-page">{p.pageTitle}</span>
        {p.sessionOpen && (
          <>
            <span className="ch-sep">/</span>
            <span className="ch-page">会话</span>
          </>
        )}
      </div>

      <div className="ch-actions">
        <button
          type="button"
          className="ch-status-btn"
          onClick={p.onOpenQueue}
          title="查看队列"
        >
          <span className="chip-dot" style={{ background: 'var(--success)' }} />
          并发 {activeCount}/{p.maxConcurrent}
          <span className="ch-status-sep">·</span>
          排队 {p.queued}
        </button>

        <div className="theme-picker" ref={pickerRef}>
          <button
            ref={triggerRef}
            type="button"
            className="btn icon theme-btn ch-theme-btn"
            onClick={() => {
              setNewOpen(false)
              setThemeOpen((open) => !open)
            }}
            title={`切换主题（当前：${currentTheme.name}）`}
            aria-label={`切换主题（当前：${currentTheme.name}）`}
            aria-haspopup="dialog"
            aria-expanded={themeOpen}
          >
            ✦
          </button>
          {themeOpen && (
            <div
              className="theme-menu"
              role="dialog"
              aria-label={`选择主题（当前：${currentTheme.name}）`}
              onBlur={(e) => {
                const next = e.relatedTarget
                if (next instanceof Node && pickerRef.current?.contains(next)) return
                setThemeOpen(false)
              }}
            >
              <div className="theme-menu-head">
                <span className="theme-menu-title">主题外观</span>
                <span className="theme-menu-sub">{THEMES.length} 套配色</span>
              </div>
              <div className="theme-grid">
                {THEMES.map((t) => {
                  const active = t.id === p.theme
                  return (
                    <button
                      key={t.id}
                      type="button"
                      aria-pressed={active}
                      className={`theme-option ${active ? 'active' : ''}`}
                      onClick={() => pickTheme(t.id)}
                    >
                      <span className="theme-preview" style={{ background: t.colors['--app-bg'] }}>
                        <span
                          className="theme-preview-top"
                          style={{ background: t.colors['--bg-topbar'], borderColor: t.colors['--border'] }}
                        />
                        <span
                          className="theme-preview-panel"
                          style={{ background: t.colors['--bg-panel'], borderColor: t.colors['--border'] }}
                        >
                          <span className="theme-swatch" style={{ background: t.colors['--accent'] }} />
                          <span className="theme-swatch" style={{ background: t.colors['--accent-2'] }} />
                          <span className="theme-swatch" style={{ background: t.terminal.background }} />
                          <span className="theme-swatch" style={{ background: t.terminal.foreground }} />
                        </span>
                      </span>
                      <span className="theme-option-top">
                        <span className="theme-name">{t.name}</span>
                        {active && (
                          <span className="theme-check" aria-hidden="true">
                            ✓
                          </span>
                        )}
                      </span>
                      <span className="theme-desc">{t.description}</span>
                    </button>
                  )
                })}
              </div>
            </div>
          )}
        </div>

        <div className="split-new" ref={splitRef}>
          <button
            type="button"
            className="btn primary split-new-main"
            onClick={p.onNewTask}
            title="新建任务 (Ctrl+N)"
          >
            ＋ 新建
          </button>
          <button
            type="button"
            className="btn primary split-new-caret"
            aria-label="更多新建选项"
            aria-haspopup="menu"
            aria-expanded={newOpen}
            onClick={() => {
              setThemeOpen(false)
              setNewOpen((open) => !open)
            }}
          >
            ▾
          </button>
          {newOpen && (
            <div className="split-menu" role="menu">
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setNewOpen(false)
                  p.onNewTask()
                }}
              >
                <span aria-hidden="true">＋</span> 新建任务
                <kbd>Ctrl N</kbd>
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setNewOpen(false)
                  p.onAdopt()
                }}
              >
                <span aria-hidden="true">⇩</span> 接管外部会话
              </button>
            </div>
          )}
        </div>
      </div>
    </header>
  )
}
