// @ts-nocheck tsconfig.node 未包含 src/renderer，测试仅覆盖纯函数；运行时由 vitest 编译
import { describe, expect, it } from 'vitest'
import type { Task, TaskView } from '../../src/shared/types'
import {
  STATUS_META,
  fmtCost,
  fmtDuration,
  fmtTokens,
  taskElapsed,
  totalTokens
} from '../../src/renderer/src/utils'

function makeView(task: Partial<Task> = {}, usage: TaskView['usage'] = null): TaskView {
  return {
    task: {
      id: 't1',
      title: '示例任务',
      prompt: 'p',
      workdir: 'C:\\demo',
      agent: 'claude',
      providerId: null,
      providerName: null,
      model: null,
      status: 'running',
      queueOrder: 1,
      queuedAt: 0,
      startedAt: null,
      endedAt: null,
      exitCode: null,
      cliSessionId: null,
      codexHome: null,
      resumeOf: null,
      notes: '',
      archived: false,
      errorMessage: null,
      ...task
    },
    progress: null,
    usage
  }
}

describe('fmtDuration', () => {
  it('formats seconds, minutes and hours', () => {
    expect(fmtDuration(0)).toBe('0s')
    expect(fmtDuration(999)).toBe('0s')
    expect(fmtDuration(59_999)).toBe('59s')
    expect(fmtDuration(60_000)).toBe('1m')
    expect(fmtDuration(125_000)).toBe('2m')
    expect(fmtDuration(3_599_000)).toBe('59m')
    expect(fmtDuration(3_600_000)).toBe('1h0m')
    expect(fmtDuration(3_660_000)).toBe('1h1m')
    expect(fmtDuration(2 * 3_600_000 + 30 * 60_000 + 5_000)).toBe('2h30m')
  })

  it('clamps negative values and handles non-finite numbers', () => {
    expect(fmtDuration(-1)).toBe('0s')
    expect(fmtDuration(-60_000)).toBe('0s')
    expect(fmtDuration(Number.NaN)).toBe('—')
    expect(fmtDuration(Number.POSITIVE_INFINITY)).toBe('—')
    expect(fmtDuration(Number.NEGATIVE_INFINITY)).toBe('—')
  })
})

describe('fmtTokens', () => {
  it('formats plain, k and M values', () => {
    expect(fmtTokens(0)).toBe('0')
    expect(fmtTokens(999)).toBe('999')
    expect(fmtTokens(1000)).toBe('1.0k')
    expect(fmtTokens(999_400)).toBe('999.4k')
    expect(fmtTokens(999_500)).toBe('1.0M')
    expect(fmtTokens(999_999)).toBe('1.0M')
    expect(fmtTokens(1_000_000)).toBe('1.0M')
    expect(fmtTokens(1_250_000)).toBe('1.3M')
  })

  it('handles non-finite numbers', () => {
    expect(fmtTokens(Number.NaN)).toBe('—')
    expect(fmtTokens(Number.POSITIVE_INFINITY)).toBe('—')
  })
})

describe('fmtCost', () => {
  it('reports unknown cost', () => {
    expect(fmtCost(null, false)).toBe('费用未知')
    expect(fmtCost(0.5, true)).toBe('费用未知')
    expect(fmtCost(null, true)).toBe('费用未知')
  })

  it('formats dollar amounts with 4 decimals below one cent', () => {
    expect(fmtCost(0, false)).toBe('$0.00')
    expect(fmtCost(0.005, false)).toBe('$0.0050')
    expect(fmtCost(0.0025, false)).toBe('$0.0025')
    expect(fmtCost(0.01, false)).toBe('$0.01')
    expect(fmtCost(0.5, false)).toBe('$0.50')
    expect(fmtCost(12.5, false)).toBe('$12.50')
  })

  it('handles non-finite cost', () => {
    expect(fmtCost(Number.NaN, false)).toBe('—')
    expect(fmtCost(Number.POSITIVE_INFINITY, false)).toBe('—')
  })
})

describe('taskElapsed', () => {
  const now = 10_000

  it('returns 0 when startedAt is missing', () => {
    expect(taskElapsed(makeView({ startedAt: null }), now)).toBe(0)
  })

  it('uses now while running', () => {
    expect(taskElapsed(makeView({ startedAt: 2_000, endedAt: null }), now)).toBe(8_000)
  })

  it('prefers endedAt when finished', () => {
    expect(taskElapsed(makeView({ startedAt: 2_000, endedAt: 5_000 }), now)).toBe(3_000)
  })

  it('clamps when endedAt is earlier than startedAt', () => {
    expect(taskElapsed(makeView({ startedAt: 5_000, endedAt: 2_000 }), now)).toBe(0)
  })
})

describe('totalTokens', () => {
  it('returns 0 for null usage', () => {
    expect(totalTokens(null)).toBe(0)
  })

  it('sums all four token fields', () => {
    expect(
      totalTokens({ inputTokens: 1, outputTokens: 2, cacheReadTokens: 3, cacheWriteTokens: 4 })
    ).toBe(10)
  })
})

describe('STATUS_META', () => {
  const statuses = [
    'queued',
    'running',
    'waiting_permission',
    'idle',
    'closed',
    'interrupted',
    'failed',
    'cancelled'
  ] as const

  it('defines exactly the 8 task statuses with label and color', () => {
    expect(Object.keys(STATUS_META).sort()).toEqual([...statuses].sort())
    for (const s of statuses) {
      expect(STATUS_META[s].label.length).toBeGreaterThan(0)
      expect(STATUS_META[s].color).toMatch(/^#[0-9a-f]{6}$/i)
    }
  })
})
