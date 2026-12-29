import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent as ReactDragEvent } from 'react'
import { getTheme, normalizeTheme, type ThemeId } from '../../shared/themes'
import type { AdoptDropResult } from '../../shared/types'
import { usePanelData } from './usePanelData'
import { ConsoleNav } from './components/ConsoleNav'
import { ConsoleHeader } from './components/ConsoleHeader'
import { BottomDock } from './components/BottomDock'
import { OverviewPage } from './components/OverviewPage'
import { SessionsPage } from './components/SessionsPage'
import { SkillsPage } from './components/SkillsPage'
import { SpecFilesPage } from './components/SpecFilesPage'
import { McpPage } from './components/McpPage'
import { SessionView } from './components/SessionView'
import { NewTaskDialog } from './components/NewTaskDialog'
import { AdoptionDialog } from './components/AdoptionDialog'
import { QueueDrawer } from './components/QueueDrawer'
import { SettingsDialog } from './components/SettingsDialog'
import { AlertCenter } from './components/AlertCenter'
import { ACTIVE_WORKSPACE_KEY, CARD_DRAG_MIME, PAGE_LABELS, PAGE_ORDER, workspaceName, type PageId } from './pages'
import { formatIpcError, isImeComposing, playBeep } from './utils'
import { applyTheme, ThemeContext } from './theme'

export default function App(): JSX.Element {
  const data = usePanelData()
  const { tasks, settings, providers, daily, alerts, versions, appInfo } = data
  const [page, setPage] = useState<PageId>('overview')
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null)
  const [newTaskOpen, setNewTaskOpen] = useState(false)
  const [adoptOpen, setAdoptOpen] = useState(false)
  const [adoptInitial, setAdoptInitial] = useState<AdoptDropResult | null>(null)
  const [dragActive, setDragActive] = useState(false)
  const dragDepthRef = useRef(0)
  const [queueOpen, setQueueOpen] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  const [activeWorkspace, setActiveWorkspace] = useState<string>(() => {
    try {
      return localStorage.getItem(ACTIVE_WORKSPACE_KEY) ?? ''
    } catch {
      return ''
    }
  })
  const settingsTheme = settings?.theme
  const [themeId, setThemeId] = useState<ThemeId>(() => normalizeTheme(settings?.theme))
  const requestedThemeRef = useRef<ThemeId | null>(null)
  const requestSeqRef = useRef(0)
  const lastSentRef = useRef<{ id: ThemeId; seq: number } | null>(null)
  const latestSettingsRef = useRef(settings)
  latestSettingsRef.current = settings

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])

  // 主题持久化不变式：
  // 1) requestedThemeRef 仅表示"最新一次用户点击意图"，由 handleThemeChange 写入；
  // 2) 只有最新请求（seq === requestSeqRef.current）的回包/失败才结算意图并清空 lastSentRef；
  //    更早请求的迟到回包一律忽略，避免 B→C→B 时旧回包提前清空或回写主题；
  // 3) settings-changed 事件不结算意图（可能来自较早请求）；仅当意图尚未发出时补发。
  const persistTheme = useCallback((id: ThemeId): void => {
    const cur = latestSettingsRef.current
    if (!cur) return
    const seq = ++requestSeqRef.current
    lastSentRef.current = { id, seq }
    void window.panel
      .saveSettings({ ...cur, theme: id })
      .then((saved) => {
        if (seq !== requestSeqRef.current) return
        requestedThemeRef.current = null
        lastSentRef.current = null
        setThemeId(saved?.theme === id ? id : normalizeTheme(latestSettingsRef.current?.theme))
      })
      .catch(() => {
        if (seq !== requestSeqRef.current) return
        requestedThemeRef.current = null
        lastSentRef.current = null
        setThemeId(normalizeTheme(latestSettingsRef.current?.theme))
      })
  }, [])

  useEffect(() => {
    const cur = latestSettingsRef.current
    if (!cur) return
    const t = normalizeTheme(cur.theme)
    const target = requestedThemeRef.current
    if (target === null) {
      setThemeId(t)
      return
    }
    const last = lastSentRef.current
    if (last === null || last.id !== target) persistTheme(target)
  }, [settingsTheme, persistTheme])

  useEffect(() => {
    applyTheme(themeId)
  }, [themeId])

  const themePalette = useMemo(() => getTheme(themeId), [themeId])
  const handleThemeChange = useCallback(
    (id: ThemeId): void => {
      const cur = latestSettingsRef.current
      if (!cur) return
      if (requestedThemeRef.current === null && id === normalizeTheme(cur.theme)) return
      requestedThemeRef.current = id
      setThemeId(id)
      persistTheme(id)
    },
    [persistTheme]
  )

  const explicitWorkspaces = settings?.workspaces ?? []
  const workspaces = explicitWorkspaces.length > 0 ? explicitWorkspaces : (settings?.recentWorkdirs ?? [])
  const effectiveWorkspace = settings
    ? activeWorkspace && workspaces.includes(activeWorkspace)
      ? activeWorkspace
      : (workspaces[0] ?? '')
    : activeWorkspace

  useEffect(() => {
    if (!settings) return
    if (effectiveWorkspace !== activeWorkspace) setActiveWorkspace(effectiveWorkspace)
    try {
      if (effectiveWorkspace) localStorage.setItem(ACTIVE_WORKSPACE_KEY, effectiveWorkspace)
      else localStorage.removeItem(ACTIVE_WORKSPACE_KEY)
    } catch {
      // 存储不可用时仅本次会话生效
    }
  }, [settings, effectiveWorkspace, activeWorkspace])

  const selectWorkspace = useCallback((dir: string) => {
    setActiveWorkspace(dir)
    try {
      localStorage.setItem(ACTIVE_WORKSPACE_KEY, dir)
    } catch {
      // 忽略存储错误
    }
  }, [])

  const saveWorkspaceList = useCallback(async (next: string[]): Promise<void> => {
    const cur = latestSettingsRef.current
    if (!cur) return
    try {
      await window.panel.saveSettings({ ...cur, workspaces: next })
    } catch (err) {
      console.error('保存工作区列表失败', err)
    }
  }, [])

  const addWorkspace = useCallback(async (): Promise<void> => {
    const cur = latestSettingsRef.current
    if (!cur) return
    try {
      const dir = await window.panel.pickDirectory()
      if (!dir) return
      const list = cur.workspaces ?? []
      if (list.includes(dir)) {
        selectWorkspace(dir)
        return
      }
      await saveWorkspaceList([...list, dir])
      selectWorkspace(dir)
    } catch (err) {
      console.error('添加工作区失败', err)
    }
  }, [saveWorkspaceList, selectWorkspace])

  const removeWorkspace = useCallback(
    (dir: string): void => {
      const cur = latestSettingsRef.current
      if (!cur) return
      void saveWorkspaceList((cur.workspaces ?? []).filter((x) => x !== dir))
    },
    [saveWorkspaceList]
  )

  const closeNewTask = useCallback(() => setNewTaskOpen(false), [])
  const closeQueue = useCallback(() => setQueueOpen(false), [])
  const closeAdopt = useCallback(() => {
    setAdoptOpen(false)
    setAdoptInitial(null)
  }, [])

  const navigate = useCallback((next: PageId) => {
    setSelectedTaskId(null)
    setPage(next)
  }, [])

  const openNewTask = useCallback(() => {
    setQueueOpen(false)
    setAdoptOpen(false)
    setAdoptInitial(null)
    setNewTaskOpen(true)
  }, [])
  const openAdopt = useCallback(() => {
    setNewTaskOpen(false)
    setQueueOpen(false)
    setAdoptInitial(null)
    setAdoptOpen(true)
  }, [])
  const openQueue = useCallback(() => {
    setNewTaskOpen(false)
    setAdoptOpen(false)
    setAdoptInitial(null)
    setQueueOpen(true)
  }, [])
  const openModels = useCallback(() => navigate('models'), [navigate])
  const openSettings = useCallback(() => navigate('settings'), [navigate])
  const openAlerts = useCallback(() => navigate('alerts'), [navigate])
  const openTask = useCallback((taskId: string) => {
    setNewTaskOpen(false)
    setQueueOpen(false)
    setAdoptOpen(false)
    setAdoptInitial(null)
    setSelectedTaskId(taskId)
  }, [])
  const handleAdopted = useCallback((taskId: string) => {
    setAdoptOpen(false)
    setAdoptInitial(null)
    setSelectedTaskId(taskId)
  }, [])
  const backToPage = useCallback(() => setSelectedTaskId(null), [])
  const handleCreated = useCallback(() => {
    setNewTaskOpen(false)
    setSelectedTaskId(null)
  }, [])
  const handleSettingsSaved = useCallback(() => {
    // 嵌入页面保持当前页；主题与设置通过 settings-changed 事件回写
  }, [])

  const inspectAndOpenAdopt = useCallback(async (paths: string[], text: string): Promise<void> => {
    let result: AdoptDropResult
    try {
      result = await window.panel.inspectAdoptDrop({ paths, text })
    } catch (err) {
      result = { sessions: [], messages: [formatIpcError(err)] }
    }
    if (!result || (result.sessions.length === 0 && result.messages.length === 0)) return
    setNewTaskOpen(false)
    setQueueOpen(false)
    setAdoptInitial(result)
    setAdoptOpen(true)
  }, [])

  const hasFileDrag = (e: ReactDragEvent): boolean => {
    const types = e.dataTransfer?.types
    if (!types) return false
    return Array.from(types).includes('Files')
  }
  const isEditableTarget = (target: EventTarget | null): boolean =>
    target instanceof HTMLElement && target.closest('input, textarea, select, [contenteditable="true"]') !== null

  const handleDragEnter = (e: ReactDragEvent<HTMLDivElement>): void => {
    if (!hasFileDrag(e)) return
    e.preventDefault()
    dragDepthRef.current += 1
    setDragActive(true)
  }
  const handleDragOver = (e: ReactDragEvent<HTMLDivElement>): void => {
    if (hasFileDrag(e)) {
      e.preventDefault()
      e.dataTransfer.dropEffect = 'copy'
      return
    }
    const types = e.dataTransfer?.types ? Array.from(e.dataTransfer.types) : []
    if (types.includes('text/plain') && !isEditableTarget(e.target)) e.preventDefault()
  }
  const handleDragLeave = (): void => {
    if (dragDepthRef.current <= 0) return
    dragDepthRef.current -= 1
    if (dragDepthRef.current === 0) setDragActive(false)
  }
  const handleDrop = (e: ReactDragEvent<HTMLDivElement>): void => {
    const types = e.dataTransfer?.types ? Array.from(e.dataTransfer.types) : []
    if (types.includes(CARD_DRAG_MIME)) return
    if (types.includes('Files')) {
      e.preventDefault()
      dragDepthRef.current = 0
      setDragActive(false)
      const paths: string[] = []
      let files = Array.from(e.dataTransfer.files ?? [])
      if (files.length === 0 && e.dataTransfer.items) {
        files = Array.from(e.dataTransfer.items)
          .map((item) => (item.kind === 'file' ? item.getAsFile() : null))
          .filter((f): f is File => !!f)
      }
      for (const file of files) {
        try {
          const p = window.panel.getDroppedFilePath(file)
          if (p) paths.push(p)
        } catch {
          // 忽略无法取得本地路径的条目
        }
      }
      if (paths.length > 0) void inspectAndOpenAdopt(paths, '')
      return
    }
    if (isEditableTarget(e.target)) return
    const text = e.dataTransfer?.getData('text/plain') ?? ''
    if (!text.trim()) return
    e.preventDefault()
    void inspectAndOpenAdopt([], text)
  }

  useEffect(
    () =>
      window.panel.onEvent((e) => {
        if (e.type === 'play-sound') playBeep(e.sound)
        if (e.type === 'new-task') openNewTask()
        if (e.type === 'open-task' && e.taskId) openTask(e.taskId)
      }),
    [openNewTask, openTask]
  )

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.defaultPrevented || e.repeat) return
      if (isImeComposing({ isComposing: e.isComposing, keyCode: e.keyCode })) return
      const editable = isEditableTarget(e.target)
      const mod = e.ctrlKey || e.metaKey
      if (mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'n') {
        e.preventDefault()
        openNewTask()
        return
      }
      if (mod && !e.altKey && !e.shiftKey && /^[1-8]$/.test(e.key)) {
        if (editable) return
        const target = PAGE_ORDER[Number(e.key) - 1]
        if (!target) return
        e.preventDefault()
        navigate(target)
        return
      }
      if (e.altKey && !mod && !e.shiftKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        if (editable || workspaces.length < 2) return
        e.preventDefault()
        const idx = Math.max(0, workspaces.indexOf(effectiveWorkspace))
        const next =
          e.key === 'ArrowLeft'
            ? (idx - 1 + workspaces.length) % workspaces.length
            : (idx + 1) % workspaces.length
        selectWorkspace(workspaces[next])
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [openNewTask, navigate, workspaces, effectiveWorkspace, selectWorkspace])

  const counts = useMemo(() => {
    return {
      running: tasks.filter((v) => v.task.status === 'running').length,
      waiting: tasks.filter((v) => v.task.status === 'waiting_permission').length,
      queued: tasks.filter((v) => v.task.status === 'queued' && !v.task.archived).length
    }
  }, [tasks])
  const unreadAlerts = useMemo(() => alerts.filter((a) => !a.read).length, [alerts])
  const active = selectedTaskId ? tasks.find((v) => v.task.id === selectedTaskId) : undefined
  const version = appInfo?.version ?? '0.1.0'

  let pageContent: JSX.Element
  if (selectedTaskId) {
    pageContent = active ? (
      <SessionView key={active.task.id} view={active} now={now} onBack={backToPage} onOpen={openTask} />
    ) : (
      <div className="empty">
        <div className="empty-icon" aria-hidden="true">
          🛰
        </div>
        <div className="empty-title">任务加载中或已不存在</div>
        <button className="btn" onClick={backToPage}>
          ← 返回
        </button>
      </div>
    )
  } else if (page === 'overview') {
    pageContent = (
      <OverviewPage
        tasks={tasks}
        alerts={alerts}
        daily={daily}
        now={now}
        activeWorkspace={effectiveWorkspace}
        onOpenTask={openTask}
        onNewTask={openNewTask}
        onAdopt={openAdopt}
        onOpenQueue={openQueue}
        onOpenAlerts={openAlerts}
        onOpenModels={openModels}
        onOpenSettings={openSettings}
      />
    )
  } else if (page === 'sessions') {
    pageContent = <SessionsPage tasks={tasks} now={now} onOpenTask={openTask} />
  } else if (page === 'skills') {
    pageContent = <SkillsPage workdir={effectiveWorkspace} />
  } else if (page === 'specs') {
    pageContent = <SpecFilesPage workspace={effectiveWorkspace} />
  } else if (page === 'mcp') {
    pageContent = <McpPage />
  } else if (page === 'alerts') {
    pageContent = (
      <div className="page-scroll alerts-page">
        <AlertCenter alerts={alerts} onClose={() => {}} onOpenTask={openTask} embedded />
      </div>
    )
  } else if (page === 'models') {
    pageContent = settings ? (
      <div className="page-scroll settings-page">
        <div className="page-head">
          <div>
            <h1 className="page-title">模型配置</h1>
            <div className="page-sub">管理四个 Agent 的 Provider、默认模型与价格表；同时可切换到其它设置页签。</div>
          </div>
        </div>
        <SettingsDialog
          key="page-models"
          settings={settings}
          providers={providers}
          versions={versions}
          appInfo={appInfo}
          onClose={() => {}}
          onSaved={handleSettingsSaved}
          embedded
          initialTab="models"
        />
      </div>
    ) : (
      <div className="page-scroll">
        <div className="dim">加载设置中…</div>
      </div>
    )
  } else {
    pageContent = settings ? (
      <div className="page-scroll settings-page">
        <div className="page-head">
          <div>
            <h1 className="page-title">设置</h1>
            <div className="page-sub">告警规则、队列并发、版本升级、集成状态与常规选项。</div>
          </div>
        </div>
        <SettingsDialog
          key="page-settings"
          settings={settings}
          providers={providers}
          versions={versions}
          appInfo={appInfo}
          onClose={() => {}}
          onSaved={handleSettingsSaved}
          embedded
          initialTab="general"
        />
      </div>
    ) : (
      <div className="page-scroll">
        <div className="dim">加载设置中…</div>
      </div>
    )
  }

  return (
    <ThemeContext.Provider value={themePalette}>
      <div
        className="app console-app"
        onDragEnter={handleDragEnter}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
      >
        <div className="console-shell">
          <ConsoleNav
            page={page}
            runningCount={counts.running}
            unreadAlerts={unreadAlerts}
            tasks={tasks}
            workspaces={workspaces}
            explicitWorkspaces={explicitWorkspaces.length > 0}
            activeWorkspace={effectiveWorkspace}
            version={version}
            onNavigate={navigate}
            onSelectWorkspace={selectWorkspace}
            onAddWorkspace={() => void addWorkspace()}
            onRemoveWorkspace={removeWorkspace}
          />
          <div className="console-main">
            <ConsoleHeader
              pageTitle={PAGE_LABELS[page]}
              sessionOpen={selectedTaskId !== null}
              running={counts.running}
              waiting={counts.waiting}
              queued={counts.queued}
              maxConcurrent={settings?.maxConcurrent ?? 3}
              theme={themeId}
              onThemeChange={handleThemeChange}
              onOpenQueue={openQueue}
              onNewTask={openNewTask}
              onAdopt={openAdopt}
            />
            <main className="console-content">{pageContent}</main>
          </div>
        </div>
        <BottomDock
          hostname={appInfo?.hostname ?? ''}
          workspaceLabel={effectiveWorkspace ? workspaceName(effectiveWorkspace) : ''}
          onNewTask={openNewTask}
        />
        {newTaskOpen && (
          <NewTaskDialog providers={providers} settings={settings} onClose={closeNewTask} onCreated={handleCreated} />
        )}
        {adoptOpen && (
          <AdoptionDialog
            providers={providers}
            initialDrop={adoptInitial}
            onClose={closeAdopt}
            onAdopted={handleAdopted}
          />
        )}
        {queueOpen && <QueueDrawer tasks={tasks} settings={settings} onClose={closeQueue} />}
        {dragActive && (
          <div className="drop-overlay" aria-hidden="true">
            <div className="drop-overlay-card">
              <div className="drop-overlay-icon">⇩</div>
              <div className="drop-overlay-title">松开以接管外部会话</div>
              <div className="drop-overlay-sub">支持会话 JSONL 文件、项目目录或会话路径/ID 文本</div>
            </div>
          </div>
        )}
      </div>
    </ThemeContext.Provider>
  )
}
