import { describe, expect, it } from 'vitest'
import { openDb } from '../../src/main/db/db'
import { addEvent, createTask, deleteTask, getTask, listEvents, listTasks, nextQueueOrder, updateTask } from '../../src/main/db/taskRepo'
import { addUsageDelta, dayKey, getDailyTotals, getUsage, setUsageCost } from '../../src/main/db/usageRepo'
import { insertAlert, listAlerts, markAlertRead, setAlertDelivery, unreadAlertCount } from '../../src/main/db/alertRepo'
import { loadAppSettings, saveAppSettings } from '../../src/main/db/settingsRepo'
import { DEFAULT_ALERT_RULES, DEFAULT_SETTINGS } from '../../src/shared/defaults'

function newDb() {
  return openDb(':memory:')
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

  it('keeps at most 200 events per task', () => {
    const db = newDb()
    const t = createTask(db, base, { queueOrder: 1 })
    for (let i = 0; i < 205; i++) addEvent(db, { taskId: t.id, ts: i, kind: 'tool_use', summary: `e${i}` })
    const events = listEvents(db, t.id)
    expect(events).toHaveLength(200)
    expect(events[0].summary).toBe('e204')
    expect(events[199].summary).toBe('e5')
  })
})

describe('usageRepo', () => {
  it('accumulates deltas into task usage and daily totals', () => {
    const db = newDb()
    const now = new Date(2026, 11, 25, 10, 0, 0).getTime()
    addUsageDelta(db, 't1', { input: 100, output: 20, cacheRead: 5, cacheWrite: 2, model: 'm' }, now)
    addUsageDelta(db, 't1', { input: 50, output: 10, cacheRead: 0, cacheWrite: 0 }, now)
    const u = getUsage(db, 't1')!
    expect(u.inputTokens).toBe(150)
    expect(u.outputTokens).toBe(30)
    expect(u.cacheReadTokens).toBe(5)
    expect(u.model).toBe('m')
    setUsageCost(db, 't1', 0.5, false)
    addUsageDelta(db, 't1', { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, now)
    expect(getUsage(db, 't1')?.costUsd).toBe(0.5)
    const daily = getDailyTotals(db, dayKey(now))
    expect(daily.totalTokens).toBe(150 + 30 + 5 + 2 + 1 + 1)
  })
})

describe('alertRepo', () => {
  it('inserts, reads, marks and tracks deliveries', () => {
    const db = newDb()
    const a = insertAlert(db, { taskId: 't1', type: 'failed', level: 'strong', message: '失败了', ts: 100 })
    expect(a.read).toBe(false)
    expect(unreadAlertCount(db)).toBe(1)
    setAlertDelivery(db, a.id, { toast: { ok: true } })
    markAlertRead(db, a.id)
    expect(unreadAlertCount(db)).toBe(0)
    expect(listAlerts(db)[0].deliveries.toast?.ok).toBe(true)
  })
})

describe('settingsRepo', () => {
  it('merges partial stored settings over defaults', () => {
    const db = newDb()
    expect(loadAppSettings(db)).toEqual(DEFAULT_SETTINGS)
    saveAppSettings(db, { ...DEFAULT_SETTINGS, maxConcurrent: 5 })
    expect(loadAppSettings(db).maxConcurrent).toBe(5)
    db.prepare('INSERT OR REPLACE INTO settings(key, value) VALUES (?, ?)').run('app', JSON.stringify({ maxConcurrent: 7 }))
    const s = loadAppSettings(db)
    expect(s.maxConcurrent).toBe(7)
    expect(s.alertRules.waitingPermissionMinutes).toBe(2)
    expect(s.webhook).toEqual(DEFAULT_SETTINGS.webhook)
  })

  it('does not leak shared default references to callers', () => {
    const db = newDb()
    const s = loadAppSettings(db)
    expect(s.recentWorkdirs).not.toBe(DEFAULT_SETTINGS.recentWorkdirs)
    expect(s.alertRules).not.toBe(DEFAULT_SETTINGS.alertRules)
    expect(s.alertRules.channels).not.toBe(DEFAULT_ALERT_RULES.channels)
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
})
