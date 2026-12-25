import type { TaskStatus } from '../../shared/types'

export function isActiveStatus(s: TaskStatus): boolean {
  return s === 'running' || s === 'waiting_permission'
}

export function pickNextTasks(
  tasks: { id: string; status: TaskStatus; queueOrder: number }[],
  maxConcurrent: number
): string[] {
  const active = tasks.filter((t) => isActiveStatus(t.status)).length
  const slots = Math.max(0, maxConcurrent - active)
  if (slots === 0) return []
  return tasks
    .filter((t) => t.status === 'queued')
    .sort((a, b) => a.queueOrder - b.queueOrder)
    .slice(0, slots)
    .map((t) => t.id)
}
