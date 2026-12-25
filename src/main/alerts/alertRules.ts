import type { AlertRuleConfig, AlertType, TaskStatus } from '../../shared/types'

export interface PeriodicAlertCandidate {
  type: AlertType
  message: string
}

export function evaluatePeriodicAlerts(input: {
  task: { id: string; title: string; status: TaskStatus }
  statusSince: number
  lastActivityAt: number
  now: number
  rules: AlertRuleConfig
}): PeriodicAlertCandidate[] {
  const { task, statusSince, lastActivityAt, now, rules } = input
  const out: PeriodicAlertCandidate[] = []
  if (task.status === 'waiting_permission' && now - statusSince >= rules.waitingPermissionMinutes * 60_000) {
    out.push({
      type: 'waiting_timeout',
      message: `「${task.title}」等待权限确认已超过 ${rules.waitingPermissionMinutes} 分钟`
    })
  }
  if (task.status === 'running' && lastActivityAt > 0 && now - lastActivityAt >= rules.stuckMinutes * 60_000) {
    out.push({ type: 'stuck', message: `「${task.title}」已连续 ${rules.stuckMinutes} 分钟无输出，疑似卡住` })
  }
  return out
}
