import fs from 'node:fs'
import { StringDecoder } from 'node:string_decoder'

const DEFAULT_CHUNK_SIZE = 256 * 1024
const DEFAULT_MAX_BYTES_PER_POLL = 4 * 1024 * 1024
const DEFAULT_MAX_LINE_CHARS = 16 * 1024 * 1024

export interface LogTailerOptions {
  /** 每次 readSync 块大小，默认 256 KiB */
  chunkSize?: number
  /** 单次 poll() 最多读取字节数，默认 4 MiB；未读完留到下次 poll */
  maxBytesPerPoll?: number
  /** 单行最大字符数，默认 16M；超限行整行丢弃，不影响后续行 */
  maxLineChars?: number
  /** true 时首次 poll 定位到当前文件末尾（恢复任务用）；调用 seek/seekToEnd 会取消该待执行状态 */
  startAtEnd?: boolean
  /** onLine 回调抛错时通知，不传则静默吞掉 */
  onError?: (err: unknown) => void
}

/**
 * 增量读取 JSONL 日志文件。
 *
 * 恢复/重挂已有日志时应使用 `startAtEnd: true` 或调用 `seekToEnd()` 跳过历史内容，
 * 避免把恢复前已处理过的日志再次回放给上层。
 */
export class LogTailer {
  private offset = 0
  private pendingStartAtEnd = false
  private partialParts: string[] = []
  private partialLen = 0
  private overflow = false
  private decoder = new StringDecoder('utf8')
  private chunkSize: number
  private maxBytesPerPoll: number
  private maxLineChars: number
  private onError?: (err: unknown) => void

  constructor(
    private filePath: string,
    private onLine: (line: string) => void,
    opts: LogTailerOptions = {}
  ) {
    this.chunkSize = opts.chunkSize ?? DEFAULT_CHUNK_SIZE
    this.maxBytesPerPoll = opts.maxBytesPerPoll ?? DEFAULT_MAX_BYTES_PER_POLL
    this.maxLineChars = opts.maxLineChars ?? DEFAULT_MAX_LINE_CHARS
    this.onError = opts.onError
    if (opts.startAtEnd) this.pendingStartAtEnd = true
  }

  /** 定位到当前文件末尾以跳过已有内容；文件不存在时归零 */
  seekToEnd(): void {
    this.pendingStartAtEnd = false
    try {
      this.offset = fs.statSync(this.filePath).size
    } catch {
      this.offset = 0
    }
    this.resetLineState()
  }

  /** 定位到指定字节偏移，非有限数按 0 处理；同时清空半行/溢出状态 */
  seek(offset: number): void {
    this.pendingStartAtEnd = false
    this.offset = Number.isFinite(offset) ? Math.max(0, Math.floor(offset)) : 0
    this.resetLineState()
  }

  reset(): void {
    this.offset = 0
    this.resetLineState()
  }

  private resetLineState(): void {
    this.partialParts = []
    this.partialLen = 0
    this.overflow = false
    this.decoder = new StringDecoder('utf8')
  }

  poll(): void {
    let stat: fs.Stats
    try { stat = fs.statSync(this.filePath) } catch { return }
    if (this.pendingStartAtEnd) {
      this.pendingStartAtEnd = false
      this.offset = stat.size
      this.resetLineState()
    }
    if (stat.size < this.offset) this.reset()
    if (stat.size === this.offset) return
    let fd: number
    try { fd = fs.openSync(this.filePath, 'r') } catch { return }
    try {
      const chunk = Buffer.allocUnsafe(Math.max(1, Math.min(this.chunkSize, this.maxBytesPerPoll)))
      let budget = this.maxBytesPerPoll
      while (this.offset < stat.size && budget > 0) {
        const toRead = Math.min(this.chunkSize, stat.size - this.offset, budget)
        const bytesRead = fs.readSync(fd, chunk, 0, toRead, this.offset)
        if (bytesRead <= 0) break
        this.offset += bytesRead
        budget -= bytesRead
        const text = this.decoder.write(chunk.subarray(0, bytesRead))
        if (text) this.consume(text)
      }
    } catch {
      // 文件在 stat 后被删除/修改：静默返回，下次 poll 再试
      return
    } finally {
      try { fs.closeSync(fd) } catch { /* ignore */ }
    }
  }

  private consume(text: string): void {
    let start = 0
    while (true) {
      const nl = text.indexOf('\n', start)
      if (nl === -1) {
        this.appendPartial(text.slice(start))
        return
      }
      const seg = text.slice(start, nl)
      const dropped = this.overflow
      this.overflow = false
      if (!dropped && this.partialLen + seg.length <= this.maxLineChars) {
        if (seg.length > 0) this.partialParts.push(seg)
        const line = this.partialParts.length === 1 ? this.partialParts[0] : this.partialParts.join('')
        this.partialParts = []
        this.partialLen = 0
        this.emit(line)
      } else {
        this.partialParts = []
        this.partialLen = 0
      }
      start = nl + 1
    }
  }

  private appendPartial(rest: string): void {
    if (rest.length === 0 || this.overflow) return
    if (this.partialLen + rest.length > this.maxLineChars) {
      this.partialParts = []
      this.partialLen = 0
      this.overflow = true
      return
    }
    this.partialParts.push(rest)
    this.partialLen += rest.length
  }

  private emit(line: string): void {
    if (!line.trim()) return
    try {
      this.onLine(line)
    } catch (err) {
      try { this.onError?.(err) } catch { /* ignore onError failures */ }
    }
  }
}
