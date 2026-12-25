import type { DB } from './db'
import type { Alert, AlertLevel, AlertType, DeliveryMap } from '../../shared/types'

interface AlertRow {
  id: number
  task_id: string
  type: string
  level: string
  message: string
  ts: number
  read: number
  deliveries: string
}

function toAlert(r: AlertRow): Alert {
  let deliveries: DeliveryMap = {}
  try {
    const parsed: unknown = JSON.parse(r.deliveries || '{}')
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      deliveries = parsed as DeliveryMap
    }
  } catch {
    deliveries = {}
  }
  return {
    id: r.id,
    taskId: r.task_id,
    type: r.type as AlertType,
    level: r.level as AlertLevel,
    message: r.message,
    ts: r.ts,
    read: !!r.read,
    deliveries
  }
}

export function insertAlert(
  db: DB,
  a: { taskId: string; type: AlertType; level: AlertLevel; message: string; ts: number; deliveries?: DeliveryMap }
): Alert {
  const deliveries = a.deliveries ?? {}
  const info = db
    .prepare<[string, AlertType, AlertLevel, string, number, string]>(
      'INSERT INTO alerts (task_id, type, level, message, ts, read, deliveries) VALUES (?, ?, ?, ?, ?, 0, ?)'
    )
    .run(a.taskId, a.type, a.level, a.message, a.ts, JSON.stringify(deliveries))
  return {
    id: Number(info.lastInsertRowid),
    taskId: a.taskId,
    type: a.type,
    level: a.level,
    message: a.message,
    ts: a.ts,
    read: false,
    deliveries: { ...deliveries }
  }
}

export function listAlerts(db: DB, limit = 100): Alert[] {
  return db.prepare<[number], AlertRow>('SELECT * FROM alerts ORDER BY id DESC LIMIT ?').all(limit).map(toAlert)
}

export function markAlertRead(db: DB, id: number): void {
  db.prepare<[number]>('UPDATE alerts SET read = 1 WHERE id = ?').run(id)
}

export function markAllAlertsRead(db: DB): void {
  db.prepare('UPDATE alerts SET read = 1 WHERE read = 0').run()
}

export function unreadAlertCount(db: DB): number {
  return db.prepare<[], { c: number }>('SELECT COUNT(*) AS c FROM alerts WHERE read = 0').get()!.c
}

export function setAlertDelivery(db: DB, id: number, deliveries: DeliveryMap): void {
  db.prepare<[string, number]>('UPDATE alerts SET deliveries = ? WHERE id = ?').run(JSON.stringify(deliveries), id)
}
