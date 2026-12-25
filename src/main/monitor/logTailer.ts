import fs from 'node:fs'

export class LogTailer {
  private offset = 0
  private partial = ''
  constructor(private filePath: string, private onLine: (line: string) => void) {}
  reset(): void { this.offset = 0; this.partial = '' }
  poll(): void {
    let stat: fs.Stats
    try { stat = fs.statSync(this.filePath) } catch { return }
    if (stat.size < this.offset) this.reset()
    if (stat.size === this.offset) return
    const fd = fs.openSync(this.filePath, 'r')
    try {
      const buf = Buffer.alloc(stat.size - this.offset)
      fs.readSync(fd, buf, 0, buf.length, this.offset)
      this.offset = stat.size
      const text = this.partial + buf.toString('utf8')
      const lines = text.split('\n')
      this.partial = lines.pop() ?? ''
      for (const l of lines) if (l.trim()) this.onLine(l)
    } finally { fs.closeSync(fd) }
  }
}
