interface Props {
  hostname: string
  workspaceLabel: string
  onNewTask: () => void
}

export function BottomDock({ hostname, workspaceLabel, onNewTask }: Props): JSX.Element {
  return (
    <div className="bottom-dock" role="toolbar" aria-label="本机快捷栏">
      <span className="dock-host" title="本机主机名">
        <span className="dock-host-dot" aria-hidden="true" />
        本机 · {hostname || 'localhost'}
      </span>
      {workspaceLabel && (
        <span className="dock-ws" title="当前工作区">
          {workspaceLabel}
        </span>
      )}
      <button type="button" className="dock-new" onClick={onNewTask} title="新建任务 (Ctrl+N)">
        ＋ 新建
      </button>
      <span className="dock-hint">Alt ← → 切换工作区</span>
    </div>
  )
}
