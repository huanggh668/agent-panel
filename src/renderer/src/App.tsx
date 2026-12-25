import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { getTheme, normalizeTheme, type ThemeId } from '../../shared/themes'
import { usePanelData } from './usePanelData'
import { TopBar } from './components/TopBar'
import { Sidebar } from './components/Sidebar'
import { TileGrid } from './components/TileGrid'
import { SessionView } from './components/SessionView'
import { NewTaskDialog } from './components/NewTaskDialog'
import { QueueDrawer } from './components/QueueDrawer'
import { SettingsDialog } from './components/SettingsDialog'
import { AlertCenter } from './components/AlertCenter'
import { playBeep } from './utils'
import { applyTheme, ThemeContext } from './theme'

type View = { type: 'grid' } | { type: 'session'; taskId: string }

export default function App(): JSX.Element {
  const data = usePanelData()
  const { tasks, settings, providers, daily, alerts, versions, appInfo } = data
  const [view, setView] = useState<View>({ type: 'grid' })
  const [search, setSearch] = useState('')
  const [sidebarOpen, setSidebarOpen] = useState(true)
  const [newTaskOpen, setNewTaskOpen] = useState(false)
  const [queueOpen, setQueueOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [alertsOpen, setAlertsOpen] = useState(false)
  const [now, setNow] = useState(() => Date.now())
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
        // 主进程按 settings-changed 回写；若回包缺失或主题被规范化成别的值，则回退到已持久化的主题
        setThemeId(saved?.theme === id ? id : normalizeTheme(latestSettingsRef.current?.theme))
      })
      .catch(() => {
        if (seq !== requestSeqRef.current) return
        requestedThemeRef.current = null
        lastSentRef.current = null
        setThemeId(normalizeTheme(latestSettingsRef.current?.theme))
      })
  }, [])

  // 设置从主进程加载/其他窗口保存时同步主题：
  // 存在未决意图时不因 settings-changed 清空（可能是旧请求的迟到事件），仅在意图尚未发出时补发。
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
      // 已生效主题重复点击：不产生无意义的保存请求；有未决意图时仍需发出最新意图
      if (requestedThemeRef.current === null && id === normalizeTheme(cur.theme)) return
      requestedThemeRef.current = id
      setThemeId(id)
      persistTheme(id)
    },
    [persistTheme]
  )

  const closeNewTask = useCallback(() => setNewTaskOpen(false), [])
  const closeQueue = useCallback(() => setQueueOpen(false), [])
  const closeSettings = useCallback(() => setSettingsOpen(false), [])
  const closeAlerts = useCallback(() => setAlertsOpen(false), [])
  const openNewTask = useCallback(() => {
    setQueueOpen(false)
    setSettingsOpen(false)
    setAlertsOpen(false)
    setNewTaskOpen(true)
  }, [])
  const openQueue = useCallback(() => {
    setNewTaskOpen(false)
    setSettingsOpen(false)
    setAlertsOpen(false)
    setQueueOpen(true)
  }, [])
  const openSettings = useCallback(() => {
    setNewTaskOpen(false)
    setQueueOpen(false)
    setAlertsOpen(false)
    setSettingsOpen(true)
  }, [])
  const openAlerts = useCallback(() => {
    setNewTaskOpen(false)
    setQueueOpen(false)
    setSettingsOpen(false)
    setAlertsOpen(true)
  }, [])
  const openTask = useCallback((taskId: string) => {
    setNewTaskOpen(false)
    setQueueOpen(false)
    setSettingsOpen(false)
    setAlertsOpen(false)
    setView({ type: 'session', taskId })
  }, [])
  const backToGrid = useCallback(() => setView({ type: 'grid' }), [])
  const handleCreated = useCallback(() => {
    setNewTaskOpen(false)
    setView({ type: 'grid' })
  }, [])
  const handleSettingsSaved = useCallback(() => setSettingsOpen(false), [])
  const toggleSidebar = useCallback(() => setSidebarOpen((s) => !s), [])

  useEffect(
    () =>
      window.panel.onEvent((e) => {
        if (e.type === 'play-sound') playBeep(e.sound)
        if (e.type === 'new-task') openNewTask()
        if (e.type === 'open-task' && e.taskId) openTask(e.taskId)
      }),
    [openNewTask, openTask]
  )

  const counts = useMemo(() => {
    // 与调度器口径一致：running/waiting 统计全部任务（已归档但仍在运行/待确认的仍占并发槽），
    // queued 仅统计未归档任务（调度器跳过已归档的排队项）。
    return {
      running: tasks.filter((v) => v.task.status === 'running').length,
      waiting: tasks.filter((v) => v.task.status === 'waiting_permission').length,
      queued: tasks.filter((v) => v.task.status === 'queued' && !v.task.archived).length
    }
  }, [tasks])
  const active = view.type === 'session' ? tasks.find((v) => v.task.id === view.taskId) : undefined

  return (
    <ThemeContext.Provider value={themePalette}>
      <div className="app">
        <TopBar
          running={counts.running}
          waiting={counts.waiting}
          queued={counts.queued}
          maxConcurrent={settings?.maxConcurrent ?? 3}
          daily={daily}
          search={search}
          onSearch={setSearch}
          onNewTask={openNewTask}
          onOpenQueue={openQueue}
          onOpenSettings={openSettings}
          onOpenAlerts={openAlerts}
          unreadAlerts={alerts.filter((a) => !a.read).length}
          updateAvailable={versions.some((v) => v.updateAvailable)}
          onToggleSidebar={toggleSidebar}
          theme={themeId}
          onThemeChange={handleThemeChange}
        />
        <div className="body">
          {sidebarOpen && (
            <Sidebar
              tasks={tasks}
              activeTaskId={view.type === 'session' ? view.taskId : null}
              search={search}
              onSelect={openTask}
            />
          )}
          <main className="main">
            {view.type === 'session' ? (
              active ? (
                <SessionView
                  key={active.task.id}
                  view={active}
                  now={now}
                  onBack={backToGrid}
                  onOpen={openTask}
                />
              ) : (
                <div className="empty">
                  <div className="empty-icon" aria-hidden="true">
                    🛰
                  </div>
                  <div className="empty-title">任务加载中或已不存在</div>
                  <button className="btn" onClick={backToGrid}>
                    ← 返回宫格
                  </button>
                </div>
              )
            ) : (
              <TileGrid
                tasks={tasks}
                search={search}
                now={now}
                onOpen={openTask}
                onNewTask={openNewTask}
              />
            )}
          </main>
        </div>
        {newTaskOpen && (
          <NewTaskDialog providers={providers} settings={settings} onClose={closeNewTask} onCreated={handleCreated} />
        )}
        {queueOpen && <QueueDrawer tasks={tasks} settings={settings} onClose={closeQueue} />}
        {settingsOpen && settings && (
          <SettingsDialog
            settings={settings}
            providers={providers}
            versions={versions}
            appInfo={appInfo}
            onClose={closeSettings}
            onSaved={handleSettingsSaved}
          />
        )}
        {alertsOpen && <AlertCenter alerts={alerts} onClose={closeAlerts} onOpenTask={openTask} />}
      </div>
    </ThemeContext.Provider>
  )
}
