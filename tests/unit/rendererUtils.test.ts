import { describe, expect, it } from 'vitest'
import type { Task, TaskView } from '../../src/shared/types'
import {
  STATUS_META,
  canResumeTask,
  elapsedLabel,
  fmtCost,
  fmtDuration,
  fmtTokens,
  formatIpcError,
  isImeComposing,
  isValidWebhookUrl,
  parseClampedInt,
  reconcileQueueOrder,
  taskElapsed,
  totalTokens
} from '../../src/shared/rendererUtils'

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

  it('defines exactly the 8 task statuses with label and theme variable color', () => {
    expect(Object.keys(STATUS_META).sort()).toEqual([...statuses].sort())
    for (const s of statuses) {
      expect(STATUS_META[s].label.length).toBeGreaterThan(0)
      expect(STATUS_META[s].color).toMatch(/^var\(--[a-z-]+\)$/)
    }
  })
})

describe('reconcileQueueOrder', () => {
  it('keeps optimistic order when the id set is unchanged', () => {
    expect(reconcileQueueOrder(['b', 'a'], ['a', 'b'])).toEqual(['b', 'a'])
  })

  it('appends newly added ids in currentIds order', () => {
    expect(reconcileQueueOrder(['b', 'a'], ['a', 'b', 'c', 'd'])).toEqual(['b', 'a', 'c', 'd'])
  })

  it('drops ids that are no longer present', () => {
    expect(reconcileQueueOrder(['b', 'x', 'a', 'y'], ['a', 'b'])).toEqual(['b', 'a'])
  })

  it('deduplicates repeated ids in order and currentIds', () => {
    expect(reconcileQueueOrder(['b', 'b', 'a'], ['b', 'a', 'c'])).toEqual(['b', 'a', 'c'])
    expect(reconcileQueueOrder(['a'], ['a', 'a', 'b', 'b'])).toEqual(['a', 'b'])
  })

  it('handles empty inputs', () => {
    expect(reconcileQueueOrder([], [])).toEqual([])
    expect(reconcileQueueOrder([], ['a', 'b'])).toEqual(['a', 'b'])
    expect(reconcileQueueOrder(['a'], [])).toEqual([])
  })
})

describe('parseClampedInt', () => {
  it('rejects empty, whitespace and non-numeric input', () => {
    expect(parseClampedInt('', 1, 120)).toBeNull()
    expect(parseClampedInt('   ', 1, 120)).toBeNull()
    expect(parseClampedInt('abc', 1, 120)).toBeNull()
    expect(parseClampedInt('10abc', 1, 120)).toBeNull()
    expect(parseClampedInt('-', 1, 120)).toBeNull()
  })

  it('rejects non-finite numbers', () => {
    expect(parseClampedInt('Infinity', 1, 120)).toBeNull()
    expect(parseClampedInt('-Infinity', 1, 120)).toBeNull()
    expect(parseClampedInt('NaN', 1, 120)).toBeNull()
  })

  it('accepts valid integers and trims whitespace', () => {
    expect(parseClampedInt('1', 1, 120)).toBe(1)
    expect(parseClampedInt(' 10 ', 1, 120)).toBe(10)
    expect(parseClampedInt('120', 1, 120)).toBe(120)
    expect(parseClampedInt('0', 1, 120)).toBe(1)
    expect(parseClampedInt('121', 1, 120)).toBe(120)
    expect(parseClampedInt('-5', 1, 120)).toBe(1)
  })

  it('rounds decimals before clamping', () => {
    expect(parseClampedInt('10.4', 1, 120)).toBe(10)
    expect(parseClampedInt('10.5', 1, 120)).toBe(11)
    expect(parseClampedInt('10.6', 1, 120)).toBe(11)
    expect(parseClampedInt('0.4', 1, 120)).toBe(1)
    expect(parseClampedInt('999.9', 1, 120)).toBe(120)
  })
})

describe('isValidWebhookUrl', () => {
  it('accepts http(s) URLs with host and optional port/path/query', () => {
    expect(isValidWebhookUrl('https://oapi.dingtalk.com/robot/send?access_token=x')).toBe(true)
    expect(isValidWebhookUrl('http://localhost:8080/hook')).toBe(true)
    expect(isValidWebhookUrl('https://[::1]:8080/hook')).toBe(true)
    expect(isValidWebhookUrl('HTTP://EXAMPLE.COM/x')).toBe(true)
  })

  it('trims surrounding whitespace before validating', () => {
    expect(isValidWebhookUrl('  https://example.com/hook  ')).toBe(true)
    expect(isValidWebhookUrl('\nhttps://example.com/hook\t')).toBe(false)
  })

  it('rejects empty and malformed URLs that the main process would drop', () => {
    expect(isValidWebhookUrl('')).toBe(false)
    expect(isValidWebhookUrl('   ')).toBe(false)
    expect(isValidWebhookUrl('http:example.com')).toBe(false)
    expect(isValidWebhookUrl('https:example.com/path')).toBe(false)
    expect(isValidWebhookUrl('https:/example.com')).toBe(false)
    expect(isValidWebhookUrl('https:\\\\example.com')).toBe(false)
    expect(isValidWebhookUrl('https:\\example.com')).toBe(false)
    expect(isValidWebhookUrl('https://')).toBe(false)
  })

  it('rejects non-http schemes, whitespace and control characters', () => {
    expect(isValidWebhookUrl('https://exa mple.com')).toBe(false)
    expect(isValidWebhookUrl('ftp://x')).toBe(false)
    expect(isValidWebhookUrl('javascript:alert(1)')).toBe(false)
    expect(isValidWebhookUrl('https://example.com/\tpath')).toBe(false)
    expect(isValidWebhookUrl('https://example.com/\npath')).toBe(false)
  })

  it('rejects URLs over 2048 characters', () => {
    expect(isValidWebhookUrl('https://' + 'a'.repeat(2040))).toBe(true) // 2048
    expect(isValidWebhookUrl('https://' + 'a'.repeat(2041))).toBe(false) // 2049
  })
})

describe('formatIpcError', () => {
  it('returns a plain Error message', () => {
    expect(formatIpcError(new Error('普通错误'))).toBe('普通错误')
  })

  it('strips the Electron IPC remote method prefix', () => {
    expect(
      formatIpcError(new Error("Error invoking remote method 'tasks:create': Error: 磁盘已满"))
    ).toBe('磁盘已满')
    expect(formatIpcError("Error invoking remote method 'tasks:create': 磁盘已满")).toBe('磁盘已满')
  })

  it('strips redundant Error prefixes', () => {
    expect(
      formatIpcError(new Error("Error invoking remote method 'x': Error: Error: deep failure"))
    ).toBe('deep failure')
    expect(formatIpcError(new Error('Error: wrapped'))).toBe('wrapped')
  })

  it('handles non-Error values and empty messages', () => {
    expect(formatIpcError('raw failure')).toBe('raw failure')
    expect(formatIpcError(null)).toBe('null')
    expect(formatIpcError('')).toBe('操作失败')
    expect(formatIpcError(new Error(''))).toBe('操作失败')
  })
})

describe('canResumeTask', () => {
  it('rejects running, waiting_permission and queued tasks', () => {
    for (const status of ['running', 'waiting_permission', 'queued'] as const) {
      expect(canResumeTask({ cliSessionId: 's1', status })).toBe(false)
    }
  })

  it('allows finished statuses with a cliSessionId', () => {
    for (const status of ['idle', 'closed', 'interrupted', 'failed', 'cancelled'] as const) {
      expect(canResumeTask({ cliSessionId: 's1', status })).toBe(true)
    }
  })

  it('rejects tasks without a cliSessionId', () => {
    expect(canResumeTask({ cliSessionId: null, status: 'idle' })).toBe(false)
  })

  it('allows archived idle tasks', () => {
    const task = makeView({ cliSessionId: 's1', status: 'idle', archived: true }).task
    expect(canResumeTask(task)).toBe(true)
  })
})

describe('isImeComposing', () => {
  it('detects composition flag and legacy keyCode 229', () => {
    expect(isImeComposing({})).toBe(false)
    expect(isImeComposing({ isComposing: true })).toBe(true)
    expect(isImeComposing({ keyCode: 229 })).toBe(true)
    expect(isImeComposing({ isComposing: false, keyCode: 13 })).toBe(false)
    expect(isImeComposing({ isComposing: false, keyCode: 229 })).toBe(true)
  })
})

describe('elapsedLabel', () => {
  it('returns placeholder when startedAt is missing', () => {
    expect(elapsedLabel(makeView({ startedAt: null }), 10_000)).toBe('—')
  })

  it('formats elapsed duration when startedAt exists', () => {
    expect(elapsedLabel(makeView({ startedAt: 2_000, endedAt: null }), 10_000)).toBe('8s')
    expect(elapsedLabel(makeView({ startedAt: 2_000, endedAt: 5_000 }), 10_000)).toBe('3s')
    expect(elapsedLabel(makeView({ startedAt: 1_000, endedAt: 126_000 }), 200_000)).toBe('2m')
  })
})
