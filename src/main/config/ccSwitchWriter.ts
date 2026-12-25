import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { readProviderSnapshot } from './ccSwitch'
import type { AgentKind, ProviderInfo } from '../../shared/types'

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

export function backupFiles(
  files: { name: string; path: string }[],
  backupRoot: string,
  now: number
): BackupResult {
  const dir = path.join(backupRoot, `ccswitch-${now}`)
  fs.mkdirSync(dir, { recursive: true })
  const entries: BackupFile[] = []
  for (const f of files) {
    const existed = fs.existsSync(f.path)
    if (existed) fs.copyFileSync(f.path, path.join(dir, f.name))
    entries.push({ name: f.name, original: f.path, existed })
  }
  return { dir, files: entries }
}

export function restoreBackups(backup: BackupResult): void {
  for (const f of backup.files) {
    const copy = path.join(backup.dir, f.name)
    try {
      if (f.existed) {
        if (fs.existsSync(copy)) {
          fs.mkdirSync(path.dirname(f.original), { recursive: true })
          fs.copyFileSync(copy, f.original)
        }
      } else if (fs.existsSync(f.original)) {
        fs.rmSync(f.original, { force: true })
      }
    } catch {
      // 恢复是尽力而为：单个文件失败不应阻断其余文件的恢复
    }
  }
}

// ---------------------------------------------------------------------------
// 通用工具
// ---------------------------------------------------------------------------

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

let tmpCounter = 0

/** 同目录临时文件 + rename，避免写入中途崩溃导致文件损坏 */
function writeAtomic(file: string, content: string): void {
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

function parseJsonObjectText(raw: string, label: string): Record<string, unknown> {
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

function readJsonObjectFile(file: string, label: string): Record<string, unknown> {
  if (!fs.existsSync(file)) return {}
  return parseJsonObjectText(fs.readFileSync(file, 'utf8'), label)
}

// ---------------------------------------------------------------------------
// Claude settings.json 合并
// ---------------------------------------------------------------------------

/**
 * 把 provider 的 settingsConfig 合并进已有的 ~/.claude/settings.json：
 * - 保留所有既有顶层键（CLI / 用户写入的 autoMode、modelSettings、hooks 等）；
 * - provider 的 env 存在且为对象时整体替换 env（旧 env 中 provider 未声明的键被移除）；
 * - provider 的其它顶层键合并（覆盖同名键）；
 * - provider 没有 env 时保留原 env。
 */
export function mergeClaudeSettings(
  existing: Record<string, unknown>,
  providerConfig: Record<string, unknown>
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...existing }
  for (const [k, v] of Object.entries(providerConfig)) {
    if (k === 'env') continue
    next[k] = v
  }
  if (isPlainObject(providerConfig.env)) {
    next.env = { ...providerConfig.env }
  }
  return next
}

// ---------------------------------------------------------------------------
// Codex config.toml 合并（纯函数，支持常见 TOML 子集）
// ---------------------------------------------------------------------------

type TomlLine =
  | { kind: 'kv'; key: string; keyText: string; value: string; line: string }
  | { kind: 'raw'; line: string }

interface TomlSection {
  canonical: string
  header: string
  lines: TomlLine[]
}

interface ParsedToml {
  top: TomlLine[]
  sections: TomlSection[]
}

const KV_RE =
  /^\s*((?:"(?:\\.|[^"\\])*"|'[^']*'|[A-Za-z0-9_\-]+)(?:\s*\.\s*(?:"(?:\\.|[^"\\])*"|'[^']*'|[A-Za-z0-9_\-]+))*)\s*=\s*(.*)$/
const HEADER_RE = /^\s*\[([^\[\]]+)\]\s*(?:#.*)?$/
const PATH_SEP = '\u0000'
const BEARER_KEY = pathKey(['experimental_bearer_token'])
const MODEL_PROVIDER_KEY = pathKey(['model_provider'])

function pathKey(parts: string[]): string {
  return parts.join(PATH_SEP)
}

/** 解析 TOML 点分键/表名（支持 'quoted' / "quoted" 段），不处理转义语义之外的细节 */
function parseDottedPath(input: string): string[] {
  const s = input.trim()
  const parts: string[] = []
  let i = 0
  while (i < s.length) {
    while (i < s.length && /\s/.test(s[i])) i++
    if (i >= s.length) break
    const ch = s[i]
    if (ch === '"' || ch === "'") {
      const quote = ch
      i++
      let buf = ''
      while (i < s.length && s[i] !== quote) {
        if (quote === '"' && s[i] === '\\' && i + 1 < s.length) {
          buf += s[i + 1]
          i += 2
        } else {
          buf += s[i]
          i++
        }
      }
      if (i < s.length) i++
      parts.push(buf)
    } else {
      const start = i
      while (i < s.length && s[i] !== '.' && !/\s/.test(s[i])) i++
      parts.push(s.slice(start, i))
    }
    while (i < s.length && /\s/.test(s[i])) i++
    if (s[i] === '.') i++
  }
  return parts
}

function normalizeNewlines(text: string): string {
  return text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
}

function parseToml(raw: string): ParsedToml {
  const text = normalizeNewlines(raw)
  const top: TomlLine[] = []
  const sections: TomlSection[] = []
  let current: TomlSection | null = null
  const rawLines = text.split('\n')
  // 文件以换行结尾时 split 会产生一个伪空行；去掉它，真正的空行仍由用户内容保留
  if (rawLines.length > 0 && rawLines[rawLines.length - 1] === '') rawLines.pop()

  for (const line of rawLines) {
    const headerMatch = line.match(HEADER_RE)
    if (headerMatch) {
      const name = headerMatch[1].trim()
      current = {
        canonical: pathKey(parseDottedPath(name)),
        header: line.trim(),
        lines: []
      }
      sections.push(current)
      continue
    }
    const kvMatch = line.match(KV_RE)
    if (kvMatch && kvMatch[2].trim() !== '') {
      const keyText = kvMatch[1].trim()
      const entry: TomlLine = {
        kind: 'kv',
        key: pathKey(parseDottedPath(keyText)),
        keyText,
        value: kvMatch[2].trim(),
        line
      }
      if (current) current.lines.push(entry)
      else top.push(entry)
    } else {
      const rawLine: TomlLine = { kind: 'raw', line }
      if (current) current.lines.push(rawLine)
      else top.push(rawLine)
    }
  }
  return { top, sections }
}

function unquoteTomlValue(raw: string): string | null {
  const s = raw.trim()
  if (!s) return null
  if (s.startsWith('"')) {
    let out = ''
    let i = 1
    while (i < s.length) {
      const c = s[i]
      if (c === '\\' && i + 1 < s.length) {
        const n = s[i + 1]
        const escapes: Record<string, string> = {
          n: '\n',
          t: '\t',
          r: '\r',
          '"': '"',
          '\\': '\\'
        }
        out += n in escapes ? escapes[n] : n
        i += 2
      } else if (c === '"') {
        return out
      } else {
        out += c
        i++
      }
    }
    return out
  }
  if (s.startsWith("'")) {
    const end = s.indexOf("'", 1)
    return end === -1 ? s.slice(1) : s.slice(1, end)
  }
  const m = s.match(/^[^\s#]+/)
  return m ? m[0] : null
}

function findKvEntry(lines: TomlLine[], key: string): Extract<TomlLine, { kind: 'kv' }> | null {
  for (const l of lines) {
    if (l.kind === 'kv' && l.key === key) return l
  }
  return null
}

function renderToml(parsed: ParsedToml, addedSections: Set<TomlSection>): string {
  const lines: string[] = []
  for (const l of parsed.top) lines.push(l.line)
  for (const section of parsed.sections) {
    if (addedSections.has(section) && lines.length > 0 && lines[lines.length - 1].trim() !== '') {
      lines.push('')
    }
    lines.push(section.header)
    for (const l of section.lines) lines.push(l.line)
  }
  while (lines.length > 0 && lines[lines.length - 1].trim() === '') lines.pop()
  if (lines.length === 0) return ''
  return lines.join('\n') + '\n'
}

/**
 * 把 provider 的 TOML 配置合并进现有的 ~/.codex/config.toml：
 * - provider 顶层键值覆盖现有同名键，或追加到首个表头之前；
 * - provider 表与现有同名表按键合并：provider 声明的键覆盖/追加，现有表中 provider 未声明的键保留；
 * - 现有文件中 provider 未声明的顶层键、表、注释与空行保留；
 * - 输出无重复表头/重复键，以 \n 结尾，幂等；
 * - openaiApiKey 非空且现有目标表（model_providers.<model_provider>）已有
 *   experimental_bearer_token 时，将其更新为 JSON.stringify(openaiApiKey)，bearerUpdated=true。
 */
export function mergeCodexConfig(
  existingToml: string,
  providerConfig: string,
  openaiApiKey?: string | null
): { toml: string; bearerUpdated: boolean } {
  const existing = parseToml(existingToml)
  const provider = parseToml(providerConfig)

  const existingSectionMap = new Map<string, TomlSection>()
  const originalHasBearer = new Map<string, boolean>()
  for (const s of existing.sections) {
    if (!existingSectionMap.has(s.canonical)) {
      existingSectionMap.set(s.canonical, s)
      originalHasBearer.set(s.canonical, findKvEntry(s.lines, BEARER_KEY) !== null)
    }
  }

  // ---- 顶层键值：provider 覆盖现有同名键，否则追加 ----
  const topMap = new Map<string, Extract<TomlLine, { kind: 'kv' }>>()
  for (const l of existing.top) {
    if (l.kind === 'kv' && !topMap.has(l.key)) topMap.set(l.key, l)
  }
  const newTop: TomlLine[] = []
  for (const pl of provider.top) {
    if (pl.kind !== 'kv') continue
    const rendered = `${pl.keyText} = ${pl.value}`
    const found = topMap.get(pl.key)
    if (found) {
      found.keyText = pl.keyText
      found.value = pl.value
      found.line = rendered
    } else {
      const entry: Extract<TomlLine, { kind: 'kv' }> = {
        kind: 'kv',
        key: pl.key,
        keyText: pl.keyText,
        value: pl.value,
        line: rendered
      }
      topMap.set(pl.key, entry)
      newTop.push(entry)
    }
  }
  if (newTop.length > 0) {
    let insertAt = existing.top.length
    for (let i = existing.top.length - 1; i >= 0; i--) {
      if (existing.top[i].kind === 'kv') {
        insertAt = i + 1
        break
      }
    }
    existing.top.splice(insertAt, 0, ...newTop)
  }

  // ---- 表：同名表按键合并，否则追加 provider 表 ----
  const addedSections = new Set<TomlSection>()
  for (const ps of provider.sections) {
    const foundSection = existingSectionMap.get(ps.canonical)
    if (foundSection) {
      const kvMap = new Map<string, Extract<TomlLine, { kind: 'kv' }>>()
      for (const l of foundSection.lines) {
        if (l.kind === 'kv' && !kvMap.has(l.key)) kvMap.set(l.key, l)
      }
      const additions: TomlLine[] = []
      for (const pl of ps.lines) {
        if (pl.kind !== 'kv') continue
        const rendered = `${pl.keyText} = ${pl.value}`
        const found = kvMap.get(pl.key)
        if (found) {
          found.keyText = pl.keyText
          found.value = pl.value
          found.line = rendered
        } else {
          const entry: Extract<TomlLine, { kind: 'kv' }> = {
            kind: 'kv',
            key: pl.key,
            keyText: pl.keyText,
            value: pl.value,
            line: rendered
          }
          kvMap.set(pl.key, entry)
          additions.push(entry)
        }
      }
      if (additions.length > 0) {
        let insertAt = 0
        for (let i = foundSection.lines.length - 1; i >= 0; i--) {
          if (foundSection.lines[i].kind === 'kv') {
            insertAt = i + 1
            break
          }
        }
        if (foundSection.lines.every((l) => l.kind !== 'kv')) insertAt = 0
        foundSection.lines.splice(insertAt, 0, ...additions)
      }
    } else {
      const body = ps.lines.slice()
      while (body.length > 0 && body[0].kind === 'raw' && body[0].line.trim() === '') body.shift()
      while (
        body.length > 0 &&
        body[body.length - 1].kind === 'raw' &&
        (body[body.length - 1] as { line: string }).line.trim() === ''
      ) {
        body.pop()
      }
      const section: TomlSection = { canonical: ps.canonical, header: ps.header, lines: body }
      existing.sections.push(section)
      existingSectionMap.set(section.canonical, section)
      addedSections.add(section)
    }
  }

  // ---- 可选：基于现有目标表更新 experimental_bearer_token ----
  let bearerUpdated = false
  if (typeof openaiApiKey === 'string' && openaiApiKey.length > 0) {
    const mp = topMap.get(MODEL_PROVIDER_KEY)
    const providerName = mp ? unquoteTomlValue(mp.value) : null
    if (providerName) {
      const targetCanonical = pathKey(['model_providers', providerName])
      if (originalHasBearer.get(targetCanonical) === true) {
        const targetSection = existingSectionMap.get(targetCanonical)
        const bearer = targetSection ? findKvEntry(targetSection.lines, BEARER_KEY) : null
        if (targetSection && bearer) {
          const rendered = `experimental_bearer_token = ${JSON.stringify(openaiApiKey)}`
          bearer.keyText = 'experimental_bearer_token'
          bearer.value = JSON.stringify(openaiApiKey)
          bearer.line = rendered
          bearerUpdated = true
        }
      }
    }
  }

  return { toml: renderToml(existing, addedSections), bearerUpdated }
}

// ---------------------------------------------------------------------------
// 设为默认
// ---------------------------------------------------------------------------

export interface SetDefaultOptions {
  ccSwitchDir: string
  agent: AgentKind
  providerId: string
  backupRoot: string
  homeDir?: string
  now?: number
  assertNotRunning?: () => string | null | undefined
}

function extractOpenAiApiKey(auth: unknown): string | null {
  if (!isPlainObject(auth)) return null
  const key = auth.OPENAI_API_KEY
  return typeof key === 'string' && key.length > 0 ? key : null
}

export function setDefaultProvider(opts: SetDefaultOptions): {
  ok: boolean
  error?: string
  backupDir?: string
} {
  const home = opts.homeDir ?? os.homedir()
  const now = opts.now ?? Date.now()
  const agent = opts.agent

  const busy = opts.assertNotRunning?.()
  if (busy) return { ok: false, error: busy }

  let provider: ProviderInfo | undefined
  try {
    const snapshot = readProviderSnapshot(opts.ccSwitchDir, now)
    provider = snapshot.providers.find((p) => p.id === opts.providerId && p.appType === agent)
  } catch (err) {
    return { ok: false, error: `读取 cc-switch 失败：${errMessage(err)}` }
  }
  if (!provider) {
    return { ok: false, error: `未找到对应的 provider：${agent}/${opts.providerId}` }
  }

  const ccDb = path.join(opts.ccSwitchDir, 'cc-switch.db')
  const ccSettingsFile = path.join(opts.ccSwitchDir, 'settings.json')
  const claudeSettings = path.join(home, '.claude', 'settings.json')
  const codexConfig = path.join(home, '.codex', 'config.toml')
  const codexAuth = path.join(home, '.codex', 'auth.json')
  const codexCatalog = path.join(home, '.codex', 'cc-switch-model-catalog.json')

  let backup: BackupResult
  try {
    backup = backupFiles(
      [
        { name: 'cc-switch.db', path: ccDb },
        { name: 'cc-switch-settings.json', path: ccSettingsFile },
        { name: 'claude-settings.json', path: claudeSettings },
        { name: 'codex-config.toml', path: codexConfig },
        { name: 'codex-auth.json', path: codexAuth },
        { name: 'codex-model-catalog.json', path: codexCatalog }
      ],
      opts.backupRoot,
      now
    )
  } catch (err) {
    return { ok: false, error: `备份原配置失败：${errMessage(err)}` }
  }

  try {
    // 1. 更新 cc-switch.db 的 is_current（按 app_type 限定，主键是 id + app_type）
    const db = new Database(ccDb)
    try {
      db.pragma('busy_timeout = 1000')
      db.transaction(() => {
        db.prepare(
          'UPDATE providers SET is_current = CASE WHEN id = ? THEN 1 ELSE 0 END WHERE app_type = ?'
        ).run(opts.providerId, agent)
      })()
    } finally {
      db.close()
    }

    // 2. 更新 cc-switch settings.json，保留 language 等其它键
    const ccSettings = readJsonObjectFile(ccSettingsFile, 'cc-switch settings.json')
    ccSettings[agent === 'claude' ? 'currentProviderClaude' : 'currentProviderCodex'] = opts.providerId
    writeAtomic(ccSettingsFile, JSON.stringify(ccSettings, null, 2))

    // 3. 写回 agent 的 live 配置
    const cfg = provider.settingsConfig
    if (agent === 'claude') {
      const existing = readJsonObjectFile(claudeSettings, 'claude settings.json')
      const next = mergeClaudeSettings(existing, cfg)
      writeAtomic(claudeSettings, JSON.stringify(next, null, 2))
    } else {
      const existingToml = fs.existsSync(codexConfig) ? fs.readFileSync(codexConfig, 'utf8') : ''
      const providerToml = typeof cfg.config === 'string' ? cfg.config : ''
      const apiKey = extractOpenAiApiKey(cfg.auth)
      const merged = mergeCodexConfig(existingToml, providerToml, apiKey)
      writeAtomic(codexConfig, merged.toml)
      if (cfg.modelCatalog !== undefined && cfg.modelCatalog !== null) {
        writeAtomic(codexCatalog, JSON.stringify(cfg.modelCatalog, null, 2))
      }
      if (apiKey && !merged.bearerUpdated) {
        writeAtomic(codexAuth, JSON.stringify({ OPENAI_API_KEY: apiKey }, null, 2))
      }
    }

    // 4. 写后校验
    const check = readProviderSnapshot(opts.ccSwitchDir, now)
    const checkProvider = check.providers.find(
      (p) => p.id === opts.providerId && p.appType === agent
    )
    if (
      check.defaults[agent] !== opts.providerId ||
      !checkProvider ||
      checkProvider.isCurrent !== true
    ) {
      throw new Error('写回校验失败：cc-switch 状态未按预期更新')
    }

    return { ok: true, backupDir: backup.dir }
  } catch (err) {
    restoreBackups(backup)
    return {
      ok: false,
      error: `设为默认失败，已恢复原配置：${errMessage(err)}`,
      backupDir: backup.dir
    }
  }
}
