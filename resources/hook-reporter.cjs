#!/usr/bin/env node
const http = require('node:http')

const TOTAL_TIMEOUT_MS = 2000
const MAX_STDIN_BYTES = 2 * 1024 * 1024
const MAX_SEND_BYTES = 900 * 1024
const MAX_FIELD_CHARS = 4096

const CLAUDE_KEYS = ['hook_event_name', 'session_id', 'notification_type', 'tool_name', 'cwd', 'reason']
const CODEX_KEYS = ['type', 'thread-id', 'turn-id']

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

async function readStdin() {
  const chunks = []
  let size = 0
  let truncated = false
  for await (const c of process.stdin) {
    if (truncated) continue
    size += c.length
    if (size > MAX_STDIN_BYTES) {
      truncated = true
      chunks.length = 0
      continue
    }
    chunks.push(c)
  }
  if (truncated) return ''
  return Buffer.concat(chunks).toString('utf8')
}

function slimPayload(payload, source) {
  const out = {}
  if (!isPlainObject(payload)) return out
  const keys = source === 'codex' ? CODEX_KEYS : CLAUDE_KEYS
  for (const k of keys) {
    if (!Object.prototype.hasOwnProperty.call(payload, k)) continue
    const v = payload[k]
    if (typeof v === 'string') out[k] = v.length > MAX_FIELD_CHARS ? v.slice(0, MAX_FIELD_CHARS) : v
    else if (typeof v === 'number' || typeof v === 'boolean' || v === null) out[k] = v
  }
  return out
}

async function main() {
  const taskId = process.env.AGENT_PANEL_TASK_ID
  const url = process.env.AGENT_PANEL_HOOK_URL
  const token = process.env.AGENT_PANEL_HOOK_TOKEN
  if (!taskId || !url || !token) return
  const source = process.argv[2] === 'codex' ? 'codex' : 'claude'
  let payload = {}
  try {
    if (source === 'codex') {
      // notify 协议未实测：JSON 可能位于 argv 末位并伴随其它参数，倒序找第一个对象 JSON
      for (const arg of process.argv.slice(3).reverse()) {
        try {
          const parsed = JSON.parse(arg)
          if (isPlainObject(parsed)) {
            payload = parsed
            break
          }
        } catch {
          // 不是 JSON，继续尝试更早的参数
        }
      }
    } else {
      const raw = await readStdin()
      payload = raw.trim() ? JSON.parse(raw) : {}
    }
  } catch {
    payload = {}
  }
  if (!isPlainObject(payload)) payload = {}
  let body = JSON.stringify({ taskId, token, source, payload })
  if (Buffer.byteLength(body) > MAX_SEND_BYTES) {
    body = JSON.stringify({ taskId, token, source, payload: slimPayload(payload, source) })
  }
  const u = new URL(url)
  await new Promise((resolve) => {
    const req = http.request(
      {
        hostname: u.hostname,
        port: u.port,
        path: u.pathname,
        method: 'POST',
        headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) },
        timeout: 1500
      },
      (res) => {
        res.resume()
        res.on('end', resolve)
      }
    )
    req.on('error', resolve)
    req.on('timeout', () => {
      req.destroy()
      resolve()
    })
    req.end(body)
  })
}

const watchdog = setTimeout(() => process.exit(0), TOTAL_TIMEOUT_MS)

main()
  .catch(() => {})
  .finally(() => {
    clearTimeout(watchdog)
    process.exit(0)
  })
