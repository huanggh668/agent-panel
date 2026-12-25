import type { DB } from '../db/db'
import { insertAlert, setAlertDelivery } from '../db/alertRepo'
import { ALERT_STRONG_TYPES } from '../../shared/defaults'
import type { Alert, AlertLevel, AlertType, AppSettings, DeliveryMap, Task, WebhookConfig } from '../../shared/types'
import { evaluatePeriodicAlerts } from './alertRules'

export interface NotifierHooks {
  toast(alert: Alert, task: Task): void
  trayUpdate(): void
  sound(level: AlertLevel): void
  webhook(
    cfg: WebhookConfig,
    msg: { title: string; body: string; level: AlertLevel }
  ): Promise<{ ok: boolean; error?: string }>
}

export const ALERT_TITLES: Record<AlertType, string> = {
  interrupted: '异常中断',
  waiting_timeout: '等待确认超时',
  failed: '任务失败',
  stuck: '疑似卡住',
  completed: '任务完成'
}

export class AlertService {
  private lastSent = new Map<string, number>()
  private clock: () => number

  constructor(
    private deps: { db: DB; getSettings: () => AppSettings; notifier: NotifierHooks; now?: () => number }
  ) {
    this.clock = deps.now ?? (() => Date.now())
  }

  resetKey(taskId: string, type: AlertType): void {
    this.lastSent.delete(`${taskId}:${type}`)
  }

  resetAll(taskId: string): void {
    for (const k of [...this.lastSent.keys()]) if (k.startsWith(taskId + ':')) this.lastSent.delete(k)
  }

  raise(task: Task, type: AlertType, message: string): Alert | null {
    const now = this.clock()
    const settings = this.deps.getSettings()
    const key = `${task.id}:${type}`
    const last = this.lastSent.get(key)
    if (last !== undefined && now - last < settings.alertRules.dedupeMinutes * 60_000) return null
    this.lastSent.set(key, now)

    const level: AlertLevel = ALERT_STRONG_TYPES.includes(type) ? 'strong' : 'normal'
    const channels = settings.alertRules.channels[type]
    const alert = insertAlert(this.deps.db, { taskId: task.id, type, level, message, ts: now })
    const deliveries: DeliveryMap = {}
    if (channels.toast) {
      this.deps.notifier.toast(alert, task)
      deliveries.toast = { ok: true }
    }
    if (channels.tray) {
      this.deps.notifier.trayUpdate()
      deliveries.tray = { ok: true }
    }
    if (channels.sound && settings.soundEnabled) {
      this.deps.notifier.sound(level)
      deliveries.sound = { ok: true }
    }
    setAlertDelivery(this.deps.db, alert.id, deliveries)
    if (channels.webhook && settings.webhook.type && settings.webhook.url) {
      const cfg = settings.webhook
      const msg = { title: `[${ALERT_TITLES[type]}] ${task.title}`, body: message, level }
      void this.deps.notifier
        .webhook(cfg, msg)
        .then((r) => {
          deliveries.webhook = r
          setAlertDelivery(this.deps.db, alert.id, deliveries)
          this.deps.notifier.trayUpdate()
        })
        .catch((e) => {
          deliveries.webhook = { ok: false, error: e instanceof Error ? e.message : String(e) }
          setAlertDelivery(this.deps.db, alert.id, deliveries)
        })
    }
    alert.deliveries = deliveries
    return alert
  }

  evaluatePeriodic(
    tasks: Task[],
    statusSince: Map<string, number>,
    lastActivityAt: (taskId: string) => number
  ): void {
    const now = this.clock()
    const settings = this.deps.getSettings()
    for (const task of tasks) {
      const candidates = evaluatePeriodicAlerts({
        task,
        statusSince: statusSince.get(task.id) ?? now,
        lastActivityAt: lastActivityAt(task.id),
        now,
        rules: settings.alertRules
      })
      for (const c of candidates) this.raise(task, c.type, c.message)
    }
  }
}
