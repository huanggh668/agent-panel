import { useEffect, useRef } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import { useThemePalette } from '../theme'

export function TerminalPane({ taskId, interactive }: { taskId: string; interactive: boolean }): JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  const termRef = useRef<Terminal | null>(null)
  const palette = useThemePalette()

  useEffect(() => {
    const host = ref.current
    if (!host) return
    const term = new Terminal({
      fontSize: 12,
      fontFamily: 'Consolas, "Cascadia Mono", "Courier New", monospace',
      theme: palette.terminal,
      disableStdin: !interactive,
      scrollback: interactive ? 3000 : 500,
      convertEol: !interactive
    })
    termRef.current = term
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(host)
    let onHiddenMouseDown: ((e: MouseEvent) => void) | null = null
    if (!interactive) {
      // 宫格预览不可交互：.tile-term 的 pointer-events:none 已阻止点击到达终端；
      // 保留捕获阶段 mousedown 兜底（若 CSS 放宽交互，仍阻止隐藏 textarea 被聚焦且不阻止冒泡）
      const helperTextarea = host.querySelector<HTMLTextAreaElement>('.xterm-helper-textarea')
      if (helperTextarea) helperTextarea.tabIndex = -1
      // 仅阻止默认聚焦，不阻止冒泡，保证卡片 onClick 仍可打开会话
      onHiddenMouseDown = (e: MouseEvent): void => {
        e.preventDefault()
      }
      host.addEventListener('mousedown', onHiddenMouseDown, true)
    }
    const doFit = (): void => {
      try {
        fit.fit()
      } catch {
        // 容器尚未有尺寸
      }
    }
    doFit()
    let disposed = false
    let lastCols = 0
    let lastRows = 0
    const syncResize = (): void => {
      if (!interactive) return
      if (term.cols <= 0 || term.rows <= 0) return
      if (term.cols === lastCols && term.rows === lastRows) return
      lastCols = term.cols
      lastRows = term.rows
      window.panel.resizeTerminal(taskId, term.cols, term.rows)
    }
    syncResize()
    const rafId = interactive
      ? window.requestAnimationFrame(() => {
          if (disposed) return
          // 不抢弹窗/输入框焦点，仅在无焦点元素时聚焦终端
          if (document.activeElement === document.body || document.activeElement === null) term.focus()
        })
      : null
    const ro = new ResizeObserver(() => {
      if (disposed) return
      doFit()
      syncResize()
    })
    ro.observe(host)
    const inputSub = interactive ? term.onData((d) => window.panel.writeTerminal(taskId, d)) : null

    // 历史返回前先缓冲实时增量，避免实时数据被晚到的历史插到前面
    let historyLoaded = false
    let pending: string[] = []
    const off = window.panel.onEvent((e) => {
      if (e.type === 'terminal-data' && e.taskId === taskId) {
        if (historyLoaded) term.write(e.data)
        else pending.push(e.data)
      }
    })
    const flushPending = (): void => {
      historyLoaded = true
      for (const chunk of pending) term.write(chunk)
      pending = []
    }
    void window.panel.terminalHistory(taskId).then(
      (h) => {
        if (disposed) return
        if (h) term.write(h)
        flushPending()
      },
      () => {
        if (disposed) return
        flushPending()
      }
    )

    return () => {
      disposed = true
      if (onHiddenMouseDown) host.removeEventListener('mousedown', onHiddenMouseDown, true)
      if (rafId !== null) window.cancelAnimationFrame(rafId)
      off()
      inputSub?.dispose()
      ro.disconnect()
      if (termRef.current === term) termRef.current = null
      term.dispose()
    }
    // 主题变化仅通过下面的 effect 更新 term.options.theme，不重建终端/重放历史
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [taskId, interactive])

  useEffect(() => {
    if (termRef.current) termRef.current.options.theme = palette.terminal
  }, [palette])

  return <div ref={ref} className="term-host" />
}
