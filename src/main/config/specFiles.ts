import fs from 'node:fs'
import path from 'node:path'
import type { SpecFileInfo, SpecFileReadResult, SpecFileSaveResult } from '../../shared/types'
import { backupFiles, errMessage, writeAtomic } from './configWriteUtils'

const SPEC_FILE_NAMES = ['CLAUDE.md', 'AGENTS.md'] as const
const MAX_SPEC_FILE_BYTES = 256 * 1024
const MAX_PROJECT_FILES = 100
const MAX_PROJECT_DEPTH = 2
const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F-\u009F]/

export interface SpecListOptions {
  workspace: string
  homeDir: string
}

export interface SpecSaveOptions extends SpecListOptions {
  backupRoot: string
  now?: number
}

function pathKey(p: string): string {
  const resolved = path.resolve(p)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function isSafeWorkspace(workspace: unknown): workspace is string {
  return (
    typeof workspace === 'string' &&
    workspace.trim().length > 0 &&
    workspace.trim().length <= 1024 &&
    !CONTROL_CHAR_RE.test(workspace)
  )
}

function safeName(name: string): string {
  return name.replace(/[^A-Za-z0-9._-]/g, '_')
}

function makeInfo(
  fileName: string,
  scope: SpecFileInfo['scope'],
  label: string,
  filePath: string,
  description: string
): SpecFileInfo {
  let exists = false
  let sizeBytes = 0
  let updatedAt: number | null = null
  try {
    const st = fs.lstatSync(filePath)
    if (st.isFile()) {
      exists = true
      sizeBytes = st.size
      updatedAt = Math.round(st.mtimeMs)
    }
  } catch {
    // 文件尚未创建
  }
  return {
    id: filePath,
    fileName,
    scope,
    label,
    path: filePath,
    exists,
    sizeBytes,
    updatedAt,
    description
  }
}

function collectProjectEntries(workspace: string): SpecFileInfo[] {
  const out: SpecFileInfo[] = []
  const root = path.resolve(workspace)
  const walk = (dir: string, depth: number, relDir: string): void => {
    if (out.length >= MAX_PROJECT_FILES || depth > MAX_PROJECT_DEPTH) return
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    for (const entry of entries) {
      if (out.length >= MAX_PROJECT_FILES) return
      if (entry.isSymbolicLink()) continue
      if (!entry.isDirectory()) continue
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue
      const childDir = path.join(dir, entry.name)
      const childRel = relDir ? `${relDir}/${entry.name}` : entry.name
      for (const fileName of SPEC_FILE_NAMES) {
        if (out.length >= MAX_PROJECT_FILES) return
        const filePath = path.join(childDir, fileName)
        try {
          const st = fs.lstatSync(filePath)
          if (!st.isFile()) continue
        } catch {
          continue
        }
        if (out.length >= MAX_PROJECT_FILES) return
        out.push(
          makeInfo(fileName, 'project', fileName, filePath, `项目级 · ${childRel}`)
        )
      }
      if (depth < MAX_PROJECT_DEPTH) walk(childDir, depth + 1, childRel)
    }
  }
  walk(root, 1, '')
  return out
}

/** 生成规范文件允许清单：全局用户级、工作区根、项目级（最多两层子目录，最多 100 条）。 */
export function listSpecFiles(opts: SpecListOptions): SpecFileInfo[] {
  const homeDir = typeof opts.homeDir === 'string' ? opts.homeDir : ''
  if (!homeDir) return []
  const list: SpecFileInfo[] = [
    makeInfo(
      'CLAUDE.md',
      'global',
      'CLAUDE.md',
      path.join(homeDir, '.claude', 'CLAUDE.md'),
      '用户全局 · Claude Code'
    ),
    makeInfo(
      'AGENTS.md',
      'global',
      'AGENTS.md',
      path.join(homeDir, '.codex', 'AGENTS.md'),
      '用户全局 · Codex'
    )
  ]
  if (!isSafeWorkspace(opts.workspace)) return list
  const workspace = path.resolve(opts.workspace.trim())
  let isDir = false
  try {
    const st = fs.lstatSync(workspace)
    isDir = st.isDirectory() && !st.isSymbolicLink()
  } catch {
    isDir = false
  }
  list.push(
    makeInfo('CLAUDE.md', 'workspace', 'CLAUDE.md', path.join(workspace, 'CLAUDE.md'), '工作区根目录'),
    makeInfo('AGENTS.md', 'workspace', 'AGENTS.md', path.join(workspace, 'AGENTS.md'), '工作区根目录')
  )
  if (isDir) {
    for (const item of collectProjectEntries(workspace)) {
      if (!list.some((x) => pathKey(x.path) === pathKey(item.path))) list.push(item)
    }
  }
  return list
}

function findAllowed(opts: SpecListOptions, filePath: unknown): SpecFileInfo | null {
  if (typeof filePath !== 'string') return null
  const trimmed = filePath.trim()
  if (!trimmed || trimmed.length > 2048 || CONTROL_CHAR_RE.test(trimmed)) return null
  const key = pathKey(trimmed)
  return listSpecFiles(opts).find((item) => pathKey(item.path) === key) ?? null
}

export function readSpecFile(opts: SpecListOptions, filePath: unknown): SpecFileReadResult {
  const allowed = findAllowed(opts, filePath)
  if (!allowed) return { ok: false, error: '不允许访问的规范文件' }
  try {
    const st = fs.lstatSync(allowed.path)
    if (st.isSymbolicLink()) return { ok: false, error: '不支持符号链接文件' }
    if (!st.isFile()) return { ok: false, error: '目标不是普通文件' }
    if (st.size > MAX_SPEC_FILE_BYTES) return { ok: false, error: '文件超过 256 KiB 上限' }
    const content = fs.readFileSync(allowed.path, 'utf8').replace(/^\uFEFF/, '')
    return { ok: true, content }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === 'ENOENT') return { ok: true, content: '' }
    return { ok: false, error: errMessage(err) }
  }
}

export function saveSpecFile(
  opts: SpecSaveOptions,
  filePath: unknown,
  content: unknown
): SpecFileSaveResult {
  const allowed = findAllowed(opts, filePath)
  if (!allowed) return { ok: false, error: '不允许访问的规范文件' }
  if (typeof content !== 'string') return { ok: false, error: '内容必须为字符串' }
  const normalized = content.replace(/^\uFEFF/, '')
  if (Buffer.byteLength(normalized, 'utf8') > MAX_SPEC_FILE_BYTES) {
    return { ok: false, error: '内容超过 256 KiB 上限' }
  }
  const now = opts.now ?? Date.now()
  try {
    let exists = false
    try {
      const st = fs.lstatSync(allowed.path)
      if (st.isSymbolicLink()) return { ok: false, error: '不支持符号链接文件' }
      exists = st.isFile()
    } catch {
      exists = false
    }
    let backupPath: string | undefined
    if (allowed.scope === 'global' && exists) {
      const backup = backupFiles(
        [{ name: `${safeName(path.basename(path.dirname(allowed.path)))}-${allowed.fileName}`, path: allowed.path }],
        opts.backupRoot,
        now
      )
      backupPath = backup.dir
    }
    writeAtomic(allowed.path, normalized)
    return { ok: true, savedAt: now, backupPath }
  } catch (err) {
    return { ok: false, error: errMessage(err) }
  }
}
