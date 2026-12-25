import type { DB } from '../db/db'
import { insertAlert, setAlertDelivery } from '../db/alertRepo'
import { ALERT_STRONG_TYPES, DEFAULT_SETTINGS } from '../../shared/defaults'
import type { Alert, AlertLevel, AlertRuleConfig, AlertType, AppSettings, DeliveryMap, Task, WebhookConfig } from '../../shared/types'
import { evaluatePeriodicAlerts } from './alertRules'
import type { WebhookMessage, WebhookResult } from './webhook'

export type { WebhookMessage, WebhookResult }

export interface NotifierHooks {
  toast(alert: Alert, task: Task): void
  trayUpdate(): void
  sound(level: AlertLevel): void
  webhook(cfg: WebhookConfig, msg: WebhookMessage): Promise<WebhookResult>
}

export const ALERT_TITLES: Record<AlertType, string> = {
  interrupted: '异常中断',
  waiting_timeout: '等待确认超时',
  failed: '任务失败',
  stuck: '疑似卡住',
  completed: '任务完成'
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v)
}

export function resolveRules(settings: AppSettings): AlertRuleConfig {
  const raw = (settings.alertRules ?? {}) as Partial<AlertRuleConfig>
  const def = DEFAULT_SETTINGS.alertRules
  const channels = {} as AlertRuleConfig['channels']
  for (const t of Object.keys(def.channels) as AlertType[]) {
    const override = raw.channels?.[t]
    channels[t] = { ...def.channels[t], ...(override && typeof override === 'object' ? override : {}) }
  }
  return {
    waitingPermissionMinutes: isFiniteNumber(raw.waitingPermissionMinutes)
      ? raw.waitingPermissionMinutes
      : def.waitingPermissionMinutes,
    stuckMinutes: isFiniteNumber(raw.stuckMinutes) ? raw.stuckMinutes : def.stuckMinutes,
    dedupeMinutes: isFiniteNumber(raw.dedupeMinutes) ? raw.dedupeMinutes : def.dedupeMinutes,
    channels
  }
}

export class AlertService {
  private lastSent = new Map<string, number>()
  private clock: () => number

  constructor(
    private deps: {
      db: DB
      getSettings: () => AppSettings
      notifier: NotifierHooks
      now?: () => number
      onChange?: () => void
    }
  ) {
    this.clock = deps.now ?? (() => Date.now())
  }

  private notifyChange(): void {
    try {
      this.deps.onChange?.()
    } catch {
      /* 上游回调异常不影响告警主流程 */
    }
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
    const rules = resolveRules(settings)
    const key = `${task.id}:${type}`
    const last = this.lastSent.get(key)
    if (last !== undefined && now - last < rules.dedupeMinutes * 60_000) return null

    const level: AlertLevel = ALERT_STRONG_TYPES.includes(type) ? 'strong' : 'normal'
    const channels = rules.channels[type]
    const alert = insertAlert(this.deps.db, { taskId: task.id, type, level, message, ts: now })
    this.lastSent.set(key, now)
    this.notifyChange()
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
    const webhook = settings.webhook
    if (channels.webhook && webhook?.type && webhook?.url) {
      const cfg = webhook
      const msg: WebhookMessage = { title: `[${ALERT_TITLES[type]}] ${task.title}`, body: message, level }
      const send = Promise.resolve()
        .then(() => this.deps.notifier.webhook(cfg, msg))
        .then(
          (r) => {
            deliveries.webhook = r
          },
          (e) => {
            deliveries.webhook = { ok: false, error: e instanceof Error ? e.message : String(e) }
          }
        )
        .then(() => {
          try {
            setAlertDelivery(this.deps.db, alert.id, deliveries)
          } catch {
            /* ignore */
          }
          try {
            this.deps.notifier.trayUpdate()
          } catch {
            /* ignore */
          }
          this.notifyChange()
        })
        .catch(() => {
          /* 链尾兜底，避免未处理拒绝 */
        })
      void send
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
    const rules = resolveRules(settings)
    for (const task of tasks) {
      const candidates = evaluatePeriodicAlerts({
        task,
        statusSince: statusSince.get(task.id) ?? now,
        lastActivityAt: lastActivityAt(task.id),
        now,
        rules
      })
      for (const c of candidates) this.raise(task, c.type, c.message)
    }
  }
}
