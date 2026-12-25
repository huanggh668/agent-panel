import type { TaskStatus } from '../../shared/types'

export type EngineEvent =
  | { kind: 'user_prompt' }
  | { kind: 'permission_request' }
  | { kind: 'permission_resolved' }
  | { kind: 'turn_end' }
  | { kind: 'error'; message?: string }
  | { kind: 'process_exit'; exitCode: number | null; userCancelled: boolean }

const TERMINAL: TaskStatus[] = ['closed', 'interrupted', 'failed', 'cancelled']

export function isTerminalStatus(s: TaskStatus): boolean {
  return TERMINAL.includes(s)
}

export function nextStatus(current: TaskStatus, e: EngineEvent): TaskStatus {
  if (isTerminalStatus(current)) return current
  switch (e.kind) {
    case 'user_prompt':
      return current === 'idle' || current === 'waiting_permission' ? 'running' : current
    case 'permission_request':
      return current === 'running' ? 'waiting_permission' : current
    case 'permission_resolved':
      return current === 'waiting_permission' ? 'running' : current
    case 'turn_end':
      return current === 'running' || current === 'waiting_permission' ? 'idle' : current
    case 'error':
      return 'failed'
    case 'process_exit':
      if (e.userCancelled) return 'cancelled'
      if (e.exitCode === 0) return 'closed'
      if (e.exitCode === null) return 'interrupted'
      return 'failed'
  }
}
