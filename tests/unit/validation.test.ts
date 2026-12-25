import { describe, expect, it } from 'vitest'
import {
  clampInt,
  isSafeId,
  isSafeProviderId,
  isValidTerminalData,
  sanitizeSettings,
  sanitizeWebhookConfig,
  validateTaskInputs
} from '../../src/main/validation'
import { DEFAULT_SETTINGS } from '../../src/shared/defaults'
import { THEME_IDS } from '../../src/shared/themes'
import type { AppSettings } from '../../src/shared/types'

const baseSettings = (): AppSettings => ({
  ...DEFAULT_SETTINGS,
  recentWorkdirs: ['C:\\prev-a', 'C:\\prev-b'],
  alertRules: {
    ...DEFAULT_SETTINGS.alertRules,
    channels: {
      interrupted: { ...DEFAULT_SETTINGS.alertRules.channels.interrupted },
      waiting_timeout: { ...DEFAULT_SETTINGS.alertRules.channels.waiting_timeout },
      failed: { ...DEFAULT_SETTINGS.alertRules.channels.failed },
      stuck: { ...DEFAULT_SETTINGS.alertRules.channels.stuck },
      completed: { ...DEFAULT_SETTINGS.alertRules.channels.completed }
    }
  },
  webhook: { ...DEFAULT_SETTINGS.webhook }
})

describe('clampInt', () => {
  it('rejects non-finite and non-number values with fallback', () => {
    expect(clampInt(NaN, 1, 20, 3)).toBe(3)
    expect(clampInt(Infinity, 1, 20, 3)).toBe(3)
    expect(clampInt(-Infinity, 1, 20, 3)).toBe(3)
    expect(clampInt('5', 1, 20, 3)).toBe(3)
    expect(clampInt(undefined, 1, 20, 3)).toBe(3)
    expect(clampInt(null, 1, 20, 3)).toBe(3)
  })

  it('rounds and clamps finite numbers into range', () => {
    expect(clampInt(-5, 1, 20, 3)).toBe(1)
    expect(clampInt(0, 1, 20, 3)).toBe(1)
    expect(clampInt(25, 1, 20, 3)).toBe(20)
    expect(clampInt(2.4, 1, 20, 3)).toBe(2)
    expect(clampInt(2.6, 1, 20, 3)).toBe(3)
    expect(clampInt(10, 1, 20, 3)).toBe(10)
  })
})

describe('sanitizeSettings', () => {
  it('returns prev for non-plain-object input', () => {
    const prev = baseSettings()
    expect(sanitizeSettings(null, prev)).toBe(prev)
    expect(sanitizeSettings([], prev)).toBe(prev)
    expect(sanitizeSettings('x', prev)).toBe(prev)
    expect(sanitizeSettings(undefined, prev)).toBe(prev)
  })

  it('clamps maxConcurrent and falls back for invalid values', () => {
    const prev = baseSettings()
    expect(sanitizeSettings({ maxConcurrent: 0 }, prev).maxConcurrent).toBe(1)
    expect(sanitizeSettings({ maxConcurrent: -3 }, prev).maxConcurrent).toBe(1)
    expect(sanitizeSettings({ maxConcurrent: 999 }, prev).maxConcurrent).toBe(20)
    expect(sanitizeSettings({ maxConcurrent: 7.6 }, prev).maxConcurrent).toBe(8)
    expect(sanitizeSettings({ maxConcurrent: NaN }, prev).maxConcurrent).toBe(prev.maxConcurrent)
    expect(sanitizeSettings({ maxConcurrent: '5' }, prev).maxConcurrent).toBe(prev.maxConcurrent)
    expect(sanitizeSettings({}, prev).maxConcurrent).toBe(prev.maxConcurrent)
  })

  it('always keeps prev.recentWorkdirs', () => {
    const prev = baseSettings()
    const merged = sanitizeSettings({ recentWorkdirs: ['C:\\stale'] }, prev)
    expect(merged.recentWorkdirs).toEqual(['C:\\prev-a', 'C:\\prev-b'])
    expect(merged.recentWorkdirs).not.toBe(prev.recentWorkdirs)
    expect(sanitizeSettings({}, prev).recentWorkdirs).toEqual(prev.recentWorkdirs)
  })

  it('falls back invalid booleans, theme and claudeHooksMode', () => {
    const prev = baseSettings()
    const merged = sanitizeSettings(
      {
        closeToTray: 'no',
        launchOnStartup: 1,
        soundEnabled: null,
        theme: 'blue',
        claudeHooksMode: 'other'
      },
      prev
    )
    expect(merged.closeToTray).toBe(prev.closeToTray)
    expect(merged.launchOnStartup).toBe(prev.launchOnStartup)
    expect(merged.soundEnabled).toBe(prev.soundEnabled)
    expect(merged.theme).toBe(prev.theme)
    expect(merged.claudeHooksMode).toBe(prev.claudeHooksMode)

    const ok = sanitizeSettings(
      {
        closeToTray: false,
        launchOnStartup: true,
        soundEnabled: false,
        theme: 'light',
        claudeHooksMode: 'global'
      },
      prev
    )
    expect(ok.closeToTray).toBe(false)
    expect(ok.launchOnStartup).toBe(true)
    expect(ok.soundEnabled).toBe(false)
    expect(ok.theme).toBe('light')
    expect(ok.claudeHooksMode).toBe('global')
  })

  it('accepts every supported theme and falls back invalid themes to prev', () => {
    const prev = baseSettings()
    for (const id of THEME_IDS) {
      expect(sanitizeSettings({ theme: id }, prev).theme).toBe(id)
    }
    const prevLight = { ...baseSettings(), theme: 'light' as const }
    expect(sanitizeSettings({ theme: 'blue' }, prevLight).theme).toBe('light')
    expect(sanitizeSettings({ theme: '' }, prevLight).theme).toBe('light')
    expect(sanitizeSettings({ theme: 42 }, prevLight).theme).toBe('light')
    expect(sanitizeSettings({ theme: null }, prevLight).theme).toBe('light')
    expect(sanitizeSettings({}, prevLight).theme).toBe('light')
  })

  it('sanitizes alertRules numbers and merges channels per type/channel', () => {
    const prev = baseSettings()
    prev.alertRules.waitingPermissionMinutes = 9
    prev.alertRules.stuckMinutes = 11
    prev.alertRules.dedupeMinutes = 13
    prev.alertRules.channels.stuck.sound = true

    const fromEmpty = sanitizeSettings({}, prev)
    expect(fromEmpty.alertRules.waitingPermissionMinutes).toBe(9)
    expect(fromEmpty.alertRules.stuckMinutes).toBe(11)
    expect(fromEmpty.alertRules.dedupeMinutes).toBe(13)
    expect(fromEmpty.alertRules.channels.stuck.sound).toBe(true)

    const merged = sanitizeSettings(
      {
        alertRules: {
          waitingPermissionMinutes: 0,
          stuckMinutes: 999,
          dedupeMinutes: NaN,
          channels: {
            failed: { toast: false, sound: 'yes', webhook: true, extraChannel: false },
            completed: { tray: 'no' },
            bogusType: { toast: true }
          },
          extraRule: true
        }
      },
      prev
    )
    expect(merged.alertRules.waitingPermissionMinutes).toBe(1)
    expect(merged.alertRules.stuckMinutes).toBe(240)
    expect(merged.alertRules.dedupeMinutes).toBe(13)
    expect(merged.alertRules.channels.failed.toast).toBe(false)
    expect(merged.alertRules.channels.failed.webhook).toBe(true)
    expect(merged.alertRules.channels.failed.sound).toBe(prev.alertRules.channels.failed.sound)
    expect(merged.alertRules.channels.failed.tray).toBe(prev.alertRules.channels.failed.tray)
    expect('extraChannel' in merged.alertRules.channels.failed).toBe(false)
    expect(merged.alertRules.channels.completed.tray).toBe(prev.alertRules.channels.completed.tray)
    expect(Object.keys(merged.alertRules.channels).sort()).toEqual(
      ['completed', 'failed', 'interrupted', 'stuck', 'waiting_timeout'].sort()
    )

    const partial = sanitizeSettings(
      { alertRules: { channels: { waiting_timeout: { sound: false } } } },
      prev
    )
    expect(partial.alertRules.channels.waiting_timeout.sound).toBe(false)
    expect(partial.alertRules.channels.waiting_timeout.toast).toBe(
      prev.alertRules.channels.waiting_timeout.toast
    )
    expect(partial.alertRules.channels.interrupted.toast).toBe(
      prev.alertRules.channels.interrupted.toast
    )
  })

  it('falls back invalid webhook fields and accepts valid ones', () => {
    const prev = baseSettings()
    prev.webhook = { type: 'dingtalk', url: 'https://prev.example/hook', secret: 'prev-secret' }

    expect(sanitizeSettings({ webhook: null }, prev).webhook).toEqual(prev.webhook)
    expect(sanitizeSettings({ webhook: { type: 'slack' } }, prev).webhook.type).toBe('dingtalk')
    expect(sanitizeSettings({ webhook: { url: 'ftp://x' } }, prev).webhook.url).toBe(prev.webhook.url)
    expect(
      sanitizeSettings({ webhook: { url: `https://x/${'a'.repeat(2048)}` } }, prev).webhook.url
    ).toBe(prev.webhook.url)
    expect(
      sanitizeSettings({ webhook: { url: 123 } }, prev).webhook.url
    ).toBe(prev.webhook.url)
    expect(
      sanitizeSettings({ webhook: { secret: 's'.repeat(513) } }, prev).webhook.secret
    ).toBe(prev.webhook.secret)
    expect(sanitizeSettings({ webhook: { secret: 1 } }, prev).webhook.secret).toBe(prev.webhook.secret)

    const emptyUrl = sanitizeSettings({ webhook: { url: '' } }, prev).webhook
    expect(emptyUrl.url).toBe('')
    expect(emptyUrl.type).toBe('dingtalk')

    const valid = sanitizeSettings(
      { webhook: { type: 'feishu', url: 'HTTP://new.example/h', secret: 's'.repeat(512) } },
      prev
    ).webhook
    expect(valid).toEqual({ type: 'feishu', url: 'HTTP://new.example/h', secret: 's'.repeat(512) })
    const cleared = sanitizeSettings({ webhook: { type: null } }, prev).webhook
    expect(cleared).toEqual({ type: null, url: prev.webhook.url, secret: prev.webhook.secret })
  })
})

describe('validateTaskInputs', () => {
  const validItem = {
    prompt: '  修复登录  ',
    workdir: '  C:\\Projects\\demo  ',
    agent: 'claude',
    providerId: '  provider-1  '
  }

  it('rejects non-arrays and allows an empty array', () => {
    expect(validateTaskInputs(null).ok).toBe(false)
    expect(validateTaskInputs({}).ok).toBe(false)
    expect(validateTaskInputs('x').ok).toBe(false)
    expect(validateTaskInputs([])).toEqual({ ok: true, inputs: [] })
  })

  it('rejects more than 100 items', () => {
    const many = Array.from({ length: 101 }, () => ({ ...validItem }))
    const r = validateTaskInputs(many)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toContain('100')
    const exactly = Array.from({ length: 100 }, (_, i) => ({ ...validItem, prompt: `p${i}` }))
    expect(validateTaskInputs(exactly).ok).toBe(true)
  })

  it('normalizes valid input with trim and omits absent optional fields', () => {
    const r = validateTaskInputs([
      validItem,
      { ...validItem, title: '  标题  ', model: '  sonnet  ', runNow: true }
    ])
    expect(r).toEqual({
      ok: true,
      inputs: [
        { prompt: '修复登录', workdir: 'C:\\Projects\\demo', agent: 'claude', providerId: 'provider-1' },
        {
          prompt: '修复登录',
          workdir: 'C:\\Projects\\demo',
          agent: 'claude',
          providerId: 'provider-1',
          title: '标题',
          model: 'sonnet',
          runNow: true
        }
      ]
    })
    if (r.ok) {
      expect('title' in r.inputs[0]).toBe(false)
      expect('model' in r.inputs[0]).toBe(false)
      expect('runNow' in r.inputs[0]).toBe(false)
    }
  })

  it('rejects malformed items with 1-based item index', () => {
    const cases: Array<{ item: unknown; keyword: string }> = [
      { item: null, keyword: '第 2 条任务' },
      { item: [], keyword: '第 2 条任务' },
      { item: { ...validItem, prompt: 123 }, keyword: 'prompt' },
      { item: { ...validItem, prompt: '   ' }, keyword: 'prompt' },
      { item: { ...validItem, prompt: 'p'.repeat(20_001) }, keyword: 'prompt' },
      { item: { ...validItem, workdir: '' }, keyword: 'workdir' },
      { item: { ...validItem, workdir: 'w'.repeat(1025) }, keyword: 'workdir' },
      { item: { ...validItem, workdir: 1 }, keyword: 'workdir' },
      { item: { ...validItem, agent: 'gemini' }, keyword: 'agent' },
      { item: { ...validItem, agent: undefined }, keyword: 'agent' },
      { item: { ...validItem, providerId: '   ' }, keyword: 'providerId' },
      { item: { ...validItem, providerId: 5 }, keyword: 'providerId' },
      { item: { ...validItem, providerId: 'p'.repeat(129) }, keyword: 'providerId' },
      { item: { ...validItem, title: 1 }, keyword: 'title' },
      { item: { ...validItem, title: '   ' }, keyword: 'title' },
      { item: { ...validItem, title: 't'.repeat(201) }, keyword: 'title' },
      { item: { ...validItem, model: {} }, keyword: 'model' },
      { item: { ...validItem, model: '' }, keyword: 'model' },
      { item: { ...validItem, model: 'm'.repeat(201) }, keyword: 'model' },
      { item: { ...validItem, runNow: 'true' }, keyword: 'runNow' },
      { item: { ...validItem, runNow: 1 }, keyword: 'runNow' }
    ]
    for (const { item, keyword } of cases) {
      const r = validateTaskInputs([validItem, item])
      expect(r.ok).toBe(false)
      if (!r.ok) {
        expect(r.error).toContain('第 2 条任务')
        expect(r.error).toContain(keyword)
      }
    }
  })

  it('accepts all four agents and allows empty providerId for opencode/pi', () => {
    for (const agent of ['claude', 'codex', 'opencode', 'pi'] as const) {
      const r = validateTaskInputs([{ prompt: 'p', workdir: 'C:\\demo', agent, providerId: 'prov-1' }])
      expect(r.ok, agent).toBe(true)
    }
    for (const agent of ['opencode', 'pi'] as const) {
      for (const providerId of ['', '   ']) {
        const r = validateTaskInputs([{ prompt: 'p', workdir: 'C:\\demo', agent, providerId }])
        expect(r.ok, `${agent}:${JSON.stringify(providerId)}`).toBe(true)
        if (r.ok) expect(r.inputs[0].providerId).toBe('')
      }
      const nonEmpty = validateTaskInputs([{ prompt: 'p', workdir: 'C:\\demo', agent, providerId: ' prov-1 ' }])
      expect(nonEmpty.ok).toBe(true)
      if (nonEmpty.ok) expect(nonEmpty.inputs[0].providerId).toBe('prov-1')
    }
    for (const agent of ['claude', 'codex'] as const) {
      for (const providerId of ['', '   ']) {
        const r = validateTaskInputs([{ prompt: 'p', workdir: 'C:\\demo', agent, providerId }])
        expect(r.ok, `${agent}:${JSON.stringify(providerId)}`).toBe(false)
        if (!r.ok) expect(r.error).toContain('providerId')
      }
    }
    const unknown = validateTaskInputs([{ prompt: 'p', workdir: 'C:\\demo', agent: 'gemini', providerId: 'p' }])
    expect(unknown.ok).toBe(false)
    if (!unknown.ok) expect(unknown.error).toContain('agent')
  })

  it('rejects invalid providerId values for opencode/pi when non-empty', () => {
    for (const agent of ['opencode', 'pi'] as const) {
      for (const providerId of ['p'.repeat(129), 'p\nq', 'p\u0000q', 5]) {
        const r = validateTaskInputs([{ prompt: 'p', workdir: 'C:\\demo', agent, providerId }])
        expect(r.ok, `${agent}:${String(providerId)}`).toBe(false)
        if (!r.ok) expect(r.error).toContain('providerId')
      }
    }
  })

  it('accepts boundary lengths for optional and required fields', () => {
    const r = validateTaskInputs([
      {
        prompt: 'p'.repeat(20_000),
        workdir: 'w'.repeat(1024),
        agent: 'codex',
        providerId: 'i'.repeat(128),
        title: 't'.repeat(200),
        model: 'm'.repeat(200),
        runNow: false
      }
    ])
    expect(r.ok).toBe(true)
  })
})

describe('isSafeId', () => {
  it('accepts only 1..64 safe characters', () => {
    expect(isSafeId('task_1-ABC')).toBe(true)
    expect(isSafeId('a')).toBe(true)
    expect(isSafeId('a'.repeat(64))).toBe(true)
    expect(isSafeId('a'.repeat(65))).toBe(false)
    expect(isSafeId('')).toBe(false)
    expect(isSafeId('../x')).toBe(false)
    expect(isSafeId('a b')).toBe(false)
    expect(isSafeId('a:b')).toBe(false)
    expect(isSafeId(123)).toBe(false)
    expect(isSafeId(null)).toBe(false)
  })
})

describe('isSafeProviderId', () => {
  it('accepts trimmed non-empty printable strings up to 128 chars', () => {
    expect(isSafeProviderId('provider-1')).toBe(true)
    expect(isSafeProviderId('  provider-1  ')).toBe(true)
    expect(isSafeProviderId('p'.repeat(128))).toBe(true)
    expect(isSafeProviderId(`  ${'p'.repeat(128)}  `)).toBe(true)
  })

  it('rejects empty, overlong, control-char and non-string values', () => {
    expect(isSafeProviderId('')).toBe(false)
    expect(isSafeProviderId('   ')).toBe(false)
    expect(isSafeProviderId('p'.repeat(129))).toBe(false)
    expect(isSafeProviderId('p\nq')).toBe(false)
    expect(isSafeProviderId('p\u0000q')).toBe(false)
    expect(isSafeProviderId('a\tb')).toBe(false)
    expect(isSafeProviderId('a\x7fb')).toBe(true)
    expect(isSafeProviderId(1)).toBe(false)
    expect(isSafeProviderId(null)).toBe(false)
  })
})

describe('sanitizeWebhookConfig', () => {
  it('returns normalized config for valid values', () => {
    for (const type of ['dingtalk', 'feishu', 'wecom', null] as const) {
      expect(
        sanitizeWebhookConfig({ type, url: 'https://example.com/hook', secret: 'sec', extra: 1 })
      ).toEqual({ type, url: 'https://example.com/hook', secret: 'sec' })
    }
    expect(sanitizeWebhookConfig({ type: null, url: '', secret: '' })).toEqual({
      type: null,
      url: '',
      secret: ''
    })
    const url2048 = `https://${'a'.repeat(2048 - 8)}`
    expect(url2048.length).toBe(2048)
    expect(sanitizeWebhookConfig({ type: 'wecom', url: url2048, secret: 's'.repeat(512) })).not.toBeNull()
  })

  it('rejects invalid type, url, secret and non-objects', () => {
    expect(sanitizeWebhookConfig(null)).toBeNull()
    expect(sanitizeWebhookConfig([])).toBeNull()
    expect(sanitizeWebhookConfig({ type: 'slack', url: 'https://x', secret: '' })).toBeNull()
    expect(sanitizeWebhookConfig({ url: 'https://x', secret: '' })).toBeNull()
    expect(sanitizeWebhookConfig({ type: 'wecom', url: 'ftp://x', secret: '' })).toBeNull()
    expect(sanitizeWebhookConfig({ type: 'wecom', url: ' https://x', secret: '' })).toBeNull()
    expect(
      sanitizeWebhookConfig({ type: 'wecom', url: `https://${'a'.repeat(2048 - 7)}`, secret: '' })
    ).toBeNull()
    expect(sanitizeWebhookConfig({ type: 'wecom', url: 1, secret: '' })).toBeNull()
    expect(sanitizeWebhookConfig({ type: 'wecom', url: '', secret: 's'.repeat(513) })).toBeNull()
    expect(sanitizeWebhookConfig({ type: 'wecom', url: '', secret: 1 })).toBeNull()
    expect(sanitizeWebhookConfig({ type: 'wecom', url: '' })).toBeNull()
  })
})

describe('isValidTerminalData', () => {
  it('accepts strings up to 256 KiB and rejects others', () => {
    expect(isValidTerminalData('')).toBe(true)
    expect(isValidTerminalData('abc')).toBe(true)
    expect(isValidTerminalData('x'.repeat(256 * 1024))).toBe(true)
    expect(isValidTerminalData('x'.repeat(256 * 1024 + 1))).toBe(false)
    expect(isValidTerminalData(Buffer.from('x'))).toBe(false)
    expect(isValidTerminalData(123)).toBe(false)
    expect(isValidTerminalData(null)).toBe(false)
    expect(isValidTerminalData(undefined)).toBe(false)
  })
})
