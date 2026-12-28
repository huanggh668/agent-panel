import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { AdoptDropPayload, AdoptDropResult, ExternalSessionInfo } from '../../shared/types'
import { resolvePiAgentDir } from '../skills/skillScanner'

export const EXTERNAL_IDLE_THRESHOLD_MS = 60_000
export const MAX_EXTERNAL_SESSIONS_PER_AGENT = 30
const MAX_METADATA_READ_BYTES = 256 * 1024
const MAX_TITLE_LENGTH = 60
const MAX_MODEL_LENGTH = 200
const MAX_WORKDIR_LENGTH = 1024
const MAX_DROP_PATHS = 20
const MAX_DROP_TEXT_LENGTH = 4096
const SAFE_SESSION_ID_RE = /^[A-Za-z0-9._-]{1,128}$/

export type AdoptableAgent = 'claude' | 'codex' | 'pi'
export const ADOPTABLE_AGENTS: readonly AdoptableAgent[] = ['claude', 'codex', 'pi']

export function isAdoptableAgent(v: unknown): v is AdoptableAgent {
  return v === 'claude' || v === 'codex' || v === 'pi'
}

export function isSafeSessionId(id: unknown): id is string {
  return typeof id === 'string' && id !== '.' && id !== '..' && SAFE_SESSION_ID_RE.test(id)
}

export interface ExternalDiscoveryOptions {
  homeDir: string
  env?: NodeJS.ProcessEnv
  piAgentDir?: string
  now?: number
  idleThresholdMs?: number
  limitPerAgent?: number
}

export interface ExternalAdoptOptions {
  homeDir: string
  env?: NodeJS.ProcessEnv
  piAgentDir?: string
  now?: number
  idleThresholdMs?: number
}

function normalizePath(p: string): string {
  const resolved = path.resolve(p)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

/** candidate 是否位于 root 之下（allowEqual 为 true 时允许相等）。 */
export function isPathInside(root: string, candidate: string, allowEqual = false): boolean {
  const r = normalizePath(root)
  const c = normalizePath(candidate)
  if (c === r) return allowEqual
  return c.startsWith(r + path.sep)
}

export function externalSessionRoot(
  agent: AdoptableAgent,
  homeDir: string,
  env: NodeJS.ProcessEnv = process.env,
  piAgentDir?: string
): string {
  if (agent === 'claude') return path.join(homeDir, '.claude', 'projects')
  if (agent === 'codex') return path.join(homeDir, '.codex', 'sessions')
  return path.join(piAgentDir ?? resolvePiAgentDir(homeDir, env), 'sessions')
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

function cleanText(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  return raw
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function clipTitle(raw: string): string {
  const text = cleanText(raw)
  if (!text) return ''
  return text.length > MAX_TITLE_LENGTH ? `${text.slice(0, MAX_TITLE_LENGTH - 1)}…` : text
}

function clipModel(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const text = cleanText(raw)
  if (!text) return null
  return text.length > MAX_MODEL_LENGTH ? text.slice(0, MAX_MODEL_LENGTH) : text
}

function contentText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const block of content) {
    if (typeof block === 'string') {
      parts.push(block)
    } else if (isPlainObject(block)) {
      const type = block.type
      if ((type === 'text' || type === 'input_text' || type === 'output_text') && typeof block.text === 'string') {
        parts.push(block.text)
      }
    }
  }
  return parts.join(' ')
}

function readPrefixLines(file: string, maxBytes: number): string[] {
  const fd = fs.openSync(file, 'r')
  try {
    const size = fs.fstatSync(fd).size
    const len = Math.min(Math.max(0, size), maxBytes)
    if (len <= 0) return []
    const buf = Buffer.alloc(len)
    const n = fs.readSync(fd, buf, 0, len, 0)
    let text = buf.subarray(0, n).toString('utf8')
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1)
    const lines = text.split(/\r?\n/)
    if (n === maxBytes && size > maxBytes) lines.pop()
    return lines
  } finally {
    fs.closeSync(fd)
  }
}

function parseJsonLine(line: string): Record<string, unknown> | null {
  const trimmed = line.trim()
  if (!trimmed) return null
  try {
    const o: unknown = JSON.parse(trimmed)
    return isPlainObject(o) ? o : null
  } catch {
    return null
  }
}

interface ParsedMeta {
  sessionId: string
  workdir: string
  title: string
  model: string | null
}

function parseClaudeMeta(file: string, lines: string[]): ParsedMeta | null {
  const stem = path.basename(file).replace(/\.jsonl$/i, '')
  if (!isSafeSessionId(stem)) return null
  let cwd = ''
  let title = ''
  let model: string | null = null
  for (const line of lines) {
    const o = parseJsonLine(line)
    if (!o) continue
    if (!cwd && typeof o.cwd === 'string' && o.cwd.trim()) cwd = o.cwd.trim()
    if (!title && o.type === 'summary' && typeof o.summary === 'string') {
      const t = clipTitle(o.summary)
      if (t) title = t
    }
    if (o.type === 'user' && !title && !o.isMeta) {
      const msg = isPlainObject(o.message) ? o.message : null
      const t = clipTitle(contentText(msg?.content ?? o.content))
      if (t && !t.startsWith('<')) title = t
    }
    if (o.type === 'assistant') {
      const msg = isPlainObject(o.message) ? o.message : null
      const m = clipModel(msg?.model)
      if (m) model = m
    }
  }
  if (!cwd || cwd.length > MAX_WORKDIR_LENGTH) return null
  return { sessionId: stem, workdir: cwd, title: title || `Claude 会话 ${stem.slice(0, 8)}`, model }
}

function isNoiseUserText(raw: unknown): boolean {
  const text = cleanText(contentText(raw))
  if (!text) return true
  if (/^<(environment_context|user_instructions|permissions|app-context|system|developer)\b/i.test(text)) return true
  if (/^#\s*AGENTS\.md/i.test(text)) return true
  if (/^AGENTS\.md instructions/i.test(text)) return true
  return false
}

function parseCodexMeta(file: string, lines: string[]): ParsedMeta | null {
  let id = ''
  let cwd = ''
  let eventTitle = ''
  let responseTitle = ''
  let model: string | null = null
  let sawHeader = false
  for (let i = 0; i < lines.length; i++) {
    const o = parseJsonLine(lines[i])
    if (!o) continue
    const p = isPlainObject(o.payload) ? o.payload : null
    if (i === 0) {
      if (o.type !== 'session_meta' || !p) return null
      sawHeader = true
      id =
        typeof p.id === 'string' && isSafeSessionId(p.id)
          ? p.id
          : typeof p.session_id === 'string' && isSafeSessionId(p.session_id)
            ? p.session_id
            : ''
      if (typeof p.cwd === 'string') cwd = p.cwd.trim()
      if (!model) model = clipModel(p.model)
      continue
    }
    if (!p) continue
    if (o.type === 'turn_context' && !model) {
      const m = clipModel(p.model)
      if (m) model = m
    } else if (o.type === 'event_msg') {
      if (p.type === 'thread_settings_applied' && isPlainObject(p.thread_settings)) {
        const m = clipModel(p.thread_settings.model)
        if (m) model = m
      }
      if (!eventTitle && p.type === 'user_message') {
        const raw = p.message ?? p.text ?? p.content
        if (!isNoiseUserText(raw)) {
          const t = clipTitle(contentText(raw))
          if (t) eventTitle = t
        }
      }
    } else if (!responseTitle && o.type === 'response_item') {
      if (p.type === 'message' && p.role === 'user') {
        if (!isNoiseUserText(p.content)) {
          const t = clipTitle(contentText(p.content))
          if (t) responseTitle = t
        }
      }
    }
  }
  if (!sawHeader || !id || !cwd || cwd.length > MAX_WORKDIR_LENGTH) return null
  const title = eventTitle || responseTitle
  return { sessionId: id, workdir: cwd, title: title || `Codex 会话 ${id.slice(0, 8)}`, model }
}

function parsePiMeta(file: string, lines: string[]): ParsedMeta | null {
  let id = ''
  let cwd = ''
  let title = ''
  let model: string | null = null
  let sawHeader = false
  for (const line of lines) {
    const o = parseJsonLine(line)
    if (!o) continue
    if (!sawHeader) {
      // 真实 omp 会话可能以 title 行开头，找到首个 type=session 的行作为头部
      if (o.type === 'session') {
        sawHeader = true
        if (typeof o.id === 'string' && isSafeSessionId(o.id)) id = o.id
        if (typeof o.cwd === 'string') cwd = o.cwd.trim()
      }
      continue
    }
    if (o.type === 'model_change') {
      const m = clipModel(o.model ?? o.modelId)
      if (m) model = m
      continue
    }
    if (o.type === 'message' && isPlainObject(o.message)) {
      const role = o.message.role
      if (role === 'user' && !title) {
        const t = clipTitle(contentText(o.message.content))
        if (t) title = t
      }
      if (role === 'assistant') {
        const m = clipModel(o.message.model)
        if (m) model = m
      }
    }
  }
  if (!sawHeader) return null
  if (!id) {
    const stem = path.basename(file).replace(/\.jsonl$/i, '')
    const idx = stem.lastIndexOf('_')
    const suffix = idx >= 0 ? stem.slice(idx + 1) : stem
    if (isSafeSessionId(suffix)) id = suffix
  }
  if (!id || !cwd || cwd.length > MAX_WORKDIR_LENGTH) return null
  return { sessionId: id, workdir: cwd, title: title || `Pi 会话 ${id.slice(0, 8)}`, model }
}

function parseMeta(agent: AdoptableAgent, file: string): ParsedMeta | null {
  let lines: string[]
  try {
    lines = readPrefixLines(file, MAX_METADATA_READ_BYTES)
  } catch {
    return null
  }
  if (lines.length === 0) return null
  if (agent === 'claude') return parseClaudeMeta(file, lines)
  if (agent === 'codex') return parseCodexMeta(file, lines)
  return parsePiMeta(file, lines)
}

/** 文件是否属于某 Agent 的标准会话目录（Claude 只接受 projects/<project>/<id>.jsonl）。 */
export function fileBelongsToAgent(agent: AdoptableAgent, filePath: string, opts: ExternalAdoptOptions): boolean {
  const root = externalSessionRoot(agent, opts.homeDir, opts.env, opts.piAgentDir)
  const resolved = path.resolve(filePath)
  if (!isPathInside(root, resolved)) return false
  if (path.extname(resolved).toLowerCase() !== '.jsonl') return false
  if (agent === 'claude') {
    const rel = path.relative(path.resolve(root), resolved)
    const parts = rel.split(path.sep)
    return parts.length === 2
  }
  return true
}

export function parseExternalSessionFile(
  agent: AdoptableAgent,
  filePath: string,
  opts: ExternalAdoptOptions
): ExternalSessionInfo | null {
  const resolved = path.resolve(filePath)
  if (!fileBelongsToAgent(agent, resolved, opts)) return null
  let stat: fs.Stats
  try {
    // lstat：拒绝通过符号链接/目录联接读取标准目录之外的文件
    if (!fs.lstatSync(resolved).isFile()) return null
    stat = fs.statSync(resolved)
  } catch {
    return null
  }
  if (!stat.isFile()) return null
  const meta = parseMeta(agent, resolved)
  if (!meta) return null
  const now = opts.now ?? Date.now()
  const threshold = opts.idleThresholdMs ?? EXTERNAL_IDLE_THRESHOLD_MS
  return {
    agent,
    sessionId: meta.sessionId,
    filePath: resolved,
    workdir: meta.workdir,
    title: meta.title,
    model: meta.model,
    updatedAt: Math.floor(stat.mtimeMs),
    sizeBytes: stat.size,
    active: now - stat.mtimeMs < threshold,
    existingTaskId: null
  }
}

function listClaudeFiles(root: string): string[] {
  const out: string[] = []
  let dirs: fs.Dirent[]
  try {
    dirs = fs.readdirSync(root, { withFileTypes: true })
  } catch {
    return out
  }
  for (const d of dirs) {
    if (!d.isDirectory() || d.isSymbolicLink()) continue
    const projectDir = path.join(root, d.name)
    let files: fs.Dirent[]
    try {
      files = fs.readdirSync(projectDir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const f of files) {
      if (f.isFile() && !f.isSymbolicLink() && f.name.toLowerCase().endsWith('.jsonl')) {
        out.push(path.join(projectDir, f.name))
      }
    }
  }
  return out
}

function walkJsonlFiles(dir: string, out: string[] = [], depth = 0): string[] {
  if (depth > 12) return out
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const e of entries) {
    if (e.isSymbolicLink()) continue
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walkJsonlFiles(p, out, depth + 1)
    else if (e.isFile() && e.name.toLowerCase().endsWith('.jsonl')) out.push(p)
  }
  return out
}

function listAgentFiles(agent: AdoptableAgent, root: string, scanDir: string = root): string[] {
  if (agent === 'claude') {
    if (normalizePath(scanDir) === normalizePath(root)) return listClaudeFiles(root)
    // 拖入某个 project 目录：只列其下一级 jsonl
    const out: string[] = []
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(scanDir, { withFileTypes: true })
    } catch {
      return out
    }
    for (const e of entries) {
      if (e.isFile() && !e.isSymbolicLink() && e.name.toLowerCase().endsWith('.jsonl')) {
        out.push(path.join(scanDir, e.name))
      }
    }
    return out
  }
  return walkJsonlFiles(scanDir)
}

function listRecentInfos(
  agent: AdoptableAgent,
  root: string,
  opts: ExternalDiscoveryOptions,
  limit: number,
  scanDir: string = root
): ExternalSessionInfo[] {
  const files = listAgentFiles(agent, root, scanDir)
  const stats: Array<{ file: string; mtimeMs: number }> = []
  for (const f of files) {
    try {
      const st = fs.statSync(f)
      if (st.isFile()) stats.push({ file: f, mtimeMs: st.mtimeMs })
    } catch {
      // ignore vanished files
    }
  }
  stats.sort((a, b) => b.mtimeMs - a.mtimeMs)
  const out: ExternalSessionInfo[] = []
  for (const item of stats) {
    if (out.length >= limit) break
    const info = parseExternalSessionFile(agent, item.file, opts)
    if (info) out.push(info)
  }
  return out
}

export function discoverExternalSessions(opts: ExternalDiscoveryOptions): ExternalSessionInfo[] {
  const limit = opts.limitPerAgent ?? MAX_EXTERNAL_SESSIONS_PER_AGENT
  if (limit <= 0) return []
  const out: ExternalSessionInfo[] = []
  for (const agent of ADOPTABLE_AGENTS) {
    const root = externalSessionRoot(agent, opts.homeDir, opts.env, opts.piAgentDir)
    if (!fs.existsSync(root)) continue
    out.push(...listRecentInfos(agent, root, opts, limit))
  }
  out.sort((a, b) => b.updatedAt - a.updatedAt)
  return out
}

function quickCwd(agent: AdoptableAgent, file: string): string | null {
  try {
    // session_meta 首行可能超过 8KB（含 base_instructions 等），与 parseMeta 使用同一上限
    const lines = readPrefixLines(file, MAX_METADATA_READ_BYTES)
    if (agent === 'codex') {
      const o = parseJsonLine(lines[0] ?? '')
      if (!o || o.type !== 'session_meta' || !isPlainObject(o.payload)) return null
      return typeof o.payload.cwd === 'string' ? o.payload.cwd.trim() || null : null
    }
    if (agent === 'pi') {
      for (const line of lines.slice(0, 8)) {
        const o = parseJsonLine(line)
        if (o?.type === 'session') {
          return typeof o.cwd === 'string' ? o.cwd.trim() || null : null
        }
      }
      return null
    }
    return null
  } catch {
    return null
  }
}

function listClaudeProjectFiles(projectDir: string): string[] {
  const out: string[] = []
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(projectDir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const e of entries) {
    if (e.isFile() && !e.isSymbolicLink() && e.name.toLowerCase().endsWith('.jsonl')) {
      out.push(path.join(projectDir, e.name))
    }
  }
  return out
}

/**
 * 按工作目录收集外部会话：不受“最近 N 条”全局上限影响，
 * 用于拖入项目目录时找到该项目全部可接管会话（含较旧会话）。
 */
export function discoverExternalSessionsByWorkdir(
  opts: ExternalAdoptOptions,
  workdir: string
): ExternalSessionInfo[] {
  const target = path.resolve(workdir)
  const out: ExternalSessionInfo[] = []
  for (const agent of ADOPTABLE_AGENTS) {
    const root = externalSessionRoot(agent, opts.homeDir, opts.env, opts.piAgentDir)
    if (!fs.existsSync(root)) continue
    let files: string[]
    if (agent === 'claude') {
      // Claude 按编码后的工作目录分项目目录，直接扫描该目录避免遍历全部历史会话
      files = listClaudeProjectFiles(path.join(root, target.replace(/[^a-zA-Z0-9]/g, '-')))
    } else {
      files = walkJsonlFiles(root)
    }
    const stats: Array<{ file: string; mtimeMs: number }> = []
    for (const f of files) {
      try {
        const st = fs.statSync(f)
        if (st.isFile()) stats.push({ file: f, mtimeMs: st.mtimeMs })
      } catch {
        // ignore vanished files
      }
    }
    stats.sort((a, b) => b.mtimeMs - a.mtimeMs)
    for (const item of stats) {
      if (agent !== 'claude') {
        const cwd = quickCwd(agent, item.file)
        if (!cwd || !samePath(cwd, target)) continue
      }
      const info = parseExternalSessionFile(agent, item.file, opts)
      if (info && samePath(info.workdir, target)) out.push(info)
    }
  }
  out.sort((a, b) => b.updatedAt - a.updatedAt)
  return out
}

function samePath(a: string, b: string): boolean {
  return normalizePath(a) === normalizePath(b)
}

function stripQuotes(raw: string): string {
  const t = raw.trim()
  if (t.length >= 2) {
    const first = t[0]
    const last = t[t.length - 1]
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) return t.slice(1, -1).trim()
  }
  return t
}

function looksLikeOpenCodePath(p: string): boolean {
  const n = p.replace(/\\/g, '/').toLowerCase()
  return (
    n.includes('/.local/share/opencode') ||
    n.includes('/.config/opencode') ||
    n.includes('/.opencode') ||
    n.includes('opencode/storage')
  )
}

function pathFromTextToken(raw: string): string | null {
  const t = stripQuotes(raw)
  if (!t) return null
  if (/^file:\/\//i.test(t)) {
    try {
      return fileURLToPath(t)
    } catch {
      return null
    }
  }
  // 仅把绝对路径或盘符路径当作路径；避免把“src”“README.md”等普通词按当前工作目录解析
  if (path.isAbsolute(t) || /^[A-Za-z]:[\\/]/.test(t)) return t
  return null
}

export function inspectAdoptDrop(opts: ExternalDiscoveryOptions, payload: AdoptDropPayload): AdoptDropResult {
  const sessions: ExternalSessionInfo[] = []
  const messages: string[] = []
  const seenSessions = new Set<string>()
  const seenMessages = new Set<string>()
  let discovered: ExternalSessionInfo[] | null = null
  const allDiscovered = (): ExternalSessionInfo[] => {
    if (!discovered) discovered = discoverExternalSessions(opts)
    return discovered
  }
  const addMessage = (msg: string): void => {
    if (seenMessages.has(msg)) return
    seenMessages.add(msg)
    messages.push(msg)
  }
  const addInfo = (info: ExternalSessionInfo | null): void => {
    if (!info) return
    const key = `${info.agent}\u0000${info.sessionId}\u0000${normalizePath(info.filePath)}`
    if (seenSessions.has(key)) return
    seenSessions.add(key)
    sessions.push(info)
  }
  const handleDirectory = (dir: string): void => {
    const before = sessions.length
    let matchedRoot = false
    for (const agent of ADOPTABLE_AGENTS) {
      const root = externalSessionRoot(agent, opts.homeDir, opts.env, opts.piAgentDir)
      if (isPathInside(root, dir, true)) {
        matchedRoot = true
        const infos = listRecentInfos(agent, root, opts, MAX_EXTERNAL_SESSIONS_PER_AGENT, dir)
        for (const info of infos) addInfo(info)
      }
    }
    if (matchedRoot) {
      if (sessions.length === before) addMessage('该目录下未找到可识别的会话文件')
      return
    }
    const byWorkdir = discoverExternalSessionsByWorkdir(opts, dir)
    if (byWorkdir.length === 0) {
      addMessage('未找到工作目录为该目录的外部会话')
      return
    }
    for (const info of byWorkdir) addInfo(info)
  }
  const handlePath = (rawPath: string): void => {
    const raw = stripQuotes(rawPath)
    if (!raw) return
    const resolved = path.resolve(raw)
    let stat: fs.Stats
    try {
      stat = fs.statSync(resolved)
    } catch {
      addMessage('拖入的路径不存在或无法访问')
      return
    }
    if (stat.isDirectory()) {
      handleDirectory(resolved)
      return
    }
    if (!stat.isFile()) {
      addMessage('仅支持拖入外部会话文件或项目目录')
      return
    }
    for (const agent of ADOPTABLE_AGENTS) {
      if (fileBelongsToAgent(agent, resolved, opts)) {
        const info = parseExternalSessionFile(agent, resolved, opts)
        if (info) {
          addInfo(info)
        } else {
          addMessage('无法识别该会话文件（需要标准目录中的 Claude / Codex / Pi 会话 JSONL）')
        }
        return
      }
    }
    if (looksLikeOpenCodePath(resolved)) {
      addMessage('OpenCode 外部会话本阶段暂不支持接管')
      return
    }
    addMessage('仅支持标准会话目录中的 Claude / Codex / Pi 会话文件')
  }

  const paths = Array.isArray(payload.paths) ? payload.paths.slice(0, MAX_DROP_PATHS) : []
  for (const p of paths) {
    if (typeof p === 'string' && p.trim()) handlePath(p)
  }

  const rawText = typeof payload.text === 'string' ? payload.text.slice(0, MAX_DROP_TEXT_LENGTH) : ''
  if (rawText.trim()) {
    const lines = rawText.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
    const candidates = [rawText.trim(), ...lines, ...lines.flatMap((l) => l.split(/\s+/))]
    let addedBefore = sessions.length
    for (const candidate of candidates) {
      if (!candidate) continue
      const asPath = pathFromTextToken(candidate)
      if (asPath) {
        try {
          if (fs.existsSync(asPath)) {
            handlePath(asPath)
            continue
          }
        } catch {
          // ignore and try id match
        }
      }
      const token = stripQuotes(candidate)
      if (isSafeSessionId(token)) {
        for (const info of allDiscovered()) {
          if (info.sessionId === token) addInfo(info)
        }
      }
    }
    if (sessions.length === addedBefore && looksLikeOpenCodePath(stripQuotes(rawText))) {
      addMessage('OpenCode 外部会话本阶段暂不支持接管')
    }
  }

  return { sessions, messages }
}

export function stageAdoptedSessionFile(input: {
  agent: AdoptableAgent
  filePath: string
  homeDir: string
  env?: NodeJS.ProcessEnv
  piAgentDir?: string
  targetHome: string
}): { ok: true } | { ok: false; error: string } {
  if (input.agent === 'claude') return { ok: true }
  const opts: ExternalAdoptOptions = {
    homeDir: input.homeDir,
    env: input.env,
    piAgentDir: input.piAgentDir
  }
  const resolvedSrc = path.resolve(input.filePath)
  if (!fileBelongsToAgent(input.agent, resolvedSrc, opts)) {
    return { ok: false, error: '外部会话文件不在标准目录中' }
  }
  const root = path.resolve(externalSessionRoot(input.agent, input.homeDir, input.env, input.piAgentDir))
  const rel = path.relative(root, resolvedSrc)
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    return { ok: false, error: '外部会话文件路径越界' }
  }
  const dest = path.resolve(input.targetHome, 'sessions', rel)
  const sessionsRoot = path.resolve(input.targetHome, 'sessions')
  if (!isPathInside(sessionsRoot, dest)) {
    return { ok: false, error: '外部会话文件路径越界' }
  }
  try {
    if (!fs.lstatSync(resolvedSrc).isFile()) {
      return { ok: false, error: '外部会话文件无效' }
    }
    fs.mkdirSync(path.dirname(dest), { recursive: true })
    fs.copyFileSync(resolvedSrc, dest)
    return { ok: true }
  } catch (err) {
    return { ok: false, error: `复制外部会话文件失败：${err instanceof Error ? err.message : String(err)}` }
  }
}
