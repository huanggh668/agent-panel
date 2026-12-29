import fs from 'node:fs'
import path from 'node:path'
import { AGENT_KINDS } from '../../shared/defaults'
import type { AgentKind, SkillCatalogEntry, SkillDetail, SkillInfo, SkillSource } from '../../shared/types'

const MAX_SKILLS = 200
const MAX_DESCRIPTION_LENGTH = 240
const MAX_SKILL_FILE_BYTES = 64 * 1024
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

const SKILL_DIRS: Record<AgentKind, { user: string[]; project: string[] }> = {
  claude: {
    user: ['.claude/skills'],
    project: ['.claude/skills']
  },
  codex: {
    user: ['.codex/skills', '.agents/skills'],
    project: ['.agents/skills', '.codex/skills']
  },
  opencode: {
    user: ['.config/opencode/skills', '.claude/skills', '.agents/skills'],
    project: ['.opencode/skills', '.claude/skills', '.agents/skills']
  },
  pi: {
    user: [
      '.omp/agent/skills',
      '.claude/skills',
      '.agent/skills',
      '.agents/skills',
      '.config/opencode/skills'
    ],
    project: [
      '.omp/skills',
      '.agent/skills',
      '.agents/skills',
      '.claude/skills',
      '.codex/skills',
      '.opencode/skills',
      '.github/skills'
    ]
  }
}

const PI_OMP_AGENT_SKILLS_REL = '.omp/agent/skills'

const ROOT_MARKDOWN_AGENTS: ReadonlySet<AgentKind> = new Set(['opencode', 'pi'])

/** 解析 omp 的 agentDir：优先 PI_CODING_AGENT_DIR，否则 `<homeDir>/.omp/agent`。 */
export function resolvePiAgentDir(homeDir: string, env: NodeJS.ProcessEnv = process.env): string {
  const override = typeof env.PI_CODING_AGENT_DIR === 'string' ? env.PI_CODING_AGENT_DIR.trim() : ''
  if (override) return override
  return path.join(homeDir, '.omp', 'agent')
}

function foldWhitespace(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

function unquote(raw: string): string {
  const s = raw.trim()
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) {
    return s.slice(1, -1).replace(/\\"/g, '"')
  }
  if (s.length >= 2 && s.startsWith("'") && s.endsWith("'")) {
    return s.slice(1, -1).replace(/''/g, "'")
  }
  return s
}

/** 去掉未加引号标量的行内注释：仅“空白 + # 到行尾”算注释，URL 片段如 https://x/#y 不受影响。 */
function stripInlineComment(line: string): string {
  return line.replace(/[ \t]+#.*$/, '').trim()
}

/** 解码 YAML 双引号内的转义序列；未知转义保留原样（反斜杠 + 字符）。 */
function decodeDoubleQuoteEscape(seg: string, index: number): { text: string; next: number } {
  const ch = seg[index + 1]
  if (ch === undefined) return { text: '\\', next: index + 1 }
  switch (ch) {
    case '\\':
      return { text: '\\', next: index + 2 }
    case '"':
      return { text: '"', next: index + 2 }
    case 'n':
      return { text: '\n', next: index + 2 }
    case 't':
      return { text: '\t', next: index + 2 }
    case 'r':
      return { text: '\r', next: index + 2 }
    case '0':
      return { text: '\0', next: index + 2 }
    case 'u': {
      const hex = seg.slice(index + 2, index + 6)
      if (/^[0-9a-fA-F]{4}$/.test(hex)) {
        return { text: String.fromCharCode(parseInt(hex, 16)), next: index + 6 }
      }
      return { text: '\\u', next: index + 2 }
    }
    case 'x': {
      const hex = seg.slice(index + 2, index + 4)
      if (/^[0-9a-fA-F]{2}$/.test(hex)) {
        return { text: String.fromCharCode(parseInt(hex, 16)), next: index + 4 }
      }
      return { text: '\\x', next: index + 2 }
    }
    default:
      return { text: `\\${ch}`, next: index + 2 }
  }
}

/**
 * 解析带引号的标量：支持跨行拼接、双引号 YAML 转义与单引号 `''` 转义，
 * 忽略闭引号之后的注释/空白；找不到闭引号返回 null（由调用方按旧逻辑兜底）。
 */
function parseQuotedScalar(rest: string, contLines: string[]): string | null {
  const segments = [rest, ...contLines.map((line) => line.trim())].filter((s) => s.length > 0)
  if (segments.length === 0) return null
  const quote = segments[0][0]
  if (quote !== '"' && quote !== "'") return null

  let content = ''
  let segIndex = 0
  let seg = segments[0]
  let i = 1
  while (segIndex < segments.length) {
    while (i < seg.length) {
      const ch = seg[i]
      if (quote === '"') {
        if (ch === '\\') {
          const decoded = decodeDoubleQuoteEscape(seg, i)
          content += decoded.text
          i = decoded.next
          continue
        }
        if (ch === '"') return content
        content += ch
        i++
      } else {
        if (ch === "'") {
          if (i + 1 < seg.length && seg[i + 1] === "'") {
            content += "'"
            i += 2
            continue
          }
          return content
        }
        content += ch
        i++
      }
    }
    segIndex++
    if (segIndex < segments.length) {
      if (content.length > 0) content += ' '
      seg = segments[segIndex]
      i = 0
    }
  }
  return null
}

/** 解析标量值：支持块标量（> / >- / | / |-）、普通（含缩进续行）与成对引号。 */
function parseScalar(restRaw: string, contLines: string[]): string {
  const restNoComment = stripInlineComment(restRaw)
  const block = /^([>|])([+-]?)$/.exec(restNoComment)
  if (block) {
    const style = block[1]
    const chomp = block[2]
    let minIndent = Number.POSITIVE_INFINITY
    for (const line of contLines) {
      if (line.trim() === '') continue
      const m = /^[ \t]*/.exec(line)
      const indent = m ? m[0].length : 0
      if (indent < minIndent) minIndent = indent
    }
    if (!Number.isFinite(minIndent)) minIndent = 0
    const stripped = contLines.map((line) => (line.trim() === '' ? '' : line.slice(minIndent)))
    let content = style === '|' ? stripped.join('\n') : stripped.join(' ')
    if (chomp === '-') {
      content = content.replace(/\n+$/, '')
    } else {
      content = `${content}\n`
    }
    return content
  }

  const rest = restRaw.trim()
  // 引号开头（含纯缩进续行里的引号）按带引号标量处理：# 与注释均保持原样
  const firstNonEmpty = rest || (contLines.find((line) => line.trim() !== '')?.trim() ?? '')
  if (firstNonEmpty.startsWith('"') || firstNonEmpty.startsWith("'")) {
    const quoted = parseQuotedScalar(rest, contLines)
    if (quoted !== null) return quoted
    const fallback = [rest, ...contLines.map((line) => line.trim())].filter(Boolean).join(' ')
    return unquote(fallback)
  }

  const first = stripInlineComment(restRaw)
  const cont = contLines.map((line) => stripInlineComment(line)).filter(Boolean)
  return [first, ...cont].filter(Boolean).join(' ')
}

export function parseSkillFrontmatter(text: string): {
  name: string | null
  description: string | null
} {
  const empty = { name: null, description: null }
  if (typeof text !== 'string' || text.length === 0) return empty
  let src = text
  if (src.charCodeAt(0) === 0xfeff) src = src.slice(1)
  src = src.replace(/\r\n?/g, '\n')
  const lines = src.split('\n')
  const delimiterRe = /^---[ \t]*$/
  if (lines.length < 2 || !delimiterRe.test(lines[0])) return empty
  let closeIndex = -1
  for (let i = 1; i < lines.length; i++) {
    if (delimiterRe.test(lines[i])) {
      closeIndex = i
      break
    }
  }
  if (closeIndex === -1) return empty

  const result: { name: string | null; description: string | null } = { name: null, description: null }
  let i = 1
  while (i < closeIndex) {
    const line = lines[i]
    if (line.trim() === '' || /^\s/.test(line)) {
      i++
      continue
    }
    const match = /^([A-Za-z0-9_-]+)[ \t]*:(.*)$/.exec(line)
    if (!match) {
      i++
      continue
    }
    const key = match[1]
    const restRaw = match[2]

    let j = i + 1
    const cont: string[] = []
    while (j < closeIndex) {
      const next = lines[j]
      if (next.trim() === '') {
        cont.push('')
        j++
        continue
      }
      if (/^\s/.test(next)) {
        cont.push(next)
        j++
        continue
      }
      break
    }
    while (cont.length > 0 && cont[cont.length - 1].trim() === '') cont.pop()

    if (key === 'name' || key === 'description') {
      const raw = parseScalar(restRaw, cont)
      if (key === 'name') {
        if (result.name === null) {
          const value = raw.trim()
          result.name = value ? value : null
        }
      } else if (result.description === null) {
        result.description = foldWhitespace(raw)
      }
    }
    i = j
  }
  return result
}

function readFileLimited(file: string, maxBytes: number): string | null {
  let fd: number | null = null
  try {
    fd = fs.openSync(file, 'r')
    const stat = fs.fstatSync(fd)
    if (!stat.isFile()) return null
    const length = Math.min(stat.size, maxBytes)
    if (length <= 0) return ''
    const buffer = Buffer.alloc(length)
    let offset = 0
    while (offset < length) {
      const n = fs.readSync(fd, buffer, offset, length - offset, offset)
      if (n <= 0) break
      offset += n
    }
    return buffer.subarray(0, offset).toString('utf8')
  } catch {
    return null
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd)
      } catch {
        // 忽略关闭失败
      }
    }
  }
}

function isRegularFile(file: string): boolean {
  try {
    return fs.statSync(file).isFile()
  } catch {
    return false
  }
}

/** 解析目录项的实际类型：符号链接/junction 跟随到目标再判断（不递归下层）。 */
function entryKind(rootDir: string, entry: fs.Dirent): 'dir' | 'file' | null {
  if (entry.isSymbolicLink()) {
    try {
      const stat = fs.statSync(path.join(rootDir, entry.name))
      if (stat.isDirectory()) return 'dir'
      if (stat.isFile()) return 'file'
      return null
    } catch {
      return null
    }
  }
  if (entry.isDirectory()) return 'dir'
  if (entry.isFile()) return 'file'
  return null
}

function truncateDescription(value: string): string {
  const folded = foldWhitespace(value)
  const chars = Array.from(folded)
  if (chars.length <= MAX_DESCRIPTION_LENGTH) return folded
  return `${chars.slice(0, MAX_DESCRIPTION_LENGTH - 1).join('')}…`
}

function normalizeName(raw: string | null): string | null {
  if (raw === null) return null
  const trimmed = raw.trim()
  return NAME_RE.test(trimmed) ? trimmed : null
}

export interface SkillScanEntry extends SkillInfo {
  filePath: string
}

interface ScanState {
  results: SkillScanEntry[]
  seen: Set<string>
}

function tryAddSkill(
  state: ScanState,
  name: string | null,
  description: string | null,
  scope: SkillInfo['scope'],
  filePath: string
): void {
  if (state.results.length >= MAX_SKILLS) return
  if (name === null || state.seen.has(name)) return
  state.seen.add(name)
  state.results.push({
    name,
    description: truncateDescription(description ?? ''),
    scope,
    filePath
  })
}

function readSkillMeta(file: string, fallbackName: string): { name: string | null; description: string } | null {
  const content = readFileLimited(file, MAX_SKILL_FILE_BYTES)
  if (content === null) return null
  const fm = parseSkillFrontmatter(content)
  const name = normalizeName(fm.name ?? fallbackName)
  return { name, description: fm.description ?? '' }
}

function scanSkillsDir(rootDir: string, scope: SkillInfo['scope'], agent: AgentKind, state: ScanState): void {
  if (state.results.length >= MAX_SKILLS) return
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(rootDir, { withFileTypes: true })
  } catch {
    return
  }
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))

  for (const entry of entries) {
    if (state.results.length >= MAX_SKILLS) return
    if (entryKind(rootDir, entry) !== 'dir') continue
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue
    const skillFile = path.join(rootDir, entry.name, 'SKILL.md')
    if (!isRegularFile(skillFile)) continue
    const meta = readSkillMeta(skillFile, entry.name)
    if (!meta) continue
    tryAddSkill(state, meta.name, meta.description, scope, skillFile)
  }

  if (!ROOT_MARKDOWN_AGENTS.has(agent)) return
  for (const entry of entries) {
    if (state.results.length >= MAX_SKILLS) return
    if (entryKind(rootDir, entry) !== 'file') continue
    if (entry.name.startsWith('.')) continue
    const lower = entry.name.toLowerCase()
    if (!lower.endsWith('.md') || lower === 'readme.md') continue
    const file = path.join(rootDir, entry.name)
    if (!isRegularFile(file)) continue
    const base = entry.name.slice(0, -3)
    const meta = readSkillMeta(file, base)
    if (!meta) continue
    tryAddSkill(state, meta.name, meta.description, scope, file)
  }
}

function exists(target: string): boolean {
  try {
    return fs.existsSync(target)
  } catch {
    return false
  }
}

function isDirectory(dir: string): boolean {
  try {
    return fs.statSync(dir).isDirectory()
  } catch {
    return false
  }
}

function findGitRoot(startDir: string): string | null {
  let current = startDir
  for (let depth = 0; depth < 64; depth++) {
    if (exists(path.join(current, '.git'))) return current
    const parent = path.dirname(current)
    if (parent === current) return null
    current = parent
  }
  return null
}

function projectLayers(workdir: string): string[] {
  const trimmed = workdir.trim()
  if (!trimmed) return []
  let resolved: string
  try {
    resolved = path.resolve(trimmed)
  } catch {
    return []
  }
  if (!isDirectory(resolved)) return []
  const gitRoot = findGitRoot(resolved)
  const layers: string[] = []
  let current = resolved
  for (let depth = 0; depth < 64; depth++) {
    layers.push(current)
    if (gitRoot === null || current === gitRoot) break
    const parent = path.dirname(current)
    if (parent === current) break
    current = parent
  }
  return layers
}

function dirKey(dir: string): string {
  const normalized = path.normalize(dir)
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

function resolveRelDir(base: string, rel: string): string {
  return path.join(base, ...rel.split('/'))
}

export function scanSkillsWithPathsForAgent(opts: {
  agent: AgentKind
  workdir: string
  homeDir: string
  env?: NodeJS.ProcessEnv
}): SkillScanEntry[] {
  const { agent, workdir, homeDir } = opts
  const env = opts.env ?? process.env
  const dirs = SKILL_DIRS[agent]
  if (!dirs) return []

  const resolveUserDir = (rel: string): string => {
    if (agent === 'pi' && rel === PI_OMP_AGENT_SKILLS_REL) {
      return path.join(resolvePiAgentDir(homeDir, env), 'skills')
    }
    return resolveRelDir(homeDir, rel)
  }

  const state: ScanState = { results: [], seen: new Set() }
  const visited = new Set<string>()
  // 该 Agent 的用户技能目录集合：项目层恰好命中这些目录时跳过，留给用户阶段以 scope:'user' 扫描
  const userDirKeys = new Set(dirs.user.map((rel) => dirKey(resolveUserDir(rel))))

  const scanDir = (dir: string, scope: SkillInfo['scope']): void => {
    if (state.results.length >= MAX_SKILLS) return
    const key = dirKey(dir)
    if (visited.has(key)) return
    visited.add(key)
    scanSkillsDir(dir, scope, agent, state)
  }

  const layers = projectLayers(workdir)
  for (const layer of layers) {
    for (const rel of dirs.project) {
      const dir = resolveRelDir(layer, rel)
      if (userDirKeys.has(dirKey(dir))) continue
      scanDir(dir, 'project')
      if (state.results.length >= MAX_SKILLS) break
    }
    if (state.results.length >= MAX_SKILLS) break
  }

  for (const rel of dirs.user) {
    scanDir(resolveUserDir(rel), 'user')
    if (state.results.length >= MAX_SKILLS) break
  }

  state.results.sort((a, b) => {
    const an = a.name.toLowerCase()
    const bn = b.name.toLowerCase()
    return an < bn ? -1 : an > bn ? 1 : 0
  })
  return state.results
}

export function scanSkillsForAgent(opts: {
  agent: AgentKind
  workdir: string
  homeDir: string
  env?: NodeJS.ProcessEnv
}): SkillInfo[] {
  return scanSkillsWithPathsForAgent(opts).map(({ name, description, scope }) => ({ name, description, scope }))
}

export interface SkillScanOptions {
  workdir: string
  homeDir: string
  env?: NodeJS.ProcessEnv
}

/** 聚合四个 Agent 的技能目录：同名技能合并，记录来源 Agent 与文件路径。 */
export function scanSkillCatalog(opts: SkillScanOptions): SkillCatalogEntry[] {
  const byName = new Map<string, SkillCatalogEntry>()
  for (const agent of AGENT_KINDS) {
    let entries: SkillScanEntry[] = []
    try {
      entries = scanSkillsWithPathsForAgent({ agent, workdir: opts.workdir, homeDir: opts.homeDir, env: opts.env })
    } catch {
      entries = []
    }
    for (const entry of entries) {
      let item = byName.get(entry.name)
      if (!item) {
        item = {
          name: entry.name,
          description: entry.description,
          scope: entry.scope,
          agents: [],
          sources: []
        }
        byName.set(entry.name, item)
      } else {
        if (!item.description && entry.description) item.description = entry.description
        if (entry.scope === 'project') item.scope = 'project'
      }
      if (!item.agents.includes(agent)) item.agents.push(agent)
      if (!item.sources.some((s) => s.agent === agent && s.filePath === entry.filePath)) {
        item.sources.push({ agent, scope: entry.scope, filePath: entry.filePath })
      }
    }
  }
  return [...byName.values()].sort((a, b) => {
    const an = a.name.toLowerCase()
    const bn = b.name.toLowerCase()
    return an < bn ? -1 : an > bn ? 1 : 0
  })
}

/** 按名称重新扫描并定位 SKILL.md，返回元数据与内容（上限 64 KiB）。 */
export function readSkillDetail(opts: SkillScanOptions & { name: string }): SkillDetail {
  const name = typeof opts.name === 'string' ? opts.name.trim() : ''
  if (!name || name.length > 128) return { ok: false, error: '技能名称无效' }
  const sources: SkillSource[] = []
  let description = ''
  let scope: SkillInfo['scope'] = 'user'
  let primaryPath: string | null = null
  for (const agent of AGENT_KINDS) {
    let entries: SkillScanEntry[] = []
    try {
      entries = scanSkillsWithPathsForAgent({
        agent,
        workdir: opts.workdir,
        homeDir: opts.homeDir,
        env: opts.env
      })
    } catch {
      entries = []
    }
    const entry = entries.find((e) => e.name === name)
    if (!entry) continue
    if (!description && entry.description) description = entry.description
    if (!sources.some((s) => s.agent === agent && s.filePath === entry.filePath)) {
      sources.push({ agent, scope: entry.scope, filePath: entry.filePath })
    }
    if (primaryPath === null || (entry.scope === 'project' && scope !== 'project')) {
      primaryPath = entry.filePath
      scope = entry.scope
    }
  }
  if (primaryPath === null) return { ok: false, error: `未找到技能：${name}` }
  const content = readFileLimited(primaryPath, MAX_SKILL_FILE_BYTES)
  if (content === null) return { ok: false, error: '无法读取技能文件', name, sources, filePath: primaryPath }
  return {
    ok: true,
    name,
    description,
    scope,
    sources,
    content,
    filePath: primaryPath
  }
}
