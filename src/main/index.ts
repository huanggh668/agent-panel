import { app, BrowserWindow, dialog, nativeImage, Notification, Tray } from 'electron'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type { AppContext } from './appContext'
import { openDb } from './db/db'
import { listTasks } from './db/taskRepo'
import { unreadAlertCount } from './db/alertRepo'
import { HookServer } from './monitor/hookServer'
import { TaskService } from './queue/taskService'
import { VersionManager } from './version/versionManager'
import { ALERT_TITLES } from './alerts/alertService'
import { sendWebhook, type WebhookMessage } from './alerts/webhook'
import { ensureGlobalClaudeHooks } from './sessions/hooksSettings'
import { isNodeAvailable, registerIpc } from './ipc'
import { createTray } from './tray'
import type { PanelEvent } from '../shared/ipc'
import type { Alert, AlertLevel, Task, WebhookConfig } from '../shared/types'

let mainWindow: BrowserWindow | null = null
let tray: Tray | null = null
let quitting = false
let ctx: AppContext | null = null
let pollTimer: NodeJS.Timeout | null = null
let alertTimer: NodeJS.Timeout | null = null
let versionTimer: NodeJS.Timeout | null = null

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => showWindow())

  app.whenReady()
    .then(async () => {
      const appData = app.getPath('userData')
      fs.mkdirSync(appData, { recursive: true })
      const dbFile = path.join(appData, 'panel.db')
      const db = openDb(dbFile)
      const homeDir = os.homedir()
      const resourcesDir = app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), 'resources')
      const paths = {
        appData,
        dbFile,
        hookReporterPath: path.join(resourcesDir, 'hook-reporter.cjs'),
        pricingFallbackPath: path.join(resourcesDir, 'pricing-fallback.json'),
        ccSwitchDir: path.join(homeDir, '.cc-switch'),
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
          n.on('click', () => {
            showWindow()
            emit({ type: 'open-task', taskId: task.id })
          })
          n.show()
        },
        trayUpdate: () => updateTray(),
        sound: (level: AlertLevel) => emit({ type: 'play-sound', sound: level === 'strong' ? 'strong' : 'normal' }),
        webhook: (cfg: WebhookConfig, msg: WebhookMessage) => sendWebhook(cfg, msg)
      }

      taskService = new TaskService({
        db,
        appData,
        hookReporterPath: paths.hookReporterPath,
        pricingFallbackPath: paths.pricingFallbackPath,
        ccSwitchDir: paths.ccSwitchDir,
        hookUrl: hookServer.url,
        hookToken: hookServer.token,
        notifier,
        emit
      })
      const versions = new VersionManager()
      ctx = { db, taskService, versions, paths, hookServer, emit, getWindow: () => mainWindow, updateTray }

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

      taskService.recoverOnStartup()
      registerIpc(ctx)
      createWindow()
      try {
        tray = createTray(ctx, showWindow, () => app.quit())
      } catch (err) {
        tray = null
        console.error('[tray] 创建托盘失败:', err)
      }
      updateTray()

      if (!isNodeAvailable()) {
        console.warn('[agent-panel] PATH 中未检测到 node，Claude hooks / Codex notify 将不可用，已回退日志解析')
      }

      pollTimer = setInterval(() => taskService.poll(), 500)
      alertTimer = setInterval(() => taskService.tickAlerts(), 30_000)
      const checkVersions = async (): Promise<void> => {
        try {
          const list = await versions.checkAll()
          emit({ type: 'versions-changed', versions: list })
        } catch {
          // 启动时版本检查失败不影响运行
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
    quitting = true
    try {
      ctx?.versions.dispose()
    } catch {
      // ignore
    }
    try {
      ctx?.taskService.shutdown()
    } catch {
      // ignore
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
    if (quitting || !(ctx?.taskService.getSettings().closeToTray ?? true)) app.quit()
  })
}

function showWindow(): void {
  if (!mainWindow) createWindow()
  if (mainWindow) {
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
      sandbox: false
    }
  })
  mainWindow = win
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
  win.on('close', (e) => {
    let closeToTray = true
    try {
      closeToTray = ctx?.taskService.getSettings().closeToTray ?? true
    } catch {
      closeToTray = true
    }
    if (!quitting && closeToTray) {
      e.preventDefault()
      win.hide()
    }
  })
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null
  })
  if (devUrl) void win.loadURL(devUrl)
  else void win.loadFile(indexHtml)
}

function emit(e: PanelEvent): void {
  try {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('panel:event', e)
    }
  } catch {
    // 窗口/渲染层不可用时不影响主流程
  }
  if (e.type === 'tasks-changed' || e.type === 'alerts-changed') updateTray()
}

function updateTray(): void {
  if (!tray || !ctx) return
  try {
    const tasks = listTasks(ctx.db)
    const running = tasks.filter((t) => t.status === 'running').length
    const waiting = tasks.filter((t) => t.status === 'waiting_permission').length
    const unread = unreadAlertCount(ctx.db)
    tray.setToolTip(`Agent Panel — 运行中 ${running} · 待确认 ${waiting} · 未读告警 ${unread}`)
    const base = app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), 'resources')
    const iconPath = path.join(base, unread > 0 ? 'tray-alert.png' : 'tray.png')
    if (fs.existsSync(iconPath)) tray.setImage(nativeImage.createFromPath(iconPath))
  } catch (err) {
    console.error('[tray] 更新托盘失败:', err)
  }
}
