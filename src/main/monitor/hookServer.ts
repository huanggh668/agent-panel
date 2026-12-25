import http from 'node:http'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import type { AddressInfo } from 'node:net'

export interface HookMessage {
  taskId: string
  source: 'claude' | 'codex'
  payload: Record<string, unknown>
}

const MAX_BODY = 1024 * 1024

export class HookServer {
  readonly token = randomBytes(16).toString('hex')
  private server: http.Server
  private _url = ''

  constructor(private onMessage: (msg: HookMessage) => void) {
    this.server = http.createServer((req, res) => {
      const pathname = req.url?.split('?')[0]
      if (req.method !== 'POST' || pathname !== '/hook') {
        res.writeHead(404).end()
        return
      }
      const contentLength = Number(req.headers['content-length'])
      if (Number.isFinite(contentLength) && contentLength > MAX_BODY) {
        res.writeHead(413, { connection: 'close' }).end()
        req.resume()
        return
      }
      const chunks: Buffer[] = []
      let size = 0
      req.on('error', () => {})
      req.on('data', (c: Buffer) => {
        size += c.length
        if (size > MAX_BODY) {
          if (!res.headersSent) res.writeHead(413, { connection: 'close' }).end()
          req.destroy()
          return
        }
        chunks.push(c)
      })
      req.on('end', () => {
        if (size > MAX_BODY) return
        try {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>
          if (!this.isValidToken(body.token)) {
            res.writeHead(401).end()
            return
          }
          if (
            typeof body.taskId !== 'string' ||
            body.taskId.trim() === '' ||
            (body.source !== 'claude' && body.source !== 'codex')
          ) {
            res.writeHead(400).end()
            return
          }
          const rawPayload = body.payload
          const payload =
            rawPayload && typeof rawPayload === 'object' && !Array.isArray(rawPayload)
              ? (rawPayload as Record<string, unknown>)
              : {}
          res.writeHead(204).end()
          try {
            this.onMessage({ taskId: body.taskId, source: body.source, payload })
          } catch (err) {
            console.error('[HookServer] onMessage handler failed:', err)
          }
        } catch {
          if (!res.headersSent) res.writeHead(400).end()
        }
      })
    })
  }

  private isValidToken(token: unknown): boolean {
    if (typeof token !== 'string') return false
    const a = createHash('sha256').update(token).digest()
    const b = createHash('sha256').update(this.token).digest()
    return timingSafeEqual(a, b)
  }

  get url(): string {
    return this._url
  }

  start(): Promise<string> {
    return new Promise((resolve, reject) => {
      const onError = (err: Error) => reject(err)
      this.server.once('error', onError)
      this.server.listen(0, '127.0.0.1', () => {
        this.server.off('error', onError)
        this.server.on('error', (err) => console.error('[HookServer] server error:', err))
        const { port } = this.server.address() as AddressInfo
        this._url = `http://127.0.0.1:${port}/hook`
        resolve(this._url)
      })
    })
  }

  stop(): Promise<void> {
    this._url = ''
    if (!this.server.listening) return Promise.resolve()
    return new Promise((resolve) => {
      this.server.close(() => resolve())
      this.server.closeAllConnections()
    })
  }
}
