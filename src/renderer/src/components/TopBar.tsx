import { useEffect, useRef, useState } from 'react'
import { getTheme, THEMES, type ThemeId } from '../../../shared/themes'
import type { DailyTotals } from '../../../shared/types'
import { STATUS_META, fmtCost, fmtTokens, isImeComposing } from '../utils'

export interface TopBarProps {
  running: number
  waiting: number
  queued: number
  maxConcurrent: number
  daily: DailyTotals | null
  search: string
  onSearch: (v: string) => void
  onNewTask: () => void
  onAdopt: () => void
  onOpenQueue: () => void
  onOpenSettings: () => void
  onOpenAlerts: () => void
  unreadAlerts: number
  updateAvailable: boolean
  onToggleSidebar: () => void
  theme: ThemeId
  onThemeChange: (theme: ThemeId) => void
}

export function TopBar(p: TopBarProps): JSX.Element {
  const [themeOpen, setThemeOpen] = useState(false)
  const pickerRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const currentTheme = getTheme(p.theme)

  useEffect(() => {
    if (!themeOpen) return
    const close = (): void => setThemeOpen(false)
    const onMouseDown = (e: MouseEvent): void => {
      if (pickerRef.current && e.target instanceof Node && pickerRef.current.contains(e.target)) return
      close()
    }
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      if (isImeComposing({ isComposing: e.isComposing, keyCode: e.keyCode })) return
      e.stopPropagation()
      close()
      triggerRef.current?.focus()
    }
    window.addEventListener('mousedown', onMouseDown, true)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('resize', close)
    return () => {
      window.removeEventListener('mousedown', onMouseDown, true)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('resize', close)
    }
  }, [themeOpen])

  // 打开主题弹层后把焦点移到当前激活选项（找不到则第一个），不滚动页面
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

  return (
    <header className="topbar">
      <button className="btn icon" onClick={p.onToggleSidebar} title="折叠/展开侧栏">
        ☰
      </button>
      <b className="brand">Agent Panel</b>
      <span className="chip">
        <span className="chip-dot" style={{ background: STATUS_META.running.color }} />
        运行中 {p.running}
      </span>
      <span className="chip">
        <span className="chip-dot" style={{ background: STATUS_META.waiting_permission.color }} />
        待确认 {p.waiting}
      </span>
      <button className="chip chip-btn" onClick={p.onOpenQueue}>{`并发 ${p.running + p.waiting}/${p.maxConcurrent} · 排队 ${p.queued}`}</button>
      <span className="dim">
        {p.daily
          ? `今日 ${fmtTokens(p.daily.totalTokens)} tok · ${fmtCost(p.daily.costUsd, false)}`
          : '今日 0 tok'}
      </span>
      <input
        className="input search"
        placeholder="搜索任务…"
        value={p.search}
        onChange={(e) => p.onSearch(e.target.value)}
      />
      <button className="btn primary" onClick={p.onNewTask}>
        ＋ 新建任务
      </button>
      <button
        className="btn"
        onClick={p.onAdopt}
        title="接管外部会话（也可将会话文件、项目目录或会话路径/ID 拖入窗口）"
      >
        接管
      </button>
      <button className="btn icon" onClick={p.onOpenAlerts} title="告警中心">
        🔔{p.unreadAlerts > 0 ? <span className="count">{p.unreadAlerts}</span> : null}
      </button>
      <div className="theme-picker" ref={pickerRef}>
        <button
          ref={triggerRef}
          type="button"
          className="btn icon theme-btn"
          onClick={() => setThemeOpen((open) => !open)}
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
      <button className="btn icon" onClick={p.onOpenSettings} title="设置">
        ⚙{p.updateAvailable ? <span className="count">新</span> : null}
      </button>
    </header>
  )
}
