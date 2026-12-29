import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { app, dialog, ipcMain, shell, type OpenDialogOptions } from 'electron'
import { IPC } from '../shared/ipc'
import { isAgentKind } from '../shared/defaults'
import type {
  AdoptExternalInput,
  AppInfo,
  AppSettings,
  ProviderInput,
  SkillCatalogEntry,
  SkillDetail,
  SkillInfo,
  SpecFileInfo,
  SpecFileReadResult,
  SpecFileSaveResult
} from '../shared/types'
import { listAlerts, markAlertRead, markAllAlertsRead } from './db/alertRepo'
import { getDailyRange, getDailyTotals, dayKey } from './db/usageRepo'
import { listRecentEvents } from './db/taskRepo'
import { sendWebhook } from './alerts/webhook'
import { redactSnapshot } from './config/providerStore'
import { defaultVersionDeps } from './version/versionManager'
import { readSkillDetail, scanSkillCatalog, scanSkillsForAgent } from './skills/skillScanner'
import { listSpecFiles, readSpecFile, saveSpecFile } from './config/specFiles'
import { deleteMcpServer, listMcpServers, saveMcpServer, toggleMcpServer } from './config/mcpConfig'
import { ensureGlobalClaudeHooks } from './sessions/hooksSettings'
import { isAdoptableAgent, isSafeSessionId } from './sessions/externalSessions'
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

const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F-\u009F]/

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

/** 仅透传已知 ProviderInput 字段并做基本类型校验，避免异常类型导致主进程崩溃。 */
function parseProviderInput(raw: unknown): { ok: true; input: ProviderInput } | { ok: false; error: string } {
  if (!isPlainObject(raw)) return { ok: false, error: '参数无效' }
  if (!isAgentKind(raw.agent)) return { ok: false, error: 'agent 无效' }
  if (typeof raw.name !== 'string') return { ok: false, error: 'name 必须为字符串' }

  const input: ProviderInput = { agent: raw.agent, name: raw.name }
  if (raw.id !== undefined) {
    if (typeof raw.id !== 'string') return { ok: false, error: 'id 必须为字符串' }
    input.id = raw.id
  }
  if (raw.baseUrl !== undefined) {
    if (typeof raw.baseUrl !== 'string') return { ok: false, error: 'baseUrl 必须为字符串' }
    input.baseUrl = raw.baseUrl
  }
  if (raw.apiKey !== undefined) {
    if (raw.apiKey !== null && typeof raw.apiKey !== 'string') {
      return { ok: false, error: 'apiKey 必须为字符串' }
    }
    input.apiKey = raw.apiKey
  }
  if (raw.clearApiKey !== undefined) {
    if (typeof raw.clearApiKey !== 'boolean') return { ok: false, error: 'clearApiKey 必须为布尔值' }
    input.clearApiKey = raw.clearApiKey
  }
  if (raw.defaultModel !== undefined) {
    if (typeof raw.defaultModel !== 'string') return { ok: false, error: 'defaultModel 必须为字符串' }
    input.defaultModel = raw.defaultModel
  }
  if (raw.models !== undefined) {
    if (!Array.isArray(raw.models)) return { ok: false, error: 'models 必须为字符串数组' }
    const models: string[] = []
    for (const item of raw.models) {
      if (typeof item !== 'string') return { ok: false, error: 'models 每项必须为字符串' }
      models.push(item)
    }
    input.models = models
  }
  if (raw.api !== undefined) {
    if (typeof raw.api !== 'string') return { ok: false, error: 'api 必须为字符串' }
    input.api = raw.api
  }
  if (raw.npm !== undefined) {
    if (typeof raw.npm !== 'string') return { ok: false, error: 'npm 必须为字符串' }
    input.npm = raw.npm
  }
  if (raw.costMultiplier !== undefined) {
    if (typeof raw.costMultiplier !== 'number') return { ok: false, error: 'costMultiplier 必须为有限数' }
    input.costMultiplier = raw.costMultiplier
  }
  if (raw.advancedConfig !== undefined) {
    if (!isPlainObject(raw.advancedConfig)) return { ok: false, error: 'advancedConfig 必须为 JSON 对象' }
    input.advancedConfig = raw.advancedConfig
  }
  if (raw.useAdvanced !== undefined) {
    if (typeof raw.useAdvanced !== 'boolean') return { ok: false, error: 'useAdvanced 必须为布尔值' }
    input.useAdvanced = raw.useAdvanced
  }
  return { ok: true, input }
}

function isSafeModelId(modelId: unknown): modelId is string {
  if (typeof modelId !== 'string') return false
  const trimmed = modelId.trim()
  return trimmed.length > 0 && trimmed.length <= 128 && !CONTROL_CHAR_RE.test(modelId)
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
  ipcMain.handle(IPC.tasksPopout, (_e, id: unknown) => {
    if (!isSafeId(id)) return
    try {
      ctx.openPopout(id)
    } catch (err) {
      console.error('[popout] 打开独立窗口失败:', err)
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
  ipcMain.handle(IPC.usageDailyRange, (_e, days: unknown) => {
    const n = typeof days === 'number' && Number.isFinite(days) ? days : 30
    return getDailyRange(db, n, Date.now())
  })
  ipcMain.handle(IPC.eventsRecent, (_e, limit: unknown) => {
    const n = typeof limit === 'number' && Number.isFinite(limit) ? limit : 40
    return listRecentEvents(db, n)
  })

  // ---- external session adoption ----
  ipcMain.handle(IPC.adoptList, () => taskService.listExternalSessions())
  ipcMain.handle(IPC.adoptInspectDrop, (_e, raw: unknown) => {
    try {
      if (!isPlainObject(raw)) return { sessions: [], messages: ['参数无效'] }
      const paths: string[] = []
      if (Array.isArray(raw.paths)) {
        for (const p of raw.paths.slice(0, 20)) {
          if (typeof p !== 'string') continue
          if (!p.trim() || p.length > 1024 || CONTROL_CHAR_RE.test(p)) continue
          paths.push(p)
        }
      }
      const text = typeof raw.text === 'string' ? raw.text.slice(0, 4096) : undefined
      return taskService.inspectAdoptDrop({ paths, text })
    } catch (err) {
      return { sessions: [], messages: [errMessage(err)] }
    }
  })
  ipcMain.handle(IPC.adoptCreate, (_e, raw: unknown) => {
    try {
      if (!isPlainObject(raw)) return { ok: false, error: '参数无效' }
      if (!isAdoptableAgent(raw.agent)) return { ok: false, error: '参数无效' }
      if (!isSafeSessionId(raw.sessionId)) return { ok: false, error: '参数无效' }
      if (
        typeof raw.filePath !== 'string' ||
        !raw.filePath.trim() ||
        raw.filePath.length > 1024 ||
        CONTROL_CHAR_RE.test(raw.filePath)
      ) {
        return { ok: false, error: '参数无效' }
      }
      const input: AdoptExternalInput = {
        agent: raw.agent,
        sessionId: raw.sessionId,
        filePath: raw.filePath.trim()
      }
      if (raw.providerId !== undefined && raw.providerId !== null) {
        if (!isSafeProviderId(raw.providerId)) return { ok: false, error: '参数无效' }
        input.providerId = raw.providerId.trim()
      } else if (raw.providerId === null) {
        input.providerId = null
      }
      if (raw.model !== undefined && raw.model !== null) {
        if (typeof raw.model !== 'string' || raw.model.length > 200 || CONTROL_CHAR_RE.test(raw.model)) {
          return { ok: false, error: '参数无效' }
        }
        input.model = raw.model.trim()
      } else if (raw.model === null) {
        input.model = null
      }
      if (raw.title !== undefined && raw.title !== null) {
        if (typeof raw.title !== 'string' || raw.title.length > 200 || CONTROL_CHAR_RE.test(raw.title)) {
          return { ok: false, error: '参数无效' }
        }
        input.title = raw.title
      }
      return taskService.adoptExternalSession(input)
    } catch (err) {
      return { ok: false, error: errMessage(err) }
    }
  })

  // ---- providers ----
  ipcMain.handle(IPC.providersGet, () => redactSnapshot(taskService.getSnapshot()))
  ipcMain.handle(IPC.providersRefresh, () => taskService.refreshProviders())
  ipcMain.handle(IPC.providersSetDefault, (_e, agent: unknown, providerId: unknown) => {
    if (!isAgentKind(agent) || !isSafeProviderId(providerId)) {
      return { ok: false, error: '参数无效' }
    }
    try {
      return taskService.setDefaultProvider(agent, providerId.trim())
    } catch (err) {
      return { ok: false, error: errMessage(err) }
    }
  })
  ipcMain.handle(IPC.providersSave, (_e, raw: unknown) => {
    try {
      const parsed = parseProviderInput(raw)
      if (!parsed.ok) return parsed
      return taskService.saveProvider(parsed.input)
    } catch (err) {
      return { ok: false, error: errMessage(err) }
    }
  })
  ipcMain.handle(IPC.providersDelete, (_e, id: unknown) => {
    if (!isSafeProviderId(id)) return { ok: false, error: '参数无效' }
    try {
      return taskService.deleteProvider(id.trim())
    } catch (err) {
      return { ok: false, error: errMessage(err) }
    }
  })

  // ---- pricing ----
  ipcMain.handle(IPC.pricingList, () => taskService.listModelPrices())
  ipcMain.handle(IPC.pricingSave, (_e, raw: unknown) => {
    if (!isPlainObject(raw)) return { ok: false, error: '参数无效' }
    try {
      return taskService.saveModelPrice(raw)
    } catch (err) {
      return { ok: false, error: errMessage(err) }
    }
  })
  ipcMain.handle(IPC.pricingDelete, (_e, modelId: unknown) => {
    if (!isSafeModelId(modelId)) return { ok: false, error: '参数无效' }
    try {
      return taskService.deleteModelPrice(modelId)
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

  // ---- skills catalog / spec files / mcp ----
  const safePathArg = (v: unknown, allowEmpty = false): string | null => {
    if (typeof v !== 'string') return null
    const t = v.trim()
    if (!allowEmpty && !t) return null
    if (t.length > 1024 || CONTROL_CHAR_RE.test(t)) return null
    return t
  }
  ipcMain.handle(IPC.skillsCatalog, (_e, workdir: unknown): SkillCatalogEntry[] => {
    const wd = safePathArg(workdir, true)
    if (wd === null) return []
    try {
      return scanSkillCatalog({ workdir: wd, homeDir: ctx.paths.homeDir })
    } catch {
      return []
    }
  })
  ipcMain.handle(IPC.skillsDetail, (_e, workdir: unknown, name: unknown): SkillDetail => {
    const wd = safePathArg(workdir, true)
    if (wd === null) return { ok: false, error: 'workdir 无效' }
    if (typeof name !== 'string' || !name.trim() || name.length > 128) {
      return { ok: false, error: '技能名称无效' }
    }
    try {
      return readSkillDetail({ workdir: wd, name: name.trim(), homeDir: ctx.paths.homeDir })
    } catch (err) {
      return { ok: false, error: errMessage(err) }
    }
  })
  ipcMain.handle(IPC.specFilesList, (_e, workspace: unknown): SpecFileInfo[] => {
    if (workspace === undefined || workspace === null) {
      return listSpecFiles({ workspace: '', homeDir: ctx.paths.homeDir })
    }
    const ws = safePathArg(workspace, true)
    if (ws === null) return []
    try {
      return listSpecFiles({ workspace: ws, homeDir: ctx.paths.homeDir })
    } catch {
      return []
    }
  })
  ipcMain.handle(IPC.specFilesRead, (_e, workspace: unknown, filePath: unknown): SpecFileReadResult => {
    const ws = safePathArg(workspace, true)
    if (ws === null) return { ok: false, error: 'workspace 无效' }
    try {
      return readSpecFile({ workspace: ws, homeDir: ctx.paths.homeDir }, filePath)
    } catch (err) {
      return { ok: false, error: errMessage(err) }
    }
  })
  ipcMain.handle(
    IPC.specFilesSave,
    (_e, workspace: unknown, filePath: unknown, content: unknown): SpecFileSaveResult => {
      const ws = safePathArg(workspace, true)
      if (ws === null) return { ok: false, error: 'workspace 无效' }
      try {
        return saveSpecFile(
          {
            workspace: ws,
            homeDir: ctx.paths.homeDir,
            backupRoot: path.join(ctx.paths.appData, 'backups')
          },
          filePath,
          content
        )
      } catch (err) {
        return { ok: false, error: errMessage(err) }
      }
    }
  )
  ipcMain.handle(IPC.mcpList, () => listMcpServers({ db, homeDir: ctx.paths.homeDir }))
  ipcMain.handle(IPC.mcpSave, (_e, input: unknown) =>
    saveMcpServer({ db, homeDir: ctx.paths.homeDir }, input)
  )
  ipcMain.handle(IPC.mcpToggle, (_e, name: unknown, enabled: unknown) =>
    toggleMcpServer({ db, homeDir: ctx.paths.homeDir }, name, enabled)
  )
  ipcMain.handle(IPC.mcpDelete, (_e, name: unknown) =>
    deleteMcpServer({ db, homeDir: ctx.paths.homeDir }, name)
  )

  // ---- app ----
  ipcMain.handle(IPC.appInfo, async (): Promise<AppInfo> => ({
    paths: ctx.paths,
    hookUrl: ctx.hookServer.url,
    hooksMode: taskService.getSettings().claudeHooksMode,
    registry: await getNpmRegistry(),
    nodeAvailable: isNodeAvailable(),
    version: app.getVersion(),
    hostname: os.hostname()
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
