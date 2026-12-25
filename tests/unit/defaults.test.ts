import { describe, expect, it } from 'vitest'
import {
  AGENT_KINDS,
  AGENT_META,
  AGENT_PACKAGES,
  DEFAULT_ALERT_RULES,
  DEFAULT_SETTINGS,
  isAgentKind
} from '../../src/shared/defaults'

describe('defaults', () => {
  it('maps agents to npm package names', () => {
    expect(AGENT_PACKAGES.claude).toBe('@anthropic-ai/claude-code')
    expect(AGENT_PACKAGES.codex).toBe('@openai/codex')
    expect(AGENT_PACKAGES.opencode).toBe('opencode-ai')
    expect(AGENT_PACKAGES.pi).toBe('@oh-my-pi/pi-coding-agent')
  })

  it('exposes four agent kinds with metadata and guards', () => {
    expect(AGENT_KINDS).toEqual(['claude', 'codex', 'opencode', 'pi'])
    for (const a of AGENT_KINDS) {
      expect(isAgentKind(a)).toBe(true)
      expect(AGENT_META[a].packageName).toBe(AGENT_PACKAGES[a])
    }
    expect(isAgentKind('gemini')).toBe(false)
    expect(isAgentKind(null)).toBe(false)
    expect(isAgentKind(undefined)).toBe(false)
    expect(AGENT_META.claude).toMatchObject({
      label: 'Claude Code', shortLabel: 'Claude', command: 'claude', skillPrefix: '/', supportsDefaultSwitch: true
    })
    expect(AGENT_META.codex).toMatchObject({
      label: 'Codex', shortLabel: 'Codex', command: 'codex', skillPrefix: '$', supportsDefaultSwitch: true
    })
    expect(AGENT_META.opencode).toMatchObject({
      label: 'OpenCode', shortLabel: 'OpenCode', command: 'opencode', skillPrefix: '/', supportsDefaultSwitch: false
    })
    expect(AGENT_META.pi).toMatchObject({
      label: 'Pi (omp)', shortLabel: 'Pi', command: 'omp', skillPrefix: '/skill:', supportsDefaultSwitch: false
    })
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
