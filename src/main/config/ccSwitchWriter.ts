import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { parse as parseTomlText, stringify as stringifyToml } from 'smol-toml'
import { readProviderSnapshot } from './ccSwitch'
import type { AgentKind, ProviderInfo } from '../../shared/types'

const MANAGED_CATALOG_JSON = 'cc-switch-model-catalog.json'
const DB_SIDECAR_SUFFIXES = ['-wal', '-shm'] as const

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

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function isDbBackupName(name: string): boolean {
  return path.basename(name) === 'cc-switch.db'
}

function isSidecarName(name: string): boolean {
  return name.endsWith('-wal') || name.endsWith('-shm')
}

function restoreRank(name: string): number {
  if (name.endsWith('-wal')) return 1
  if (name.endsWith('-shm')) return 2
  return 0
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
    const dir = path.join(backupRoot, `ccswitch-${now}${suffix}`)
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

/** 备份 cc-switch.db 时自动补齐同目录的 -wal / -shm sidecar（已显式列出的不重复添加） */
function expandBackupFiles(files: { name: string; path: string }[]): { name: string; path: string }[] {
  const explicitNames = new Set(files.map((f) => f.name))
  const out = files.slice()
  for (const f of files) {
    if (!isDbBackupName(f.name)) continue
    for (const suffix of DB_SIDECAR_SUFFIXES) {
      const sideName = f.name + suffix
      if (explicitNames.has(sideName)) continue
      explicitNames.add(sideName)
      out.push({ name: sideName, path: f.path + suffix })
    }
  }
  return out
}

export function backupFiles(
  files: { name: string; path: string }[],
  backupRoot: string,
  now: number
): BackupResult {
  const expanded = expandBackupFiles(files)
  const dir = createUniqueBackupDir(backupRoot, now)
  chmodQuiet(dir, 0o700)
  const entries: BackupFile[] = []
  try {
    for (const f of expanded) {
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

/**
 * 尽力恢复所有备份文件，返回无法恢复的文件列表。
 * 恢复顺序保证 db → -wal → -shm；sidecar 原备份存在则覆盖回拷，原不存在则删除目标。
 */
export function restoreBackups(backup: BackupResult): RestoreFailure[] {
  const failures: RestoreFailure[] = []
  const entries: BackupFile[] = backup.files.slice()
  const byName = new Map(entries.map((f) => [f.name, f]))

  // 备份结果中若缺少 sidecar 记录，按“原不存在”处理，防止残留 WAL 污染恢复后的数据库
  for (const f of backup.files) {
    if (!isDbBackupName(f.name)) continue
    for (const suffix of DB_SIDECAR_SUFFIXES) {
      const sideName = f.name + suffix
      if (byName.has(sideName)) continue
      const copy = path.join(backup.dir, sideName)
      const side: BackupFile = {
        name: sideName,
        original: f.original + suffix,
        existed: fs.existsSync(copy)
      }
      entries.push(side)
      byName.set(sideName, side)
    }
  }

  const ordered = entries
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => restoreRank(a.entry.name) - restoreRank(b.entry.name) || a.index - b.index)
    .map((x) => x.entry)

  for (const f of ordered) {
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

function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (!v || typeof v !== 'object' || Array.isArray(v) || v instanceof Date) return false
  const proto = Object.getPrototypeOf(v)
  return proto === Object.prototype || proto === null
}

function defineOwn(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true })
}

function cloneValue(value: unknown): unknown {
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
 * - 保留所有既有顶层键（CLI / 用户写入的 autoMode、modelSettings 等）；
 * - 非 env 的 plain object 顶层键做深度合并（保留既有未知子键，数组与标量替换）；
 * - provider 的 env 存在且为对象时整体替换 env（旧 env 中 provider 未声明的键被移除）；
 * - provider 没有 env 时保留原 env。
 */
export function mergeClaudeSettings(
  existing: Record<string, unknown>,
  providerConfig: Record<string, unknown>
): Record<string, unknown> {
  const next: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(existing)) defineOwn(next, k, cloneValue(v))
  for (const [k, v] of Object.entries(providerConfig)) {
    if (k === 'env') continue
    const prev = Object.prototype.hasOwnProperty.call(next, k) ? next[k] : undefined
    if (isPlainObject(prev) && isPlainObject(v)) {
      defineOwn(next, k, deepMerge(prev, v))
    } else {
      defineOwn(next, k, cloneValue(v))
    }
  }
  if (isPlainObject(providerConfig.env)) {
    defineOwn(next, 'env', cloneValue(providerConfig.env))
  }
  return next
}

// ---------------------------------------------------------------------------
// Codex config.toml 合并（纯函数）
// ---------------------------------------------------------------------------

function parseTomlObject(raw: string, label: string): Record<string, unknown> {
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

function valuesEqual(a: unknown, b: unknown): boolean {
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

function findBearerTarget(merged: Record<string, unknown>): Record<string, unknown> | null {
  const modelProvider = merged.model_provider
  if (typeof modelProvider !== 'string' || modelProvider.length === 0) return null
  const providers = merged.model_providers
  if (!isPlainObject(providers)) return null
  const target = providers[modelProvider]
  if (!isPlainObject(target)) return null
  return Object.prototype.hasOwnProperty.call(target, 'experimental_bearer_token') ? target : null
}

/**
 * 把 provider 的 TOML 配置合并进现有的 ~/.codex/config.toml（纯函数）：
 * - 使用 smol-toml 解析与序列化，合并结果规范化输出并保证合法、无重复键、以 \n 结尾；
 * - plain object 递归按键合并，数组与标量整体替换；
 * - 现有文件中 provider 未声明的顶层键、表与表内未知键全部保留；
 * - 合并后目标表 model_providers[model_provider] 含 experimental_bearer_token 且
 *   openaiApiKey 非空时更新为 openaiApiKey，bearerUpdated=true；否则 bearerUpdated=false。
 */
export function mergeCodexConfig(
  existingToml: string,
  providerConfig: string,
  openaiApiKey?: string | null
): { toml: string; bearerUpdated: boolean } {
  const existing = parseTomlObject(existingToml, '现有 Codex 配置')
  const provider = parseTomlObject(providerConfig, 'provider Codex 配置')
  const merged = deepMerge(existing, provider)

  let bearerUpdated = false
  if (typeof openaiApiKey === 'string' && openaiApiKey.length > 0) {
    const target = findBearerTarget(merged)
    if (target) {
      target.experimental_bearer_token = openaiApiKey
      bearerUpdated = true
    }
  }

  if (Object.keys(merged).length === 0) {
    return { toml: '', bearerUpdated }
  }

  let toml = stringifyToml(merged)
  if (!toml.endsWith('\n')) toml += '\n'

  // 防御：重新解析输出，确保永远合法且与合并结果语义等价
  const reparsed = parseTomlObject(toml, '合并后的 Codex 配置')
  if (!valuesEqual(reparsed, merged)) {
    throw new Error('合并后的 Codex 配置复核失败：重新解析结果与合并结果不一致')
  }

  return { toml, bearerUpdated }
}

/**
 * 同步顶层 model_catalog_json：
 * - 有 catalog 时指向面板管理的 cc-switch-model-catalog.json；
 * - 无 catalog 且合并结果为面板管理文件时移除该键（并提示删除旧 catalog 文件）。
 */
function reconcileCodexCatalog(
  mergedToml: string,
  hasCatalog: boolean
): { toml: string; removedManagedCatalog: boolean } {
  if (!hasCatalog) {
    const obj = parseTomlObject(mergedToml, '合并后的 Codex 配置')
    if (obj.model_catalog_json !== MANAGED_CATALOG_JSON) {
      return { toml: mergedToml, removedManagedCatalog: false }
    }
    const next: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(obj)) {
      if (k !== 'model_catalog_json') defineOwn(next, k, v)
    }
    if (Object.keys(next).length === 0) return { toml: '', removedManagedCatalog: true }
    let toml = stringifyToml(next)
    if (!toml.endsWith('\n')) toml += '\n'
    parseTomlObject(toml, '合并后的 Codex 配置')
    return { toml, removedManagedCatalog: true }
  }

  const obj = parseTomlObject(mergedToml, '合并后的 Codex 配置')
  defineOwn(obj, 'model_catalog_json', MANAGED_CATALOG_JSON)
  let toml = stringifyToml(obj)
  if (!toml.endsWith('\n')) toml += '\n'
  parseTomlObject(toml, '合并后的 Codex 配置')
  return { toml, removedManagedCatalog: false }
}

function codexTargetHasBearer(toml: string): boolean {
  if (!toml.trim()) return false
  return findBearerTarget(parseTomlObject(toml, '合并后的 Codex 配置')) !== null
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

function verifyCurrentProviderInDb(dbFile: string, agent: AgentKind, providerId: string): void {
  const db = new Database(dbFile, { readonly: true, fileMustExist: true, timeout: 5000 })
  try {
    db.pragma('busy_timeout = 5000')
    const rows = db
      .prepare('SELECT id, is_current FROM providers WHERE app_type = ?')
      .all(agent) as { id: string; is_current: number | null }[]
    const target = rows.find((r) => r.id === providerId)
    if (!target) {
      throw new Error(`写后校验失败：数据库中未找到 provider ${providerId}`)
    }
    if (target.is_current !== 1) {
      throw new Error(`写后校验失败：provider ${providerId} 的 is_current 为 ${target.is_current}`)
    }
    for (const row of rows) {
      if (row.id !== providerId && row.is_current !== 0) {
        throw new Error(`写后校验失败：非目标 provider ${row.id} 的 is_current 为 ${row.is_current}`)
      }
    }
  } finally {
    db.close()
  }
}

export function setDefaultProvider(opts: SetDefaultOptions): {
  ok: boolean
  error?: string
  backupDir?: string
} {
  const home = opts.homeDir ?? os.homedir()
  const now = opts.now ?? Date.now()
  const agent = opts.agent

  if (agent === 'opencode' || agent === 'pi') {
    return { ok: false, error: 'OpenCode / Pi 暂不支持在面板中设为默认，请在 cc-switch 中切换' }
  }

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
  const codexCatalog = path.join(home, '.codex', MANAGED_CATALOG_JSON)

  let backup: BackupResult
  try {
    backup = backupFiles(
      [
        { name: 'cc-switch.db', path: ccDb },
        { name: 'cc-switch.db-wal', path: `${ccDb}-wal` },
        { name: 'cc-switch.db-shm', path: `${ccDb}-shm` },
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
    const db = new Database(ccDb, { fileMustExist: true, timeout: 5000 })
    try {
      db.pragma('busy_timeout = 5000')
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
    defineOwn(
      ccSettings,
      agent === 'claude' ? 'currentProviderClaude' : 'currentProviderCodex',
      opts.providerId
    )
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

      const hasCatalog = cfg.modelCatalog !== undefined && cfg.modelCatalog !== null
      const catalogResult = reconcileCodexCatalog(merged.toml, hasCatalog)
      writeAtomic(codexConfig, catalogResult.toml)
      if (hasCatalog) {
        writeAtomic(codexCatalog, JSON.stringify(cfg.modelCatalog, null, 2))
      } else if (catalogResult.removedManagedCatalog && fs.existsSync(codexCatalog)) {
        fs.rmSync(codexCatalog, { force: true })
      }

      const authConfig = isPlainObject(cfg.auth) ? cfg.auth : null
      const hasProviderAuth = !!authConfig && Object.keys(authConfig).length > 0
      const hasBearerTarget = merged.bearerUpdated || codexTargetHasBearer(merged.toml)
      if (!merged.bearerUpdated && !hasBearerTarget && (hasProviderAuth || apiKey)) {
        const existingAuth = readJsonObjectFile(codexAuth, 'codex auth.json')
        const nextAuth: Record<string, unknown> = {}
        for (const [k, v] of Object.entries(existingAuth)) defineOwn(nextAuth, k, cloneValue(v))
        if (authConfig) {
          for (const [k, v] of Object.entries(authConfig)) defineOwn(nextAuth, k, cloneValue(v))
        }
        if (apiKey && !(authConfig && authConfig.OPENAI_API_KEY)) {
          defineOwn(nextAuth, 'OPENAI_API_KEY', apiKey)
        }
        writeAtomic(codexAuth, JSON.stringify(nextAuth, null, 2))
      }
    }

    // 4. 写后校验：快照 + 直查数据库 is_current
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
    verifyCurrentProviderInDb(ccDb, agent, opts.providerId)

    return { ok: true, backupDir: backup.dir }
  } catch (err) {
    const failures = restoreBackups(backup)
    if (failures.length > 0) {
      const detail = failures.map((f) => `${f.name}（${f.error}）`).join('；')
      return {
        ok: false,
        error: `设为默认失败，已恢复部分文件，以下恢复失败：${detail}；备份目录：${backup.dir}；原始错误：${errMessage(err)}`,
        backupDir: backup.dir
      }
    }
    return {
      ok: false,
      error: `设为默认失败，已恢复原配置：${errMessage(err)}`,
      backupDir: backup.dir
    }
  }
}
