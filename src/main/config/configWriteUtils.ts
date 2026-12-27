import fs from 'node:fs'
import path from 'node:path'
import { parse as parseTomlText } from 'smol-toml'

// ---------------------------------------------------------------------------
// 备份与恢复
// ---------------------------------------------------------------------------

export interface BackupFile {
  name: string
  original: string
  existed: boolean
}

export interface BackupResult {
  dir: string
  files: BackupFile[]
}

export interface RestoreFailure {
  name: string
  error: string
}

export function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function chmodQuiet(target: string, mode: number): void {
  if (process.platform === 'win32') return
  try {
    fs.chmodSync(target, mode)
  } catch {
    // 权限限制属于尽力而为
  }
}

function createUniqueBackupDir(backupRoot: string, now: number): string {
  fs.mkdirSync(backupRoot, { recursive: true })
  let index = 0
  for (;;) {
    const suffix = index === 0 ? '' : `-${index}`
    const dir = path.join(backupRoot, `config-${now}${suffix}`)
    try {
      // 非 recursive 创建是原子的：目录已存在时得到 EEXIST，从而避免复用旧备份目录
      fs.mkdirSync(dir)
      return dir
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
      index += 1
    }
  }
}

export function backupFiles(
  files: { name: string; path: string }[],
  backupRoot: string,
  now: number
): BackupResult {
  const dir = createUniqueBackupDir(backupRoot, now)
  chmodQuiet(dir, 0o700)
  const entries: BackupFile[] = []
  try {
    for (const f of files) {
      const existed = fs.existsSync(f.path)
      if (existed) {
        const dest = path.join(dir, f.name)
        fs.mkdirSync(path.dirname(dest), { recursive: true })
        fs.copyFileSync(f.path, dest)
        chmodQuiet(dest, 0o600)
      }
      entries.push({ name: f.name, original: f.path, existed })
    }
  } catch (err) {
    try {
      fs.rmSync(dir, { recursive: true, force: true })
    } catch {
      // 清理失败不掩盖原始错误
    }
    throw err
  }
  return { dir, files: entries }
}

/** 尽力恢复所有备份文件，返回无法恢复的文件列表。 */
export function restoreBackups(backup: BackupResult): RestoreFailure[] {
  const failures: RestoreFailure[] = []
  for (const f of backup.files) {
    const copy = path.join(backup.dir, f.name)
    try {
      if (f.existed) {
        if (!fs.existsSync(copy)) throw new Error('备份文件不存在')
        fs.mkdirSync(path.dirname(f.original), { recursive: true })
        fs.copyFileSync(copy, f.original)
      } else if (fs.existsSync(f.original)) {
        fs.rmSync(f.original, { force: true })
      }
    } catch (err) {
      failures.push({ name: f.name, error: errMessage(err) })
    }
  }
  return failures
}

// ---------------------------------------------------------------------------
// 通用工具
// ---------------------------------------------------------------------------

export function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (!v || typeof v !== 'object' || Array.isArray(v) || v instanceof Date) return false
  const proto = Object.getPrototypeOf(v)
  return proto === Object.prototype || proto === null
}

export function defineOwn(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true })
}

export function cloneValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(cloneValue)
  if (isPlainObject(value)) return deepMerge({}, value)
  return value
}

/**
 * 深度合并两个 plain object：
 * - 双方都是 plain object 时递归按键合并；
 * - 数组与标量整体替换；
 * - 其它键（含 __proto__ 之类的特殊键名）通过 defineProperty 安全写入。
 */
export function deepMerge(
  existing: Record<string, unknown>,
  provider: Record<string, unknown>
): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(existing)) {
    defineOwn(out, key, cloneValue(value))
  }
  for (const [key, value] of Object.entries(provider)) {
    const prev = Object.prototype.hasOwnProperty.call(out, key) ? out[key] : undefined
    if (isPlainObject(prev) && isPlainObject(value)) {
      defineOwn(out, key, deepMerge(prev, value))
    } else {
      defineOwn(out, key, cloneValue(value))
    }
  }
  return out
}

let tmpCounter = 0

/** 同目录临时文件 + rename，避免写入中途崩溃导致文件损坏 */
export function writeAtomic(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  tmpCounter += 1
  const tmp = path.join(
    path.dirname(file),
    `.${path.basename(file)}.tmp-${process.pid}-${tmpCounter}-${Math.random().toString(36).slice(2)}`
  )
  try {
    fs.writeFileSync(tmp, content, 'utf8')
    fs.renameSync(tmp, file)
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true })
    } catch {
      // ignore cleanup failure
    }
    throw err
  }
}

export function parseJsonObjectText(raw: string, label: string): Record<string, unknown> {
  const text = raw.replace(/^\uFEFF/, '')
  if (!text.trim()) return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (err) {
    throw new Error(`${label} 不是合法 JSON：${errMessage(err)}`)
  }
  if (!isPlainObject(parsed)) throw new Error(`${label} 必须是 JSON 对象`)
  return parsed
}

export function readJsonObjectFile(file: string, label: string): Record<string, unknown> {
  if (!fs.existsSync(file)) return {}
  return parseJsonObjectText(fs.readFileSync(file, 'utf8'), label)
}

export function parseTomlObject(raw: string, label: string): Record<string, unknown> {
  const text = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  if (!text.trim()) return {}
  let parsed: unknown
  try {
    parsed = parseTomlText(text)
  } catch (err) {
    throw new Error(`${label} 不是合法 TOML：${errMessage(err)}`)
  }
  if (!isPlainObject(parsed)) throw new Error(`${label} 必须是 TOML 表`)
  return parsed
}

export function valuesEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a === 'number' && typeof b === 'number') {
    return Number.isNaN(a) && Number.isNaN(b)
  }
  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime()
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false
    return a.every((v, i) => valuesEqual(v, b[i]))
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const ak = Object.keys(a)
    const bk = Object.keys(b)
    if (ak.length !== bk.length) return false
    return ak.every(
      (k) => Object.prototype.hasOwnProperty.call(b, k) && valuesEqual(a[k], b[k])
    )
  }
  return false
}
