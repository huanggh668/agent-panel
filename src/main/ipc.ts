import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { app, dialog, ipcMain, shell, type OpenDialogOptions } from 'electron'
import { IPC } from '../shared/ipc'
import { isAgentKind } from '../shared/defaults'
import type { AppInfo, AppSettings, SkillInfo } from '../shared/types'
import { listAlerts, markAlertRead, markAllAlertsRead } from './db/alertRepo'
import { getDailyTotals, dayKey } from './db/usageRepo'
import { sendWebhook } from './alerts/webhook'
import { setDefaultProvider } from './config/ccSwitchWriter'
import { redactSnapshot } from './config/ccSwitch'
import { defaultVersionDeps } from './version/versionManager'
import { scanSkillsForAgent } from './skills/skillScanner'
import { ensureGlobalClaudeHooks } from './sessions/hooksSettings'
import {
  clampInt,
  isSafeId,
  isSafeProviderId,
  isValidTerminalData,
  MAX_PROMPT_LENGTH,
  sanitizeWebhookConfig,
  validateTaskInputs
} from './validation'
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
    const tasklist = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tasklist.exe')
    const out = execFileSync(
      tasklist,
      ['/FI', 'IMAGENAME eq cc-switch.exe', '/NH'],
      {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 3000
      }
    )
    const lower = out.toLowerCase()
    return lower.includes('cc-switch') && !lower.includes('no tasks')
  } catch {
    return false
  }
}

let npmRegistryCache: string | null = null
let npmRegistryPromise: Promise<string> | null = null

/** 读取 npm registry 配置；成功结果与进行中的请求都在模块级缓存，避免每次 IPC 都重复 spawn 子进程。 */
export async function getNpmRegistry(): Promise<string> {
  if (npmRegistryCache !== null) return npmRegistryCache
  if (npmRegistryPromise !== null) return npmRegistryPromise
  npmRegistryPromise = (async (): Promise<string> => {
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
  })().finally(() => {
    npmRegistryPromise = null
  })
  return npmRegistryPromise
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

export function registerIpc(ctx: AppContext): void {
  const { db, taskService, versions } = ctx

  // ---- tasks ----
  ipcMain.handle(IPC.tasksList, () => taskService.listTaskViews())
  ipcMain.handle(IPC.tasksCreate, (_e, raw: unknown) => {
    const v = validateTaskInputs(raw)
    if (!v.ok) throw new Error(v.error)
    return taskService.createTasks(v.inputs)
  })
  ipcMain.handle(IPC.tasksInterrupt, (_e, id: unknown) => {
    if (!isSafeId(id)) return
    taskService.interruptTask(id)
  })
  ipcMain.handle(IPC.tasksCancelQueued, (_e, id: unknown) => {
    if (!isSafeId(id)) return
    taskService.cancelQueued(id)
  })
  ipcMain.handle(IPC.tasksResume, (_e, id: unknown, prompt?: unknown) => {
    if (!isSafeId(id)) return null
    if (prompt !== undefined && typeof prompt !== 'string') return null
    if (typeof prompt === 'string' && prompt.length > MAX_PROMPT_LENGTH) return null
    return taskService.resumeTask(id, prompt)
  })
  ipcMain.handle(IPC.tasksRename, (_e, id: unknown, title: unknown) => {
    if (!isSafeId(id) || typeof title !== 'string') return
    const trimmed = title.trim().slice(0, 60)
    if (!trimmed) return
    taskService.renameTask(id, trimmed)
  })
  ipcMain.handle(IPC.tasksArchive, (_e, id: unknown, archived: unknown) => {
    if (!isSafeId(id) || typeof archived !== 'boolean') return
    taskService.archiveTask(id, archived)
  })
  ipcMain.handle(IPC.tasksDelete, (_e, id: unknown) => {
    if (!isSafeId(id)) return
    taskService.deleteTask(id)
  })
  ipcMain.handle(IPC.tasksReorderQueue, (_e, ids: unknown) => {
    if (!Array.isArray(ids)) return
    const safeIds = ids.filter((id): id is string => isSafeId(id))
    taskService.reorderQueue(safeIds)
  })
  ipcMain.handle(IPC.tasksHistory, (_e, id: unknown) => {
    if (!isSafeId(id)) return ''
    return taskService.getTerminalHistory(id)
  })
  ipcMain.handle(IPC.tasksOpenLog, (_e, id: unknown) => {
    if (!isSafeId(id)) return
    try {
      shell.showItemInFolder(taskService.logFilePath(id))
    } catch {
      // 非法任务 ID 或路径越界：静默忽略，避免主进程崩溃
    }
  })

  // ---- terminal（渲染层单向 send） ----
  ipcMain.on(IPC.terminalWrite, (_e, id: unknown, data: unknown) => {
    if (!isSafeId(id) || !isValidTerminalData(data)) return
    taskService.writeTerminal(id, data)
  })
  ipcMain.on(IPC.terminalResize, (_e, id: unknown, cols: unknown, rows: unknown) => {
    if (!isSafeId(id)) return
    if (typeof cols !== 'number' || !Number.isFinite(cols) || typeof rows !== 'number' || !Number.isFinite(rows)) return
    taskService.resizeTerminal(id, clampInt(cols, 1, 500, 80), clampInt(rows, 1, 300, 24))
  })

  // ---- usage ----
  ipcMain.handle(IPC.dailyTotals, () => getDailyTotals(db, dayKey(Date.now())))

  // ---- providers ----
  ipcMain.handle(IPC.providersGet, () => redactSnapshot(taskService.getSnapshot()))
  ipcMain.handle(IPC.providersRefresh, () => taskService.refreshProviders())
  ipcMain.handle(IPC.providersSetDefault, (_e, agent: unknown, providerId: unknown) => {
    if (!isAgentKind(agent) || !isSafeProviderId(providerId)) {
      return { ok: false, error: '参数无效' }
    }
    try {
      const r = setDefaultProvider({
        ccSwitchDir: ctx.paths.ccSwitchDir,
        agent,
        providerId: providerId.trim(),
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
  ipcMain.handle(IPC.settingsSave, (_e, s: unknown) => {
    const saved = taskService.saveSettings(s as AppSettings)
    if (saved.claudeHooksMode === 'global') {
      try {
        ensureGlobalClaudeHooks(
          path.join(ctx.paths.homeDir, '.claude', 'settings.json'),
          ctx.paths.hookReporterPath,
          path.join(ctx.paths.appData, 'backups')
        )
      } catch (err) {
        console.error('[hooks] 安装全局 Claude 钩子失败:', err)
      }
    }
    try {
      app.setLoginItemSettings({ openAtLogin: saved.launchOnStartup })
    } catch (err) {
      console.error('[ipc] 设置开机启动失败:', err)
    }
    return saved
  })

  // ---- alerts ----
  ipcMain.handle(IPC.alertsList, () => listAlerts(db, 200))
  ipcMain.handle(IPC.alertsMarkRead, (_e, id: unknown) => {
    if (typeof id !== 'number' || !Number.isInteger(id) || id <= 0) return
    markAlertRead(db, id)
    ctx.emit({ type: 'alerts-changed' })
  })
  ipcMain.handle(IPC.alertsMarkAllRead, () => {
    markAllAlertsRead(db)
    ctx.emit({ type: 'alerts-changed' })
  })
  ipcMain.handle(IPC.webhookTest, async (_e, raw: unknown) => {
    const cfg = sanitizeWebhookConfig(raw)
    if (!cfg) return { ok: false, error: 'Webhook 配置无效' }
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
    if (!isAgentKind(agent)) {
      return { ok: false, error: '参数无效' }
    }
    const r = await versions.upgrade(agent, (chunk) => ctx.emit({ type: 'upgrade-output', agent, chunk }))
    const err = r.error ?? ''
    if (!r.ok && err.includes('正在升级中')) return r
    ctx.emit({ type: 'upgrade-done', agent, ok: r.ok, error: r.error })
    if (!r.ok && err.includes('已取消')) return r
    try {
      const list = await versions.checkAll()
      ctx.emit({ type: 'versions-changed', versions: list })
    } catch {
      // 升级已经完成，复查失败不能破坏升级结果返回
      ctx.emit({ type: 'versions-changed', versions: versions.getCached() })
    }
    return r
  })

  // ---- skills ----
  ipcMain.handle(IPC.skillsList, (_e, agent: unknown, workdir: unknown): SkillInfo[] => {
    if (!isAgentKind(agent)) return []
    if (typeof workdir !== 'string' || workdir.length > 1024 || workdir.includes('\0')) return []
    try {
      return scanSkillsForAgent({ agent, workdir, homeDir: ctx.paths.homeDir })
    } catch {
      return []
    }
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
