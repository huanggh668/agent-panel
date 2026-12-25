import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { app, dialog, ipcMain, shell, type OpenDialogOptions } from 'electron'
import { IPC } from '../shared/ipc'
import type { AppInfo, AppSettings, NewTaskInput, WebhookConfig } from '../shared/types'
import { listAlerts, markAlertRead, markAllAlertsRead } from './db/alertRepo'
import { getDailyTotals, dayKey } from './db/usageRepo'
import { sendWebhook } from './alerts/webhook'
import { setDefaultProvider } from './config/ccSwitchWriter'
import { redactSnapshot } from './config/ccSwitch'
import { defaultVersionDeps } from './version/versionManager'
import type { AppContext } from './appContext'

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/**
 * 检查 cc-switch 是否正在运行（仅 Windows）。
 * 通过 tasklist 过滤 cc-switch.exe；未匹配任务时输出不含 cc-switch，视为未运行。
 */
export function isCcSwitchRunning(): boolean {
  if (process.platform !== 'win32') return false
  try {
    const out = execFileSync('tasklist', ['/FI', 'IMAGENAME eq cc-switch.exe', '/NH'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 5000
    })
    const lower = out.toLowerCase()
    return lower.includes('cc-switch') && !lower.includes('no tasks')
  } catch {
    return false
  }
}

let npmRegistryCache: string | null = null

/** 读取 npm registry 配置；成功结果在模块级缓存，避免每次 IPC 都 spawn 子进程。 */
export async function getNpmRegistry(): Promise<string> {
  if (npmRegistryCache !== null) return npmRegistryCache
  try {
    const r = await defaultVersionDeps().exec('npm', ['config', 'get', 'registry'], 5000)
    const out = r.stdout.trim()
    if (out) {
      npmRegistryCache = out
      return out
    }
  } catch {
    // 读取失败返回 unknown，不缓存失败结果以便后续重试
  }
  return 'unknown'
}

/** 扫描 PATH 判断 node 是否可用（供 Claude hooks / Codex notify 使用）。 */
export function isNodeAvailable(): boolean {
  const raw = process.env.PATH ?? process.env.Path ?? ''
  const exe = process.platform === 'win32' ? 'node.exe' : 'node'
  for (const entry of raw.split(path.delimiter)) {
    const dir = entry.trim().replace(/^"|"$/g, '').trim()
    if (!dir) continue
    try {
      if (fs.statSync(path.join(dir, exe)).isFile()) return true
    } catch {
      // 目录不存在或无权限，继续下一个
    }
  }
  return false
}

function clampInt(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(value)))
}

export function registerIpc(ctx: AppContext): void {
  const { db, taskService, versions } = ctx

  // ---- tasks ----
  ipcMain.handle(IPC.tasksList, () => taskService.listTaskViews())
  ipcMain.handle(IPC.tasksCreate, (_e, inputs: NewTaskInput[]) => taskService.createTasks(inputs))
  ipcMain.handle(IPC.tasksInterrupt, (_e, id: string) => taskService.interruptTask(id))
  ipcMain.handle(IPC.tasksCancelQueued, (_e, id: string) => taskService.cancelQueued(id))
  ipcMain.handle(IPC.tasksResume, (_e, id: string, prompt?: string) => taskService.resumeTask(id, prompt))
  ipcMain.handle(IPC.tasksRename, (_e, id: string, title: string) => taskService.renameTask(id, title))
  ipcMain.handle(IPC.tasksArchive, (_e, id: string, archived: boolean) => taskService.archiveTask(id, archived))
  ipcMain.handle(IPC.tasksDelete, (_e, id: string) => taskService.deleteTask(id))
  ipcMain.handle(IPC.tasksReorderQueue, (_e, ids: string[]) => taskService.reorderQueue(ids))
  ipcMain.handle(IPC.tasksHistory, (_e, id: string) => taskService.getTerminalHistory(id))
  ipcMain.handle(IPC.tasksOpenLog, (_e, id: string) => {
    try {
      shell.showItemInFolder(taskService.logFilePath(id))
    } catch {
      // 非法任务 ID 或路径越界：静默忽略，避免主进程崩溃
    }
  })

  // ---- terminal（渲染层单向 send） ----
  ipcMain.on(IPC.terminalWrite, (_e, id: string, data: string) => {
    if (typeof id !== 'string' || typeof data !== 'string') return
    taskService.writeTerminal(id, data)
  })
  ipcMain.on(IPC.terminalResize, (_e, id: string, cols: number, rows: number) => {
    if (typeof id !== 'string' || !Number.isFinite(cols) || !Number.isFinite(rows)) return
    taskService.resizeTerminal(id, clampInt(cols, 1, 500), clampInt(rows, 1, 300))
  })

  // ---- usage ----
  ipcMain.handle(IPC.dailyTotals, () => getDailyTotals(db, dayKey(Date.now())))

  // ---- providers ----
  ipcMain.handle(IPC.providersGet, () => redactSnapshot(taskService.getSnapshot()))
  ipcMain.handle(IPC.providersRefresh, () => taskService.refreshProviders())
  ipcMain.handle(IPC.providersSetDefault, (_e, agent: unknown, providerId: unknown) => {
    if (
      (agent !== 'claude' && agent !== 'codex') ||
      typeof providerId !== 'string' ||
      providerId.trim().length === 0
    ) {
      return { ok: false, error: '参数无效' }
    }
    try {
      const r = setDefaultProvider({
        ccSwitchDir: ctx.paths.ccSwitchDir,
        agent,
        providerId,
        backupRoot: path.join(ctx.paths.appData, 'backups'),
        homeDir: ctx.paths.homeDir,
        assertNotRunning: () => (isCcSwitchRunning() ? '请先关闭 cc-switch 再操作' : null)
      })
      if (r.ok) taskService.refreshProviders()
      return r
    } catch (err) {
      return { ok: false, error: errMessage(err) }
    }
  })

  // ---- settings ----
  ipcMain.handle(IPC.settingsGet, () => taskService.getSettings())
  ipcMain.handle(IPC.settingsSave, (_e, s: AppSettings) => {
    const saved = taskService.saveSettings(s)
    try {
      app.setLoginItemSettings({ openAtLogin: saved.launchOnStartup })
    } catch (err) {
      console.error('[ipc] 设置开机启动失败:', err)
    }
    return saved
  })

  // ---- alerts ----
  ipcMain.handle(IPC.alertsList, () => listAlerts(db, 200))
  ipcMain.handle(IPC.alertsMarkRead, (_e, id: number) => {
    markAlertRead(db, id)
    ctx.updateTray()
    ctx.emit({ type: 'alerts-changed' })
  })
  ipcMain.handle(IPC.alertsMarkAllRead, () => {
    markAllAlertsRead(db)
    ctx.updateTray()
    ctx.emit({ type: 'alerts-changed' })
  })
  ipcMain.handle(IPC.webhookTest, async (_e, cfg: WebhookConfig) => {
    try {
      return await sendWebhook(cfg, {
        title: '[测试] Agent Panel Webhook 测试',
        body: '这是一条来自 Agent Panel 的测试消息。',
        level: 'normal'
      })
    } catch (err) {
      return { ok: false, error: errMessage(err) }
    }
  })

  // ---- versions ----
  ipcMain.handle(IPC.versionsGet, () => versions.getCached())
  ipcMain.handle(IPC.versionsCheck, async () => {
    const list = await versions.checkAll()
    ctx.emit({ type: 'versions-changed', versions: list })
    return list
  })
  ipcMain.handle(IPC.versionsUpgrade, async (_e, agent: unknown) => {
    if (agent !== 'claude' && agent !== 'codex') {
      return { ok: false, error: '参数无效' }
    }
    const r = await versions.upgrade(agent, (chunk) => ctx.emit({ type: 'upgrade-output', agent, chunk }))
    ctx.emit({ type: 'upgrade-done', agent, ok: r.ok, error: r.error })
    try {
      const list = await versions.checkAll()
      ctx.emit({ type: 'versions-changed', versions: list })
    } catch {
      // 升级已经完成，复查失败不能破坏升级结果返回
      ctx.emit({ type: 'versions-changed', versions: versions.getCached() })
    }
    return r
  })

  // ---- app ----
  ipcMain.handle(IPC.appInfo, async (): Promise<AppInfo> => ({
    paths: ctx.paths,
    hookUrl: ctx.hookServer.url,
    hooksMode: taskService.getSettings().claudeHooksMode,
    registry: await getNpmRegistry(),
    nodeAvailable: isNodeAvailable()
  }))
  ipcMain.handle(IPC.pickDirectory, async () => {
    const w = ctx.getWindow()
    const options: OpenDialogOptions = { properties: ['openDirectory'] }
    const r = w && !w.isDestroyed() ? await dialog.showOpenDialog(w, options) : await dialog.showOpenDialog(options)
    return r.canceled ? null : (r.filePaths[0] ?? null)
  })
  ipcMain.handle(IPC.revealPath, (_e, p: unknown) => {
    if (typeof p !== 'string' || p.trim().length === 0) return
    try {
      shell.showItemInFolder(p)
    } catch {
      // 路径无效时忽略
    }
  })
}
