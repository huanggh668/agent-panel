import { useCallback, useEffect, useMemo, useState } from 'react'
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

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])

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
                <div>任务加载中或已不存在</div>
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
  )
}
