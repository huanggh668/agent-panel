import { parseClaudeLine } from './claudeParser'
import { parseCodexLine } from './codexParser'
import { LogTailer } from './logTailer'
import type { HookMessage } from './hookServer'
import { nextStatus, type EngineEvent } from './stateMachine'
import type { ParsedEvent } from './parsedEvent'
import type { Task, TaskProgress, TaskStatus, TodoItem, UsageDelta } from '../../shared/types'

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
  agent: 'claude' | 'codex'
  locate: () => string | null
  tailer: LogTailer | null
  resume: boolean
  codexBaselinePending: boolean
  status: TaskStatus
  sessionId: string | null
  seenUsageIds: Set<string>
  codexTotals: { input: number; output: number; cacheRead: number; cacheWrite: number }
  model: string | null
  currentAction: string | null
  toolCallCount: number
  todos: TodoItem[]
  lastActivityAt: number
}

export class MonitorService {
  private runtimes = new Map<string, Runtime>()
  private clock: () => number

  constructor(private cb: MonitorCallbacks, opts: { now?: () => number } = {}) {
    this.clock = opts.now ?? (() => Date.now())
  }

  registerTask(task: Task, locate: () => string | null): void {
    this.runtimes.set(task.id, {
      taskId: task.id,
      agent: task.agent,
      locate,
      tailer: null,
      resume: task.resumeOf != null,
      codexBaselinePending: task.resumeOf != null && task.agent === 'codex',
      status: task.status,
      sessionId: task.cliSessionId,
      seenUsageIds: new Set(),
      codexTotals: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      model: task.model,
      currentAction: null,
      toolCallCount: 0,
      todos: [],
      lastActivityAt: this.clock()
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

  handleHook(msg: HookMessage): void {
    const rt = this.runtimes.get(msg.taskId)
    if (!rt) return
    this.touch(rt)
    if (msg.source === 'claude') {
      const p = msg.payload
      const ev = typeof p.hook_event_name === 'string' ? p.hook_event_name : ''
      if (ev === 'SessionStart' && typeof p.session_id === 'string') this.recordSessionId(rt, p.session_id)
      else if (ev === 'UserPromptSubmit') this.applyEngine(rt, { kind: 'user_prompt' })
      else if (ev === 'Notification' && p.notification_type === 'permission_prompt') this.applyEngine(rt, { kind: 'permission_request' })
      else if (ev === 'Stop') this.applyEngine(rt, { kind: 'turn_end' })
    } else if (msg.payload.type === 'agent-turn-complete') {
      const tid = msg.payload['thread-id']
      if (typeof tid === 'string') this.recordSessionId(rt, tid)
      this.applyEngine(rt, { kind: 'turn_end' })
    }
  }

  poll(): void {
    for (const rt of this.runtimes.values()) {
      if (!rt.tailer) {
        const file = rt.locate()
        if (!file) continue
        // 恢复任务沿用旧会话日志：从当前末尾起读，避免历史内容回放污染用量与回合状态
        rt.tailer = new LogTailer(file, (line) => this.onLine(rt, line), rt.resume ? { startAtEnd: true } : {})
      }
      rt.tailer.poll()
    }
  }

  private onLine(rt: Runtime, line: string): void {
    const events = rt.agent === 'claude' ? parseClaudeLine(line) : parseCodexLine(line)
    for (const e of events) this.applyParsed(rt, e)
  }

  private applyParsed(rt: Runtime, e: ParsedEvent): void {
    this.touch(rt)
    if (rt.status === 'waiting_permission' && rt.agent === 'claude' && (e.kind === 'tool_use' || e.kind === 'usage' || e.kind === 'assistant_final')) {
      this.applyEngine(rt, { kind: 'permission_resolved' })
    }
    switch (e.kind) {
      case 'usage': {
        if (rt.seenUsageIds.has(e.messageId)) return
        rt.seenUsageIds.add(e.messageId)
        if (e.model) rt.model = e.model
        this.cb.onUsageDelta(rt.taskId, {
          input: e.input,
          output: e.output,
          cacheRead: e.cacheRead,
          cacheWrite: e.cacheWrite,
          model: e.model ?? rt.model
        })
        return
      }
      case 'usage_total': {
        if (rt.codexBaselinePending) {
          // resume 后首个累计用量包含历史会话，仅作为基线，不计入本任务
          rt.codexTotals = { input: e.input, output: e.output, cacheRead: e.cacheRead, cacheWrite: e.cacheWrite }
          rt.codexBaselinePending = false
          return
        }
        const next = {
          input: Math.max(rt.codexTotals.input, e.input),
          output: Math.max(rt.codexTotals.output, e.output),
          cacheRead: Math.max(rt.codexTotals.cacheRead, e.cacheRead),
          cacheWrite: Math.max(rt.codexTotals.cacheWrite, e.cacheWrite)
        }
        const delta: UsageDelta = {
          input: next.input - rt.codexTotals.input,
          output: next.output - rt.codexTotals.output,
          cacheRead: next.cacheRead - rt.codexTotals.cacheRead,
          cacheWrite: next.cacheWrite - rt.codexTotals.cacheWrite,
          model: rt.model
        }
        rt.codexTotals = next
        if (delta.input + delta.output + delta.cacheRead + delta.cacheWrite > 0) this.cb.onUsageDelta(rt.taskId, delta)
        return
      }
      case 'model':
        rt.model = e.model
        return
      case 'tool_use':
        rt.toolCallCount++
        rt.currentAction = e.summary
        this.cb.onToolEvent(rt.taskId, e.ts, e.summary)
        this.cb.onProgress(this.snapshotProgress(rt))
        return
      case 'todo_update':
        rt.todos = e.todos
        this.cb.onTodoEvent(rt.taskId, e.ts, e.todos)
        this.cb.onProgress(this.snapshotProgress(rt))
        return
      case 'assistant_final':
        if (rt.agent === 'claude') this.applyEngine(rt, { kind: 'turn_end' })
        return
      case 'turn_end':
        this.applyEngine(rt, { kind: 'turn_end' })
        return
      case 'turn_aborted':
        // 用户中止回合：回到 idle 但不发“任务完成”告警
        this.applyEngine(rt, { kind: 'turn_end' }, { silent: true })
        return
    }
  }

  private applyEngine(rt: Runtime, e: EngineEvent, opts: { silent?: boolean } = {}): void {
    const next = nextStatus(rt.status, e)
    if (next === rt.status) return
    rt.status = next
    this.cb.onStatus(rt.taskId, next)
    if (e.kind === 'turn_end' && !opts.silent) this.cb.onTurnEnd(rt.taskId)
  }

  private recordSessionId(rt: Runtime, sessionId: string): void {
    if (!sessionId || rt.sessionId === sessionId) return
    rt.sessionId = sessionId
    this.cb.onSessionId(rt.taskId, sessionId)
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
      todos: rt.todos,
      updatedAt: this.clock()
    }
  }
}
