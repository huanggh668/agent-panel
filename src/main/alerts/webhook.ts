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

export interface WebhookRequest {
  url: string
  body: Record<string, unknown>
}

export const MAX_ATTEMPTS = 3
export const RETRY_BASE_MS = 500
export const DEFAULT_TIMEOUT_MS = 10_000

const MAX_REMOTE_MESSAGE_LENGTH = 200
const MAX_ERROR_LENGTH = 300

const defaultSleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

function hmacBase64(key: string, data: string): string {
  return createHmac('sha256', key).update(data).digest('base64')
}

function sanitizeError(raw: string): string {
  const redacted = raw
    .replace(/(https?:\/\/[^\s"'<>]*?)\?[^\s"'<>]*/gi, '$1?…')
    .replace(/\?[A-Za-z0-9_%.-]+=[^\s"'<>]*/g, '?…')
  return redacted.length > MAX_ERROR_LENGTH ? redacted.slice(0, MAX_ERROR_LENGTH) : redacted
}

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500
}

function parseBusinessCode(rawCode: unknown): number | null {
  if (typeof rawCode === 'number') return Number.isFinite(rawCode) ? rawCode : null
  if (typeof rawCode === 'string' && /^-?\d+$/.test(rawCode)) {
    const code = Number(rawCode)
    return Number.isFinite(code) ? code : null
  }
  return null
}

export function buildDingtalkRequest(cfg: WebhookConfig, msg: WebhookMessage, nowSec: number): WebhookRequest {
  let url = cfg.url
  if (cfg.secret) {
    const tsMs = nowSec * 1000
    const sign = encodeURIComponent(hmacBase64(cfg.secret, `${tsMs}\n${cfg.secret}`))
    url += `${url.includes('?') ? '&' : '?'}timestamp=${tsMs}&sign=${sign}`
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
  deps: {
    fetchImpl?: typeof fetch
    nowSec?: number
    sleep?: (ms: number) => Promise<void>
    requestTimeoutMs?: number
  } = {}
): Promise<WebhookResult> {
  if (!cfg.type || !cfg.url) return { ok: false, error: 'Webhook 未配置' }
  const fetchImpl = deps.fetchImpl ?? fetch
  const nowSec = deps.nowSec ?? Math.floor(Date.now() / 1000)
  const sleep = deps.sleep ?? defaultSleep
  const timeoutMs = deps.requestTimeoutMs ?? DEFAULT_TIMEOUT_MS
  let req: WebhookRequest
  switch (cfg.type) {
    case 'dingtalk':
      req = buildDingtalkRequest(cfg, msg, nowSec)
      break
    case 'feishu':
      req = buildFeishuRequest(cfg, msg, nowSec)
      break
    case 'wecom':
      req = buildWecomRequest(cfg, msg)
      break
    default:
      return { ok: false, error: '不支持的 Webhook 类型' }
  }

  let lastErr = ''
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    let retryable = false
    let finalError: string | undefined
    try {
      const res = await fetchImpl(req.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(req.body),
        signal: AbortSignal.timeout(timeoutMs)
      })
      if (!res.ok) {
        await res.text().catch(() => '')
        lastErr = `HTTP ${res.status}`
        retryable = isRetryableStatus(res.status)
        if (!retryable) finalError = lastErr
      } else {
        // 读取阶段的中止/网络异常向上抛出走可重试分支，只有解析失败才判定为状态不可重试
        const text = await res.text()
        let parsed: unknown = null
        try {
          parsed = JSON.parse(text)
        } catch {
          parsed = null
        }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          finalError = '响应无法解析'
        } else {
          const data = parsed as Record<string, unknown>
          const rawCode = data.errcode ?? data.code ?? data.StatusCode
          const code = parseBusinessCode(rawCode)
          if (code === null) {
            finalError = '响应无法解析'
          } else if (code === 0) {
            return { ok: true }
          } else {
            const rawMsg = data.errmsg ?? data.msg ?? data.StatusMessage
            const remoteMsg =
              rawMsg === undefined || rawMsg === null ? '' : String(rawMsg).slice(0, MAX_REMOTE_MESSAGE_LENGTH)
            finalError = `返回错误 code=${code} msg=${remoteMsg}`
          }
        }
      }
    } catch (e) {
      lastErr = e instanceof Error ? e.message : String(e)
      retryable = true
    }
    if (finalError !== undefined) return { ok: false, error: sanitizeError(finalError) }
    if (retryable && attempt < MAX_ATTEMPTS - 1) {
      await sleep(RETRY_BASE_MS * 2 ** attempt)
    }
  }
  return { ok: false, error: sanitizeError(lastErr) || '发送失败' }
}
