import http from 'node:http'
import { randomBytes } from 'node:crypto'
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
      if (req.method !== 'POST' || !req.url?.startsWith('/hook')) {
        res.writeHead(404).end()
        return
      }
      const chunks: Buffer[] = []
      let size = 0
      req.on('error', () => {})
      req.on('data', (c: Buffer) => {
        size += c.length
        if (size > MAX_BODY) {
          req.destroy()
          return
        }
        chunks.push(c)
      })
      req.on('end', () => {
        if (size > MAX_BODY) return
        try {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>
          if (body.token !== this.token) {
            res.writeHead(401).end()
            return
          }
          if (typeof body.taskId !== 'string' || (body.source !== 'claude' && body.source !== 'codex')) {
            res.writeHead(400).end()
            return
          }
          res.writeHead(204).end()
          this.onMessage({
            taskId: body.taskId,
            source: body.source,
            payload: (body.payload && typeof body.payload === 'object' ? body.payload : {}) as Record<string, unknown>
          })
        } catch {
          res.writeHead(400).end()
        }
      })
    })
  }

  get url(): string {
    return this._url
  }

  start(): Promise<string> {
    return new Promise((resolve, reject) => {
      this.server.once('error', reject)
      this.server.listen(0, '127.0.0.1', () => {
        const { port } = this.server.address() as AddressInfo
        this._url = `http://127.0.0.1:${port}/hook`
        resolve(this._url)
      })
    })
  }

  stop(): Promise<void> {
    return new Promise((resolve) => this.server.close(() => resolve()))
  }
}
