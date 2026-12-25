import fs from 'node:fs'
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
import { nextStatus } from '../monitor/stateMachine'
import { MonitorService } from '../monitor/monitorService'
import type { HookMessage } from '../monitor/hookServer'
import { SessionManager, defaultPtySpawner, type PtySpawner } from '../sessions/sessionManager'
import { AlertService, type NotifierHooks } from '../alerts/alertService'
import { buildClaudeLaunch } from '../sessions/claudeLaunch'
import { buildCodexHome, buildCodexLaunch } from '../sessions/codexLaunch'
import { writeClaudeHooksSettings } from '../sessions/hooksSettings'
import type { LaunchSpec } from '../sessions/launchTypes'
import { loadProviderSnapshot, redactSnapshot } from '../config/ccSwitch'
import { computeCost, loadPricing, type ModelPrice } from '../config/pricing'
import { locateClaudeTranscript, locateCodexTranscript } from '../monitor/transcriptLocator'
import type { PanelEvent } from '../../shared/ipc'
import type { AgentKind, AppSettings, NewTaskInput, ProviderSnapshot, Task, TaskStatus, TaskView } from '../../shared/types'

const MAX_LOG_BYTES = 5 * 1024 * 1024
const HISTORY_TAIL_BYTES = 256 * 1024

export interface TaskServiceDeps {
  db: DB
  appData: string
  hookReporterPath: string
  pricingFallbackPath: string
  ccSwitchDir: string
  hookUrl: string
  hookToken: string
  notifier: NotifierHooks
  emit: (event: PanelEvent) => void
  spawnPty?: PtySpawner
  now?: () => number
  commandResolver?: (agent: AgentKind) => string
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

  constructor(private deps: TaskServiceDeps) {
    this.clock = deps.now ?? (() => Date.now())
    this.snapshot = loadProviderSnapshot(deps.db, deps.ccSwitchDir, this.clock())
    this.pricing = loadPricing(deps.ccSwitchDir, deps.pricingFallbackPath)
    this.alerts = new AlertService({
      db: deps.db,
      getSettings: () => loadAppSettings(deps.db),
      notifier: deps.notifier,
      now: this.clock
    })
    this.monitor = new MonitorService(
      {
        onStatus: (taskId, next) => this.handleMonitorStatus(taskId, next),
        onProgress: (progress) => this.deps.emit({ type: 'progress', progress }),
        onUsageDelta: (taskId, delta) => {
          addUsageDelta(this.deps.db, taskId, delta, this.clock())
          this.recomputeCost(taskId)
          this.deps.emit({ type: 'usage', taskId })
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
    saveAppSettings(this.deps.db, next)
    this.deps.emit({ type: 'settings-changed', settings: next })
    if (prev.maxConcurrent !== next.maxConcurrent) this.schedule()
    return next
  }

  getSnapshot(): ProviderSnapshot {
    return this.snapshot
  }

  refreshProviders(): ProviderSnapshot {
    this.snapshot = loadProviderSnapshot(this.deps.db, this.deps.ccSwitchDir, this.clock())
    this.pricing = loadPricing(this.deps.ccSwitchDir, this.deps.pricingFallbackPath)
    // 发给渲染层的快照必须脱敏（去掉 settingsConfig 里的凭证）；主进程内部仍保留完整快照
    const redacted = redactSnapshot(this.snapshot)
    this.deps.emit({ type: 'providers-changed', snapshot: redacted })
    return redacted
  }

  listTaskViews(): TaskView[] {
    return listTasks(this.deps.db).map((task) => ({
      task,
      progress: this.monitor.getProgress(task.id),
      usage: getUsage(this.deps.db, task.id)
    }))
  }

  createTasks(inputs: NewTaskInput[]): Task[] {
    const created: Task[] = []
    for (const inp of inputs) {
      const prompt = inp.prompt.trim()
      if (!prompt) continue
      const title = (inp.title?.trim() || prompt.split('\n')[0]).slice(0, 30)
      const provider = this.snapshot.providers.find((p) => p.id === inp.providerId && p.appType === inp.agent) ?? null
      const queueOrder = inp.runNow ? minQueueOrder(this.deps.db) : nextQueueOrder(this.deps.db)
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
        this.saveSettings({ ...settings, recentWorkdirs: workdirs })
      }
    }
    this.emitTasksChanged()
    this.schedule()
    return created
  }

  schedule(): void {
    if (this.shuttingDown) return
    const settings = this.getSettings()
    const ids = pickNextTasks(
      listTasks(this.deps.db).filter((t) => !t.archived),
      settings.maxConcurrent
    )
    for (const id of ids) void this.startTask(id)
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

  renameTask(taskId: string, title: string): void {
    const t = title.trim()
    if (!t) return
    updateTask(this.deps.db, taskId, { title: t.slice(0, 60) })
    this.emitTasksChanged()
  }

  archiveTask(taskId: string, archived = true): void {
    updateTask(this.deps.db, taskId, { archived })
    this.emitTasksChanged()
  }

  reorderQueue(ids: string[]): void {
    ids.forEach((id, idx) => {
      const t = getTask(this.deps.db, id)
      if (t && t.status === 'queued') updateTask(this.deps.db, id, { queueOrder: idx + 1 })
    })
    this.emitTasksChanged()
  }

  deleteTask(taskId: string): void {
    const task = getTask(this.deps.db, taskId)
    if (!task) return
    if (task.status === 'running' || task.status === 'waiting_permission') this.sessions.kill(taskId)
    this.monitor.unregisterTask(taskId)
    this.statusSince.delete(taskId)
    this.cancelRequested.delete(taskId)
    this.logSizes.delete(taskId)
    if (task.codexHome) {
      try {
        fs.rmSync(task.codexHome, { recursive: true, force: true })
      } catch {
        // ignore
      }
    }
    try {
      const f = this.logFilePath(taskId)
      if (fs.existsSync(f)) fs.unlinkSync(f)
    } catch {
      // ignore
    }
    deleteTaskRow(this.deps.db, taskId)
    this.emitTasksChanged()
  }

  logFilePath(taskId: string): string {
    return path.join(this.deps.appData, 'logs', `${taskId}.log`)
  }

  getTerminalHistory(taskId: string): string {
    try {
      const f = this.logFilePath(taskId)
      if (!fs.existsSync(f)) return ''
      const size = fs.statSync(f).size
      const start = Math.max(0, size - HISTORY_TAIL_BYTES)
      const fd = fs.openSync(f, 'r')
      try {
        const buf = Buffer.alloc(size - start)
        fs.readSync(fd, buf, 0, buf.length, start)
        return buf.toString('utf8')
      } finally {
        fs.closeSync(fd)
      }
    } catch {
      return ''
    }
  }

  poll(): void {
    this.monitor.poll()
  }

  handleHook(msg: HookMessage): void {
    this.monitor.handleHook(msg)
  }

  writeTerminal(taskId: string, data: string): void {
    this.sessions.write(taskId, data)
  }

  resizeTerminal(taskId: string, cols: number, rows: number): void {
    this.sessions.resize(taskId, cols, rows)
  }

  tickAlerts(): void {
    const active = listTasks(this.deps.db).filter((t) => t.status === 'running' || t.status === 'waiting_permission')
    if (active.length === 0) return
    this.alerts.evaluatePeriodic(active, this.statusSince, (id) => this.monitor.getLastActivityAt(id))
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
  }

  shutdown(): void {
    this.shuttingDown = true
    const live = listTasks(this.deps.db).filter(
      (t) => t.status === 'running' || t.status === 'waiting_permission' || t.status === 'idle'
    )
    for (const t of live) {
      updateTask(this.deps.db, t.id, {
        status: 'interrupted',
        endedAt: this.clock(),
        errorMessage: '面板退出时会话仍在运行'
      })
      addEvent(this.deps.db, { taskId: t.id, ts: this.clock(), kind: 'error', summary: '面板退出，会话中断' })
    }
    this.sessions.killAll()
  }

  private async startTask(taskId: string): Promise<void> {
    const task = getTask(this.deps.db, taskId)
    if (!task || task.status !== 'queued') return
    const settings = this.getSettings()
    const provider = this.snapshot.providers.find((p) => p.id === task.providerId && p.appType === task.agent) ?? null
    const panelEnv: Record<string, string> = {
      AGENT_PANEL_TASK_ID: task.id,
      AGENT_PANEL_HOOK_URL: this.deps.hookUrl,
      AGENT_PANEL_HOOK_TOKEN: this.deps.hookToken
    }
    try {
      const resumeSessionId = task.resumeOf ? task.cliSessionId : null
      let spec: LaunchSpec
      let codexHome: string | null = null
      if (task.agent === 'claude') {
        let hooksPath: string | null = null
        if (settings.claudeHooksMode === 'flag') {
          hooksPath = path.join(this.deps.appData, 'claude-hooks', 'settings.json')
          writeClaudeHooksSettings(hooksPath, this.deps.hookReporterPath)
        }
        spec = buildClaudeLaunch({
          provider,
          model: task.model,
          prompt: task.prompt,
          hooksSettingsPath: hooksPath,
          baseEnv: process.env,
          panelEnv,
          resumeSessionId
        })
      } else {
        codexHome = task.codexHome ?? path.join(this.deps.appData, 'codex-homes', task.id)
        buildCodexHome(codexHome, provider, this.deps.hookReporterPath)
        spec = buildCodexLaunch({
          provider,
          model: task.model,
          prompt: task.prompt,
          codexHome,
          baseEnv: process.env,
          panelEnv,
          resumeSessionId
        })
      }
      if (this.deps.commandResolver) spec = { ...spec, command: this.deps.commandResolver(task.agent) }
      const startedAt = this.clock()
      updateTask(this.deps.db, task.id, { status: 'running', startedAt, codexHome })
      const started: Task = { ...task, status: 'running', startedAt, codexHome }
      this.statusSince.set(task.id, startedAt)
      this.monitor.registerTask(started, () => this.locateTranscript(started))
      this.sessions.start(task.id, spec, task.workdir)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      // 启动失败：清理可能已注册的监控 runtime，避免泄漏
      this.monitor.unregisterTask(task.id)
      this.statusSince.delete(task.id)
      updateTask(this.deps.db, task.id, { status: 'failed', endedAt: this.clock(), errorMessage: msg })
      addEvent(this.deps.db, { taskId: task.id, ts: this.clock(), kind: 'error', summary: `启动失败：${msg}` })
      const failed = getTask(this.deps.db, task.id)
      if (failed) this.alerts.raise(failed, 'failed', `启动失败：${msg}`)
      this.emitTasksChanged()
      this.schedule()
      return
    }
    this.emitTasksChanged()
  }

  private locateTranscript(task: Task): string | null {
    const live = getTask(this.deps.db, task.id) ?? task
    if (task.agent === 'claude') {
      return locateClaudeTranscript({
        workdir: task.workdir,
        sessionId: live.cliSessionId,
        startedAt: task.startedAt ?? this.clock()
      })
    }
    return task.codexHome
      ? locateCodexTranscript({ codexHome: task.codexHome, startedAt: task.startedAt ?? this.clock() })
      : null
  }

  private recomputeCost(taskId: string): void {
    const task = getTask(this.deps.db, taskId)
    if (!task) return
    const u = getUsage(this.deps.db, taskId)
    if (!u) return
    const provider = this.snapshot.providers.find((p) => p.id === task.providerId && p.appType === task.agent)
    const r = computeCost(
      { input: u.inputTokens, output: u.outputTokens, cacheRead: u.cacheReadTokens, cacheWrite: u.cacheWriteTokens },
      u.model ?? task.model,
      this.pricing,
      provider?.costMultiplier ?? 1
    )
    setUsageCost(this.deps.db, taskId, r.costUsd, r.costUnknown, this.clock())
  }

  private handleTerminalData(taskId: string, data: string): void {
    try {
      const file = this.logFilePath(taskId)
      fs.mkdirSync(path.dirname(file), { recursive: true })
      let size = this.logSizes.get(taskId) ?? (fs.existsSync(file) ? fs.statSync(file).size : 0)
      if (size + data.length > MAX_LOG_BYTES) {
        if (fs.existsSync(file)) {
          const buf = fs.readFileSync(file)
          const tail = buf.subarray(Math.max(0, buf.length - Math.floor(MAX_LOG_BYTES / 2)))
          fs.writeFileSync(file, '\r\n[--- 日志已截断，仅保留后半段 ---]\r\n' + tail.toString('utf8'))
          size = fs.statSync(file).size
        }
      }
      fs.appendFileSync(file, data)
      this.logSizes.set(taskId, size + data.length)
    } catch {
      // 日志写入失败不影响终端
    }
    this.deps.emit({ type: 'terminal-data', taskId, data })
  }

  private handleMonitorStatus(taskId: string, next: TaskStatus): void {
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
    this.emitTasksChanged()
    if (next === 'idle') this.schedule()
  }

  private handleTurnEnd(taskId: string): void {
    const task = getTask(this.deps.db, taskId)
    if (!task) return
    addEvent(this.deps.db, { taskId, ts: this.clock(), kind: 'turn_end', summary: '回合结束' })
    this.alerts.raise(task, 'completed', `${task.title} 已完成本轮任务`)
  }

  private handleProcessExit(taskId: string, exitCode: number | null): void {
    if (this.shuttingDown) return
    const task = getTask(this.deps.db, taskId)
    if (!task) return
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
      if (next === 'failed') this.alerts.raise(updated, 'failed', `任务失败（退出码 ${exitCode}）：${task.title}`)
      else if (next === 'interrupted') this.alerts.raise(updated, 'interrupted', `会话意外中断：${task.title}`)
    }
    this.deps.emit({ type: 'terminal-exit', taskId, exitCode })
    this.emitTasksChanged()
    this.schedule()
  }

  private emitTasksChanged(): void {
    this.deps.emit({ type: 'tasks-changed' })
  }
}
