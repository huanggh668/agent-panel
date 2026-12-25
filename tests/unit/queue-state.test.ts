import { describe, expect, it } from 'vitest'
import { isActiveStatus, pickNextTasks } from '../../src/main/queue/scheduler'
import { isTerminalStatus, nextStatus } from '../../src/main/monitor/stateMachine'
import type { TaskStatus } from '../../src/shared/types'

const t = (id: string, status: TaskStatus, queueOrder: number) => ({ id, status, queueOrder })

describe('scheduler', () => {
  it('picks queued tasks by queueOrder up to free slots', () => {
    const tasks = [
      t('a', 'running', 1),
      t('b', 'queued', 5),
      t('c', 'queued', 2),
      t('d', 'idle', 3),
      t('e', 'waiting_permission', 4),
      t('f', 'queued', 6)
    ]
    // 2 active (running + waiting_permission): 3 concurrent leaves 1 slot, 4 leaves 2
    expect(pickNextTasks(tasks, 3)).toEqual(['c'])
    expect(pickNextTasks(tasks, 4)).toEqual(['c', 'b'])
    expect(pickNextTasks(tasks, 2)).toEqual([])
    expect(pickNextTasks(tasks, 5)).toEqual(['c', 'b', 'f'])
  })

  it('does not count idle sessions as active', () => {
    expect(isActiveStatus('idle')).toBe(false)
    expect(isActiveStatus('running')).toBe(true)
    expect(isActiveStatus('waiting_permission')).toBe(true)
  })
})

describe('state machine', () => {
  it('handles the normal turn lifecycle', () => {
    expect(nextStatus('running', { kind: 'permission_request' })).toBe('waiting_permission')
    expect(nextStatus('waiting_permission', { kind: 'permission_resolved' })).toBe('running')
    expect(nextStatus('running', { kind: 'turn_end' })).toBe('idle')
    expect(nextStatus('waiting_permission', { kind: 'turn_end' })).toBe('idle')
    expect(nextStatus('idle', { kind: 'user_prompt' })).toBe('running')
    expect(nextStatus('waiting_permission', { kind: 'user_prompt' })).toBe('running')
  })

  it('handles process exit outcomes', () => {
    expect(nextStatus('running', { kind: 'process_exit', exitCode: 0, userCancelled: false })).toBe('closed')
    expect(nextStatus('running', { kind: 'process_exit', exitCode: 1, userCancelled: false })).toBe('failed')
    expect(nextStatus('running', { kind: 'process_exit', exitCode: null, userCancelled: false })).toBe('interrupted')
    expect(nextStatus('running', { kind: 'process_exit', exitCode: 1, userCancelled: true })).toBe('cancelled')
    expect(nextStatus('idle', { kind: 'process_exit', exitCode: 0, userCancelled: false })).toBe('closed')
  })

  it('ignores transitions out of terminal states', () => {
    for (const s of ['closed', 'failed', 'interrupted', 'cancelled'] as const) {
      expect(isTerminalStatus(s)).toBe(true)
      expect(nextStatus(s, { kind: 'user_prompt' })).toBe(s)
      expect(nextStatus(s, { kind: 'error' })).toBe(s)
      expect(nextStatus(s, { kind: 'turn_end' })).toBe(s)
    }
  })

  it('error marks non-terminal tasks failed', () => {
    expect(nextStatus('running', { kind: 'error' })).toBe('failed')
    expect(nextStatus('queued', { kind: 'error' })).toBe('failed')
  })
})
