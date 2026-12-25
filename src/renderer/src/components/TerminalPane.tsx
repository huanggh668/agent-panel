import { useEffect, useRef } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'

export function TerminalPane({ taskId, interactive }: { taskId: string; interactive: boolean }): JSX.Element {
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!ref.current) return
    const term = new Terminal({
      fontSize: 12,
      fontFamily: 'Consolas, "Cascadia Mono", "Courier New", monospace',
      theme: { background: '#0d1117', foreground: '#c9d1d9' },
      disableStdin: !interactive,
      scrollback: interactive ? 3000 : 500,
      convertEol: true
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(ref.current)
    const doFit = (): void => {
      try {
        fit.fit()
      } catch {
        // 容器尚未有尺寸
      }
    }
    doFit()
    let disposed = false
    const ro = new ResizeObserver(() => {
      if (disposed) return
      doFit()
      if (interactive) window.panel.resizeTerminal(taskId, term.cols, term.rows)
    })
    ro.observe(ref.current)
    const inputSub = interactive ? term.onData((d) => window.panel.writeTerminal(taskId, d)) : null
    if (interactive) window.panel.resizeTerminal(taskId, term.cols, term.rows)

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
      off()
      inputSub?.dispose()
      ro.disconnect()
      term.dispose()
    }
  }, [taskId, interactive])

  return <div ref={ref} style={{ width: '100%', height: '100%', overflow: 'hidden' }} />
}
