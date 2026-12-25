import { describe, expect, it } from 'vitest'
import { evaluatePeriodicAlerts } from '../../src/main/alerts/alertRules'
import { buildDingtalkRequest, buildFeishuRequest, buildWecomRequest, sendWebhook } from '../../src/main/alerts/webhook'
import { AlertService, type NotifierHooks } from '../../src/main/alerts/alertService'
import { openDb } from '../../src/main/db/db'
import { listAlerts, unreadAlertCount } from '../../src/main/db/alertRepo'
import { DEFAULT_SETTINGS } from '../../src/shared/defaults'
import type { Alert, AppSettings, Task, WebhookConfig } from '../../src/shared/types'

const task: Task = {
  id: 't1', title: '修复登录', prompt: 'p', workdir: 'C:\\demo', agent: 'claude', providerId: 'p', providerName: 'n', model: 'm',
  status: 'running', queueOrder: 1, queuedAt: 0, startedAt: 0, endedAt: null, exitCode: null, cliSessionId: null,
  codexHome: null, resumeOf: null, notes: '', archived: false, errorMessage: null
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

const noWebhookSettings: AppSettings = {
  ...DEFAULT_SETTINGS,
  webhook: { type: null, url: '', secret: '' }
}

describe('alertRules', () => {
  it('fires waiting_timeout after threshold and stuck after silence', () => {
    const rules = DEFAULT_SETTINGS.alertRules
    expect(evaluatePeriodicAlerts({ task, statusSince: 0, lastActivityAt: 9000, now: 10_000, rules })).toEqual([])
    expect(evaluatePeriodicAlerts({ task: { ...task, status: 'waiting_permission' }, statusSince: 0, lastActivityAt: 9000, now: 120_000, rules })).toEqual([
      { type: 'waiting_timeout', message: '「修复登录」等待权限确认已超过 2 分钟' }
    ])
    const stuck = evaluatePeriodicAlerts({ task, statusSince: 0, lastActivityAt: 1000, now: 301_000, rules })
    expect(stuck).toEqual([{ type: 'stuck', message: '「修复登录」已连续 5 分钟无输出，疑似卡住' }])
  })
})

describe('webhook payloads', () => {
  const msg = { title: '[任务失败] 修复登录', body: '退出码 1', level: 'strong' as const }
  // 独立使用 node:crypto 按钉钉/飞书规范计算：secret='SEC', nowSec=1700000000
  // 钉钉使用毫秒时间戳 1700000000000，待签串为 `${tsMs}\n${secret}`；飞书保持秒级
  const DINGTALK_SIGN_BASE64 = 'r+2we0q01lkZqz38LA5IPNbHN81U1leRf3Au4PSQb6Q='
  const FEISHU_SIGN_BASE64 = 'yKzlnG5gJbbUvULgjP0QN/V99n1fNH31XG8Rrvl9pfk='

  it('builds dingtalk request with millisecond timestamp and sign when secret set', () => {
    const r = buildDingtalkRequest({ type: 'dingtalk', url: 'https://oapi.dingtalk.com/robot/send?access_token=abc', secret: 'SEC' }, msg, 1700000000)
    expect(r.url).toContain('timestamp=1700000000000&sign=')
    const signParam = r.url.split('sign=')[1] ?? ''
    expect(signParam).toBe(encodeURIComponent(DINGTALK_SIGN_BASE64))
    expect(decodeURIComponent(signParam)).toBe(DINGTALK_SIGN_BASE64)
    expect(r.body.msgtype).toBe('markdown')
  })

  it('builds feishu and wecom requests', () => {
    const f = buildFeishuRequest({ type: 'feishu', url: 'https://open.feishu.cn/x', secret: 'SEC' }, msg, 1700000000)
    expect(f.body.msg_type).toBe('interactive')
    expect(f.body.sign).toBe(FEISHU_SIGN_BASE64)
    expect(f.body.timestamp).toBe('1700000000')
    const w = buildWecomRequest({ type: 'wecom', url: 'https://qyapi.weixin.qq.com/x', secret: '' }, msg)
    expect(w.body.msgtype).toBe('markdown')
  })

  it('omits signature fields when secret is empty', () => {
    const d = buildDingtalkRequest({ type: 'dingtalk', url: 'https://oapi.dingtalk.com/robot/send?access_token=abc', secret: '' }, msg, 1700000000)
    expect(d.url).not.toContain('timestamp')
    expect(d.url).not.toContain('sign')
    const f = buildFeishuRequest({ type: 'feishu', url: 'https://open.feishu.cn/x', secret: '' }, msg, 1700000000)
    expect('sign' in f.body).toBe(false)
    expect('timestamp' in f.body).toBe(false)
  })

  it('retries 3 times with 500ms/1000ms backoff then succeeds', async () => {
    let calls = 0
    const sleeps: number[] = []
    const fetchImpl = (async () => {
      calls++
      if (calls < 3) return new Response('err', { status: 500 })
      return new Response(JSON.stringify({ errcode: 0 }), { status: 200 })
    }) as unknown as typeof fetch
    const r = await sendWebhook(
      { type: 'wecom', url: 'https://qyapi.weixin.qq.com/x', secret: '' },
      msg,
      { fetchImpl, nowSec: 1, sleep: async (ms) => { sleeps.push(ms) } }
    )
    expect(r.ok).toBe(true)
    expect(calls).toBe(3)
    expect(sleeps).toEqual([500, 1000])
  })

  it('fails when not configured or error code returned', async () => {
    expect((await sendWebhook({ type: null, url: '', secret: '' }, msg)).ok).toBe(false)
    let calls = 0
    const sleeps: number[] = []
    const fetchImpl = (async () => {
      calls++
      return new Response(JSON.stringify({ errcode: 93000, errmsg: 'bad sign' }), { status: 200 })
    }) as unknown as typeof fetch
    const r = await sendWebhook(
      { type: 'dingtalk', url: 'https://x', secret: '' },
      msg,
      { fetchImpl, nowSec: 1, sleep: async (ms) => { sleeps.push(ms) } }
    )
    expect(r.ok).toBe(false)
    expect(r.error).toContain('93000')
    expect(r.error).toContain('bad sign')
    expect(calls).toBe(1)
    expect(sleeps).toEqual([])
  })

  it('treats feishu StatusCode errors as failures', async () => {
    let calls = 0
    const fetchImpl = (async () => {
      calls++
      return new Response(JSON.stringify({ StatusCode: 19021, StatusMessage: 'sign match fail' }), { status: 200 })
    }) as unknown as typeof fetch
    const r = await sendWebhook(
      { type: 'feishu', url: 'https://open.feishu.cn/x', secret: '' },
      msg,
      { fetchImpl, nowSec: 1, sleep: async () => {} }
    )
    expect(r.ok).toBe(false)
    expect(r.error).toContain('19021')
    expect(r.error).toContain('sign match fail')
    expect(calls).toBe(1)
  })

  it('fails on non-JSON or empty 200 responses without retrying', async () => {
    let calls = 0
    const sleeps: number[] = []
    const htmlFetch = (async () => {
      calls++
      return new Response('<html>bad gateway</html>', { status: 200 })
    }) as unknown as typeof fetch
    const r1 = await sendWebhook(
      { type: 'wecom', url: 'https://qyapi.weixin.qq.com/x', secret: '' },
      msg,
      { fetchImpl: htmlFetch, nowSec: 1, sleep: async (ms) => { sleeps.push(ms) } }
    )
    expect(r1.ok).toBe(false)
    expect(r1.error).toContain('响应无法解析')
    expect(calls).toBe(1)
    expect(sleeps).toEqual([])

    calls = 0
    const emptyFetch = (async () => {
      calls++
      return new Response('', { status: 200 })
    }) as unknown as typeof fetch
    const r2 = await sendWebhook(
      { type: 'wecom', url: 'https://qyapi.weixin.qq.com/x', secret: '' },
      msg,
      { fetchImpl: emptyFetch, nowSec: 1, sleep: async (ms) => { sleeps.push(ms) } }
    )
    expect(r2.ok).toBe(false)
    expect(r2.error).toContain('响应无法解析')
    expect(calls).toBe(1)
    expect(sleeps).toEqual([])
  })

  it('strictly validates business codes and rejects missing or malformed values', async () => {
    const bodies: unknown[] = [
      {},
      { errcode: null },
      { errcode: '   ' },
      { errcode: 'abc' },
      { errcode: false },
      { errcode: [0] }
    ]
    for (const body of bodies) {
      let calls = 0
      const sleeps: number[] = []
      const fetchImpl = (async () => {
        calls++
        return new Response(JSON.stringify(body), { status: 200 })
      }) as unknown as typeof fetch
      const r = await sendWebhook(
        { type: 'wecom', url: 'https://x', secret: '' },
        msg,
        { fetchImpl, nowSec: 1, sleep: async (ms) => { sleeps.push(ms) } }
      )
      expect(r.ok).toBe(false)
      expect(r.error).toContain('响应无法解析')
      expect(calls).toBe(1)
      expect(sleeps).toEqual([])
    }
  })

  it('accepts numeric string and finite number business codes', async () => {
    for (const body of [{ errcode: '0' }, { code: 0 }, { StatusCode: '-0' }]) {
      const fetchImpl = (async () => new Response(JSON.stringify(body), { status: 200 })) as unknown as typeof fetch
      const r = await sendWebhook(
        { type: 'wecom', url: 'https://x', secret: '' },
        msg,
        { fetchImpl, nowSec: 1, sleep: async () => {} }
      )
      expect(r.ok).toBe(true)
    }
  })

  it('retries HTTP 429 up to max attempts with backoff', async () => {
    let calls = 0
    const sleeps: number[] = []
    const fetchImpl = (async () => {
      calls++
      return new Response('slow down', { status: 429 })
    }) as unknown as typeof fetch
    const r = await sendWebhook(
      { type: 'wecom', url: 'https://x', secret: '' },
      msg,
      { fetchImpl, nowSec: 1, sleep: async (ms) => { sleeps.push(ms) } }
    )
    expect(r.ok).toBe(false)
    expect(r.error).toContain('HTTP 429')
    expect(calls).toBe(3)
    expect(sleeps).toEqual([500, 1000])
  })

  it('does not retry non-retryable HTTP 4xx responses', async () => {
    let calls = 0
    const sleeps: number[] = []
    const fetchImpl = (async () => {
      calls++
      return new Response('bad', { status: 400 })
    }) as unknown as typeof fetch
    const r = await sendWebhook(
      { type: 'wecom', url: 'https://x', secret: '' },
      msg,
      { fetchImpl, nowSec: 1, sleep: async (ms) => { sleeps.push(ms) } }
    )
    expect(r.ok).toBe(false)
    expect(r.error).toContain('HTTP 400')
    expect(calls).toBe(1)
    expect(sleeps).toEqual([])
  })

  it('rejects unsupported webhook types', async () => {
    const cfg = { type: 'slack', url: 'https://x', secret: '' } as unknown as WebhookConfig
    expect(await sendWebhook(cfg, msg)).toEqual({ ok: false, error: '不支持的 Webhook 类型' })
  })

  it('redacts query strings and truncates error messages', async () => {
    const longMsg = 'x'.repeat(500)
    const fetchImpl = (async () =>
      new Response(
        JSON.stringify({ errcode: 1, errmsg: `https://hooks.example/x?access_token=SECRET&sign=abc ${longMsg}` }),
        { status: 200 }
      )) as unknown as typeof fetch
    const r = await sendWebhook(
      { type: 'dingtalk', url: 'https://hooks.example/x?access_token=SECRET', secret: '' },
      msg,
      { fetchImpl, nowSec: 1, sleep: async () => {} }
    )
    expect(r.ok).toBe(false)
    expect(r.error).not.toContain('SECRET')
    expect(r.error).not.toContain('access_token')
    expect((r.error ?? '').length).toBeLessThanOrEqual(300)

    const throwingFetch = (async () => {
      throw new Error('connect failed https://hooks.example/x?access_token=SECRET&sign=abc')
    }) as unknown as typeof fetch
    const r2 = await sendWebhook(
      { type: 'dingtalk', url: 'https://hooks.example/x?access_token=SECRET', secret: '' },
      msg,
      { fetchImpl: throwingFetch, nowSec: 1, sleep: async () => {} }
    )
    expect(r2.ok).toBe(false)
    expect(r2.error).not.toContain('SECRET')
    expect(r2.error).toContain('https://hooks.example/x?…')
    expect((r2.error ?? '').length).toBeLessThanOrEqual(300)

    const hugeThrow = (async () => {
      throw new Error(`fetch failed https://hooks.example/x?access_token=SECRET ${'y'.repeat(500)}`)
    }) as unknown as typeof fetch
    const r3 = await sendWebhook(
      { type: 'dingtalk', url: 'https://hooks.example/x?access_token=SECRET', secret: '' },
      msg,
      { fetchImpl: hugeThrow, nowSec: 1, sleep: async () => {} }
    )
    expect(r3.ok).toBe(false)
    expect(r3.error).not.toContain('SECRET')
    expect(r3.error).not.toBe('')
    expect((r3.error ?? '').length).toBeLessThanOrEqual(300)
  })

  it('passes an AbortSignal timeout to fetch and fails on timeout', async () => {
    let calls = 0
    let sawSignal = false
    const fetchImpl = ((_url: string, init?: RequestInit) => {
      calls++
      sawSignal = init?.signal instanceof AbortSignal
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')))
      })
    }) as unknown as typeof fetch
    const r = await sendWebhook(
      { type: 'wecom', url: 'https://x', secret: '' },
      msg,
      { fetchImpl, nowSec: 1, requestTimeoutMs: 5, sleep: async () => {} }
    )
    expect(r.ok).toBe(false)
    expect(r.error).toBeTruthy()
    expect(r.error).toMatch(/abort|timeout|超时|中止/i)
    expect(sawSignal).toBe(true)
    expect(calls).toBe(3)
  })
})

describe('AlertService', () => {
  function make(
    settings: AppSettings = {
      ...DEFAULT_SETTINGS,
      webhook: { type: 'wecom', url: 'https://qyapi.weixin.qq.com/x', secret: '' }
    },
    hooks: Partial<NotifierHooks> = {}
  ) {
    const db = openDb(':memory:')
    const toasts: Alert[] = []
    const sounds: string[] = []
    const webhooks: string[] = []
    let trayl = 0
    const notifier: NotifierHooks = {
      toast: (a) => toasts.push(a),
      trayUpdate: () => trayl++,
      sound: (l) => sounds.push(l),
      webhook: async (_cfg, m) => {
        webhooks.push(m.title)
        return { ok: true }
      },
      ...hooks
    }
    let now = 100_000
    let onChangeCalls = 0
    const svc = new AlertService({
      db,
      getSettings: () => settings,
      notifier,
      now: () => now,
      onChange: () => {
        onChangeCalls++
      }
    })
    return {
      db,
      svc,
      toasts,
      sounds,
      webhooks,
      trayl: () => trayl,
      changes: () => onChangeCalls,
      setNow: (n: number) => (now = n)
    }
  }

  it('raises strong alerts on all channels and dedupes within window', async () => {
    const { svc, toasts, sounds, webhooks, db, trayl } = make()
    const a1 = svc.raise(task, 'failed', '任务失败')
    expect(a1).not.toBeNull()
    expect(toasts).toHaveLength(1)
    expect(sounds).toEqual(['strong'])
    await flush()
    expect(webhooks).toHaveLength(1)
    expect(trayl()).toBe(2)
    expect(listAlerts(db)[0].deliveries.webhook).toEqual({ ok: true })
    expect(svc.raise(task, 'failed', 'again')).toBeNull()
    expect(toasts).toHaveLength(1)
    expect(unreadAlertCount(db)).toBe(1)
  })

  it('marks completed as normal level with toast/tray only', async () => {
    const { svc, toasts, sounds, webhooks } = make()
    const a = svc.raise(task, 'completed', '完成')!
    expect(a.level).toBe('normal')
    expect(toasts).toHaveLength(1)
    expect(sounds).toEqual([])
    await flush()
    expect(webhooks).toEqual([])
  })

  it('respects channel toggles and resets dedupe after resetKey', () => {
    const s: AppSettings = { ...DEFAULT_SETTINGS, alertRules: { ...DEFAULT_SETTINGS.alertRules, channels: { ...DEFAULT_SETTINGS.alertRules.channels, failed: { toast: false, tray: true, sound: false, webhook: false } } } }
    const { svc, toasts, webhooks, db, setNow } = make(s)
    svc.raise(task, 'failed', 'x')
    expect(toasts).toHaveLength(0)
    expect(webhooks).toHaveLength(0)
    svc.resetKey(task.id, 'failed')
    svc.raise(task, 'failed', 'y')
    expect(listAlerts(db)).toHaveLength(2)
    setNow(100_000 + 11 * 60_000)
    expect(svc.raise(task, 'failed', 'z')).not.toBeNull()
  })

  it('evaluates periodic alerts', async () => {
    const { svc, toasts, setNow } = make()
    setNow(120_000)
    svc.evaluatePeriodic([{ ...task, status: 'waiting_permission' }], new Map([[task.id, 0]]), () => 120_000)
    expect(toasts).toHaveLength(1)
    expect(toasts[0].type).toBe('waiting_timeout')
    await flush()
  })

  it('persists rejected webhook deliveries and refreshes tray', async () => {
    const { svc, db, trayl } = make(
      { ...DEFAULT_SETTINGS, webhook: { type: 'wecom', url: 'https://qyapi.weixin.qq.com/x', secret: '' } },
      { webhook: () => Promise.reject(new Error('webhook down')) }
    )
    expect(svc.raise(task, 'failed', '任务失败')).not.toBeNull()
    expect(trayl()).toBe(1)
    await flush()
    const alerts = listAlerts(db)
    expect(alerts).toHaveLength(1)
    expect(alerts[0].deliveries.webhook).toEqual({ ok: false, error: 'webhook down' })
    expect(trayl()).toBe(2)
  })

  it('captures synchronous webhook notifier throws as failed deliveries', async () => {
    const { svc, db, trayl } = make(
      { ...DEFAULT_SETTINGS, webhook: { type: 'wecom', url: 'https://qyapi.weixin.qq.com/x', secret: '' } },
      {
        webhook: () => {
          throw new Error('sync boom')
        }
      }
    )
    expect(svc.raise(task, 'failed', '任务失败')).not.toBeNull()
    await flush()
    expect(listAlerts(db)[0].deliveries.webhook).toEqual({ ok: false, error: 'sync boom' })
    expect(trayl()).toBe(2)
  })

  it('does not play sound when soundEnabled is false', async () => {
    const { svc, sounds, toasts } = make({
      ...DEFAULT_SETTINGS,
      soundEnabled: false,
      webhook: { type: null, url: '', secret: '' }
    })
    const a = svc.raise(task, 'failed', '任务失败')
    expect(a).not.toBeNull()
    expect(toasts).toHaveLength(1)
    expect(sounds).toEqual([])
    await flush()
  })

  it('resetAll only clears the exact task dedupe key', () => {
    const { svc } = make(noWebhookSettings)
    const task10 = { ...task, id: 't10' }
    expect(svc.raise(task, 'failed', 'a')).not.toBeNull()
    expect(svc.raise(task10, 'failed', 'b')).not.toBeNull()
    svc.resetAll('t1')
    expect(svc.raise(task, 'failed', 'c')).not.toBeNull()
    expect(svc.raise(task10, 'failed', 'd')).toBeNull()
  })

  it('allows raising again exactly at the dedupe window boundary', () => {
    const { svc, setNow } = make(noWebhookSettings)
    expect(svc.raise(task, 'failed', 'a')).not.toBeNull()
    setNow(100_000 + 10 * 60_000 - 1)
    expect(svc.raise(task, 'failed', 'b')).toBeNull()
    setNow(100_000 + 10 * 60_000)
    expect(svc.raise(task, 'failed', 'c')).not.toBeNull()
  })

  it('triggers stuck at exact 5 minute boundary and ignores zero activity', () => {
    const { svc, toasts, setNow } = make(noWebhookSettings)
    setNow(300_000)
    svc.evaluatePeriodic([task], new Map([[task.id, 0]]), () => 0)
    expect(toasts).toHaveLength(0)
    svc.evaluatePeriodic([task], new Map([[task.id, 0]]), () => 1)
    expect(toasts).toHaveLength(0)
    setNow(300_001)
    svc.evaluatePeriodic([task], new Map([[task.id, 0]]), () => 1)
    expect(toasts).toHaveLength(1)
    expect(toasts[0].type).toBe('stuck')
  })

  it('falls back to default alert rules when settings are incomplete', () => {
    const broken = {
      ...DEFAULT_SETTINGS,
      alertRules: undefined,
      soundEnabled: false,
      webhook: { type: null, url: '', secret: '' }
    } as unknown as AppSettings
    const { svc, toasts, sounds } = make(broken)
    expect(svc.raise(task, 'failed', '任务失败')).not.toBeNull()
    expect(toasts).toHaveLength(1)
    expect(sounds).toEqual([])

    const missingChannels = {
      ...DEFAULT_SETTINGS,
      alertRules: { ...DEFAULT_SETTINGS.alertRules, channels: {} as AppSettings['alertRules']['channels'] },
      webhook: undefined
    } as unknown as AppSettings
    const m = make(missingChannels)
    expect(m.svc.raise(task, 'failed', '任务失败')).not.toBeNull()
    expect(m.toasts).toHaveLength(1)
  })

  it('falls back defaults per field and merges partial channel overrides', () => {
    const partial = {
      ...DEFAULT_SETTINGS,
      alertRules: {
        ...DEFAULT_SETTINGS.alertRules,
        dedupeMinutes: undefined,
        waitingPermissionMinutes: Number.NaN,
        stuckMinutes: undefined,
        channels: { waiting_timeout: { sound: false } }
      },
      soundEnabled: false,
      webhook: { type: null, url: '', secret: '' }
    } as unknown as AppSettings
    const { svc, toasts, setNow } = make(partial)

    // dedupeMinutes 回退到默认 10 分钟
    expect(svc.raise(task, 'failed', 'a')).not.toBeNull()
    setNow(100_000 + 10 * 60_000 - 1)
    expect(svc.raise(task, 'failed', 'b')).toBeNull()
    setNow(100_000 + 10 * 60_000)
    expect(svc.raise(task, 'failed', 'c')).not.toBeNull()

    // waitingPermissionMinutes 回退到默认 2 分钟；部分渠道覆盖仍然保留默认 toast
    setNow(120_000)
    svc.evaluatePeriodic([{ ...task, status: 'waiting_permission' }], new Map([[task.id, 0]]), () => 0)
    expect(toasts.filter((a) => a.type === 'waiting_timeout')).toHaveLength(1)

    // stuckMinutes 回退到默认 5 分钟
    setNow(300_001)
    svc.evaluatePeriodic([task], new Map([[task.id, 0]]), () => 1)
    expect(toasts.filter((a) => a.type === 'stuck')).toHaveLength(1)
  })

  it('notifies onChange immediately on insert and again after webhook result persists', async () => {
    const { svc, changes } = make()
    expect(svc.raise(task, 'failed', '任务失败')).not.toBeNull()
    expect(changes()).toBe(1)
    await flush()
    expect(changes()).toBe(2)
    // 去重窗口内不再插入也不触发 onChange
    expect(svc.raise(task, 'failed', 'again')).toBeNull()
    expect(changes()).toBe(2)

    const failed = make(
      { ...DEFAULT_SETTINGS, webhook: { type: 'wecom', url: 'https://qyapi.weixin.qq.com/x', secret: '' } },
      { webhook: () => Promise.reject(new Error('down')) }
    )
    expect(failed.svc.raise(task, 'failed', '任务失败')).not.toBeNull()
    expect(failed.changes()).toBe(1)
    await flush()
    expect(failed.changes()).toBe(2)

    const noWebhook = make(noWebhookSettings)
    expect(noWebhook.svc.raise(task, 'completed', '完成')).not.toBeNull()
    await flush()
    expect(noWebhook.changes()).toBe(1)
  })

  it('ignores exceptions thrown by onChange', async () => {
    const db = openDb(':memory:')
    const notifier: NotifierHooks = {
      toast: () => {},
      trayUpdate: () => {},
      sound: () => {},
      webhook: async () => ({ ok: true })
    }
    const svc = new AlertService({
      db,
      getSettings: () => noWebhookSettings,
      notifier,
      now: () => 100_000,
      onChange: () => {
        throw new Error('listener boom')
      }
    })
    expect(svc.raise(task, 'failed', '任务失败')).not.toBeNull()
    await flush()
    expect(listAlerts(db)).toHaveLength(1)
  })

  it('does not consume the dedupe key when alert insertion fails', () => {
    const { svc, db } = make(noWebhookSettings)
    db.exec("CREATE TRIGGER fail_alert_insert BEFORE INSERT ON alerts BEGIN SELECT RAISE(ABORT, 'insert failed'); END")
    expect(() => svc.raise(task, 'failed', 'a')).toThrow('insert failed')
    db.exec('DROP TRIGGER fail_alert_insert')
    expect(svc.raise(task, 'failed', 'b')).not.toBeNull()
    expect(listAlerts(db)).toHaveLength(1)
  })
})
