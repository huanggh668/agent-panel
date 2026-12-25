import fs from 'node:fs'
import { StringDecoder } from 'node:string_decoder'

const DEFAULT_CHUNK_SIZE = 256 * 1024

export class LogTailer {
  private offset = 0
  private partial = ''
  private decoder = new StringDecoder('utf8')
  constructor(
    private filePath: string,
    private onLine: (line: string) => void,
    private chunkSize = DEFAULT_CHUNK_SIZE
  ) {}
  reset(): void {
    this.offset = 0
    this.partial = ''
    this.decoder = new StringDecoder('utf8')
  }
  poll(): void {
    let stat: fs.Stats
    try { stat = fs.statSync(this.filePath) } catch { return }
    if (stat.size < this.offset) this.reset()
    if (stat.size === this.offset) return
    const fd = fs.openSync(this.filePath, 'r')
    try {
      const chunk = Buffer.allocUnsafe(this.chunkSize)
      while (this.offset < stat.size) {
        const toRead = Math.min(this.chunkSize, stat.size - this.offset)
        const bytesRead = fs.readSync(fd, chunk, 0, toRead, this.offset)
        if (bytesRead === 0) break
        this.offset += bytesRead
        const text = this.decoder.write(chunk.subarray(0, bytesRead))
        if (text) this.consume(text)
      }
    } finally { fs.closeSync(fd) }
  }
  private consume(text: string): void {
    const combined = this.partial + text
    const lines = combined.split('\n')
    this.partial = lines.pop() ?? ''
    for (const l of lines) if (l.trim()) this.onLine(l)
  }
}
