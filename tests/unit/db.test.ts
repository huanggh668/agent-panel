import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { describe, expect, it } from 'vitest'
import { openDb } from '../../src/main/db/db'
import {
  MAX_EVENTS_PER_TASK,
  addEvent,
  createTask,
  deleteTask,
  getTask,
  listEvents,
  listTasks,
  minQueueOrder,
  nextQueueOrder,
  updateTask
} from '../../src/main/db/taskRepo'
import { addUsageDelta, dayKey, getDailyTotals, getUsage, setUsageCost } from '../../src/main/db/usageRepo'
import {
  insertAlert,
  listAlerts,
  markAlertRead,
  markAllAlertsRead,
  setAlertDelivery,
  unreadAlertCount
} from '../../src/main/db/alertRepo'
import { loadAppSettings, saveAppSettings } from '../../src/main/db/settingsRepo'
import { DEFAULT_ALERT_RULES, DEFAULT_SETTINGS, SETTINGS_KEY_APP } from '../../src/shared/defaults'
import type { DeliveryMap, Task } from '../../src/shared/types'

function newDb() {
  return openDb(':memory:')
}

function countWhere(db: ReturnType<typeof newDb>, table: string, column: string, value: string): number {
  return (db.prepare(`SELECT COUNT(*) AS c FROM ${table} WHERE ${column} = ?`).get(value) as { c: number }).c
}

const base = {
  title: '修复登录超时',
  prompt: '修复登录超时',
  workdir: 'C:\\Projects\\demo',
  agent: 'claude' as const,
  providerId: 'p1',
  providerName: 'deepseek',
  model: 'deepseek-v4-flash'
}

describe('taskRepo', () => {
  it('creates, updates, lists and deletes tasks', () => {
    const db = newDb()
    expect(nextQueueOrder(db)).toBe(1)
    const t = createTask(db, base, { queueOrder: 1, now: 1000 })
    expect(t.status).toBe('queued')
    expect(t.queuedAt).toBe(1000)
    expect(getTask(db, t.id)?.title).toBe('修复登录超时')

    const updated = updateTask(db, t.id, { status: 'running', startedAt: 2000 })
    expect(updated?.status).toBe('running')
    expect(updated?.startedAt).toBe(2000)
    expect(nextQueueOrder(db)).toBe(2)

    expect(listTasks(db)).toHaveLength(1)
    deleteTask(db, t.id)
    expect(getTask(db, t.id)).toBeNull()
  })

  it('computes queue order bounds', () => {
    const db = newDb()
    expect(minQueueOrder(db)).toBe(-1)
    expect(nextQueueOrder(db)).toBe(1)
    createTask(db, base, { queueOrder: 5 })
    createTask(db, base, { queueOrder: 3 })
    expect(minQueueOrder(db)).toBe(2)
    expect(nextQueueOrder(db)).toBe(6)
  })

  it('updateTask ignores undefined and unknown keys and maps archived to 0/1', () => {
    const db = newDb()
    const t = createTask(db, base, { queueOrder: 1, now: 1000 })
    const updated = updateTask(db, t.id, {
      title: '新标题',
      startedAt: undefined,
      unknownField: 'x',
      id: 'hacked'
    } as unknown as Partial<Task>)
    expect(updated?.title).toBe('新标题')
    expect(updated?.startedAt).toBeNull()
    expect(updated?.status).toBe('queued')
    expect(updated?.id).toBe(t.id)

    const archived = updateTask(db, t.id, { archived: true })
    expect(archived?.archived).toBe(true)
    expect((db.prepare('SELECT archived FROM tasks WHERE id = ?').get(t.id) as { archived: number }).archived).toBe(1)
    const unarchived = updateTask(db, t.id, { archived: false })
    expect(unarchived?.archived).toBe(false)
    expect((db.prepare('SELECT archived FROM tasks WHERE id = ?').get(t.id) as { archived: number }).archived).toBe(0)

    expect(updateTask(db, t.id, { unknownField: 'y' } as unknown as Partial<Task>)?.title).toBe('新标题')
    expect(updateTask(db, 'missing', { title: 'x' })).toBeNull()
  })

  it('deleteTask removes the task with its events, usage and alerts', () => {
    const db = newDb()
    const t = createTask(db, base, { queueOrder: 1, now: 1000 })
    const other = createTask(db, base, { queueOrder: 2, now: 1001 })
    addEvent(db, { taskId: t.id, ts: 1, kind: 'tool_use', summary: 'e' })
    addEvent(db, { taskId: other.id, ts: 2, kind: 'tool_use', summary: 'keep' })
    addUsageDelta(db, t.id, { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, 1000)
    addUsageDelta(db, other.id, { input: 2, output: 2, cacheRead: 0, cacheWrite: 0 }, 1000)
    insertAlert(db, { taskId: t.id, type: 'failed', level: 'strong', message: 'm', ts: 1 })
    insertAlert(db, { taskId: other.id, type: 'failed', level: 'strong', message: 'keep', ts: 2 })

    expect(countWhere(db, 'tasks', 'id', t.id)).toBe(1)
    expect(countWhere(db, 'events', 'task_id', t.id)).toBe(1)
    expect(countWhere(db, 'usage', 'task_id', t.id)).toBe(1)
    expect(countWhere(db, 'alerts', 'task_id', t.id)).toBe(1)

    deleteTask(db, t.id)

    expect(countWhere(db, 'tasks', 'id', t.id)).toBe(0)
    expect(countWhere(db, 'events', 'task_id', t.id)).toBe(0)
    expect(countWhere(db, 'usage', 'task_id', t.id)).toBe(0)
    expect(countWhere(db, 'alerts', 'task_id', t.id)).toBe(0)

    // unrelated task rows are untouched
    expect(countWhere(db, 'tasks', 'id', other.id)).toBe(1)
    expect(countWhere(db, 'events', 'task_id', other.id)).toBe(1)
    expect(countWhere(db, 'usage', 'task_id', other.id)).toBe(1)
    expect(countWhere(db, 'alerts', 'task_id', other.id)).toBe(1)
  })

  it(`keeps at most ${MAX_EVENTS_PER_TASK} events per task`, () => {
    const db = newDb()
    const t = createTask(db, base, { queueOrder: 1 })
    for (let i = 0; i < MAX_EVENTS_PER_TASK + 5; i++) {
      addEvent(db, { taskId: t.id, ts: i, kind: 'tool_use', summary: `e${i}` })
    }
    const events = listEvents(db, t.id)
    expect(events).toHaveLength(MAX_EVENTS_PER_TASK)
    expect(events[0].summary).toBe(`e${MAX_EVENTS_PER_TASK + 4}`)
    expect(events[MAX_EVENTS_PER_TASK - 1].summary).toBe('e5')
  })
})

describe('usageRepo', () => {
  const now = new Date(2026, 11, 25, 10, 0, 0).getTime()
  const day = dayKey(now)

  it('accumulates deltas into task usage and daily totals', () => {
    const db = newDb()
    addUsageDelta(db, 't1', { input: 100, output: 20, cacheRead: 5, cacheWrite: 2, model: 'm' }, now)
    addUsageDelta(db, 't1', { input: 50, output: 10, cacheRead: 0, cacheWrite: 0 }, now)
    const u = getUsage(db, 't1')!
    expect(u.inputTokens).toBe(150)
    expect(u.outputTokens).toBe(30)
    expect(u.cacheReadTokens).toBe(5)
    expect(u.cacheWriteTokens).toBe(2)
    expect(u.model).toBe('m')

    const daily = getDailyTotals(db, day)
    expect(daily.inputTokens).toBe(150)
    expect(daily.outputTokens).toBe(30)
    expect(daily.cacheReadTokens).toBe(5)
    expect(daily.cacheWriteTokens).toBe(2)
    expect(daily.costUsd).toBe(0)
    expect(daily.totalTokens).toBe(150 + 30 + 5 + 2)

    addUsageDelta(db, 't1', { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, now)
    expect(getDailyTotals(db, day).totalTokens).toBe(150 + 30 + 5 + 2 + 1 + 1)

    expect(getDailyTotals(db, '1999-01-01')).toEqual({
      day: '1999-01-01',
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      totalTokens: 0,
      costUsd: 0
    })
  })

  it('setUsageCost is idempotent per total, adjusts the daily cost and tracks unknown cost', () => {
    const db = newDb()
    addUsageDelta(db, 't1', { input: 10, output: 5, cacheRead: 0, cacheWrite: 0 }, now)

    setUsageCost(db, 't1', 0.5, false, now)
    expect(getUsage(db, 't1')?.costUsd).toBe(0.5)
    expect(getUsage(db, 't1')?.costUnknown).toBe(false)
    expect(getDailyTotals(db, day).costUsd).toBeCloseTo(0.5)

    // setting the same total again must not double-count
    setUsageCost(db, 't1', 0.5, false, now)
    expect(getDailyTotals(db, day).costUsd).toBeCloseTo(0.5)

    // raising the total records only the delta
    setUsageCost(db, 't1', 0.8, false, now)
    expect(getUsage(db, 't1')?.costUsd).toBe(0.8)
    expect(getUsage(db, 't1')?.costUnknown).toBe(false)
    expect(getDailyTotals(db, day).costUsd).toBeCloseTo(0.8)

    // unknown/null cost clears the task cost and removes it from the daily total
    setUsageCost(db, 't1', null, true, now)
    expect(getUsage(db, 't1')?.costUsd).toBeNull()
    expect(getUsage(db, 't1')?.costUnknown).toBe(true)
    expect(getDailyTotals(db, day).costUsd).toBeCloseTo(0)

    // cost updates never touch token counters
    expect(getUsage(db, 't1')?.inputTokens).toBe(10)
    expect(getDailyTotals(db, day).totalTokens).toBe(15)
  })

  it('setUsageCost attributes cost to the usage day instead of the call day', () => {
    const db = newDb()
    const day2Now = new Date(2026, 11, 26, 10, 0, 0).getTime()
    const day2 = dayKey(day2Now)
    const day3Now = new Date(2026, 11, 27, 10, 0, 0).getTime()
    const day3 = dayKey(day3Now)

    addUsageDelta(db, 't1', { input: 10, output: 5, cacheRead: 0, cacheWrite: 0 }, now)
    addUsageDelta(db, 't2', { input: 20, output: 0, cacheRead: 0, cacheWrite: 0 }, day2Now)

    // 在次日重算历史任务：成本仍归属发生日，不污染调用日
    setUsageCost(db, 't1', 0.5, false, day2Now)
    expect(getDailyTotals(db, day).costUsd).toBeCloseTo(0.5)
    expect(getDailyTotals(db, day2).costUsd).toBeCloseTo(0)

    // 再往后隔日修改价格重算：两天的成本各自保留
    setUsageCost(db, 't2', 0.25, false, day3Now)
    setUsageCost(db, 't1', 0.9, false, day3Now)
    expect(getDailyTotals(db, day).costUsd).toBeCloseTo(0.9)
    expect(getDailyTotals(db, day2).costUsd).toBeCloseTo(0.25)
    expect(getDailyTotals(db, day3).costUsd).toBeCloseTo(0)

    // 清空成本后各天归零
    setUsageCost(db, 't1', null, true, day3Now)
    expect(getDailyTotals(db, day).costUsd).toBeCloseTo(0)
    expect(getDailyTotals(db, day2).costUsd).toBeCloseTo(0.25)
  })
})

describe('alertRepo', () => {
  it('inserts, reads, marks and tracks deliveries', () => {
    const db = newDb()
    const input: DeliveryMap = {}
    const a = insertAlert(db, { taskId: 't1', type: 'failed', level: 'strong', message: '失败了', ts: 100, deliveries: input })
    expect(a.read).toBe(false)
    expect(unreadAlertCount(db)).toBe(1)
    // returned deliveries is a copy, not the caller's object
    input.toast = { ok: false }
    expect(a.deliveries).toEqual({})
    setAlertDelivery(db, a.id, { toast: { ok: true } })
    markAlertRead(db, a.id)
    expect(unreadAlertCount(db)).toBe(0)
    expect(listAlerts(db)[0].deliveries.toast?.ok).toBe(true)
  })

  it('lists alerts newest first and honours the limit', () => {
    const db = newDb()
    const a1 = insertAlert(db, { taskId: 't1', type: 'failed', level: 'strong', message: '1', ts: 1 })
    const a2 = insertAlert(db, { taskId: 't1', type: 'stuck', level: 'normal', message: '2', ts: 2 })
    const a3 = insertAlert(db, { taskId: 't2', type: 'completed', level: 'normal', message: '3', ts: 3 })
    expect(listAlerts(db).map((a) => a.id)).toEqual([a3.id, a2.id, a1.id])
    expect(listAlerts(db, 2).map((a) => a.id)).toEqual([a3.id, a2.id])
  })

  it('marks all alerts read and tolerates malformed deliveries JSON', () => {
    const db = newDb()
    const a1 = insertAlert(db, { taskId: 't1', type: 'failed', level: 'strong', message: '1', ts: 1 })
    const a2 = insertAlert(db, { taskId: 't1', type: 'stuck', level: 'normal', message: '2', ts: 2 })
    markAlertRead(db, a1.id)
    expect(unreadAlertCount(db)).toBe(1)
    markAllAlertsRead(db)
    expect(unreadAlertCount(db)).toBe(0)
    expect(listAlerts(db).every((a) => a.read)).toBe(true)

    for (const bad of ['{bad', 'null', '[]', '"str"', '42']) {
      db.prepare('UPDATE alerts SET deliveries = ? WHERE id = ?').run(bad, a2.id)
      expect(listAlerts(db).find((a) => a.id === a2.id)?.deliveries).toEqual({})
    }
  })
})

describe('settingsRepo', () => {
  it('merges partial stored settings over defaults', () => {
    const db = newDb()
    expect(loadAppSettings(db)).toEqual(DEFAULT_SETTINGS)
    saveAppSettings(db, { ...DEFAULT_SETTINGS, maxConcurrent: 5 })
    expect(loadAppSettings(db).maxConcurrent).toBe(5)
    db.prepare('INSERT OR REPLACE INTO settings(key, value) VALUES (?, ?)').run(
      SETTINGS_KEY_APP,
      JSON.stringify({ maxConcurrent: 7 })
    )
    const s = loadAppSettings(db)
    expect(s.maxConcurrent).toBe(7)
    expect(s.alertRules.waitingPermissionMinutes).toBe(2)
    expect(s.webhook).toEqual(DEFAULT_SETTINGS.webhook)
  })

  it('merges partial alert rule channels without mutating defaults', () => {
    const db = newDb()
    db.prepare('INSERT OR REPLACE INTO settings(key, value) VALUES (?, ?)').run(
      SETTINGS_KEY_APP,
      JSON.stringify({ alertRules: { stuckMinutes: 9, channels: { completed: { sound: true } } } })
    )
    const s = loadAppSettings(db)
    expect(s.alertRules.stuckMinutes).toBe(9)
    expect(s.alertRules.waitingPermissionMinutes).toBe(2)
    expect(s.alertRules.channels.completed).toEqual({ toast: true, tray: true, sound: true, webhook: false })
    expect(s.alertRules.channels.stuck).toEqual(DEFAULT_ALERT_RULES.channels.stuck)
    expect(s.alertRules.channels.stuck).not.toBe(DEFAULT_ALERT_RULES.channels.stuck)
    expect(DEFAULT_ALERT_RULES.channels.completed.sound).toBe(false)
  })

  it('falls back to defaults for malformed stored settings', () => {
    const db = newDb()
    const put = (raw: string) =>
      db.prepare('INSERT OR REPLACE INTO settings(key, value) VALUES (?, ?)').run(SETTINGS_KEY_APP, raw)

    put(JSON.stringify({ recentWorkdirs: 'not-array', alertRules: [], webhook: [] }))
    let s = loadAppSettings(db)
    expect(s.recentWorkdirs).toEqual([])
    expect(s.alertRules).toEqual(DEFAULT_ALERT_RULES)
    expect(s.webhook).toEqual(DEFAULT_SETTINGS.webhook)

    put(JSON.stringify({ recentWorkdirs: ['a', 1, null, 'b'] }))
    expect(loadAppSettings(db).recentWorkdirs).toEqual(['a', 'b'])

    put('[]')
    expect(loadAppSettings(db)).toEqual(DEFAULT_SETTINGS)
    put('{not json')
    expect(loadAppSettings(db)).toEqual(DEFAULT_SETTINGS)
  })

  it('does not leak shared default references to callers', () => {
    const db = newDb()
    const s = loadAppSettings(db)
    expect(s.recentWorkdirs).not.toBe(DEFAULT_SETTINGS.recentWorkdirs)
    expect(s.alertRules).not.toBe(DEFAULT_SETTINGS.alertRules)
    expect(s.alertRules.channels).not.toBe(DEFAULT_ALERT_RULES.channels)
    expect(s.webhook).not.toBe(DEFAULT_SETTINGS.webhook)
    for (const t of Object.keys(DEFAULT_ALERT_RULES.channels) as (keyof typeof DEFAULT_ALERT_RULES.channels)[]) {
      expect(s.alertRules.channels[t]).not.toBe(DEFAULT_ALERT_RULES.channels[t])
      expect(s.alertRules.channels[t]).not.toBe(DEFAULT_SETTINGS.alertRules.channels[t])
    }

    s.recentWorkdirs.push('X')
    s.alertRules.channels.completed.toast = false

    const again = loadAppSettings(db)
    expect(again.recentWorkdirs).toEqual([])
    expect(again.alertRules.channels.completed.toast).toBe(true)
    expect(DEFAULT_SETTINGS.recentWorkdirs).toEqual([])
    expect(DEFAULT_SETTINGS.alertRules.channels.completed.toast).toBe(true)
    expect(DEFAULT_ALERT_RULES.channels.completed.toast).toBe(true)
  })

  it('adds adopted_from column to legacy databases and persists it', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'panel-db-legacy-'))
    try {
      const file = path.join(dir, 'panel.db')
      const legacy = new Database(file)
      legacy.exec(`CREATE TABLE tasks (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, prompt TEXT NOT NULL, workdir TEXT NOT NULL,
        agent TEXT NOT NULL, provider_id TEXT, provider_name TEXT, model TEXT, status TEXT NOT NULL,
        queue_order INTEGER NOT NULL, queued_at INTEGER NOT NULL, started_at INTEGER, ended_at INTEGER,
        exit_code INTEGER, cli_session_id TEXT, codex_home TEXT, resume_of TEXT,
        notes TEXT NOT NULL DEFAULT '', archived INTEGER NOT NULL DEFAULT 0, error_message TEXT
      )`)
      legacy.close()

      const db = openDb(file)
      const cols = db.prepare<[], { name: string }>('PRAGMA table_info(tasks)').all()
      expect(cols.map((c) => c.name)).toContain('adopted_from')
      const t = createTask(
        db,
        {
          title: 'adopted',
          prompt: '',
          workdir: 'C:\\demo',
          agent: 'claude',
          providerId: null,
          providerName: null,
          model: null,
          cliSessionId: 'sid',
          adoptedFrom: 'C:\\external\\sid.jsonl'
        },
        { queueOrder: 1, now: 100 }
      )
      expect(getTask(db, t.id)?.adoptedFrom).toBe('C:\\external\\sid.jsonl')
      db.close()
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
