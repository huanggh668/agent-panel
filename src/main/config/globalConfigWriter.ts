import fs from 'node:fs'
import path from 'node:path'
import { stringify as stringifyToml } from 'smol-toml'
import { isAgentKind } from '../../shared/defaults'
import type { AgentKind, ProviderInfo } from '../../shared/types'
import { buildOpenCodeConfig, openCodeProviderKey, resolveOpenCodeModelRef } from '../sessions/opencodeLaunch'
import { ompModelRef, ompProviderKey } from '../sessions/ompLaunch'
import { resolvePiAgentDir } from '../skills/skillScanner'
import {
  backupFiles,
  cloneValue,
  deepMerge,
  defineOwn,
  errMessage,
  isPlainObject,
  parseTomlObject,
  readJsonObjectFile,
  restoreBackups,
  valuesEqual,
  writeAtomic,
  type BackupResult
} from './configWriteUtils'

export const MANAGED_CODEX_CATALOG = 'agent-panel-model-catalog.json'
export const LEGACY_CODEX_CATALOG = 'cc-switch-model-catalog.json'

function isManagedCodexCatalogName(value: unknown): boolean {
  return value === MANAGED_CODEX_CATALOG || value === LEGACY_CODEX_CATALOG
}

/** 防御性判断 modelCatalog 是否有可写内容：`{ models: [] }` 视为无 catalog。 */
function hasCatalogContent(catalog: unknown): boolean {
  if (!isPlainObject(catalog)) return false
  if (Object.prototype.hasOwnProperty.call(catalog, 'models')) {
    return Array.isArray(catalog.models) && catalog.models.length > 0
  }
  return Object.keys(catalog).length > 0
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
 * 合并 Codex TOML 对象：
 * - Provider 声明的顶层 TOML 表按完整条目替换（避免 Provider 中已删除的字段残留在全局配置）；
 * - model_providers 按 provider 名逐条目替换，保留用户其它 provider 与无关表/键；
 * - 数组与标量整体替换。
 */
function mergeCodexObjects(
  existing: Record<string, unknown>,
  provider: Record<string, unknown>
): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(existing)) defineOwn(out, key, cloneValue(value))
  for (const [key, pval] of Object.entries(provider)) {
    if (key === 'model_providers' && isPlainObject(pval)) {
      const existingProviders = isPlainObject(out.model_providers) ? out.model_providers : {}
      const nextProviders: Record<string, unknown> = {}
      for (const [name, entry] of Object.entries(existingProviders)) {
        defineOwn(nextProviders, name, cloneValue(entry))
      }
      for (const [name, entry] of Object.entries(pval)) {
        defineOwn(nextProviders, name, cloneValue(entry))
      }
      defineOwn(out, 'model_providers', nextProviders)
    } else {
      defineOwn(out, key, cloneValue(pval))
    }
  }
  return out
}

/**
 * 把 provider 的 TOML 配置合并进现有的 ~/.codex/config.toml（纯函数）：
 * - 使用 smol-toml 解析与序列化，合并结果规范化输出并保证合法、无重复键、以 \n 结尾；
 * - Provider 声明的顶层表/键整体替换（避免已删除字段残留），未声明的顶层键、表与其它 provider 保留；
 * - 数组与标量整体替换；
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
  const merged = mergeCodexObjects(existing, provider)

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
 * - 有 catalog 时指向面板管理的 agent-panel-model-catalog.json；
 * - 无 catalog 且合并结果为面板管理文件时移除该键（并提示删除旧 catalog 文件）。
 */
export function reconcileCodexCatalog(
  mergedToml: string,
  hasCatalog: boolean
): { toml: string; removedManagedCatalog: boolean } {
  if (!hasCatalog) {
    const obj = parseTomlObject(mergedToml, '合并后的 Codex 配置')
    if (!isManagedCodexCatalogName(obj.model_catalog_json)) {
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
  defineOwn(obj, 'model_catalog_json', MANAGED_CODEX_CATALOG)
  let toml = stringifyToml(obj)
  if (!toml.endsWith('\n')) toml += '\n'
  parseTomlObject(toml, '合并后的 Codex 配置')
  return { toml, removedManagedCatalog: false }
}

export function codexTargetHasBearer(toml: string): boolean {
  if (!toml.trim()) return false
  return findBearerTarget(parseTomlObject(toml, '合并后的 Codex 配置')) !== null
}

export function extractOpenAiApiKey(auth: unknown): string | null {
  if (!isPlainObject(auth)) return null
  const key = auth.OPENAI_API_KEY
  return typeof key === 'string' && key.length > 0 ? key : null
}

// ---------------------------------------------------------------------------
// OpenCode 全局配置合并
// ---------------------------------------------------------------------------

function trimmedString(v: unknown): string {
  return typeof v === 'string' ? v.trim() : ''
}

function firstModelFromEntry(entry: unknown): string {
  if (!isPlainObject(entry)) return ''
  const models = entry.models
  if (isPlainObject(models)) {
    for (const key of Object.keys(models)) {
      if (key.trim()) return key.trim()
    }
    return ''
  }
  if (Array.isArray(models)) {
    for (const item of models) {
      if (typeof item === 'string' && item.trim()) return item.trim()
      if (isPlainObject(item)) {
        const id = trimmedString(item.id) || trimmedString(item.name) || trimmedString(item.model)
        if (id) return id
      }
    }
  }
  return ''
}

function firstModelFromProviderConfig(config: Record<string, unknown> | null): string {
  if (!config || !isPlainObject(config.provider)) return ''
  for (const entry of Object.values(config.provider)) {
    const id = firstModelFromEntry(entry)
    if (id) return id
  }
  return ''
}

/**
 * 把 OpenCode Provider 合并进全局 opencode.json(c)：
 * - 保留 existing 的其它顶层键与其它 provider；
 * - 设置顶层 model 为 `<providerKey>/<model>`（已带正确前缀时原样保留）。
 */
export function mergeOpenCodeGlobalConfig(
  existing: Record<string, unknown>,
  provider: ProviderInfo,
  defaultModel: string | null
): Record<string, unknown> {
  const config = buildOpenCodeConfig(provider)
  const merged = deepMerge(existing, config ?? {})
  // Provider 声明的 provider map 条目按完整条目替换，保留其它 provider 与顶层键
  if (config && isPlainObject(config.provider) && isPlainObject(merged.provider)) {
    for (const [k, entry] of Object.entries(config.provider)) {
      defineOwn(merged.provider, k, cloneValue(entry))
    }
  }
  const mergedProvider = isPlainObject(merged.provider) ? merged.provider : null

  const resolved =
    trimmedString(defaultModel) ||
    (config ? trimmedString(config.model) : '') ||
    (provider.models.find((m) => typeof m === 'string' && m.trim())?.trim() ?? '') ||
    firstModelFromProviderConfig(config)
  if (!resolved) {
    throw new Error('请先为该 Provider 设置默认模型或模型列表')
  }

  const providerKey = openCodeProviderKey(provider)
  const key =
    providerKey ??
    (mergedProvider && Object.keys(mergedProvider).length > 0
      ? Object.keys(mergedProvider)[0]
      : null)

  let finalModel: string
  if (key && resolved.startsWith(`${key}/`)) {
    finalModel = resolved
  } else if (resolved.includes('/')) {
    const head = resolved.slice(0, resolved.indexOf('/'))
    const headIsProvider = mergedProvider !== null && Object.prototype.hasOwnProperty.call(mergedProvider, head)
    finalModel =
      key === null || headIsProvider
        ? resolved
        : (providerKey !== null ? resolveOpenCodeModelRef(provider, resolved) : null) ?? `${key}/${resolved}`
  } else if (key) {
    finalModel =
      (providerKey !== null ? resolveOpenCodeModelRef(provider, resolved) : null) ?? `${key}/${resolved}`
  } else {
    throw new Error('无法确定 OpenCode 的 Provider 标识')
  }
  defineOwn(merged, 'model', finalModel)
  return merged
}

// ---------------------------------------------------------------------------
// OpenCode JSONC 解析（用于全局 opencode.json(c) 读取）
// ---------------------------------------------------------------------------

function stripJsonComments(text: string): string {
  let out = ''
  let i = 0
  const len = text.length
  while (i < len) {
    const ch = text[i]
    if (ch === '"') {
      out += ch
      i += 1
      while (i < len) {
        const c = text[i]
        out += c
        i += 1
        if (c === '\\') {
          if (i < len) {
            out += text[i]
            i += 1
          }
        } else if (c === '"') {
          break
        }
      }
      continue
    }
    if (ch === '/' && text[i + 1] === '/') {
      i += 2
      while (i < len && text[i] !== '\n' && text[i] !== '\r') i += 1
      continue
    }
    if (ch === '/' && text[i + 1] === '*') {
      i += 2
      while (i < len && !(text[i] === '*' && text[i + 1] === '/')) i += 1
      i = Math.min(len, i + 2)
      out += ' '
      continue
    }
    out += ch
    i += 1
  }
  return out
}

function stripTrailingCommas(text: string): string {
  let out = ''
  let i = 0
  const len = text.length
  while (i < len) {
    const ch = text[i]
    if (ch === '"') {
      out += ch
      i += 1
      while (i < len) {
        const c = text[i]
        out += c
        i += 1
        if (c === '\\') {
          if (i < len) {
            out += text[i]
            i += 1
          }
        } else if (c === '"') {
          break
        }
      }
      continue
    }
    if (ch === ',') {
      let j = i + 1
      while (j < len && /\s/.test(text[j])) j += 1
      if (text[j] === '}' || text[j] === ']') {
        i += 1
        continue
      }
    }
    out += ch
    i += 1
  }
  return out
}

/** 解析 JSONC：去 BOM、移除字符串外的注释与尾随逗号后执行 JSON.parse。 */
export function parseJsonc(text: string): unknown {
  const source = text.replace(/^\uFEFF/, '')
  return JSON.parse(stripTrailingCommas(stripJsonComments(source)))
}

function readOpenCodeConfigFile(file: string, label: string): Record<string, unknown> {
  if (!fs.existsSync(file)) return {}
  const text = fs.readFileSync(file, 'utf8')
  if (!text.replace(/^\uFEFF/, '').trim()) return {}
  let parsed: unknown
  try {
    parsed = parseJsonc(text)
  } catch (err) {
    throw new Error(`${label} 不是合法 JSON：${errMessage(err)}`)
  }
  if (!isPlainObject(parsed)) throw new Error(`${label} 必须是 JSON 对象`)
  return parsed
}

// ---------------------------------------------------------------------------
// Pi (omp) 全局配置合并
// ---------------------------------------------------------------------------

function normalizePiModels(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return cloneValue(raw) as unknown[]
  if (!isPlainObject(raw)) return []
  return Object.entries(raw).map(([key, value]) => {
    const base = isPlainObject(value) ? value : {}
    const existingId = typeof base.id === 'string' && base.id.trim() ? base.id : key
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(base)) defineOwn(out, k, cloneValue(v))
    defineOwn(out, 'id', existingId)
    return out
  })
}

/**
 * 把 Pi Provider 合并进全局 ~/.omp/agent/models.json：
 * - 保留 existing 其它顶层键与其它 provider 条目；
 * - provider.settingsConfig 含非空 providers map 时合并该 map 的条目；
 * - 否则用单 provider entry（与 writeOmpHome 归一化规则一致）覆盖 providers[key]。
 */
export function buildPiModelsJson(
  existing: Record<string, unknown>,
  provider: ProviderInfo
): Record<string, unknown> {
  const cfg = isPlainObject(provider.settingsConfig) ? provider.settingsConfig : {}
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(existing)) defineOwn(out, k, cloneValue(v))
  const existingProviders = isPlainObject(out.providers) ? out.providers : {}
  const nextProviders: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(existingProviders)) defineOwn(nextProviders, k, cloneValue(v))

  const rawMap = isPlainObject(cfg.providers) && Object.keys(cfg.providers).length > 0 ? cfg.providers : null
  if (rawMap) {
    for (const [k, v] of Object.entries(rawMap)) defineOwn(nextProviders, k, cloneValue(v))
  } else {
    const key = ompProviderKey(provider)
    const entry: Record<string, unknown> = {
      name: typeof cfg.name === 'string' && cfg.name ? cfg.name : key
    }
    if (typeof cfg.baseUrl === 'string') entry.baseUrl = cfg.baseUrl
    if (typeof cfg.api === 'string') entry.api = cfg.api
    if (typeof cfg.apiKey === 'string') entry.apiKey = cfg.apiKey
    entry.models = normalizePiModels(cfg.models)
    defineOwn(nextProviders, key, entry)
  }
  defineOwn(out, 'providers', nextProviders)
  return out
}

function formatYamlRef(ref: string): string {
  if (/^[A-Za-z0-9._/:[\]-]+$/.test(ref)) return ref
  return `'${ref.replace(/'/g, "''")}'`
}

function leadingWhitespace(line: string): string {
  const m = line.match(/^[ \t]*/)
  return m ? m[0] : ''
}

/**
 * 更新 Pi 全局 config.yml 的 modelRoles.default：
 * - 去 BOM、CRLF → LF，输出以单个 \n 结尾；
 * - 保留其它行与其它 role；
 * - 无 modelRoles 块时在末尾追加。
 */
export function setYamlDefaultModel(text: string, ref: string): string {
  const normalized = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  const formatted = formatYamlRef(ref)
  const lines = normalized.split('\n')
  const blockStart = lines.findIndex((line) => /^(\s*)modelRoles:\s*(#.*)?$/.test(line))

  if (blockStart === -1) {
    let base = normalized
    if (base.length > 0 && !base.endsWith('\n')) base += '\n'
    return `${base}modelRoles:\n  default: ${formatted}\n`
  }

  const startMatch = lines[blockStart].match(/^(\s*)modelRoles:\s*(#.*)?$/)
  const baseIndent = startMatch ? (startMatch[1] ?? '') : ''
  let blockEnd = blockStart + 1
  while (blockEnd < lines.length) {
    const line = lines[blockEnd]
    if (line.trim() === '') {
      blockEnd += 1
      continue
    }
    if (leadingWhitespace(line).length > baseIndent.length) {
      blockEnd += 1
      continue
    }
    break
  }

  let replaced = false
  for (let i = blockStart + 1; i < blockEnd; i += 1) {
    const match = lines[i].match(/^(\s+)default:\s*/)
    if (!match) continue
    lines[i] = `${match[1] ?? ''}default: ${formatted}`
    replaced = true
    break
  }
  if (!replaced) {
    lines.splice(blockStart + 1, 0, `${baseIndent}  default: ${formatted}`)
  }

  let out = lines.join('\n')
  out = out.replace(/\n*$/, '\n')
  return out
}

// ---------------------------------------------------------------------------
// 设为默认：应用全局配置写入
// ---------------------------------------------------------------------------

export interface ApplyGlobalDefaultOptions {
  agent: AgentKind
  provider: ProviderInfo
  defaultModel: string | null
  backupRoot: string
  homeDir: string
  now?: number
  /** Pi agent 目录解析使用的环境变量（默认 process.env，便于测试注入） */
  env?: NodeJS.ProcessEnv
}

interface PlannedOp {
  path: string
  /** null 表示删除该文件 */
  content: string | null
}

/**
 * 把指定 Provider 写入对应 Agent 的全局配置（Claude / Codex / OpenCode / Pi）。
 * 先完成全部读取/解析/内容计算，再备份目标文件并原子写入；写入失败时尽力恢复备份。
 */
export function applyGlobalDefault(opts: ApplyGlobalDefaultOptions): {
  ok: boolean
  error?: string
  backupDir?: string
} {
  if (!isAgentKind(opts.agent)) return { ok: false, error: '参数无效' }
  const home = opts.homeDir
  const now = opts.now ?? Date.now()
  const provider = opts.provider
  const cfg = isPlainObject(provider.settingsConfig) ? provider.settingsConfig : {}

  const backupEntries: { name: string; path: string }[] = []
  const ops: PlannedOp[] = []

  try {
    if (opts.agent === 'claude') {
      const file = path.join(home, '.claude', 'settings.json')
      const existing = readJsonObjectFile(file, 'claude settings.json')
      const next = mergeClaudeSettings(existing, cfg)
      backupEntries.push({ name: 'claude-settings.json', path: file })
      ops.push({ path: file, content: JSON.stringify(next, null, 2) })
    } else if (opts.agent === 'codex') {
      const configFile = path.join(home, '.codex', 'config.toml')
      const authFile = path.join(home, '.codex', 'auth.json')
      const catalogFile = path.join(home, '.codex', MANAGED_CODEX_CATALOG)
      const legacyCatalogFile = path.join(home, '.codex', LEGACY_CODEX_CATALOG)

      const existingToml = fs.existsSync(configFile) ? fs.readFileSync(configFile, 'utf8') : ''
      const providerToml = typeof cfg.config === 'string' ? cfg.config : ''
      const apiKey = extractOpenAiApiKey(cfg.auth)
      const merged = mergeCodexConfig(existingToml, providerToml, apiKey)
      const hasCatalog = hasCatalogContent(cfg.modelCatalog)
      const catalogResult = reconcileCodexCatalog(merged.toml, hasCatalog)

      backupEntries.push(
        { name: 'codex-config.toml', path: configFile },
        { name: 'codex-auth.json', path: authFile },
        { name: 'codex-model-catalog.json', path: catalogFile },
        { name: 'codex-legacy-model-catalog.json', path: legacyCatalogFile }
      )
      ops.push({ path: configFile, content: catalogResult.toml })
      if (hasCatalog) {
        ops.push({ path: catalogFile, content: JSON.stringify(cfg.modelCatalog, null, 2) })
        if (fs.existsSync(legacyCatalogFile)) {
          ops.push({ path: legacyCatalogFile, content: null })
        }
      } else if (catalogResult.removedManagedCatalog) {
        if (fs.existsSync(catalogFile)) ops.push({ path: catalogFile, content: null })
        if (fs.existsSync(legacyCatalogFile)) ops.push({ path: legacyCatalogFile, content: null })
      }

      const authConfig = isPlainObject(cfg.auth) ? cfg.auth : null
      const hasProviderAuth = !!authConfig && Object.keys(authConfig).length > 0
      const hasBearerTarget = merged.bearerUpdated || codexTargetHasBearer(merged.toml)
      if (!merged.bearerUpdated && !hasBearerTarget && (hasProviderAuth || apiKey)) {
        const existingAuth = readJsonObjectFile(authFile, 'codex auth.json')
        const nextAuth: Record<string, unknown> = {}
        for (const [k, v] of Object.entries(existingAuth)) defineOwn(nextAuth, k, cloneValue(v))
        if (authConfig) {
          for (const [k, v] of Object.entries(authConfig)) defineOwn(nextAuth, k, cloneValue(v))
        }
        if (apiKey && !(authConfig && authConfig.OPENAI_API_KEY)) {
          defineOwn(nextAuth, 'OPENAI_API_KEY', apiKey)
        }
        ops.push({ path: authFile, content: JSON.stringify(nextAuth, null, 2) })
      }
    } else if (opts.agent === 'opencode') {
      const dir = path.join(home, '.config', 'opencode')
      const jsoncFile = path.join(dir, 'opencode.jsonc')
      const jsonFile = path.join(dir, 'opencode.json')
      const target = fs.existsSync(jsoncFile) ? jsoncFile : jsonFile
      const name = path.basename(target)
      const existing = readOpenCodeConfigFile(target, name)
      const next = mergeOpenCodeGlobalConfig(existing, provider, opts.defaultModel)
      backupEntries.push({ name, path: target })
      ops.push({ path: target, content: `${JSON.stringify(next, null, 2)}\n` })
    } else {
      const agentDir = resolvePiAgentDir(home, opts.env ?? process.env)
      const modelsFile = path.join(agentDir, 'models.json')
      const configFile = path.join(agentDir, 'config.yml')
      const ref = ompModelRef(provider, opts.defaultModel)
      if (!ref) throw new Error('请先为该 Provider 设置默认模型或模型列表')
      const existingModels = readJsonObjectFile(modelsFile, 'pi models.json')
      const nextModels = buildPiModelsJson(existingModels, provider)
      const existingYaml = fs.existsSync(configFile) ? fs.readFileSync(configFile, 'utf8') : ''
      const nextYaml = setYamlDefaultModel(existingYaml, ref)
      backupEntries.push(
        { name: 'pi-models.json', path: modelsFile },
        { name: 'pi-config.yml', path: configFile }
      )
      ops.push(
        { path: modelsFile, content: `${JSON.stringify(nextModels, null, 2)}\n` },
        { path: configFile, content: nextYaml }
      )
    }
  } catch (err) {
    return { ok: false, error: errMessage(err) }
  }

  let backup: BackupResult
  try {
    backup = backupFiles(backupEntries, opts.backupRoot, now)
  } catch (err) {
    return { ok: false, error: `备份原配置失败：${errMessage(err)}` }
  }

  try {
    for (const op of ops) {
      if (op.content === null) {
        if (fs.existsSync(op.path)) fs.rmSync(op.path, { force: true })
      } else {
        writeAtomic(op.path, op.content)
      }
    }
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
