import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  Alert,
  AppInfo,
  AppSettings,
  DailyTotals,
  ProviderSnapshot,
  TaskView,
  VersionInfo
} from '../../shared/types'

export interface PanelData {
  tasks: TaskView[]
  settings: AppSettings | null
  providers: ProviderSnapshot | null
  alerts: Alert[]
  versions: VersionInfo[]
  appInfo: AppInfo | null
  daily: DailyTotals | null
}

export function usePanelData(): PanelData {
  const [tasks, setTasks] = useState<TaskView[]>([])
  const [settings, setSettings] = useState<AppSettings | null>(null)
  const [providers, setProviders] = useState<ProviderSnapshot | null>(null)
  const [alerts, setAlerts] = useState<Alert[]>([])
  const [versions, setVersions] = useState<VersionInfo[]>([])
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null)
  const [daily, setDaily] = useState<DailyTotals | null>(null)

  // 避免短时间内的多个事件触发重复的全量拉取：进行中时标记 dirty，结束后补拉一次
  const tasksBusyRef = useRef(false)
  const tasksDirtyRef = useRef(false)
  const alertsBusyRef = useRef(false)
  const alertsDirtyRef = useRef(false)

  const refreshTasks = useCallback(async () => {
    if (tasksBusyRef.current) {
      tasksDirtyRef.current = true
      return
    }
    tasksBusyRef.current = true
    try {
      do {
        tasksDirtyRef.current = false
        const [list, dailyTotals] = await Promise.all([window.panel.listTasks(), window.panel.getDailyTotals()])
        setTasks(list)
        setDaily(dailyTotals)
      } while (tasksDirtyRef.current)
    } catch {
      // 忽略瞬时 IPC 失败，后续事件会再次触发刷新
    } finally {
      tasksBusyRef.current = false
    }
  }, [])

  const refreshAlerts = useCallback(async () => {
    if (alertsBusyRef.current) {
      alertsDirtyRef.current = true
      return
    }
    alertsBusyRef.current = true
    try {
      do {
        alertsDirtyRef.current = false
        setAlerts(await window.panel.listAlerts())
      } while (alertsDirtyRef.current)
    } catch {
      // 忽略瞬时 IPC 失败
    } finally {
      alertsBusyRef.current = false
    }
  }, [])

  useEffect(() => {
    void (async () => {
      const [s, p, v, info] = await Promise.all([
        window.panel.getSettings().catch(() => null),
        window.panel.getProviders().catch(() => null),
        window.panel.getVersions().catch(() => null),
        window.panel.appInfo().catch(() => null)
      ])
      if (s) setSettings(s)
      if (p) setProviders(p)
      if (v) setVersions(v)
      if (info) setAppInfo(info)
      await refreshTasks()
      await refreshAlerts()
    })()
    const off = window.panel.onEvent((e) => {
      switch (e.type) {
        case 'tasks-changed':
        case 'usage':
        case 'terminal-exit':
          void refreshTasks()
          break
        case 'progress':
          setTasks((prev) => prev.map((v) => (v.task.id === e.progress.taskId ? { ...v, progress: e.progress } : v)))
          break
        case 'alerts-changed':
          void refreshAlerts()
          break
        case 'settings-changed':
          setSettings(e.settings)
          break
        case 'providers-changed':
          setProviders(e.snapshot)
          break
        case 'versions-changed':
          setVersions(e.versions)
          break
        default:
          break
      }
    })
    return off
  }, [refreshTasks, refreshAlerts])

  return { tasks, settings, providers, alerts, versions, appInfo, daily }
}
