import { execFile } from 'node:child_process'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { HookServer, type HookMessage } from '../../src/main/monitor/hookServer'

const reporter = path.resolve('resources/hook-reporter.cjs')

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function waitFor(pred: () => boolean, timeout = 4000): Promise<void> {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    if (pred()) return
    await sleep(25)
  }
  throw new Error('waitFor timed out')
}

function runReporter(
  args: string[],
  env: NodeJS.ProcessEnv,
  stdin?: string
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = execFile(process.execPath, [reporter, ...args], { env }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : 1) : 0
      resolve({ code, stdout, stderr })
    })
    if (stdin !== undefined) {
      child.stdin?.end(stdin)
    } else {
      child.stdin?.end()
    }
  })
}

function runReporterWithOpenStdin(
  args: string[],
  env: NodeJS.ProcessEnv
): Promise<{ code: number; elapsed: number }> {
  return new Promise((resolve) => {
    const start = Date.now()
    execFile(process.execPath, [reporter, ...args], { env }, (err) => {
      const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : 1) : 0
      resolve({ code, elapsed: Date.now() - start })
    })
  })
}

function cleanEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env }
  delete env.AGENT_PANEL_TASK_ID
  delete env.AGENT_PANEL_HOOK_URL
  delete env.AGENT_PANEL_HOOK_TOKEN
  return env
}

describe('HookServer', () => {
  const servers: HookServer[] = []
  const messages: HookMessage[] = []

  function createServer(): HookServer {
    const server = new HookServer((msg) => messages.push(msg))
    servers.push(server)
    return server
  }

  afterEach(async () => {
    for (const s of servers.splice(0)) await s.stop()
    messages.length = 0
  })

  it('listens on 127.0.0.1 and rejects wrong token with 401', async () => {
    const server = createServer()
    const url = await server.start()
    expect(server.url).toBe(url)
    expect(server.url.startsWith('http://127.0.0.1:')).toBe(true)

    const res = await fetch(server.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ taskId: 't1', token: 'wrong-token', source: 'claude', payload: {} })
    })
    expect(res.status).toBe(401)
    await sleep(100)
    expect(messages).toEqual([])
  })

  it('accepts a valid hook message with 204 and invokes callback', async () => {
    const server = createServer()
    await server.start()

    const payload = { hook_event_name: 'Stop', session_id: 's1' }
    const res = await fetch(server.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ taskId: 't1', token: server.token, source: 'claude', payload })
    })
    expect(res.status).toBe(204)
    await waitFor(() => messages.length === 1)
    expect(messages[0]).toEqual({ taskId: 't1', source: 'claude', payload })
  })

  it('receives claude events from the reporter script via stdin', async () => {
    const server = createServer()
    await server.start()

    const payload = { hook_event_name: 'Stop', session_id: 's1' }
    const env = {
      ...cleanEnv(),
      AGENT_PANEL_TASK_ID: 'task-claude',
      AGENT_PANEL_HOOK_URL: server.url,
      AGENT_PANEL_HOOK_TOKEN: server.token
    }
    const result = await runReporter(['claude'], env, JSON.stringify(payload))
    expect(result.code).toBe(0)

    await waitFor(() => messages.length === 1)
    expect(messages[0]).toEqual({ taskId: 'task-claude', source: 'claude', payload })
  })

  it('receives codex events from the reporter script via argv', async () => {
    const server = createServer()
    await server.start()

    const payload = { type: 'agent-turn-complete', 'thread-id': 'th1' }
    const env = {
      ...cleanEnv(),
      AGENT_PANEL_TASK_ID: 'task-codex',
      AGENT_PANEL_HOOK_URL: server.url,
      AGENT_PANEL_HOOK_TOKEN: server.token
    }
    const result = await runReporter(['codex', JSON.stringify(payload)], env)
    expect(result.code).toBe(0)

    await waitFor(() => messages.length === 1)
    expect(messages[0]).toEqual({ taskId: 'task-codex', source: 'codex', payload })
  })

  it('finds the codex JSON payload even when other args precede it', async () => {
    const server = createServer()
    await server.start()

    const payload = { type: 'agent-turn-complete', 'thread-id': 'th2' }
    const env = {
      ...cleanEnv(),
      AGENT_PANEL_TASK_ID: 'task-codex-2',
      AGENT_PANEL_HOOK_URL: server.url,
      AGENT_PANEL_HOOK_TOKEN: server.token
    }
    const result = await runReporter(['codex', '--extra', JSON.stringify(payload)], env)
    expect(result.code).toBe(0)

    await waitFor(() => messages.length === 1)
    expect(messages[0]).toEqual({ taskId: 'task-codex-2', source: 'codex', payload })
  })

  it('finds the codex object payload skipping trailing scalar and array args', async () => {
    const server = createServer()
    await server.start()

    const payload = { type: 'agent-turn-complete', 'thread-id': 'th3' }
    const env = {
      ...cleanEnv(),
      AGENT_PANEL_TASK_ID: 'task-codex-3',
      AGENT_PANEL_HOOK_URL: server.url,
      AGENT_PANEL_HOOK_TOKEN: server.token
    }
    const result = await runReporter(['codex', '--extra', JSON.stringify(payload), '2', '[1,2]'], env)
    expect(result.code).toBe(0)

    await waitFor(() => messages.length === 1)
    expect(messages[0]).toEqual({ taskId: 'task-codex-3', source: 'codex', payload })
  })

  it('exits 0 within the watchdog window when stdin never closes', async () => {
    const server = createServer()
    await server.start()

    const env = {
      ...cleanEnv(),
      AGENT_PANEL_TASK_ID: 'task-hang',
      AGENT_PANEL_HOOK_URL: server.url,
      AGENT_PANEL_HOOK_TOKEN: server.token
    }
    const { code, elapsed } = await runReporterWithOpenStdin(['claude'], env)
    expect(code).toBe(0)
    expect(elapsed).toBeLessThan(2500)
    await sleep(100)
    expect(messages).toEqual([])
  })

  it('slims a large claude payload before reporting it', async () => {
    const server = createServer()
    await server.start()

    const payload = {
      hook_event_name: 'PostToolUse',
      session_id: 's-large',
      tool_name: 'Bash',
      big: 'x'.repeat(1500 * 1024)
    }
    const env = {
      ...cleanEnv(),
      AGENT_PANEL_TASK_ID: 'task-large',
      AGENT_PANEL_HOOK_URL: server.url,
      AGENT_PANEL_HOOK_TOKEN: server.token
    }
    const result = await runReporter(['claude'], env, JSON.stringify(payload))
    expect(result.code).toBe(0)

    await waitFor(() => messages.length === 1)
    expect(messages[0].taskId).toBe('task-large')
    expect(messages[0].source).toBe('claude')
    expect(messages[0].payload).toEqual({
      hook_event_name: 'PostToolUse',
      session_id: 's-large',
      tool_name: 'Bash'
    })
  })

  it('stops buffering claude stdin after 2 MiB and still reports', async () => {
    const server = createServer()
    await server.start()

    const payload = { hook_event_name: 'Stop', big: 'x'.repeat(2.5 * 1024 * 1024) }
    const env = {
      ...cleanEnv(),
      AGENT_PANEL_TASK_ID: 'task-stdin-cap',
      AGENT_PANEL_HOOK_URL: server.url,
      AGENT_PANEL_HOOK_TOKEN: server.token
    }
    const result = await runReporter(['claude'], env, JSON.stringify(payload))
    expect(result.code).toBe(0)

    await waitFor(() => messages.length === 1)
    expect(messages[0]).toEqual({ taskId: 'task-stdin-cap', source: 'claude', payload: {} })
  })

  it('reporter silently exits 0 when env vars are missing', async () => {
    const server = createServer()
    await server.start()
    const before = messages.length

    const result = await runReporter(['claude'], cleanEnv(), JSON.stringify({ hook_event_name: 'Stop' }))
    expect(result.code).toBe(0)

    await sleep(200)
    expect(messages.length).toBe(before)
  })

  it('rejects malformed JSON with 400 and unknown routes/methods with 404', async () => {
    const server = createServer()
    await server.start()

    const badJson = await fetch(server.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{not-json'
    })
    expect(badJson.status).toBe(400)

    const wrongPath = await fetch(server.url.replace('/hook', '/other'), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: server.token, taskId: 't', source: 'claude', payload: {} })
    })
    expect(wrongPath.status).toBe(404)

    const getReq = await fetch(server.url, { method: 'GET' })
    expect(getReq.status).toBe(404)

    await sleep(100)
    expect(messages).toEqual([])
  })

  it('drops oversized bodies without invoking the callback', async () => {
    const server = createServer()
    await server.start()

    const big = JSON.stringify({
      token: server.token,
      taskId: 't-big',
      source: 'claude',
      payload: { data: 'x'.repeat(1024 * 1024 + 64) }
    })
    const res = await fetch(server.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: big
    })
    expect(res.status).toBe(413)

    await sleep(200)
    expect(messages).toEqual([])
  })

  it('accepts a body of exactly 1 MiB', async () => {
    const server = createServer()
    await server.start()

    const body: { token: string; taskId: string; source: 'claude'; payload: { hook_event_name: string; data: string } } = {
      token: server.token,
      taskId: 't-1mb',
      source: 'claude',
      payload: { hook_event_name: 'Stop', data: '' }
    }
    const overhead = Buffer.byteLength(JSON.stringify(body))
    body.payload.data = 'x'.repeat(1024 * 1024 - overhead)
    const raw = JSON.stringify(body)
    expect(Buffer.byteLength(raw)).toBe(1024 * 1024)

    const res = await fetch(server.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: raw
    })
    expect(res.status).toBe(204)
    await waitFor(() => messages.length === 1)
    expect(messages[0].payload.hook_event_name).toBe('Stop')
    expect(messages[0].payload.data).toHaveLength(body.payload.data.length)
  })

  it('rejects empty taskId with 400', async () => {
    const server = createServer()
    await server.start()

    const res = await fetch(server.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: server.token, taskId: '', source: 'claude', payload: {} })
    })
    expect(res.status).toBe(400)
    await sleep(100)
    expect(messages).toEqual([])
  })

  it('clears url and stops accepting requests after stop()', async () => {
    const server = createServer()
    const url = await server.start()
    await server.stop()
    expect(server.url).toBe('')

    await expect(
      fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token: server.token, taskId: 't', source: 'claude', payload: {} })
      })
    ).rejects.toThrow()
  })

  it('does not accept paths that only share the /hook prefix', async () => {
    const server = createServer()
    await server.start()

    const res = await fetch(server.url.replace('/hook', '/hook-other'), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: server.token, taskId: 't', source: 'claude', payload: {} })
    })
    expect(res.status).toBe(404)
    await sleep(100)
    expect(messages).toEqual([])
  })

  it('normalizes non-object payloads (arrays) to an empty object', async () => {
    const server = createServer()
    await server.start()

    const res = await fetch(server.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: server.token, taskId: 't-arr', source: 'codex', payload: [1, 2] })
    })
    expect(res.status).toBe(204)
    await waitFor(() => messages.length === 1)
    expect(messages[0]).toEqual({ taskId: 't-arr', source: 'codex', payload: {} })
  })

  it('contains exceptions thrown by the message callback', async () => {
    const throwing = new HookServer(() => {
      throw new Error('boom')
    })
    servers.push(throwing)
    await throwing.start()

    const res = await fetch(throwing.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: throwing.token, taskId: 't', source: 'claude', payload: {} })
    })
    expect(res.status).toBe(204)

    const after = await fetch(throwing.url, { method: 'GET' })
    expect(after.status).toBe(404)
  })
})
