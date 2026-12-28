import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { DB } from '../db/db'
import {
  addEvent,
  createTask,
  deleteTask as deleteTaskRow,
  getTask,
  listTasks,
  minQueueOrder,
  nextQueueOrder,
  updateTask
} from '../db/taskRepo'
import { addUsageDelta, getUsage, setUsageCost } from '../db/usageRepo'
import { loadAppSettings, saveAppSettings } from '../db/settingsRepo'
import { pickNextTasks } from './scheduler'
import { isTerminalStatus, nextStatus } from '../monitor/stateMachine'
import { MonitorService } from '../monitor/monitorService'
import type { HookMessage } from '../monitor/hookServer'
import { SessionManager, defaultPtySpawner, type PtySpawner } from '../sessions/sessionManager'
import { AlertService, type NotifierHooks } from '../alerts/alertService'
import { buildClaudeLaunch } from '../sessions/claudeLaunch'
import { buildCodexHome, buildCodexLaunch } from '../sessions/codexLaunch'
import { buildOmpLaunch, writeOmpHome } from '../sessions/ompLaunch'
import { buildOpenCodeLaunch } from '../sessions/opencodeLaunch'
import { writeClaudeHooksSettings } from '../sessions/hooksSettings'
import {
  EXTERNAL_IDLE_THRESHOLD_MS,
  discoverExternalSessions,
  inspectAdoptDrop as inspectExternalDrop,
  isAdoptableAgent,
  isSafeSessionId,
  parseExternalSessionFile,
  stageAdoptedSessionFile
} from '../sessions/externalSessions'
import { resolvePiAgentDir } from '../skills/skillScanner'
import type { LaunchSpec } from '../sessions/launchTypes'
import {
  deleteProvider as deleteProviderRecord,
  getProviderRaw,
  getProviderRowState,
  loadProviderSnapshot,
  redactProvider,
  redactSnapshot,
  restoreProviderRowState,
  saveProvider as saveProviderRecord
} from '../config/providerStore'
import {
  deleteModelPrice as deleteModelPriceRecord,
  listModelPrices as listModelPricesFromDb,
  loadPricingFromDb,
  saveModelPrice as saveModelPriceRecord
} from '../config/pricingRepo'
import { setDefaultProvider as applyDefaultProvider } from '../config/defaultProviderService'
import { computeCost, type ModelPrice } from '../config/pricing'
import {
  locateClaudeTranscript,
  locateCodexTranscript,
  locateOmpTranscript
} from '../monitor/transcriptLocator'
import { sanitizeSettings } from '../validation'
import type { PanelEvent } from '../../shared/ipc'
import type {
  AdoptDropPayload,
  AdoptDropResult,
  AdoptExternalInput,
  AdoptExternalResult,
  AgentKind,
  AlertType,
  AppSettings,
  ExternalSessionInfo,
  ExternalSessionListResult,
  ModelPriceRow,
  NewTaskInput,
  ProviderInfo,
  ProviderInput,
  ProviderSnapshot,
  Task,
  TaskStatus,
  TaskView
} from '../../shared/types'

const MAX_LOG_BYTES = 5 * 1024 * 1024
const MAX_LOG_TAIL_BYTES = Math.floor(MAX_LOG_BYTES / 2)
const HISTORY_TAIL_BYTES = 256 * 1024
const TRUNCATION_NOTICE = '\r\n[--- 日志已截断，仅保留后半段 ---]\r\n'
const MAX_ERROR_MESSAGE_LENGTH = 500
const SAFE_TASK_ID_RE = /^[A-Za-z0-9_-]+$/

function truncateText(text: string, max: number): string {
  return text.length > max ? text.slice(0, max) : text
}

/** 从 start 起跳过最多 3 个 UTF-8 续字节，避免截断尾部时开头出现乱码 */
function skipUtf8ContinuationBytes(buf: Buffer, start: number): number {
  let i = start
  let skipped = 0
  while (i < buf.length && skipped < 3 && (buf.readUInt8(i) & 0xc0) === 0x80) {
    i += 1
    skipped += 1
  }
  return i
}

export interface TaskServiceDeps {
  db: DB
  appData: string
  backupRoot: string
  hookReporterPath: string
  hookUrl: string
  hookToken: string
  notifier: NotifierHooks
  emit: (event: PanelEvent) => void
  spawnPty?: PtySpawner
  now?: () => number
  commandResolver?: (agent: AgentKind) => string
  homeDir?: string
  env?: NodeJS.ProcessEnv
}

export class TaskService {
  private monitor: MonitorService
  private sessions: SessionManager
  private alerts: AlertService
  private statusSince = new Map<string, number>()
  private cancelRequested = new Set<string>()
  private shuttingDown = false
  private snapshot: ProviderSnapshot
  private pricing: Map<string, ModelPrice>
  private clock: () => number
  private logSizes = new Map<string, number>()
  private scheduling = false
  private schedulePending = false

  constructor(private deps: TaskServiceDeps) {
    this.clock = deps.now ?? (() => Date.now())
    this.snapshot = loadProviderSnapshot(deps.db, this.clock())
    this.pricing = loadPricingFromDb(deps.db)
    this.alerts = new AlertService({
      db: deps.db,
      getSettings: () => loadAppSettings(deps.db),
      notifier: deps.notifier,
      now: this.clock,
      onChange: () => this.safeEmit({ type: 'alerts-changed' })
    })
    this.monitor = new MonitorService(
      {
        onStatus: (taskId, next) => this.handleMonitorStatus(taskId, next),
        onProgress: (progress) => this.safeEmit({ type: 'progress', progress }),
        onUsageDelta: (taskId, delta) => {
          try {
            addUsageDelta(this.deps.db, taskId, delta, this.clock())
            this.recomputeCost(taskId)
          } catch {
            // 用量落库失败不影响终端与调度
          }
          this.safeEmit({ type: 'usage', taskId })
        },
        onSessionId: (taskId, sessionId) => {
          updateTask(this.deps.db, taskId, { cliSessionId: sessionId })
          this.emitTasksChanged()
        },
        onTurnEnd: (taskId) => this.handleTurnEnd(taskId),
        onToolEvent: (taskId, ts, summary) => addEvent(this.deps.db, { taskId, ts, kind: 'tool_use', summary }),
        onTodoEvent: (taskId, ts, todos) =>
          addEvent(this.deps.db, {
            taskId,
            ts,
            kind: 'todo_update',
            summary: `任务清单 ${todos.filter((t) => t.status === 'completed').length}/${todos.length}`
          }),
        onActivity: (taskId) => this.alerts.resetKey(taskId, 'stuck')
      },
      { now: this.clock }
    )
    this.sessions = new SessionManager(deps.spawnPty ?? defaultPtySpawner(), {
      onData: (taskId, data) => this.handleTerminalData(taskId, data),
      onExit: (taskId, exitCode) => this.handleProcessExit(taskId, exitCode)
    })
  }

  getSettings(): AppSettings {
    return loadAppSettings(this.deps.db)
  }

  saveSettings(next: AppSettings): AppSettings {
    const prev = loadAppSettings(this.deps.db)
    const merged = sanitizeSettings(next, prev)
    saveAppSettings(this.deps.db, merged)
    this.safeEmit({ type: 'settings-changed', settings: merged })
    if (prev.maxConcurrent !== merged.maxConcurrent) this.schedule()
    return merged
  }

  getSnapshot(): ProviderSnapshot {
    return this.snapshot
  }

  refreshProviders(): ProviderSnapshot {
    this.snapshot = loadProviderSnapshot(this.deps.db, this.clock())
    this.pricing = loadPricingFromDb(this.deps.db)
    // 发给渲染层的快照必须脱敏（去掉 settingsConfig 里的凭证）；主进程内部仍保留完整快照
    const redacted = redactSnapshot(this.snapshot)
    this.safeEmit({ type: 'providers-changed', snapshot: redacted })
    return redacted
  }

  saveProvider(input: ProviderInput): { ok: boolean; error?: string; provider?: ProviderInfo } {
    const existing =
      input && typeof input === 'object' && typeof input.id === 'string'
        ? getProviderRaw(this.deps.db, input.id)
        : null
    const updatesDefault = !!existing && existing.appType === input.agent && existing.isCurrent
    const beforeState = updatesDefault && existing ? getProviderRowState(this.deps.db, existing.id) : null

    const result = saveProviderRecord(this.deps.db, input, this.clock())
    if (!result.ok || !result.provider) {
      return { ok: false, error: result.error ?? 'Provider 不存在' }
    }

    if (updatesDefault && beforeState) {
      const applied = applyDefaultProvider({
        db: this.deps.db,
        agent: result.provider.appType,
        providerId: result.provider.id,
        backupRoot: this.deps.backupRoot,
        homeDir: this.homeDir(),
        now: this.clock(),
        env: this.deps.env
      })
      if (!applied.ok) {
        restoreProviderRowState(this.deps.db, beforeState)
        this.snapshot = loadProviderSnapshot(this.deps.db, this.clock())
        this.emitProvidersChanged()
        return {
          ok: false,
          error: `保存失败，已恢复原配置：${applied.error ?? '写入全局配置失败'}`
        }
      }
    }

    this.snapshot = loadProviderSnapshot(this.deps.db, this.clock())
    this.emitProvidersChanged()
    return { ok: true, provider: redactProvider(result.provider) }
  }

  deleteProvider(id: string): { ok: boolean; error?: string } {
    const result = deleteProviderRecord(this.deps.db, id)
    if (!result.ok) return result
    this.snapshot = loadProviderSnapshot(this.deps.db, this.clock())
    this.emitProvidersChanged()
    return { ok: true }
  }

  setDefaultProvider(
    agent: AgentKind,
    providerId: string
  ): { ok: boolean; error?: string; backupDir?: string } {
    const result = applyDefaultProvider({
      db: this.deps.db,
      agent,
      providerId,
      backupRoot: this.deps.backupRoot,
      homeDir: this.homeDir(),
      now: this.clock(),
      env: this.deps.env
    })
    if (!result.ok) return result
    this.snapshot = loadProviderSnapshot(this.deps.db, this.clock())
    this.emitProvidersChanged()
    return result
  }

  listModelPrices(): ModelPriceRow[] {
    return listModelPricesFromDb(this.deps.db)
  }

  saveModelPrice(input: unknown): { ok: boolean; error?: string; row?: ModelPriceRow } {
    const result = saveModelPriceRecord(this.deps.db, input, this.clock())
    if (!result.ok) return result
    this.pricing = loadPricingFromDb(this.deps.db)
    this.recomputeAllCosts()
    this.emitTasksChanged()
    return result
  }

  deleteModelPrice(modelId: string): { ok: boolean; error?: string } {
    const result = deleteModelPriceRecord(this.deps.db, modelId)
    if (!result.ok) return result
    this.pricing = loadPricingFromDb(this.deps.db)
    this.recomputeAllCosts()
    this.emitTasksChanged()
    return { ok: true }
  }

  listTaskViews(): TaskView[] {
    return listTasks(this.deps.db).map((task) => ({
      task,
      progress: this.monitor.getProgress(task.id),
      usage: getUsage(this.deps.db, task.id)
    }))
  }

  createTasks(inputs: NewTaskInput[]): Task[] {
    const valid = inputs
      .filter((inp) => !!inp && typeof inp.prompt === 'string')
      .map((inp) => ({ inp, prompt: inp.prompt.trim() }))
      .filter((item) => item.prompt.length > 0)
    // 先统计本批实际创建的 runNow 数量并整体预留序号，避免批量 runNow 超过 2 条时撞号
    const runNowCount = valid.filter((item) => item.inp.runNow).length
    const runStart = runNowCount > 0 ? minQueueOrder(this.deps.db) - runNowCount + 1 : 0
    // 普通任务在循环前基于既有最大序号预留，避免空库时先插入的 runNow 负序号影响 nextQueueOrder
    const normalBase = nextQueueOrder(this.deps.db)
    let runIdx = 0
    let normalIdx = 0
    const created: Task[] = []
    for (const { inp, prompt } of valid) {
      const title = (inp.title?.trim() || prompt.split('\n')[0]).slice(0, 30)
      const provider = this.snapshot.providers.find((p) => p.id === inp.providerId && p.appType === inp.agent) ?? null
      const queueOrder = inp.runNow ? runStart + runIdx++ : normalBase + normalIdx++
      created.push(
        createTask(
          this.deps.db,
          {
            title,
            prompt,
            workdir: inp.workdir,
            agent: inp.agent,
            providerId: inp.providerId || null,
            providerName: provider?.name ?? null,
            model: inp.model?.trim() || null
          },
          { queueOrder, now: this.clock() }
        )
      )
    }
    if (created.length > 0) {
      const settings = this.getSettings()
      const newestFirst = created.map((t) => t.workdir).reverse()
      const workdirs = [...new Set([...newestFirst, ...settings.recentWorkdirs])].slice(0, 8)
      if (JSON.stringify(workdirs) !== JSON.stringify(settings.recentWorkdirs)) {
        this.persistRecentWorkdirs(settings, workdirs)
      }
    }
    this.emitTasksChanged()
    this.schedule()
    return created
  }

  schedule(): void {
    if (this.shuttingDown) return
    if (this.scheduling) {
      this.schedulePending = true
      return
    }
    this.scheduling = true
    try {
      do {
        this.schedulePending = false
        const settings = this.getSettings()
        const ids = pickNextTasks(
          listTasks(this.deps.db).filter((t) => !(t.archived && t.status === 'queued')),
          settings.maxConcurrent
        )
        for (const id of ids) this.startTask(id)
      } while (this.schedulePending)
    } finally {
      this.scheduling = false
    }
  }

  interruptTask(taskId: string): void {
    const task = getTask(this.deps.db, taskId)
    if (!task || (task.status !== 'running' && task.status !== 'waiting_permission')) return
    this.cancelRequested.add(taskId)
    this.sessions.interrupt(taskId)
  }

  cancelQueued(taskId: string): void {
    const task = getTask(this.deps.db, taskId)
    if (!task || task.status !== 'queued') return
    updateTask(this.deps.db, taskId, { status: 'cancelled', endedAt: this.clock() })
    this.emitTasksChanged()
  }

  resumeTask(taskId: string, prompt?: string): Task | null {
    const orig = getTask(this.deps.db, taskId)
    if (!orig || !orig.cliSessionId) return null
    if (orig.status === 'queued' || orig.status === 'running' || orig.status === 'waiting_permission') return null
    const newPrompt = (prompt ?? '').trim()
    const t = createTask(
      this.deps.db,
      {
        title: `恢复：${orig.title}`.slice(0, 30),
        prompt: newPrompt,
        workdir: orig.workdir,
        agent: orig.agent,
        providerId: orig.providerId,
        providerName: orig.providerName,
        model: orig.model,
        resumeOf: orig.id,
        cliSessionId: orig.cliSessionId,
        codexHome: orig.codexHome
      },
      { queueOrder: minQueueOrder(this.deps.db), now: this.clock() }
    )
    this.emitTasksChanged()
    this.schedule()
    return t
  }

  listExternalSessions(): ExternalSessionListResult {
    const now = this.clock()
    const sessions = this.annotateExternalSessions(
      discoverExternalSessions({
        homeDir: this.homeDir(),
        env: this.deps.env,
        now,
        idleThresholdMs: EXTERNAL_IDLE_THRESHOLD_MS
      })
    )
    return { sessions, now, idleThresholdMs: EXTERNAL_IDLE_THRESHOLD_MS }
  }

  inspectAdoptDrop(payload: AdoptDropPayload): AdoptDropResult {
    const now = this.clock()
    const result = inspectExternalDrop(
      {
        homeDir: this.homeDir(),
        env: this.deps.env,
        now,
        idleThresholdMs: EXTERNAL_IDLE_THRESHOLD_MS
      },
      payload
    )
    return { sessions: this.annotateExternalSessions(result.sessions), messages: result.messages }
  }

  adoptExternalSession(input: AdoptExternalInput): AdoptExternalResult {
    if (!input || typeof input !== 'object' || !isAdoptableAgent(input.agent)) {
      return { ok: false, error: '仅支持接管 Claude / Codex / Pi 外部会话' }
    }
    if (!isSafeSessionId(input.sessionId)) return { ok: false, error: '会话 ID 无效' }
    if (
      typeof input.filePath !== 'string' ||
      !input.filePath.trim() ||
      input.filePath.length > 1024 ||
      /[\u0000-\u001f\u007f-\u009f]/.test(input.filePath)
    ) {
      return { ok: false, error: '会话文件路径无效' }
    }
    const now = this.clock()
    const meta = parseExternalSessionFile(input.agent, input.filePath, {
      homeDir: this.homeDir(),
      env: this.deps.env,
      now,
      idleThresholdMs: EXTERNAL_IDLE_THRESHOLD_MS
    })
    if (!meta) return { ok: false, error: '无法识别外部会话文件（需位于标准会话目录且格式有效）' }
    if (meta.sessionId !== input.sessionId) return { ok: false, error: '会话 ID 与文件不匹配' }
    if (meta.active) {
      return {
        ok: false,
        error: '外部会话最近仍在活动，请先退出外部终端并等待约 60 秒后重试'
      }
    }
    const existing = listTasks(this.deps.db).find(
      (t) => t.agent === meta.agent && t.cliSessionId === meta.sessionId
    )
    if (existing) return { ok: false, error: '该外部会话已在面板任务中' }

    let provider: ProviderInfo | null = null
    const providerId = typeof input.providerId === 'string' ? input.providerId.trim() : ''
    if (providerId) {
      provider =
        this.snapshot.providers.find((p) => p.id === providerId && p.appType === meta.agent) ?? null
      if (!provider) return { ok: false, error: '所选 Provider 不存在或不属于该 Agent' }
    } else if (meta.agent !== 'pi') {
      return { ok: false, error: '接管 Claude / Codex 会话需要选择对应 Provider' }
    }

    if (
      input.model !== undefined &&
      input.model !== null &&
      (typeof input.model !== 'string' ||
        input.model.length > 200 ||
        /[\u0000-\u001f\u007f-\u009f]/.test(input.model))
    ) {
      return { ok: false, error: '模型名称无效' }
    }

    let model: string | null = null
    if (provider) {
      if (input.model === undefined) {
        // Pi 外部会话的模型通常带旧 provider 前缀，选中面板 Provider 时不直接沿用，改用 Provider 默认模型
        model = meta.agent === 'pi' ? null : meta.model
      } else if (typeof input.model === 'string') {
        model = input.model.trim() || null
      }
    }

    const rawTitle =
      typeof input.title === 'string'
        ? input.title
            .replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 60)
        : ''
    const title = rawTitle || meta.title.slice(0, 60) || `接管：${meta.agent} ${meta.sessionId.slice(0, 8)}`

    let created = createTask(
      this.deps.db,
      {
        title,
        prompt: '',
        workdir: meta.workdir,
        agent: meta.agent,
        providerId: provider?.id ?? null,
        providerName: provider?.name ?? null,
        model,
        cliSessionId: meta.sessionId,
        adoptedFrom: meta.filePath
      },
      { queueOrder: minQueueOrder(this.deps.db), now }
    )

    if (meta.agent === 'codex' || (meta.agent === 'pi' && provider)) {
      const targetHome = path.resolve(
        this.deps.appData,
        meta.agent === 'codex' ? 'codex-homes' : 'omp-homes',
        created.id
      )
      const staged = stageAdoptedSessionFile({
        agent: meta.agent,
        filePath: meta.filePath,
        homeDir: this.homeDir(),
        env: this.deps.env,
        targetHome
      })
      if (!staged.ok) {
        deleteTaskRow(this.deps.db, created.id)
        return { ok: false, error: staged.error }
      }
      updateTask(this.deps.db, created.id, { codexHome: targetHome })
      created = getTask(this.deps.db, created.id) ?? { ...created, codexHome: targetHome }
    }

    const settings = this.getSettings()
    const workdirs = [...new Set([created.workdir, ...settings.recentWorkdirs])].slice(0, 8)
    if (JSON.stringify(workdirs) !== JSON.stringify(settings.recentWorkdirs)) {
      this.persistRecentWorkdirs(settings, workdirs)
    }
    this.emitTasksChanged()
    this.schedule()
    return { ok: true, task: getTask(this.deps.db, created.id) ?? created }
  }

  private annotateExternalSessions(infos: ExternalSessionInfo[]): ExternalSessionInfo[] {
    const tasks = listTasks(this.deps.db)
    return infos.map((info) => {
      const existing = tasks.find((t) => t.agent === info.agent && t.cliSessionId === info.sessionId)
      return existing ? { ...info, existingTaskId: existing.id } : info
    })
  }

  renameTask(taskId: string, title: string): void {
    const t = title.trim()
    if (!t) return
    updateTask(this.deps.db, taskId, { title: t.slice(0, 60) })
    this.emitTasksChanged()
  }

  archiveTask(taskId: string, archived = true): void {
    updateTask(this.deps.db, taskId, { archived })
    this.emitTasksChanged()
    if (!archived) this.schedule()
  }

  reorderQueue(ids: string[]): void {
    const queued = listTasks(this.deps.db)
      .filter((t) => t.status === 'queued')
      .sort((a, b) => a.queueOrder - b.queueOrder)
    const remaining = new Map(queued.map((t) => [t.id, t]))
    const ordered: Task[] = []
    for (const id of ids) {
      const t = remaining.get(id)
      if (t) {
        ordered.push(t)
        remaining.delete(id)
      }
    }
    const rest = [...remaining.values()].sort((a, b) => a.queueOrder - b.queueOrder)
    const normalized = [...ordered, ...rest]
    normalized.forEach((t, idx) => {
      updateTask(this.deps.db, t.id, { queueOrder: idx + 1 })
    })
    this.emitTasksChanged()
  }

  deleteTask(taskId: string): void {
    const task = getTask(this.deps.db, taskId)
    if (!task) return
    const alive = this.sessions.isAlive(taskId)
    this.monitor.unregisterTask(taskId)
    this.statusSince.delete(taskId)
    this.cancelRequested.delete(taskId)
    this.logSizes.delete(taskId)
    this.alerts.resetAll(taskId)
    deleteTaskRow(this.deps.db, taskId)
    if (alive) {
      this.sessions.kill(taskId)
      // 若 kill 同步触发 onExit，handleProcessExit 因 DB 行已删除会直接返回；
      // 再次清理标记，避免任何迟到回调残留取消状态。
      this.cancelRequested.delete(taskId)
    }
    try {
      const f = this.logFilePath(taskId)
      if (fs.existsSync(f)) fs.unlinkSync(f)
    } catch {
      // ignore
    }
    const codexHome = task.codexHome
    if (codexHome && this.isManagedAgentHome(task.agent, codexHome)) {
      const shared = listTasks(this.deps.db).some((t) => t.codexHome && this.samePath(t.codexHome, codexHome))
      if (!shared) {
        try {
          fs.rmSync(codexHome, { recursive: true, force: true })
        } catch {
          // ignore
        }
      }
    }
    this.emitTasksChanged()
    this.safeEmit({ type: 'alerts-changed' })
    this.schedule()
  }

  logFilePath(taskId: string): string {
    if (!SAFE_TASK_ID_RE.test(taskId)) throw new Error(`非法任务 ID: ${taskId}`)
    const logsRoot = path.resolve(this.deps.appData, 'logs')
    const file = path.resolve(logsRoot, `${taskId}.log`)
    const rootPrefix = logsRoot + path.sep
    const normalizedFile = process.platform === 'win32' ? file.toLowerCase() : file
    const normalizedRoot = process.platform === 'win32' ? rootPrefix.toLowerCase() : rootPrefix
    if (!normalizedFile.startsWith(normalizedRoot)) throw new Error(`日志路径越界: ${taskId}`)
    return file
  }

  getTerminalHistory(taskId: string): string {
    try {
      if (!getTask(this.deps.db, taskId)) return ''
      const f = this.logFilePath(taskId)
      if (!fs.existsSync(f)) return ''
      const size = fs.statSync(f).size
      const start = Math.max(0, size - HISTORY_TAIL_BYTES)
      let text = this.readFileTail(f, size - start).toString('utf8')
      const notice = Buffer.from(TRUNCATION_NOTICE, 'utf8')
      if (start >= notice.length) {
        // 截断提示位于文件开头，若历史窗口没有覆盖到它，单独补在返回内容前面
        const head = Buffer.alloc(notice.length)
        const fd = fs.openSync(f, 'r')
        try {
          const n = fs.readSync(fd, head, 0, notice.length, 0)
          if (n === notice.length && head.equals(notice)) text = TRUNCATION_NOTICE + text
        } finally {
          fs.closeSync(fd)
        }
      }
      return text
    } catch {
      return ''
    }
  }

  poll(): void {
    if (this.shuttingDown) return
    this.monitor.poll()
  }

  handleHook(msg: HookMessage): void {
    if (this.shuttingDown) return
    this.monitor.handleHook(msg)
  }

  writeTerminal(taskId: string, data: string): void {
    this.sessions.write(taskId, data)
  }

  resizeTerminal(taskId: string, cols: number, rows: number): void {
    this.sessions.resize(taskId, cols, rows)
  }

  tickAlerts(): void {
    if (this.shuttingDown) return
    const active = listTasks(this.deps.db).filter((t) => t.status === 'running' || t.status === 'waiting_permission')
    if (active.length === 0) return
    try {
      this.alerts.evaluatePeriodic(active, this.statusSince, (id) => this.monitor.getLastActivityAt(id))
    } catch {
      // 告警通道异常不影响主流程
    }
  }

  recoverOnStartup(): void {
    const stale = listTasks(this.deps.db).filter(
      (t) => t.status === 'running' || t.status === 'waiting_permission' || t.status === 'idle'
    )
    for (const t of stale) {
      updateTask(this.deps.db, t.id, {
        status: 'interrupted',
        endedAt: this.clock(),
        errorMessage: '面板上次退出时任务仍在运行'
      })
      addEvent(this.deps.db, { taskId: t.id, ts: this.clock(), kind: 'error', summary: '面板上次退出，会话中断' })
    }
    if (stale.length) this.emitTasksChanged()
    this.schedule()
  }

  shutdown(): void {
    this.shuttingDown = true
    const tasks = listTasks(this.deps.db)
    const live = tasks.filter(
      (t) => t.status === 'running' || t.status === 'waiting_permission' || t.status === 'idle'
    )
    try {
      for (const t of live) {
        updateTask(this.deps.db, t.id, {
          status: 'interrupted',
          endedAt: this.clock(),
          errorMessage: '面板退出时会话仍在运行'
        })
        addEvent(this.deps.db, { taskId: t.id, ts: this.clock(), kind: 'error', summary: '面板退出，会话中断' })
      }
    } finally {
      try {
        for (const t of tasks) this.monitor.unregisterTask(t.id)
      } finally {
        try {
          this.sessions.killAll()
        } finally {
          this.safeEmit({ type: 'tasks-changed' })
        }
      }
    }
  }

  private persistRecentWorkdirs(settings: AppSettings, workdirs: string[]): void {
    saveAppSettings(this.deps.db, { ...settings, recentWorkdirs: workdirs })
  }

  private samePath(a: string, b: string): boolean {
    const ra = path.resolve(a)
    const rb = path.resolve(b)
    return process.platform === 'win32' ? ra.toLowerCase() === rb.toLowerCase() : ra === rb
  }

  /**
   * 是否存在其它正在使用同一隔离 home 的任务（running/waiting_permission/idle）。
   * 排队中（queued）的兄弟任务尚未启动、不会读取 home，不阻止当前启动同步技能。
   */
  private hasOtherActiveTaskSharingHome(taskId: string, home: string): boolean {
    return listTasks(this.deps.db).some(
      (t) =>
        t.id !== taskId &&
        t.codexHome !== null &&
        this.samePath(t.codexHome, home) &&
        (t.status === 'running' || t.status === 'waiting_permission' || t.status === 'idle')
    )
  }

  private homeDir(): string {
    return this.deps.homeDir ?? os.homedir()
  }

  /** 仅允许位于 appData 对应 Agent 托管根目录下的路径；其余 Agent 无托管 home。 */
  private isManagedAgentHome(agent: AgentKind, home: string): boolean {
    const sub = agent === 'codex' ? 'codex-homes' : agent === 'pi' ? 'omp-homes' : null
    if (!sub) return false
    const root = path.resolve(this.deps.appData, sub) + path.sep
    const resolved = path.resolve(home)
    return process.platform === 'win32'
      ? resolved.toLowerCase().startsWith(root.toLowerCase())
      : resolved.startsWith(root)
  }

  private readFileTail(file: string, maxBytes: number): Buffer {
    if (!fs.existsSync(file)) return Buffer.alloc(0)
    const total = fs.statSync(file).size
    if (total <= 0) return Buffer.alloc(0)
    const len = Math.min(total, maxBytes)
    const buf = Buffer.alloc(len)
    const fd = fs.openSync(file, 'r')
    try {
      const n = fs.readSync(fd, buf, 0, len, total - len)
      let tail = buf.subarray(0, n)
      // 从文件中间开始读（tail 起点可能落在多字节字符中间）时跳过开头的 UTF-8 续字节
      if (total > len) tail = tail.subarray(skipUtf8ContinuationBytes(tail, 0))
      return tail
    } finally {
      fs.closeSync(fd)
    }
  }

  private safeEmit(e: PanelEvent): void {
    try {
      this.deps.emit(e)
    } catch {
      // 渲染层不可用时不影响主流程
    }
  }

  private safeRaise(task: Task, type: AlertType, message: string): void {
    try {
      this.alerts.raise(task, type, message)
    } catch {
      // 通知通道异常不影响状态机与调度
    }
  }

  private startTask(taskId: string): void {
    const task = getTask(this.deps.db, taskId)
    if (!task || task.status !== 'queued') return
    try {
      const settings = this.getSettings()
      const provider = this.snapshot.providers.find((p) => p.id === task.providerId && p.appType === task.agent) ?? null
      const effectiveModel = task.model ?? provider?.defaultModel ?? provider?.models[0] ?? null
      const panelEnv: Record<string, string> = {
        AGENT_PANEL_TASK_ID: task.id,
        AGENT_PANEL_HOOK_URL: this.deps.hookUrl,
        AGENT_PANEL_HOOK_TOKEN: this.deps.hookToken
      }
      const isResumeLike = task.resumeOf != null || task.adoptedFrom != null
      const resumeSessionId = isResumeLike ? task.cliSessionId : null
      let spec: LaunchSpec
      let codexHome: string | null = null
      let cliSessionId: string | null = task.cliSessionId
      if (task.agent === 'claude') {
        let hooksPath: string | null = null
        if (settings.claudeHooksMode === 'flag') {
          hooksPath = path.join(this.deps.appData, 'claude-hooks', 'settings.json')
          writeClaudeHooksSettings(hooksPath, this.deps.hookReporterPath)
        }
        spec = buildClaudeLaunch({
          provider,
          model: effectiveModel,
          prompt: task.prompt,
          hooksSettingsPath: hooksPath,
          baseEnv: process.env,
          panelEnv,
          resumeSessionId
        })
      } else if (task.agent === 'codex') {
        // 仅接受位于 appData/codex-homes 下的 codexHome；异常值直接忽略并改用任务专属目录
        codexHome =
          task.codexHome && this.isManagedAgentHome('codex', task.codexHome)
            ? path.resolve(task.codexHome)
            : path.resolve(this.deps.appData, 'codex-homes', task.id)
        // 仅在显式注入 homeDir 时读取用户 skills，避免未注入的测试/调用访问真实 ~/.codex
        const codexUserSkillsDir = this.deps.homeDir
          ? path.join(this.deps.homeDir, '.codex', 'skills')
          : null
        // 有兄弟任务共享同一 home 时跳过同步（传 undefined），避免运行中的任务被替换/清空技能
        const codexSkillsArg = this.hasOtherActiveTaskSharingHome(task.id, codexHome)
          ? undefined
          : codexUserSkillsDir
        buildCodexHome(codexHome, provider, this.deps.hookReporterPath, codexSkillsArg)
        spec = buildCodexLaunch({
          provider,
          model: effectiveModel,
          prompt: task.prompt,
          codexHome,
          baseEnv: process.env,
          panelEnv,
          resumeSessionId
        })
      } else if (task.agent === 'opencode') {
        spec = buildOpenCodeLaunch({
          provider,
          model: effectiveModel,
          prompt: task.prompt,
          baseEnv: process.env,
          panelEnv,
          resumeSessionId
        })
        codexHome = null
      } else {
        // pi：provider 只认 pi 类型；仅允许 appData/omp-homes 下的复用目录
        const piProvider =
          this.snapshot.providers.find((p) => p.id === task.providerId && p.appType === 'pi') ?? null
        const ompHome =
          task.codexHome && this.isManagedAgentHome('pi', task.codexHome)
            ? path.resolve(task.codexHome)
            : piProvider
              ? path.resolve(this.deps.appData, 'omp-homes', task.id)
              : null
        const ompUserSkillsDir =
          this.deps.homeDir || process.env.PI_CODING_AGENT_DIR?.trim()
            ? path.join(resolvePiAgentDir(this.deps.homeDir ?? '', process.env), 'skills')
            : null
        if (ompHome && piProvider) {
          const ompSkillsArg = this.hasOtherActiveTaskSharingHome(task.id, ompHome)
            ? undefined
            : ompUserSkillsDir
          writeOmpHome(ompHome, piProvider, { userSkillsDir: ompSkillsArg })
        }
        const isResume = task.resumeOf != null || task.adoptedFrom != null
        cliSessionId = isResume ? task.cliSessionId : randomUUID()
        if (isResume && !cliSessionId) throw new Error('恢复任务缺少会话 ID')
        spec = buildOmpLaunch({
          provider: piProvider,
          model: effectiveModel,
          prompt: task.prompt,
          ompHome,
          baseEnv: process.env,
          panelEnv,
          resumeSessionId: isResume ? cliSessionId : null,
          sessionId: isResume ? null : cliSessionId
        })
        codexHome = ompHome
      }
      if (this.deps.commandResolver) spec = { ...spec, command: this.deps.commandResolver(task.agent) }
      const startedAt = this.clock()
      const patch: Partial<Task> = { status: 'running', startedAt, codexHome }
      if (cliSessionId) patch.cliSessionId = cliSessionId
      updateTask(this.deps.db, task.id, patch)
      const started: Task = {
        ...task,
        status: 'running',
        startedAt,
        codexHome,
        ...(cliSessionId ? { cliSessionId } : {})
      }
      this.statusSince.set(task.id, startedAt)
      this.monitor.registerTask(started, (exclude) => this.locateTranscript(started, exclude))
      this.sessions.start(task.id, spec, task.workdir)
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err)
      const msg = truncateText(raw, MAX_ERROR_MESSAGE_LENGTH)
      // 先把任务置为终态 failed，再 kill 可能已创建的会话：
      // 若 kill 同步触发 onExit，handleProcessExit 见到终态会直接返回，避免重复告警与重复落库
      const endedAt = this.clock()
      updateTask(this.deps.db, task.id, { status: 'failed', endedAt, errorMessage: msg })
      addEvent(this.deps.db, {
        taskId: task.id,
        ts: endedAt,
        kind: 'error',
        summary: truncateText(`启动失败：${raw}`, MAX_ERROR_MESSAGE_LENGTH)
      })
      this.statusSince.delete(task.id)
      this.monitor.unregisterTask(task.id)
      this.cancelRequested.add(task.id)
      try {
        if (this.sessions.isAlive(task.id)) this.sessions.kill(task.id)
      } finally {
        this.cancelRequested.delete(task.id)
      }
      const failed = getTask(this.deps.db, task.id)
      if (failed) this.safeRaise(failed, 'failed', truncateText(`启动失败：${raw}`, MAX_ERROR_MESSAGE_LENGTH))
    } finally {
      this.emitTasksChanged()
      this.schedule()
    }
  }

  private locateTranscript(task: Task, exclude?: ReadonlySet<string>): string | null {
    const live = getTask(this.deps.db, task.id) ?? task
    if (task.agent === 'claude') {
      return locateClaudeTranscript({
        workdir: task.workdir,
        sessionId: live.cliSessionId,
        startedAt: task.startedAt ?? this.clock(),
        home: this.homeDir(),
        excludePaths: exclude
      })
    }
    if (task.agent === 'codex') {
      if (!task.codexHome) return null
      // 恢复/接管任务沿用旧会话文件：不按开始时间筛选（否则旧文件找不到，无法以其当前大小为基线）
      const resumeLike = task.resumeOf != null || task.adoptedFrom != null
      return locateCodexTranscript({
        codexHome: task.codexHome,
        startedAt: resumeLike ? 0 : (task.startedAt ?? this.clock())
      })
    }
    if (task.agent === 'opencode') return null
    const agentDir =
      task.codexHome ?? resolvePiAgentDir(this.homeDir(), this.deps.env ?? process.env)
    return locateOmpTranscript({
      agentDir,
      sessionId: live.cliSessionId ?? task.cliSessionId,
      excludePaths: exclude
    })
  }

  private recomputeCost(taskId: string): void {
    const task = getTask(this.deps.db, taskId)
    if (!task) return
    const u = getUsage(this.deps.db, taskId)
    if (!u) return
    const provider =
      task.providerId !== null
        ? this.snapshot.providers.find((p) => p.id === task.providerId && p.appType === task.agent)
        : undefined
    const model = u.model ?? task.model ?? provider?.defaultModel ?? provider?.models[0] ?? null
    const r = computeCost(
      { input: u.inputTokens, output: u.outputTokens, cacheRead: u.cacheReadTokens, cacheWrite: u.cacheWriteTokens },
      model,
      this.pricing,
      provider?.costMultiplier ?? 1
    )
    setUsageCost(this.deps.db, taskId, r.costUsd, r.costUnknown, this.clock())
  }

  /** 价格表变化后，对已产生用量的全部任务按当前价格重算成本。 */
  private recomputeAllCosts(): void {
    for (const task of listTasks(this.deps.db)) {
      if (getUsage(this.deps.db, task.id)) this.recomputeCost(task.id)
    }
  }

  private handleTerminalData(taskId: string, data: string): void {
    // 被删除的任务不再写日志，也不再向渲染层推送终端数据
    if (!getTask(this.deps.db, taskId)) return
    this.monitor.noteTerminalActivity(taskId)
    try {
      const file = this.logFilePath(taskId)
      const dir = path.dirname(file)
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
      const chunk = Buffer.from(data, 'utf8')
      const bytes = chunk.length
      let size = this.logSizes.get(taskId)
      if (size === undefined) size = fs.existsSync(file) ? fs.statSync(file).size : 0
      if (size + bytes > MAX_LOG_BYTES) {
        const existingTail = this.readFileTail(file, MAX_LOG_TAIL_BYTES)
        const combined = Buffer.concat([existingTail, chunk])
        const tail =
          combined.length > MAX_LOG_TAIL_BYTES
            ? combined.subarray(
                skipUtf8ContinuationBytes(combined, combined.length - MAX_LOG_TAIL_BYTES)
              )
            : combined
        const out = Buffer.concat([Buffer.from(TRUNCATION_NOTICE, 'utf8'), tail])
        fs.writeFileSync(file, out)
        this.logSizes.set(taskId, out.length)
      } else {
        fs.appendFileSync(file, chunk)
        this.logSizes.set(taskId, size + bytes)
      }
    } catch {
      // 日志写入失败不影响终端
    }
    this.safeEmit({ type: 'terminal-data', taskId, data })
  }

  private handleMonitorStatus(taskId: string, next: TaskStatus): void {
    if (this.cancelRequested.has(taskId)) return
    const task = getTask(this.deps.db, taskId)
    if (!task) return
    updateTask(this.deps.db, taskId, { status: next })
    this.statusSince.set(taskId, this.clock())
    if (next === 'running') {
      this.alerts.resetKey(taskId, 'completed')
      this.alerts.resetKey(taskId, 'waiting_timeout')
    } else if (next === 'waiting_permission') {
      this.alerts.resetKey(taskId, 'waiting_timeout')
    }
    try {
      this.emitTasksChanged()
    } finally {
      if (next === 'idle') this.schedule()
    }
  }

  private handleTurnEnd(taskId: string): void {
    if (this.cancelRequested.has(taskId)) return
    const task = getTask(this.deps.db, taskId)
    if (!task) return
    addEvent(this.deps.db, { taskId, ts: this.clock(), kind: 'turn_end', summary: '回合结束' })
    this.safeRaise(task, 'completed', `${task.title} 已完成本轮任务`)
  }

  private handleProcessExit(taskId: string, exitCode: number | null): void {
    if (this.shuttingDown) return
    const task = getTask(this.deps.db, taskId)
    if (!task) return
    // 已是终态（如启动失败时已标记 failed）的任务不再处理迟到的进程退出，避免重复告警
    if (isTerminalStatus(task.status)) {
      this.cancelRequested.delete(taskId)
      return
    }
    try {
      const userCancelled = this.cancelRequested.has(taskId)
      this.cancelRequested.delete(taskId)
      this.monitor.unregisterTask(taskId)
      const next = nextStatus(task.status, { kind: 'process_exit', exitCode, userCancelled })
      const endedAt = this.clock()
      updateTask(this.deps.db, taskId, { status: next, exitCode, endedAt })
      this.statusSince.delete(taskId)
      addEvent(this.deps.db, {
        taskId,
        ts: endedAt,
        kind: next === 'failed' || next === 'interrupted' ? 'error' : 'turn_end',
        summary: `进程退出 code=${exitCode}`
      })
      const updated = getTask(this.deps.db, taskId)
      if (updated) {
        if (next === 'failed') this.safeRaise(updated, 'failed', `任务失败（退出码 ${exitCode}）：${task.title}`)
        else if (next === 'interrupted') this.safeRaise(updated, 'interrupted', `会话意外中断：${task.title}`)
        else if (next === 'closed' && task.agent === 'opencode') {
          // opencode run 正常退出即视为完成（无 transcript/hook 触发 turn_end）
          this.safeRaise(updated, 'completed', `${task.title} 已完成本轮任务`)
        }
      }
      this.safeEmit({ type: 'terminal-exit', taskId, exitCode })
      this.emitTasksChanged()
    } finally {
      this.schedule()
    }
  }

  private emitTasksChanged(): void {
    this.safeEmit({ type: 'tasks-changed' })
  }

  private emitProvidersChanged(): void {
    this.safeEmit({ type: 'providers-changed', snapshot: redactSnapshot(this.snapshot) })
  }
}
