import fs from 'node:fs'
import path from 'node:path'
import { parseClaudeLine } from './claudeParser'
import { parseCodexLine } from './codexParser'
import { parseOmpLine } from './ompParser'
import { LogTailer } from './logTailer'
import type { HookMessage } from './hookServer'
import { nextStatus, type EngineEvent } from './stateMachine'
import type { ParsedEvent } from './parsedEvent'
import type { AgentKind, Task, TaskProgress, TaskStatus, TodoItem, UsageDelta } from '../../shared/types'

export interface MonitorCallbacks {
  onStatus(taskId: string, next: TaskStatus): void
  onProgress(progress: TaskProgress): void
  onUsageDelta(taskId: string, delta: UsageDelta): void
  onSessionId(taskId: string, sessionId: string): void
  onTurnEnd(taskId: string): void
  onToolEvent(taskId: string, ts: number, summary: string): void
  onTodoEvent(taskId: string, ts: number, todos: TodoItem[]): void
  onActivity(taskId: string): void
}

interface Runtime {
  taskId: string
  agent: AgentKind
  locate: (exclude?: ReadonlySet<string>) => string | null
  tailer: LogTailer | null
  tailerPath: string | null
  resume: boolean
  resumeFile: string | null
  resumeBaselineOffset: number | null
  codexBaselinePending: boolean
  status: TaskStatus
  sessionId: string | null
  seenUsageIds: Set<string>
  codexTotals: { input: number; output: number; cacheRead: number; cacheWrite: number }
  permissionRequestedAt: number | null
  lastPromptAt: number
  model: string | null
  currentAction: string | null
  toolCallCount: number
  todos: TodoItem[]
  progressUpdatedAt: number
  lastActivityAt: number
  lastTerminalNoteAt: number
  pendingTurnErrorAt: number | null
  postErrorIdle: boolean
}

function finiteNonNeg(v: unknown): number {
  const n = Number(v)
  return Number.isFinite(n) && n > 0 ? n : 0
}

function normalizePath(p: string): string {
  const resolved = path.resolve(p)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function samePath(a: string | null, b: string | null): boolean {
  if (a == null || b == null) return a === b
  return normalizePath(a) === normalizePath(b)
}

export class MonitorService {
  private runtimes = new Map<string, Runtime>()
  private clock: () => number

  constructor(private cb: MonitorCallbacks, opts: { now?: () => number } = {}) {
    this.clock = opts.now ?? (() => Date.now())
  }

  registerTask(task: Task, locate: (exclude?: ReadonlySet<string>) => string | null): void {
    const now = this.clock()
    const resume = task.resumeOf != null
    const existing = this.runtimes.get(task.id)
    if (existing && existing.agent === task.agent) {
      // 重复注册同一任务：保留日志读取与用量累计状态（含 tailerPath），避免从头重放日志
      existing.status = task.status
      existing.locate = locate
      existing.model = task.model
      existing.lastActivityAt = now
      existing.resume = resume
      return
    }

    let resumeFile: string | null = null
    let resumeBaselineOffset: number | null = null
    if (resume) {
      try {
        const file = locate()
        if (typeof file === 'string' && file) {
          const stat = fs.statSync(file)
          if (stat.isFile()) {
            resumeFile = file
            resumeBaselineOffset = stat.size
          }
        }
      } catch {
        resumeFile = null
        resumeBaselineOffset = null
      }
    }

    this.runtimes.set(task.id, {
      taskId: task.id,
      agent: task.agent,
      locate,
      tailer: null,
      tailerPath: null,
      resume,
      resumeFile,
      resumeBaselineOffset,
      codexBaselinePending: resume && task.agent === 'codex',
      status: task.status,
      sessionId: task.cliSessionId,
      seenUsageIds: new Set(),
      codexTotals: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      permissionRequestedAt: null,
      lastPromptAt: 0,
      model: task.model,
      currentAction: null,
      toolCallCount: 0,
      todos: [],
      progressUpdatedAt: now,
      lastActivityAt: now,
      lastTerminalNoteAt: 0,
      pendingTurnErrorAt: null,
      postErrorIdle: false
    })
  }

  unregisterTask(taskId: string): void {
    this.runtimes.delete(taskId)
  }

  getLastActivityAt(taskId: string): number {
    return this.runtimes.get(taskId)?.lastActivityAt ?? 0
  }

  getProgress(taskId: string): TaskProgress | null {
    const rt = this.runtimes.get(taskId)
    return rt ? this.snapshotProgress(rt) : null
  }

  setStatus(taskId: string, status: TaskStatus): void {
    const rt = this.runtimes.get(taskId)
    if (rt) rt.status = status
  }

  /**
   * opencode 没有 transcript 监控，终端输出作为活动信号（1 秒节流）。
   * 其它 Agent 仍以 transcript/hook 为活动信号，避免 TUI 动画抑制 stuck 告警。
   */
  noteTerminalActivity(taskId: string): void {
    const rt = this.runtimes.get(taskId)
    if (!rt || rt.agent !== 'opencode') return
    const now = this.clock()
    if (now - rt.lastTerminalNoteAt < 1000) return
    rt.lastTerminalNoteAt = now
    try {
      this.touch(rt)
    } catch (err) {
      console.error('[monitor] activity callback failed', rt.taskId, err)
    }
  }

  handleHook(msg: HookMessage): void {
    const rt = this.runtimes.get(msg.taskId)
    if (!rt) return
    try {
      this.touch(rt)
    } catch (err) {
      console.error('[monitor] activity callback failed', rt.taskId, err)
    }
    try {
      if (msg.source === 'claude') {
        const p = msg.payload
        const ev = typeof p.hook_event_name === 'string' ? p.hook_event_name : ''
        if (ev === 'SessionStart' && typeof p.session_id === 'string') this.recordSessionId(rt, p.session_id)
        else if (ev === 'UserPromptSubmit') {
          rt.lastPromptAt = this.clock()
          this.applyEngine(rt, { kind: 'user_prompt' })
        } else if (ev === 'Notification' && p.notification_type === 'permission_prompt') {
          rt.permissionRequestedAt = this.clock()
          this.applyEngine(rt, { kind: 'permission_request' })
        } else if (ev === 'PostToolUse') {
          if (rt.status === 'waiting_permission') {
            rt.permissionRequestedAt = null
            this.applyEngine(rt, { kind: 'permission_resolved' })
          }
        } else if (ev === 'Stop') this.applyEngine(rt, { kind: 'turn_end' })
      } else if (msg.payload.type === 'agent-turn-complete') {
        const tid = msg.payload['thread-id']
        if (typeof tid === 'string') this.recordSessionId(rt, tid)
        this.applyEngine(rt, { kind: 'turn_end' })
      }
    } catch (err) {
      console.error('[monitor] hook handler failed', rt.taskId, err)
    }
  }

  /**
   * 轮询所有任务的日志增量。
   * locate() 契约：返回的路径应已存在且为普通文件；恢复任务若文件不存在会跳过本次等待下次重试。
   */
  poll(): void {
    for (const rt of this.runtimes.values()) {
      // opencode 无 transcript 监控，仅依赖终端输出活动与进程退出
      if (rt.agent === 'opencode') continue
      try {
        const onError = (err: unknown) => console.error('[monitor] line handler error', err)
        if (!rt.tailer) {
          if (rt.resume) {
            if (rt.resumeFile && rt.resumeBaselineOffset != null) {
              // 恢复任务基线固定于注册时刻：跳过注册前历史，但保留注册后新增内容
              rt.tailer = new LogTailer(rt.resumeFile, (line) => this.onLine(rt, line), { onError })
              rt.tailer.seek(rt.resumeBaselineOffset)
              rt.tailerPath = rt.resumeFile
            } else {
              const file = rt.locate()
              if (!file) continue
              let isFile = false
              try {
                isFile = fs.statSync(file).isFile()
              } catch {
                isFile = false
              }
              if (!isFile) continue
              // 恢复任务沿用旧会话日志：从当前末尾起读，避免历史内容回放污染用量与回合状态
              rt.tailer = new LogTailer(file, (line) => this.onLine(rt, line), { startAtEnd: true, onError })
              rt.tailerPath = file
            }
          } else {
            let file: string | null
            if (rt.agent === 'claude' && !rt.sessionId) {
              // 尚无 sessionId 的 Claude 任务：模糊扫描时避开其它 Claude 任务已占用的日志文件
              const claimed = this.claimedClaudePaths(rt)
              file = rt.locate(claimed)
              if (!file) continue
              if (claimed.size > 0 && this.isClaimedPath(file, claimed)) continue
            } else {
              // Codex 或已知 sessionId 的 Claude 任务：按原 locate 定位（已知 sessionId 时仅精确路径）
              file = rt.locate()
              if (!file) continue
            }
            rt.tailer = new LogTailer(file, (line) => this.onLine(rt, line), { onError })
            rt.tailerPath = file
          }
        } else if (rt.agent === 'claude' && !rt.resume && rt.sessionId) {
          // 会话 ID 已知后必须挂到精确文件：若当前 tailer 不是精确文件则切换并从 0 重新读取
          const exact = rt.locate()
          if (!samePath(exact, rt.tailerPath)) {
            rt.tailer = null
            rt.tailerPath = null
            if (!exact) continue
            rt.tailer = new LogTailer(exact, (line) => this.onLine(rt, line), { onError })
            rt.tailerPath = exact
          }
        }
        rt.tailer.poll()
        this.convergePendingTurnError(rt)
      } catch (err) {
        console.error('[monitor] poll task failed', rt.taskId, err)
      }
    }
  }

  private claimedClaudePaths(current: Runtime): Set<string> {
    const claimed = new Set<string>()
    for (const other of this.runtimes.values()) {
      if (other === current) continue
      if (other.agent !== 'claude') continue
      if (other.tailerPath) claimed.add(other.tailerPath)
    }
    return claimed
  }

  private isClaimedPath(file: string, claimed: ReadonlySet<string>): boolean {
    const target = normalizePath(file)
    for (const c of claimed) {
      if (normalizePath(c) === target) return true
    }
    return false
  }

  private onLine(rt: Runtime, line: string): void {
    if (rt.agent === 'opencode') return
    let events: ParsedEvent[]
    try {
      events =
        rt.agent === 'claude'
          ? parseClaudeLine(line)
          : rt.agent === 'codex'
            ? parseCodexLine(line)
            : parseOmpLine(line)
    } catch (err) {
      console.error('[monitor] parse line failed', rt.taskId, err)
      return
    }
    if (events.length === 0) return
    try {
      this.touch(rt)
    } catch (err) {
      console.error('[monitor] activity callback failed', rt.taskId, err)
    }
    for (const e of events) {
      try {
        this.applyParsed(rt, e)
      } catch (err) {
        console.error('[monitor] event handler failed', rt.taskId, err)
      }
    }
  }

  private applyParsed(rt: Runtime, e: ParsedEvent): void {
    if (
      rt.status === 'waiting_permission' &&
      rt.agent === 'claude' &&
      (e.kind === 'tool_use' || e.kind === 'usage') &&
      (rt.permissionRequestedAt == null || e.ts > rt.permissionRequestedAt)
    ) {
      this.applyEngine(rt, { kind: 'permission_resolved' })
      rt.permissionRequestedAt = null
    }
    // 任何真实后续活动（非辅助 usage）都表示 error 后已有续接：
    // 清除待收敛标记；若此前已因 error 收敛为 idle，则静默恢复到 running 后继续正常处理本事件
    if (e.kind !== 'turn_error_pending') {
      const isAuxUsage = e.kind === 'usage' && e.aux === true
      const isRealActivity =
        !isAuxUsage &&
        (e.kind === 'usage' ||
          e.kind === 'usage_total' ||
          e.kind === 'model' ||
          e.kind === 'tool_use' ||
          e.kind === 'todo_update' ||
          e.kind === 'assistant_final' ||
          e.kind === 'turn_end' ||
          e.kind === 'turn_aborted' ||
          e.kind === 'turn_start')
      if (isRealActivity) {
        rt.pendingTurnErrorAt = null
        if (rt.postErrorIdle) {
          rt.postErrorIdle = false
          if (rt.status === 'idle') this.applyEngine(rt, { kind: 'user_prompt' })
        }
      }
    }
    switch (e.kind) {
      case 'usage': {
        if (rt.seenUsageIds.has(e.messageId)) return
        rt.seenUsageIds.add(e.messageId)
        if (!e.aux && e.model) rt.model = e.model
        this.cb.onUsageDelta(rt.taskId, {
          input: e.input,
          output: e.output,
          cacheRead: e.cacheRead,
          cacheWrite: e.cacheWrite,
          // 辅助调用的模型不得污染任务主模型（行内 COALESCE 保留既有主模型）
          model: e.aux ? null : (e.model ?? rt.model)
        })
        return
      }
      case 'usage_total': {
        const cur = {
          input: finiteNonNeg(e.input),
          output: finiteNonNeg(e.output),
          cacheRead: finiteNonNeg(e.cacheRead),
          cacheWrite: finiteNonNeg(e.cacheWrite)
        }
        if (rt.codexBaselinePending) {
          // resume 后首个累计用量包含历史会话，仅作为基线，不计入本任务
          rt.codexTotals = cur
          rt.codexBaselinePending = false
          return
        }
        const prev = rt.codexTotals
        const regressed =
          cur.input < prev.input ||
          cur.output < prev.output ||
          cur.cacheRead < prev.cacheRead ||
          cur.cacheWrite < prev.cacheWrite
        // 计数器回退/重置时把新值作为新基线，并将新值全额计入本次增量
        const delta: UsageDelta = regressed
          ? { input: cur.input, output: cur.output, cacheRead: cur.cacheRead, cacheWrite: cur.cacheWrite, model: rt.model }
          : {
              input: cur.input - prev.input,
              output: cur.output - prev.output,
              cacheRead: cur.cacheRead - prev.cacheRead,
              cacheWrite: cur.cacheWrite - prev.cacheWrite,
              model: rt.model
            }
        rt.codexTotals = cur
        if (delta.input + delta.output + delta.cacheRead + delta.cacheWrite > 0) this.cb.onUsageDelta(rt.taskId, delta)
        return
      }
      case 'model':
        rt.model = e.model
        return
      case 'tool_use':
        rt.toolCallCount++
        rt.currentAction = e.summary
        rt.progressUpdatedAt = this.clock()
        this.cb.onToolEvent(rt.taskId, e.ts, e.summary)
        this.cb.onProgress(this.snapshotProgress(rt))
        return
      case 'todo_update':
        rt.todos = e.todos
        rt.progressUpdatedAt = this.clock()
        this.cb.onTodoEvent(rt.taskId, e.ts, e.todos)
        this.cb.onProgress(this.snapshotProgress(rt))
        return
      case 'assistant_final':
        if (rt.lastPromptAt > 0 && e.ts < rt.lastPromptAt) return
        if (rt.agent === 'claude' || rt.agent === 'pi') this.applyEngine(rt, { kind: 'turn_end' })
        return
      case 'turn_end':
        if (rt.lastPromptAt > 0 && e.ts < rt.lastPromptAt) return
        this.applyEngine(rt, { kind: 'turn_end' })
        return
      case 'turn_aborted':
        if (rt.lastPromptAt > 0 && e.ts < rt.lastPromptAt) return
        // 用户中止回合：回到 idle 但不发“任务完成”告警
        this.applyEngine(rt, { kind: 'turn_end' }, { silent: true })
        return
      case 'turn_start':
        this.applyEngine(rt, { kind: 'user_prompt' })
        return
      case 'turn_error_pending': {
        rt.pendingTurnErrorAt = this.clock()
        return
      }
    }
  }

  /**
   * stopReason=error 后若 60 秒内没有任何真实续接活动，则静默转 idle（视为回合结束但不发完成告警），
   * 并记录 postErrorIdle：omp 可能很久之后才重试，迟到的真实活动会静默恢复 running 并正常收尾。
   */
  private convergePendingTurnError(rt: Runtime): void {
    if (rt.pendingTurnErrorAt === null) return
    if (this.clock() - rt.pendingTurnErrorAt < 60_000) return
    rt.pendingTurnErrorAt = null
    if (rt.status === 'running' || rt.status === 'waiting_permission') {
      this.applyEngine(rt, { kind: 'turn_end' }, { silent: true })
    }
    rt.postErrorIdle = true
  }

  private applyEngine(rt: Runtime, e: EngineEvent, opts: { silent?: boolean } = {}): void {
    const next = nextStatus(rt.status, e)
    if (next === rt.status) return
    this.cb.onStatus(rt.taskId, next)
    rt.status = next
    if (e.kind === 'turn_end' && !opts.silent) this.cb.onTurnEnd(rt.taskId)
  }

  private recordSessionId(rt: Runtime, sessionId: string): void {
    if (!sessionId || rt.sessionId === sessionId) return
    this.cb.onSessionId(rt.taskId, sessionId)
    rt.sessionId = sessionId
  }

  private touch(rt: Runtime): void {
    rt.lastActivityAt = this.clock()
    this.cb.onActivity(rt.taskId)
  }

  private snapshotProgress(rt: Runtime): TaskProgress {
    return {
      taskId: rt.taskId,
      currentAction: rt.currentAction,
      toolCallCount: rt.toolCallCount,
      todos: rt.todos.map((t) => ({ ...t })),
      updatedAt: rt.progressUpdatedAt
    }
  }
}
