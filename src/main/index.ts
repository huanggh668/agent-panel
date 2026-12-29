import { app, BrowserWindow, dialog, nativeImage, Notification, Tray, type NativeImage } from 'electron'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type { AppContext } from './appContext'
import { openDb } from './db/db'
import { unreadAlertCount } from './db/alertRepo'
import { HookServer } from './monitor/hookServer'
import { TaskService } from './queue/taskService'
import { VersionManager } from './version/versionManager'
import { ALERT_TITLES } from './alerts/alertService'
import { sendWebhook, type WebhookMessage } from './alerts/webhook'
import { ensureGlobalClaudeHooks } from './sessions/hooksSettings'
import { ensureCcSwitchMigrated } from './config/ccSwitchImport'
import { isNodeAvailable, registerIpc } from './ipc'
import { isSafeId } from './validation'
import { createTray } from './tray'
import type { PanelEvent } from '../shared/ipc'
import type { Alert, AlertLevel, Task, WebhookConfig } from '../shared/types'

let mainWindow: BrowserWindow | null = null
const popoutWindows = new Map<string, BrowserWindow>()
let tray: Tray | null = null
let quitting = false
let ctx: AppContext | null = null
let pollTimer: NodeJS.Timeout | null = null
let alertTimer: NodeJS.Timeout | null = null
let versionTimer: NodeJS.Timeout | null = null
let rendererReady = false
let trayIcons: { normal: NativeImage | null; alert: NativeImage | null } | null = null
// 保留通知对象引用，避免被 GC 回收导致 click 回调失效
const liveNotifications = new Set<Notification>()

const MAX_PENDING_EVENTS = 50
const pendingEvents: PanelEvent[] = []

type BufferedEventType = 'new-task' | 'open-task' | 'play-sound'

function shouldBufferEvent(e: PanelEvent): e is Extract<PanelEvent, { type: BufferedEventType }> {
  return e.type === 'new-task' || e.type === 'open-task' || e.type === 'play-sound'
}

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  process.on('uncaughtException', (err) => {
    console.error('[uncaughtException]', err)
  })
  process.on('unhandledRejection', (reason) => {
    console.error('[unhandledRejection]', reason)
  })

  app.on('second-instance', () => showWindow())

  app.whenReady()
    .then(async () => {
      try {
        app.setAppUserModelId('com.oksec.agent-panel')
      } catch (err) {
        console.error('[app] 设置 AppUserModelId 失败:', err)
      }
      const appData = app.getPath('userData')
      fs.mkdirSync(appData, { recursive: true })
      const dbFile = path.join(appData, 'panel.db')
      const db = openDb(dbFile)
      const homeDir = os.homedir()
      // 首次启动一次性只读导入旧 cc-switch Provider/默认/价格；之后不再访问
      try {
        const migrated = ensureCcSwitchMigrated(db, path.join(homeDir, '.cc-switch'), Date.now())
        if (migrated.error) console.warn('[config] 旧配置导入未完成，已跳过本次导入')
      } catch {
        console.warn('[config] 旧配置导入失败，已跳过本次导入')
      }
      const resourcesDir = app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), 'resources')
      const paths = {
        appData,
        dbFile,
        hookReporterPath: path.join(resourcesDir, 'hook-reporter.cjs'),
        homeDir
      }

      let taskService!: TaskService
      const hookServer = new HookServer((msg) => taskService.handleHook(msg))
      await hookServer.start()

      const notifier = {
        toast: (alert: Alert, task: Task) => {
          if (!Notification.isSupported()) return
          const n = new Notification({
            title: `【${ALERT_TITLES[alert.type]}】${task.title}`,
            body: alert.message
          })
          liveNotifications.add(n)
          const release = (): void => {
            liveNotifications.delete(n)
          }
          n.on('click', () => {
            liveNotifications.delete(n)
            showWindow()
            emit({ type: 'open-task', taskId: task.id })
          })
          n.on('close', release)
          n.on('failed', release)
          n.show()
        },
        trayUpdate: () => updateTray(),
        sound: (level: AlertLevel) => emit({ type: 'play-sound', sound: level === 'strong' ? 'strong' : 'normal' }),
        webhook: (cfg: WebhookConfig, msg: WebhookMessage) => sendWebhook(cfg, msg)
      }

      taskService = new TaskService({
        db,
        appData,
        backupRoot: path.join(appData, 'backups'),
        hookReporterPath: paths.hookReporterPath,
        homeDir: paths.homeDir,
        hookUrl: hookServer.url,
        hookToken: hookServer.token,
        notifier,
        emit
      })
      const versions = new VersionManager()
      ctx = { db, taskService, versions, paths, hookServer, emit, getWindow: () => mainWindow, openPopout, updateTray }

      if (taskService.getSettings().claudeHooksMode === 'global') {
        try {
          ensureGlobalClaudeHooks(
            path.join(homeDir, '.claude', 'settings.json'),
            paths.hookReporterPath,
            path.join(appData, 'backups')
          )
        } catch (err) {
          // 全局钩子安装失败不应阻止应用启动
          console.error('[hooks] 安装全局 Claude 钩子失败', err)
        }
      }

      registerIpc(ctx)
      createWindow()
      try {
        tray = createTray(ctx, showWindow, () => app.quit())
      } catch (err) {
        tray = null
        console.error('[tray] 创建托盘失败:', err)
      }
      updateTray()
      taskService.recoverOnStartup()

      if (!isNodeAvailable()) {
        console.warn('[agent-panel] PATH 中未检测到 node，Claude hooks / Codex notify 将不可用，已回退日志解析')
      }

      pollTimer = setInterval(() => {
        try {
          taskService.poll()
        } catch (err) {
          console.error('[poll] 轮询任务失败:', err)
        }
      }, 500)
      alertTimer = setInterval(() => {
        try {
          taskService.tickAlerts()
        } catch (err) {
          console.error('[alerts] 检查告警失败:', err)
        }
      }, 30_000)
      const checkVersions = async (): Promise<void> => {
        try {
          const list = await versions.checkAll()
          emit({ type: 'versions-changed', versions: list })
        } catch (err) {
          // 启动时版本检查失败不影响运行
          console.error('[versions] 检查版本失败:', err)
        }
      }
      void checkVersions()
      versionTimer = setInterval(() => void checkVersions(), 24 * 60 * 60 * 1000)
    })
    .catch((err) => {
      console.error(err)
      dialog.showErrorBox('Agent Panel 启动失败', err instanceof Error ? err.message : String(err))
      app.quit()
    })

  app.on('before-quit', () => {
    // 可能因任务 shutdown 再次触发 quit，确保只清理一次
    if (quitting) return
    quitting = true
    liveNotifications.clear()
    try {
      ctx?.versions.dispose()
    } catch (err) {
      console.error('[quit] 释放版本管理器失败:', err)
    }
    try {
      ctx?.taskService.shutdown()
    } catch (err) {
      console.error('[quit] 关闭任务服务失败:', err)
    }
    try {
      const hookServer = ctx?.hookServer
      if (hookServer) {
        hookServer.stop().catch((err) => console.error('[quit] 停止 Hook 服务失败:', err))
      }
    } catch (err) {
      console.error('[quit] 停止 Hook 服务失败:', err)
    }
    try {
      tray?.destroy()
    } catch (err) {
      console.error('[quit] 销毁托盘失败:', err)
    }
    tray = null
    try {
      ctx?.db.close()
    } catch (err) {
      console.error('[quit] 关闭数据库失败:', err)
    }
    if (pollTimer) {
      clearInterval(pollTimer)
      pollTimer = null
    }
    if (alertTimer) {
      clearInterval(alertTimer)
      alertTimer = null
    }
    if (versionTimer) {
      clearInterval(versionTimer)
      versionTimer = null
    }
  })

  app.on('window-all-closed', () => {
    if (quitting) return
    try {
      if (!ctx || !ctx.taskService.getSettings().closeToTray || tray === null) app.quit()
    } catch {
      app.quit()
    }
  })
}

function showWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    mainWindow = null
    createWindow()
  }
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.show()
    mainWindow.focus()
  }
}

function createWindow(): void {
  if (mainWindow && !mainWindow.isDestroyed()) return
  const devUrl = process.env.ELECTRON_RENDERER_URL
  const indexHtml = path.join(__dirname, '../renderer/index.html')
  const expectedFileUrl = pathToFileURL(indexHtml).toString()
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1280,
    minHeight: 800,
    backgroundColor: '#0d1117',
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })
  mainWindow = win
  rendererReady = false
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (e, url) => {
    if (devUrl) {
      try {
        if (new URL(url).origin === new URL(devUrl).origin) return
      } catch {
        // 无法解析的 URL 一律阻止
      }
    } else if (url === expectedFileUrl) {
      return
    }
    e.preventDefault()
  })
  win.webContents.on('did-finish-load', () => {
    if (mainWindow !== win || win.isDestroyed()) return
    rendererReady = true
    flushPendingEvents()
  })
  win.on('close', (e) => {
    if (quitting || tray === null) return
    let closeToTray = true
    try {
      closeToTray = ctx?.taskService.getSettings().closeToTray ?? true
    } catch {
      closeToTray = true
    }
    if (closeToTray) {
      e.preventDefault()
      win.hide()
    }
  })
  win.on('closed', () => {
    if (mainWindow === win) {
      mainWindow = null
      rendererReady = false
    }
  })
  const onLoadError = (err: unknown): void => {
    console.error('[window] 加载渲染页面失败:', err)
    dialog.showErrorBox('Agent Panel 页面加载失败', err instanceof Error ? err.message : String(err))
  }
  if (devUrl) void win.loadURL(devUrl).catch(onLoadError)
  else void win.loadFile(indexHtml).catch(onLoadError)
}

function openPopout(taskId: string): void {
  if (!isSafeId(taskId)) return
  const existing = popoutWindows.get(taskId)
  if (existing && !existing.isDestroyed()) {
    if (existing.isMinimized()) existing.restore()
    existing.show()
    existing.focus()
    return
  }
  const devUrl = process.env.ELECTRON_RENDERER_URL
  const indexHtml = path.join(__dirname, '../renderer/index.html')
  const expectedFileUrl = pathToFileURL(indexHtml).toString()
  const win = new BrowserWindow({
    width: 1080,
    height: 720,
    minWidth: 640,
    minHeight: 420,
    backgroundColor: '#151517',
    title: 'Agent Panel · 会话',
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })
  popoutWindows.set(taskId, win)
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (e, url) => {
    if (devUrl) {
      try {
        if (new URL(url).origin === new URL(devUrl).origin) return
      } catch {
        // 无法解析的 URL 一律阻止
      }
    } else if (url === expectedFileUrl || url.startsWith(`${expectedFileUrl}?`)) {
      return
    }
    e.preventDefault()
  })
  win.on('closed', () => {
    if (popoutWindows.get(taskId) === win) popoutWindows.delete(taskId)
  })
  if (devUrl) {
    try {
      const url = new URL(devUrl)
      url.searchParams.set('popout', taskId)
      void win.loadURL(url.toString()).catch((err) => console.error('[popout] 加载独立窗口失败:', err))
    } catch (err) {
      console.error('[popout] dev URL 无效:', err)
    }
  } else {
    void win.loadFile(indexHtml, { query: { popout: taskId } }).catch((err) => console.error('[popout] 加载独立窗口失败:', err))
  }
}

function flushPendingEvents(): void {
  const win = mainWindow
  if (!win || win.isDestroyed()) return
  const queued = pendingEvents.splice(0, pendingEvents.length)
  for (const e of queued) {
    try {
      win.webContents.send('panel:event', e)
    } catch {
      // 渲染层不可用时忽略剩余事件
    }
  }
}

function emit(e: PanelEvent): void {
  try {
    const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null
    if (win && rendererReady) {
      win.webContents.send('panel:event', e)
    } else if (shouldBufferEvent(e)) {
      pendingEvents.push(e)
      if (pendingEvents.length > MAX_PENDING_EVENTS) {
        pendingEvents.splice(0, pendingEvents.length - MAX_PENDING_EVENTS)
      }
    }
  } catch {
    // 窗口/渲染层不可用时不影响主流程
  }
  for (const popout of popoutWindows.values()) {
    if (popout.isDestroyed()) continue
    try {
      popout.webContents.send('panel:event', e)
    } catch {
      // 独立窗口正在销毁时忽略
    }
  }
  if (e.type === 'tasks-changed' || e.type === 'alerts-changed') updateTray()
}

function loadTrayIcons(): { normal: NativeImage | null; alert: NativeImage | null } {
  if (trayIcons) return trayIcons
  const base = app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), 'resources')
  const load = (name: string): NativeImage | null => {
    const p = path.join(base, name)
    if (!fs.existsSync(p)) return null
    const img = nativeImage.createFromPath(p)
    return img.isEmpty() ? null : img
  }
  trayIcons = { normal: load('tray.png'), alert: load('tray-alert.png') }
  return trayIcons
}

function updateTray(): void {
  if (!tray || !ctx) return
  try {
    let running = 0
    let waiting = 0
    try {
      const rows = ctx.db
        .prepare<[], { status: string; c: number }>(
          "SELECT status, COUNT(*) AS c FROM tasks WHERE status IN ('running','waiting_permission') GROUP BY status"
        )
        .all()
      for (const row of rows) {
        if (row.status === 'running') running = row.c
        else if (row.status === 'waiting_permission') waiting = row.c
      }
    } catch (err) {
      console.error('[tray] 统计任务状态失败:', err)
      running = 0
      waiting = 0
    }
    let unread = 0
    try {
      unread = unreadAlertCount(ctx.db)
    } catch (err) {
      console.error('[tray] 统计未读告警失败:', err)
      unread = 0
    }
    tray.setToolTip(`Agent Panel — 运行中 ${running} · 待确认 ${waiting} · 未读告警 ${unread}`)
    const icons = loadTrayIcons()
    const image = unread > 0 ? (icons.alert ?? icons.normal) : icons.normal
    if (image) tray.setImage(image)
  } catch (err) {
    console.error('[tray] 更新托盘失败:', err)
  }
}
