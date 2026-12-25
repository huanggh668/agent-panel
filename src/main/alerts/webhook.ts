import { createHmac } from 'node:crypto'
import type { AlertLevel, WebhookConfig } from '../../shared/types'

export interface WebhookMessage {
  title: string
  body: string
  level: AlertLevel
}

export interface WebhookResult {
  ok: boolean
  error?: string
}

interface WebhookRequest {
  url: string
  body: Record<string, unknown>
}

function hmacBase64(key: string, data: string): string {
  return createHmac('sha256', key).update(data).digest('base64')
}

export function buildDingtalkRequest(cfg: WebhookConfig, msg: WebhookMessage, nowSec: number): WebhookRequest {
  let url = cfg.url
  if (cfg.secret) {
    const sign = encodeURIComponent(hmacBase64(cfg.secret, `${nowSec}\n${cfg.secret}`))
    url += `${url.includes('?') ? '&' : '?'}timestamp=${nowSec}&sign=${sign}`
  }
  return {
    url,
    body: { msgtype: 'markdown', markdown: { title: msg.title, text: `### ${msg.title}\n\n${msg.body}` } }
  }
}

export function buildFeishuRequest(cfg: WebhookConfig, msg: WebhookMessage, nowSec: number): WebhookRequest {
  const body: Record<string, unknown> = {
    msg_type: 'interactive',
    card: {
      header: {
        title: { tag: 'plain_text', content: msg.title },
        template: msg.level === 'strong' ? 'red' : 'blue'
      },
      elements: [{ tag: 'markdown', content: msg.body }]
    }
  }
  if (cfg.secret) {
    body.timestamp = String(nowSec)
    body.sign = hmacBase64(`${nowSec}\n${cfg.secret}`, '')
  }
  return { url: cfg.url, body }
}

export function buildWecomRequest(cfg: WebhookConfig, msg: WebhookMessage): WebhookRequest {
  return {
    url: cfg.url,
    body: { msgtype: 'markdown', markdown: { content: `### ${msg.title}\n${msg.body}` } }
  }
}

export async function sendWebhook(
  cfg: WebhookConfig,
  msg: WebhookMessage,
  deps: { fetchImpl?: typeof fetch; nowSec?: number } = {}
): Promise<WebhookResult> {
  if (!cfg.type || !cfg.url) return { ok: false, error: 'Webhook 未配置' }
  const fetchImpl = deps.fetchImpl ?? fetch
  const nowSec = deps.nowSec ?? Math.floor(Date.now() / 1000)
  const req =
    cfg.type === 'dingtalk'
      ? buildDingtalkRequest(cfg, msg, nowSec)
      : cfg.type === 'feishu'
        ? buildFeishuRequest(cfg, msg, nowSec)
        : buildWecomRequest(cfg, msg)
  let lastErr = ''
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetchImpl(req.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(req.body)
      })
      if (res.ok) {
        const data = (await res.json().catch(() => null)) as Record<string, unknown> | null
        const code = Number(data?.errcode ?? data?.code ?? 0)
        if (code === 0) return { ok: true }
        lastErr = `返回错误 code=${code} msg=${String(data?.errmsg ?? data?.msg ?? '')}`
      } else {
        lastErr = `HTTP ${res.status}`
      }
    } catch (e) {
      lastErr = e instanceof Error ? e.message : String(e)
    }
    if (attempt < 2) await new Promise((r) => setTimeout(r, 500 * 2 ** attempt))
  }
  return { ok: false, error: lastErr || '发送失败' }
}
