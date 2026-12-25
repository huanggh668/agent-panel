#!/usr/bin/env node
const http = require('node:http')

async function readStdin() {
  const chunks = []
  for await (const c of process.stdin) chunks.push(c)
  return Buffer.concat(chunks).toString('utf8')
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
      // notify 协议未实测：JSON 可能位于 argv 末位并伴随其它参数，倒序找第一个可解析的 JSON
      for (const arg of process.argv.slice(3).reverse()) {
        try {
          payload = JSON.parse(arg)
          break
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
  const body = JSON.stringify({ taskId, token, source, payload })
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

main()
  .catch(() => {})
  .finally(() => process.exit(0))
