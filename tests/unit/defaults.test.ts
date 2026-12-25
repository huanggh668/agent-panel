import { describe, expect, it } from 'vitest'
import { AGENT_PACKAGES, DEFAULT_ALERT_RULES, DEFAULT_SETTINGS } from '../../src/shared/defaults'

describe('defaults', () => {
  it('maps agents to npm package names', () => {
    expect(AGENT_PACKAGES.claude).toBe('@anthropic-ai/claude-code')
    expect(AGENT_PACKAGES.codex).toBe('@openai/codex')
  })

  it('defaults concurrency to 3 and strong alerts to all channels', () => {
    expect(DEFAULT_SETTINGS.maxConcurrent).toBe(3)
    for (const t of ['interrupted', 'waiting_timeout', 'failed'] as const) {
      expect(DEFAULT_ALERT_RULES.channels[t]).toEqual({ toast: true, tray: true, sound: true, webhook: true })
    }
  })

  it('defaults normal alerts to toast + tray only', () => {
    expect(DEFAULT_ALERT_RULES.channels.completed).toEqual({ toast: true, tray: true, sound: false, webhook: false })
    expect(DEFAULT_ALERT_RULES.channels.stuck).toEqual({ toast: true, tray: true, sound: false, webhook: false })
    expect(DEFAULT_ALERT_RULES.waitingPermissionMinutes).toBe(2)
    expect(DEFAULT_ALERT_RULES.stuckMinutes).toBe(5)
    expect(DEFAULT_ALERT_RULES.dedupeMinutes).toBe(10)
  })

  it('defaults theme to dark', () => {
    expect(DEFAULT_SETTINGS.theme).toBe('dark')
  })
})
