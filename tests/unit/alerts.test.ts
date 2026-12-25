import { describe, expect, it } from 'vitest'
import { evaluatePeriodicAlerts } from '../../src/main/alerts/alertRules'
import { buildDingtalkRequest, buildFeishuRequest, buildWecomRequest, sendWebhook } from '../../src/main/alerts/webhook'
import { AlertService, type NotifierHooks } from '../../src/main/alerts/alertService'
import { openDb } from '../../src/main/db/db'
import { listAlerts, unreadAlertCount } from '../../src/main/db/alertRepo'
import { DEFAULT_SETTINGS } from '../../src/shared/defaults'
import type { Alert, AppSettings, Task } from '../../src/shared/types'

const task: Task = {
  id: 't1', title: '修复登录', prompt: 'p', workdir: 'C:\\demo', agent: 'claude', providerId: 'p', providerName: 'n', model: 'm',
  status: 'running', queueOrder: 1, queuedAt: 0, startedAt: 0, endedAt: null, exitCode: null, cliSessionId: null,
  codexHome: null, resumeOf: null, notes: '', archived: false, errorMessage: null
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
  it('builds dingtalk request with sign when secret set', () => {
    const r = buildDingtalkRequest({ type: 'dingtalk', url: 'https://oapi.dingtalk.com/robot/send?access_token=abc', secret: 'SEC' }, msg, 1700000000)
    expect(r.url).toContain('timestamp=1700000000&sign=')
    expect(r.body.msgtype).toBe('markdown')
  })
  it('builds feishu and wecom requests', () => {
    const f = buildFeishuRequest({ type: 'feishu', url: 'https://open.feishu.cn/x', secret: 'SEC' }, msg, 1700000000)
    expect(f.body.msg_type).toBe('interactive')
    expect(f.body.sign).toBeTruthy()
    expect(f.body.timestamp).toBe('1700000000')
    const w = buildWecomRequest({ type: 'wecom', url: 'https://qyapi.weixin.qq.com/x', secret: '' }, msg)
    expect(w.body.msgtype).toBe('markdown')
  })
  it('retries 3 times then succeeds', async () => {
    let calls = 0
    const fetchImpl = (async () => {
      calls++
      if (calls < 3) return new Response('err', { status: 500 })
      return new Response(JSON.stringify({ errcode: 0 }), { status: 200 })
    }) as unknown as typeof fetch
    const r = await sendWebhook({ type: 'wecom', url: 'https://qyapi.weixin.qq.com/x', secret: '' }, msg, { fetchImpl, nowSec: 1 })
    expect(r.ok).toBe(true)
    expect(calls).toBe(3)
  })
  it('fails when not configured or error code returned', async () => {
    expect((await sendWebhook({ type: null, url: '', secret: '' }, msg)).ok).toBe(false)
    const fetchImpl = (async () => new Response(JSON.stringify({ errcode: 93000, errmsg: 'bad sign' }), { status: 200 })) as unknown as typeof fetch
    const r = await sendWebhook({ type: 'dingtalk', url: 'https://x', secret: '' }, msg, { fetchImpl, nowSec: 1 })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('93000')
  })
})

describe('AlertService', () => {
  function make(settings: AppSettings = { ...DEFAULT_SETTINGS, webhook: { type: 'wecom', url: 'https://qyapi.weixin.qq.com/x', secret: '' } }) {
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
      }
    }
    let now = 100_000
    const svc = new AlertService({ db, getSettings: () => settings, notifier, now: () => now })
    return { db, svc, toasts, sounds, webhooks, trayl: () => trayl, setNow: (n: number) => (now = n) }
  }

  it('raises strong alerts on all channels and dedupes within window', () => {
    const { svc, toasts, sounds, webhooks, db } = make()
    const a1 = svc.raise(task, 'failed', '任务失败')
    expect(a1).not.toBeNull()
    expect(toasts).toHaveLength(1)
    expect(sounds).toEqual(['strong'])
    expect(webhooks).toHaveLength(1)
    expect(svc.raise(task, 'failed', 'again')).toBeNull()
    expect(toasts).toHaveLength(1)
    expect(unreadAlertCount(db)).toBe(1)
  })

  it('marks completed as normal level with toast/tray only', () => {
    const { svc, toasts, sounds, webhooks } = make()
    const a = svc.raise(task, 'completed', '完成')!
    expect(a.level).toBe('normal')
    expect(toasts).toHaveLength(1)
    expect(sounds).toEqual([])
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

  it('evaluates periodic alerts', () => {
    const { svc, toasts, setNow } = make()
    setNow(120_000)
    svc.evaluatePeriodic([{ ...task, status: 'waiting_permission' }], new Map([[task.id, 0]]), () => 120_000)
    expect(toasts).toHaveLength(1)
    expect(toasts[0].type).toBe('waiting_timeout')
  })
})
