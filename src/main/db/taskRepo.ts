import { randomUUID } from 'node:crypto'
import type { DB } from './db'
import type { AgentKind, RecentEvent, Task, TaskEvent, TaskEventKind, TaskStatus } from '../../shared/types'

export interface CreateTaskFields {
  title: string
  prompt: string
  workdir: string
  agent: AgentKind
  providerId: string | null
  providerName: string | null
  model: string | null
  resumeOf?: string | null
  cliSessionId?: string | null
  codexHome?: string | null
  adoptedFrom?: string | null
}

interface TaskRow {
  id: string
  title: string
  prompt: string
  workdir: string
  agent: string
  provider_id: string | null
  provider_name: string | null
  model: string | null
  status: string
  queue_order: number
  queued_at: number
  started_at: number | null
  ended_at: number | null
  exit_code: number | null
  cli_session_id: string | null
  codex_home: string | null
  resume_of: string | null
  adopted_from: string | null
  notes: string
  archived: number
  error_message: string | null
}

interface EventRow {
  id: number
  task_id: string
  ts: number
  kind: string
  summary: string
}

function toTask(r: TaskRow): Task {
  return {
    id: r.id,
    title: r.title,
    prompt: r.prompt,
    workdir: r.workdir,
    agent: r.agent as AgentKind,
    providerId: r.provider_id,
    providerName: r.provider_name,
    model: r.model,
    status: r.status as TaskStatus,
    queueOrder: r.queue_order,
    queuedAt: r.queued_at,
    startedAt: r.started_at,
    endedAt: r.ended_at,
    exitCode: r.exit_code,
    cliSessionId: r.cli_session_id,
    codexHome: r.codex_home,
    resumeOf: r.resume_of,
    adoptedFrom: r.adopted_from ?? null,
    notes: r.notes,
    archived: !!r.archived,
    errorMessage: r.error_message
  }
}

const COLUMNS = {
  title: 'title',
  prompt: 'prompt',
  workdir: 'workdir',
  agent: 'agent',
  providerId: 'provider_id',
  providerName: 'provider_name',
  model: 'model',
  status: 'status',
  queueOrder: 'queue_order',
  queuedAt: 'queued_at',
  startedAt: 'started_at',
  endedAt: 'ended_at',
  exitCode: 'exit_code',
  cliSessionId: 'cli_session_id',
  codexHome: 'codex_home',
  resumeOf: 'resume_of',
  adoptedFrom: 'adopted_from',
  notes: 'notes',
  archived: 'archived',
  errorMessage: 'error_message'
} as const satisfies Partial<Record<keyof Task, string>>

type PatchKey = keyof typeof COLUMNS

export function nextQueueOrder(db: DB): number {
  const row = db.prepare<[], { m: number | null }>('SELECT MAX(queue_order) AS m FROM tasks').get()
  return (row?.m ?? 0) + 1
}

export function minQueueOrder(db: DB): number {
  const row = db.prepare<[], { m: number | null }>('SELECT MIN(queue_order) AS m FROM tasks').get()
  return (row?.m ?? 0) - 1
}

export function createTask(db: DB, f: CreateTaskFields, opts: { queueOrder: number; now?: number }): Task {
  const t: Task = {
    id: randomUUID(),
    title: f.title,
    prompt: f.prompt,
    workdir: f.workdir,
    agent: f.agent,
    providerId: f.providerId,
    providerName: f.providerName,
    model: f.model,
    status: 'queued',
    queueOrder: opts.queueOrder,
    queuedAt: opts.now ?? Date.now(),
    startedAt: null,
    endedAt: null,
    exitCode: null,
    cliSessionId: f.cliSessionId ?? null,
    codexHome: f.codexHome ?? null,
    resumeOf: f.resumeOf ?? null,
    adoptedFrom: f.adoptedFrom ?? null,
    notes: '',
    archived: false,
    errorMessage: null
  }
  db.prepare<[Record<string, unknown>]>(
    `INSERT INTO tasks (id,title,prompt,workdir,agent,provider_id,provider_name,model,status,queue_order,queued_at,started_at,ended_at,exit_code,cli_session_id,codex_home,resume_of,adopted_from,notes,archived,error_message)
     VALUES (@id,@title,@prompt,@workdir,@agent,@providerId,@providerName,@model,@status,@queueOrder,@queuedAt,@startedAt,@endedAt,@exitCode,@cliSessionId,@codexHome,@resumeOf,@adoptedFrom,@notes,@archived,@errorMessage)`
  ).run({ ...t, archived: 0 })
  return t
}

export function getTask(db: DB, id: string): Task | null {
  const r = db.prepare<[string], TaskRow>('SELECT * FROM tasks WHERE id = ?').get(id)
  return r ? toTask(r) : null
}

export function listTasks(db: DB): Task[] {
  return db.prepare<[], TaskRow>('SELECT * FROM tasks ORDER BY queued_at DESC').all().map(toTask)
}

export function updateTask(db: DB, id: string, patch: Partial<Task>): Task | null {
  const keys = (Object.keys(patch) as (keyof Task)[]).filter(
    (k): k is PatchKey => Object.prototype.hasOwnProperty.call(COLUMNS, k) && patch[k] !== undefined
  )
  if (keys.length === 0) return getTask(db, id)
  const sets = keys.map((k) => `${COLUMNS[k]} = @${k}`).join(', ')
  const params: Record<string, unknown> = { id }
  for (const k of keys) {
    const v = patch[k]
    params[k] = k === 'archived' ? (v ? 1 : 0) : v
  }
  db.prepare<[Record<string, unknown>]>(`UPDATE tasks SET ${sets} WHERE id = @id`).run(params)
  return getTask(db, id)
}

export function deleteTask(db: DB, id: string): void {
  const tx = db.transaction(() => {
    db.prepare<[string]>('DELETE FROM tasks WHERE id = ?').run(id)
    db.prepare<[string]>('DELETE FROM events WHERE task_id = ?').run(id)
    db.prepare<[string]>('DELETE FROM usage WHERE task_id = ?').run(id)
    db.prepare<[string]>('DELETE FROM alerts WHERE task_id = ?').run(id)
  })
  tx()
}

export const MAX_EVENTS_PER_TASK = 200

export function addEvent(db: DB, e: TaskEvent): void {
  db.prepare<[string, number, TaskEventKind, string]>(
    'INSERT INTO events (task_id, ts, kind, summary) VALUES (?, ?, ?, ?)'
  ).run(e.taskId, e.ts, e.kind, e.summary)
  db.prepare<[string, string, number]>(
    'DELETE FROM events WHERE task_id = ? AND id NOT IN (SELECT id FROM events WHERE task_id = ? ORDER BY id DESC LIMIT ?)'
  ).run(e.taskId, e.taskId, MAX_EVENTS_PER_TASK)
}

export function listEvents(db: DB, taskId: string, limit = MAX_EVENTS_PER_TASK): TaskEvent[] {
  const rows = db
    .prepare<[string, number], EventRow>('SELECT * FROM events WHERE task_id = ? ORDER BY id DESC LIMIT ?')
    .all(taskId, limit)
  return rows.map((r) => ({
    id: r.id,
    taskId: r.task_id,
    ts: r.ts,
    kind: r.kind as TaskEventKind,
    summary: r.summary
  }))
}

interface RecentEventRow extends EventRow {
  task_title: string
  task_agent: string
}

/** 最近任务事件（带任务标题与 Agent），按时间倒序。 */
export function listRecentEvents(db: DB, limit = 40): RecentEvent[] {
  const n = Number.isFinite(limit) ? Math.min(200, Math.max(1, Math.floor(limit))) : 40
  const rows = db
    .prepare<[number], RecentEventRow>(
      `SELECT e.id, e.task_id, e.ts, e.kind, e.summary, t.title AS task_title, t.agent AS task_agent
       FROM events e JOIN tasks t ON t.id = e.task_id
       ORDER BY e.ts DESC, e.id DESC LIMIT ?`
    )
    .all(n)
  return rows.map((r) => ({
    id: r.id,
    taskId: r.task_id,
    taskTitle: r.task_title,
    agent: r.task_agent as AgentKind,
    ts: r.ts,
    kind: r.kind as TaskEventKind,
    summary: r.summary
  }))
}
