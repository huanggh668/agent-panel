import { parse as parseTomlText, stringify as stringifyToml } from 'smol-toml'
import type { AgentKind, ProviderInput } from '../../shared/types'
import { PROVIDER_SECRET_MASK } from '../../shared/defaults'

// ---------------------------------------------------------------------------
// 通用工具
// ---------------------------------------------------------------------------

/**
 * 匹配敏感键名：apiKey / x-api-key / 单数 token / secret / password / authorization / credential。
 * 排除 MAX_THINKING_TOKENS、CLAUDE_CODE_MAX_OUTPUT_TOKENS、max_tokens 等复数 tokens 配置。
 */
const GENERIC_SECRET_KEY_RE =
  /api[-_]?key|secret|password|passwd|authorization|credential|token(?!s)/i

/** 环境变量额外把 `*_KEY` 视为敏感；其它普通对象仅按通用正则判断，避免误脱敏。 */
function isSecretKey(key: string, envMode: boolean): boolean {
  return GENERIC_SECRET_KEY_RE.test(key) || (envMode && /(?:^|_)key$/i.test(key))
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (!v || typeof v !== 'object' || Array.isArray(v) || v instanceof Date) return false
  const proto = Object.getPrototypeOf(v)
  return proto === Object.prototype || proto === null
}

function defineOwn(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true })
}

function deepClone(v: unknown): unknown {
  if (Array.isArray(v)) return v.map((x) => deepClone(x))
  if (isPlainObject(v)) {
    const out: Record<string, unknown> = {}
    for (const [k, val] of Object.entries(v)) defineOwn(out, k, deepClone(val))
    return out
  }
  return v
}

function cloneRecord(v: Record<string, unknown>): Record<string, unknown> {
  return deepClone(v) as Record<string, unknown>
}

function nonEmptyString(v: unknown): string | null {
  if (typeof v !== 'string') return null
  const t = v.trim()
  return t ? t : null
}

function firstNonEmptyModel(v: Record<string, unknown>): string | null {
  for (const key of ['id', 'name', 'model']) {
    const raw = v[key]
    if (typeof raw === 'string' && raw.trim()) return raw.trim()
  }
  return null
}

/** 收集模型 id：支持字符串、字符串/对象数组（id|model|name）以及普通对象键。 */
function collectModelIds(value: unknown, out: Set<string>): void {
  if (typeof value === 'string') {
    const t = value.trim()
    if (t) out.add(t)
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      if (typeof item === 'string') {
        const t = item.trim()
        if (t) out.add(t)
      } else if (isPlainObject(item)) {
        const id = firstNonEmptyModel(item)
        if (id) out.add(id)
      }
    }
    return
  }
  if (isPlainObject(value)) {
    for (const key of Object.keys(value)) {
      const t = key.trim()
      if (t) out.add(t)
    }
  }
}

function collectModelArray(value: unknown, out: Set<string>): void {
  if (Array.isArray(value)) collectModelIds(value, out)
}

function parseJsonObjectString(v: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(v.replace(/^\uFEFF/, ''))
    return isPlainObject(parsed) ? parsed : null
  } catch {
    return null
  }
}

function parseTomlObjectSafe(raw: string): Record<string, unknown> | null {
  const text = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  if (!text.trim()) return null
  try {
    const parsed: unknown = parseTomlText(text)
    return isPlainObject(parsed) ? parsed : null
  } catch {
    return null
  }
}

function stringifyTomlObject(obj: Record<string, unknown>): string {
  if (Object.keys(obj).length === 0) return ''
  let toml = stringifyToml(obj)
  if (!toml.endsWith('\n')) toml += '\n'
  return toml
}

function cleanModelIds(models: unknown): string[] {
  if (!Array.isArray(models)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const m of models) {
    if (typeof m !== 'string') continue
    const t = m.trim()
    if (!t || seen.has(t)) continue
    seen.add(t)
    out.push(t)
  }
  return out
}

// ---------------------------------------------------------------------------
// 模型提取
// ---------------------------------------------------------------------------

export function extractModels(agent: AgentKind, cfg: Record<string, unknown>): string[] {
  const out = new Set<string>()
  if (!isPlainObject(cfg)) return []
  if (agent === 'claude') {
    const env = isPlainObject(cfg.env) ? cfg.env : {}
    for (const [k, v] of Object.entries(env)) {
      if (typeof v === 'string' && v && k.endsWith('_MODEL')) out.add(v)
    }
    collectModelArray(cfg.models, out)
  } else if (agent === 'codex') {
    const catalog = cfg.modelCatalog as { models?: { model?: unknown }[] } | undefined
    for (const m of Array.isArray(catalog?.models) ? catalog.models : []) {
      if (m && typeof m.model === 'string' && m.model) out.add(m.model)
    }
    const config = typeof cfg.config === 'string' ? cfg.config : ''
    const match = config.match(/^\s*model\s*=\s*(?:"([^"]+)"|'([^']+)')/m)
    const model = match ? match[1] ?? match[2] : null
    if (model) out.add(model)
    collectModelArray(cfg.models, out)
  } else if (agent === 'pi') {
    collectModelIds(cfg.models, out)
    if (isPlainObject(cfg.providers)) {
      for (const [key, p] of Object.entries(cfg.providers)) {
        if (!isPlainObject(p)) continue
        const ids = new Set<string>()
        collectModelIds(p.models, ids)
        const prefix = key.trim()
        for (const id of ids) {
          // 多 provider map 下需用 `<key>/<id>` 标识归属；单 provider cfg.models 仍为裸 id
          out.add(!prefix || id.startsWith(`${prefix}/`) ? id : `${prefix}/${id}`)
        }
      }
    }
  } else {
    // opencode：尽力解析内联配置（JSON 字符串或对象）及 cfg 自身的 provider/models/model
    const sources: Record<string, unknown>[] = []
    const embedded = parseConfigRecord(cfg.config)
    if (embedded) sources.push(embedded)
    sources.push(cfg)
    for (const src of sources) {
      if (isPlainObject(src.provider)) {
        for (const [key, p] of Object.entries(src.provider)) {
          if (!isPlainObject(p)) continue
          const ids = new Set<string>()
          collectModelIds(p.models, ids)
          const prefix = key.trim()
          for (const id of ids) {
            // provider 下的模型需带 `<key>/` 前缀；仅当已以 `<key>/` 开头时原样保留
            out.add(!prefix || id.startsWith(`${prefix}/`) ? id : `${prefix}/${id}`)
          }
        }
      }
      collectModelIds(src.models, out)
      if (typeof src.model === 'string' && src.model.trim()) out.add(src.model.trim())
    }
  }
  return [...out]
}

function parseConfigRecord(v: unknown): Record<string, unknown> | null {
  if (isPlainObject(v)) return v
  if (typeof v === 'string') return parseJsonObjectString(v)
  return null
}

function firstModelFromUnknownList(value: unknown): string | null {
  if (!Array.isArray(value)) return null
  for (const item of value) {
    if (typeof item === 'string') {
      const t = item.trim()
      if (t) return t
    } else if (isPlainObject(item)) {
      const id = firstNonEmptyModel(item)
      if (id) return id
    }
  }
  return null
}

function piProvidersMapOf(cfg: Record<string, unknown>): Record<string, unknown> | null {
  if (!isPlainObject(cfg.providers)) return null
  return Object.keys(cfg.providers).length > 0 ? cfg.providers : null
}

function piMapSelectionKey(cfg: Record<string, unknown>, providerId?: string): string | null {
  const map = piProvidersMapOf(cfg)
  if (!map) return null
  const name = typeof cfg.name === 'string' ? cfg.name.trim() : ''
  if (name && Object.prototype.hasOwnProperty.call(map, name)) return name
  if (providerId && Object.prototype.hasOwnProperty.call(map, providerId)) return providerId
  return Object.keys(map)[0] ?? null
}

function piSelectedMapEntry(cfg: Record<string, unknown>, providerId?: string): Record<string, unknown> | null {
  const map = piProvidersMapOf(cfg)
  if (!map) return null
  const key = piMapSelectionKey(cfg, providerId)
  if (!key) return null
  const entry = map[key]
  return isPlainObject(entry) ? entry : null
}

/**
 * 从 Provider 原始配置推导默认模型（列 default_model 为空时的展示/编辑回退）：
 * - claude: env.ANTHROPIC_MODEL → 首个非空 *_MODEL env → 顶层 models[0]
 * - codex: 解析 config TOML 的顶层 model → 顶层 models[0]
 * - opencode: 解析后 config 的 model（保留完整 `${key}/${id}` 串）
 * - pi: 首个 model id（models[0] 的 id 或字符串；providers map 形态取所选条目）
 */
export function inferDefaultModel(agent: AgentKind, cfg: Record<string, unknown>): string | null {
  if (!isPlainObject(cfg)) return null
  if (agent === 'claude') {
    const env = isPlainObject(cfg.env) ? cfg.env : {}
    const direct = nonEmptyString(env.ANTHROPIC_MODEL)
    if (direct) return direct
    for (const [k, v] of Object.entries(env)) {
      if (!k.endsWith('_MODEL')) continue
      const val = nonEmptyString(v)
      if (val) return val
    }
    return firstModelFromUnknownList(cfg.models)
  }
  if (agent === 'codex') {
    if (typeof cfg.config === 'string') {
      const parsed = parseTomlObjectSafe(cfg.config)
      const model = parsed ? nonEmptyString(parsed.model) : null
      if (model) return model
    }
    return firstModelFromUnknownList(cfg.models)
  }
  if (agent === 'pi') {
    if (piProvidersMapOf(cfg)) {
      const key = piMapSelectionKey(cfg)
      const entry = piSelectedMapEntry(cfg)
      const rawModel = entry ? firstModelFromUnknownList(entry.models) : null
      if (!rawModel) return null
      return key && !rawModel.startsWith(`${key}/`) ? `${key}/${rawModel}` : rawModel
    }
    return firstModelFromUnknownList(cfg.models)
  }
  const merged = mergedOpenCodeConfig(cfg)
  return nonEmptyString(merged.model)
}

// ---------------------------------------------------------------------------
// Provider key 生成
// ---------------------------------------------------------------------------

export function providerKeyFor(_agent: AgentKind, id: string, name: string): string {
  let slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 32)
    .replace(/^[-.]+|[-.]+$/g, '')
  if (!slug || !/^[a-z0-9]/.test(slug)) {
    const fallbackId = id.replace(/[^a-zA-Z0-9]/g, '').slice(0, 8)
    slug = fallbackId ? `p${fallbackId}` : 'p'
  }
  return slug
}

// ---------------------------------------------------------------------------
// 简洁字段提取
// ---------------------------------------------------------------------------

export interface ProviderFields {
  baseUrl: string | null
  hasApiKey: boolean
  api: string | null
  npm: string | null
}

function isClaudeSecretEnvKey(key: string): boolean {
  return key !== 'ANTHROPIC_BASE_URL' && isSecretKey(key, true)
}

/** 解析 OpenCode 的合并配置：与 opencodeLaunch.buildOpenCodeConfig 语义一致（深拷贝，不改入参）。 */
function mergedOpenCodeConfig(raw: Record<string, unknown>): Record<string, unknown> {
  let result: Record<string, unknown> | null = null
  if (typeof raw.config === 'string') {
    const parsed = parseJsonObjectString(raw.config)
    if (parsed) result = cloneRecord(parsed)
  } else if (isPlainObject(raw.config)) {
    result = cloneRecord(raw.config)
  }
  if (result && Object.keys(result).length === 0) result = null
  if (isPlainObject(raw.provider)) {
    const providerClone = cloneRecord(raw.provider)
    if (!result) {
      result = { provider: providerClone }
    } else if (isPlainObject(result.provider)) {
      // 两边都有 provider：按 provider id 浅合并，config 内的同名条目优先
      const merged: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(providerClone)) defineOwn(merged, k, v)
      for (const [k, v] of Object.entries(result.provider)) defineOwn(merged, k, v)
      defineOwn(result, 'provider', merged)
    } else {
      defineOwn(result, 'provider', providerClone)
    }
  }
  if (!result) result = {}
  if (typeof raw.model === 'string' && raw.model.trim() && result.model === undefined) {
    defineOwn(result, 'model', raw.model.trim())
  }
  return result
}

export function extractProviderFields(
  agent: AgentKind,
  cfg: Record<string, unknown>,
  providerId?: string
): ProviderFields {
  const empty: ProviderFields = { baseUrl: null, hasApiKey: false, api: null, npm: null }
  if (!isPlainObject(cfg)) return empty

  if (agent === 'claude') {
    const env = isPlainObject(cfg.env) ? cfg.env : {}
    let hasApiKey = false
    for (const [k, v] of Object.entries(env)) {
      if (isClaudeSecretEnvKey(k) && typeof v === 'string' && v.trim()) hasApiKey = true
    }
    return { baseUrl: nonEmptyString(env.ANTHROPIC_BASE_URL), hasApiKey, api: null, npm: null }
  }

  if (agent === 'codex') {
    let baseUrl: string | null = null
    let hasBearer = false
    const parsed = typeof cfg.config === 'string' ? parseTomlObjectSafe(cfg.config) : null
    if (parsed) {
      const mp = nonEmptyString(parsed.model_provider)
      const providers = isPlainObject(parsed.model_providers) ? parsed.model_providers : null
      const target = mp && providers && isPlainObject(providers[mp]) ? providers[mp] : null
      if (target) {
        baseUrl = nonEmptyString(target.base_url)
        hasBearer = nonEmptyString(target.experimental_bearer_token) !== null
      }
    }
    const auth = isPlainObject(cfg.auth) ? cfg.auth : null
    const hasAuthKey = auth ? nonEmptyString(auth.OPENAI_API_KEY) !== null : false
    return { baseUrl, hasApiKey: hasAuthKey || hasBearer, api: null, npm: null }
  }

  if (agent === 'pi') {
    const src = piProvidersMapOf(cfg) ? (piSelectedMapEntry(cfg, providerId) ?? {}) : cfg
    return {
      baseUrl: nonEmptyString(src.baseUrl),
      hasApiKey: nonEmptyString(src.apiKey) !== null,
      api: nonEmptyString(src.api),
      npm: null
    }
  }

  // opencode
  const merged = mergedOpenCodeConfig(cfg)
  if (isPlainObject(merged.provider)) {
    for (const entry of Object.values(merged.provider)) {
      if (!isPlainObject(entry)) continue
      const options = isPlainObject(entry.options) ? entry.options : null
      return {
        baseUrl: options ? nonEmptyString(options.baseURL) : null,
        hasApiKey: options ? nonEmptyString(options.apiKey) !== null : false,
        api: null,
        npm: nonEmptyString(entry.npm)
      }
    }
  }
  return empty
}

// ---------------------------------------------------------------------------
// 脱敏与还原
// ---------------------------------------------------------------------------

const OMIT = Symbol('omit')

function maskGeneric(v: unknown, forceAllStrings: boolean, envMode = false): unknown {
  if (typeof v === 'string') return forceAllStrings && v.length > 0 ? PROVIDER_SECRET_MASK : v
  if (Array.isArray(v)) return v.map((x) => maskGeneric(x, forceAllStrings, envMode))
  if (isPlainObject(v)) {
    const out: Record<string, unknown> = {}
    for (const [k, val] of Object.entries(v)) {
      const childForce = forceAllStrings || (k === 'auth' && isPlainObject(val))
      const childEnvMode = envMode || (k === 'env' && isPlainObject(val))
      if (!childForce && typeof val === 'string' && val.length > 0 && isSecretKey(k, envMode)) {
        defineOwn(out, k, PROVIDER_SECRET_MASK)
      } else {
        defineOwn(out, k, maskGeneric(val, childForce, childEnvMode))
      }
    }
    return out
  }
  return v
}

// ---------------------------------------------------------------------------
// TOML 结构化脱敏/还原（codex config）
// ---------------------------------------------------------------------------

function serializeTomlObject(obj: Record<string, unknown>): string {
  let toml = stringifyToml(obj)
  if (!toml.endsWith('\n')) toml += '\n'
  return toml
}

function maskTomlNode(value: unknown, sensitiveContext: boolean): unknown {
  if (typeof value === 'string') {
    return sensitiveContext && value.length > 0 ? PROVIDER_SECRET_MASK : value
  }
  if (Array.isArray(value)) return value.map((item) => maskTomlNode(item, sensitiveContext))
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value)) {
      const keySensitive = sensitiveContext || GENERIC_SECRET_KEY_RE.test(k)
      defineOwn(out, k, maskTomlNode(v, keySensitive))
    }
    return out
  }
  return value
}

function maskTomlObject(obj: Record<string, unknown>): Record<string, unknown> {
  const masked = maskTomlNode(obj, false)
  return isPlainObject(masked) ? masked : {}
}

function restoreTomlNode(
  submitted: unknown,
  existing: unknown,
  sensitiveContext: boolean,
  inArray: boolean
): unknown {
  if (typeof submitted === 'string') {
    if (submitted === PROVIDER_SECRET_MASK && sensitiveContext) {
      if (typeof existing === 'string') return existing
      return inArray ? '' : OMIT
    }
    return submitted
  }
  if (Array.isArray(submitted)) {
    const exArr = Array.isArray(existing) ? existing : []
    const out: unknown[] = []
    for (let i = 0; i < submitted.length; i += 1) {
      const restored = restoreTomlNode(submitted[i], exArr[i], sensitiveContext, true)
      if (restored !== OMIT) out.push(restored)
    }
    return out
  }
  if (isPlainObject(submitted)) {
    const exObj = isPlainObject(existing) ? existing : null
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(submitted)) {
      const keySensitive = sensitiveContext || GENERIC_SECRET_KEY_RE.test(k)
      const exChild = exObj && Object.prototype.hasOwnProperty.call(exObj, k) ? exObj[k] : undefined
      const restored = restoreTomlNode(v, exChild, keySensitive, false)
      if (restored !== OMIT) defineOwn(out, k, restored)
    }
    return out
  }
  return submitted
}

// --- TOML 文本内的密钥赋值脱敏/还原（无法解析时的兜底） ---

const TOML_ASSIGN_RE =
  /^([ \t]*)((?:"[^"\r\n]*"|'[^'\r\n]*'|[A-Za-z0-9_.-]+))([ \t]*=[ \t]*)(?:"((?:[^"\\\r\n]|\\.)*)"|'([^'\r\n]*)')(.*)$/
const TOML_HEADER_RE = /^[ \t]*\[\[?([^[\]\r\n]+)\]\]?[ \t]*(?:#.*)?$/

function stripKeyQuotes(token: string): string {
  const t = token.trim()
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) return t.slice(1, -1)
  return t
}

function parseKeyPath(expr: string): string[] {
  const parts: string[] = []
  let cur = ''
  let quote: '"' | "'" | null = null
  for (let i = 0; i < expr.length; i += 1) {
    const ch = expr[i]
    if (quote) {
      if (ch === quote) quote = null
      else cur += ch
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (ch === '.') {
      if (cur.trim()) parts.push(cur.trim())
      cur = ''
      continue
    }
    cur += ch
  }
  if (cur.trim()) parts.push(cur.trim())
  return parts
}

function lookupPath(obj: Record<string, unknown> | null, path: string[]): unknown {
  let cur: unknown = obj
  for (const seg of path) {
    if (!isPlainObject(cur)) return undefined
    if (!Object.prototype.hasOwnProperty.call(cur, seg)) return undefined
    cur = cur[seg]
  }
  return cur
}

function formatTomlString(s: string, quote: '"' | "'"): string {
  if (quote === "'" && !s.includes("'") && !s.includes('\n') && !s.includes('\r')) return `'${s}'`
  const escaped = s
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\t/g, '\\t')
  return `"${escaped}"`
}

function transformTomlSecrets(
  toml: string,
  mode: 'mask' | 'restore',
  existingObj: Record<string, unknown> | null
): string {
  if (mode === 'restore' && !toml.includes(PROVIDER_SECRET_MASK)) return toml
  if (!toml) return toml
  const lines = toml.split('\n')
  let tablePath: string[] = []
  const out = lines.map((rawLine) => {
    const eol = rawLine.endsWith('\r') ? '\r' : ''
    const line = eol ? rawLine.slice(0, -1) : rawLine
    const header = line.match(TOML_HEADER_RE)
    if (header) {
      tablePath = parseKeyPath(header[1] ?? '')
      return rawLine
    }
    const m = line.match(TOML_ASSIGN_RE)
    if (!m) return rawLine
    const indent = m[1] ?? ''
    const keyToken = m[2] ?? ''
    const eq = m[3] ?? ''
    const dqVal: string | undefined = m[4]
    const sqVal: string | undefined = m[5]
    const rest = m[6] ?? ''
    const keyName = stripKeyQuotes(keyToken)
    if (!keyName || !GENERIC_SECRET_KEY_RE.test(keyName)) return rawLine
    const quote: '"' | "'" = dqVal !== undefined ? '"' : "'"
    const value = dqVal !== undefined ? dqVal : sqVal ?? ''
    if (mode === 'mask') {
      if (value.length === 0 || value === PROVIDER_SECRET_MASK) return rawLine
      return `${indent}${keyToken}${eq}${quote}${PROVIDER_SECRET_MASK}${quote}${rest}`
    }
    if (value !== PROVIDER_SECRET_MASK) return rawLine
    const path = [...tablePath, ...parseKeyPath(keyToken)]
    const found = lookupPath(existingObj, path)
    if (typeof found === 'string') {
      return `${indent}${keyToken}${eq}${formatTomlString(found, quote)}${rest}`
    }
    return `${indent}${keyToken}${eq}${quote === '"' ? '""' : "''"}${rest}`
  })
  return out.join('\n')
}

// --- JSON 文本内的密钥脱敏/还原（仅用于 config 字符串无法解析时的兜底） ---

function extractJsonRawString(text: string): string | null {
  try {
    const parsed: unknown = JSON.parse(`"${text}"`)
    return typeof parsed === 'string' ? parsed : null
  } catch {
    return null
  }
}

function maskUnparseableJsonSecrets(text: string): string {
  return text.replace(
    /("(?:[^"\\]|\\.)*")(\s*:\s*)"((?:[^"\\]|\\.)*)"/g,
    (match: string, rawKey: string, sep: string, rawVal: string): string => {
      let key = rawKey.slice(1, -1)
      try {
        const parsed: unknown = JSON.parse(rawKey)
        if (typeof parsed === 'string') key = parsed
      } catch {
        // 保底使用去引号文本
      }
      if (!GENERIC_SECRET_KEY_RE.test(key) || rawVal.length === 0) return match
      return `${rawKey}${sep}"${PROVIDER_SECRET_MASK}"`
    }
  )
}

function collectSecretStringsByKey(obj: unknown, out: Map<string, string>): void {
  if (Array.isArray(obj)) {
    for (const item of obj) collectSecretStringsByKey(item, out)
    return
  }
  if (!isPlainObject(obj)) return
  for (const [k, v] of Object.entries(obj)) {
    if (typeof v === 'string') {
      if (v.length > 0 && GENERIC_SECRET_KEY_RE.test(k) && !out.has(k)) out.set(k, v)
    } else {
      collectSecretStringsByKey(v, out)
    }
  }
}

function restoreUnparseableJsonSecrets(text: string, existingConfig: unknown): string {
  const existingObj = parseConfigRecord(existingConfig)
  const map = new Map<string, string>()
  if (existingObj) collectSecretStringsByKey(existingObj, map)
  return text.replace(
    /("(?:[^"\\]|\\.)*")(\s*:\s*)"((?:[^"\\]|\\.)*)"/g,
    (match: string, rawKey: string, sep: string, rawVal: string): string => {
      let key = rawKey.slice(1, -1)
      try {
        const parsed: unknown = JSON.parse(rawKey)
        if (typeof parsed === 'string') key = parsed
      } catch {
        // 保底使用去引号文本
      }
      if (!GENERIC_SECRET_KEY_RE.test(key)) return match
      const value = extractJsonRawString(rawVal) ?? rawVal
      if (value !== PROVIDER_SECRET_MASK) return match
      const found = map.get(key)
      return found !== undefined ? `${rawKey}${sep}${JSON.stringify(found)}` : `${rawKey}${sep}""`
    }
  )
}

function maskInlineJsonConfig(text: string): string {
  try {
    const parsed: unknown = JSON.parse(text.replace(/^\uFEFF/, ''))
    return JSON.stringify(maskGeneric(parsed, false))
  } catch {
    return maskUnparseableJsonSecrets(text)
  }
}

function restoreInlineJsonConfig(text: string, existingConfig: unknown): string {
  if (!text.includes(PROVIDER_SECRET_MASK)) return text
  try {
    const parsed: unknown = JSON.parse(text.replace(/^\uFEFF/, ''))
    const existingObj = parseConfigRecord(existingConfig)
    const restored = restoreGeneric(parsed, existingObj, false)
    if (restored === OMIT) return text
    return JSON.stringify(restored)
  } catch {
    return restoreUnparseableJsonSecrets(text, existingConfig)
  }
}

export function maskSecrets(agent: AgentKind, config: Record<string, unknown>): Record<string, unknown> {
  if (!isPlainObject(config)) return {}
  const masked = maskGeneric(config, false) as Record<string, unknown>
  if (agent === 'codex' && typeof masked.config === 'string') {
    const parsed = parseTomlObjectSafe(masked.config)
    if (parsed) {
      masked.config = serializeTomlObject(maskTomlObject(parsed))
    } else {
      masked.config = transformTomlSecrets(masked.config, 'mask', null)
    }
  } else if (agent === 'opencode' && typeof masked.config === 'string') {
    masked.config = maskInlineJsonConfig(masked.config)
  }
  return masked
}

function restoreGeneric(
  submitted: unknown,
  existing: unknown,
  forceAllStrings: boolean,
  envMode = false
): unknown {
  if (typeof submitted === 'string') {
    return forceAllStrings && submitted === PROVIDER_SECRET_MASK ? OMIT : submitted
  }
  if (Array.isArray(submitted)) {
    const exArr = Array.isArray(existing) ? existing : []
    const out: unknown[] = []
    for (let i = 0; i < submitted.length; i += 1) {
      const item = submitted[i]
      if (typeof item === 'string' && item === PROVIDER_SECRET_MASK && forceAllStrings) {
        if (typeof exArr[i] === 'string') out.push(exArr[i])
        continue
      }
      const restored = restoreGeneric(item, exArr[i], forceAllStrings, envMode)
      if (restored !== OMIT) out.push(restored)
    }
    return out
  }
  if (isPlainObject(submitted)) {
    const exObj = isPlainObject(existing) ? existing : null
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(submitted)) {
      const childForce = forceAllStrings || (k === 'auth' && isPlainObject(v))
      const childEnvMode = envMode || (k === 'env' && isPlainObject(v))
      const exChild = exObj && Object.prototype.hasOwnProperty.call(exObj, k) ? exObj[k] : undefined
      if (typeof v === 'string') {
        if (v === PROVIDER_SECRET_MASK && (childForce || isSecretKey(k, envMode))) {
          if (typeof exChild === 'string') defineOwn(out, k, exChild)
          continue
        }
        defineOwn(out, k, v)
        continue
      }
      if (isPlainObject(v) || Array.isArray(v)) {
        const restored = restoreGeneric(v, exChild, childForce, childEnvMode)
        if (restored !== OMIT) defineOwn(out, k, restored)
        continue
      }
      defineOwn(out, k, v)
    }
    return out
  }
  return submitted
}

export function restoreSecrets(
  agent: AgentKind,
  submitted: Record<string, unknown>,
  existing: Record<string, unknown> | null
): Record<string, unknown> {
  const sub = isPlainObject(submitted) ? submitted : {}
  const ex = isPlainObject(existing) ? existing : null
  const restored = restoreGeneric(sub, ex, false)
  const result = isPlainObject(restored) ? restored : {}
  if (agent === 'codex' && typeof result.config === 'string') {
    if (result.config.includes(PROVIDER_SECRET_MASK)) {
      const submittedObj = parseTomlObjectSafe(result.config)
      if (submittedObj) {
        const existingObj = ex && typeof ex.config === 'string' ? parseTomlObjectSafe(ex.config) : null
        const restored = restoreTomlNode(submittedObj, existingObj ?? {}, false, false)
        result.config = serializeTomlObject(isPlainObject(restored) ? restored : {})
      } else {
        const existingObj = ex && typeof ex.config === 'string' ? parseTomlObjectSafe(ex.config) : null
        result.config = transformTomlSecrets(result.config, 'restore', existingObj)
      }
    }
  } else if (agent === 'opencode' && typeof result.config === 'string') {
    result.config = restoreInlineJsonConfig(result.config, ex ? ex.config : null)
  }
  return result
}

// ---------------------------------------------------------------------------
// 输入校验
// ---------------------------------------------------------------------------

const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F-\u009F]/

export function validateProviderInput(input: ProviderInput): string | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return '参数无效'
  const raw: Record<string, unknown> = input as unknown as Record<string, unknown>

  if (typeof raw.name !== 'string') return 'name 必须为字符串'
  const name = raw.name.trim()
  if (!name) return 'name 不能为空'
  if (name.length > 100) return 'name 不能超过 100 个字符'
  if (CONTROL_CHAR_RE.test(raw.name)) return 'name 不能包含控制字符'

  if (raw.baseUrl !== undefined) {
    if (typeof raw.baseUrl !== 'string') return 'baseUrl 必须为字符串'
    const baseUrl = raw.baseUrl.trim()
    if (baseUrl.length > 2048) return 'baseUrl 不能超过 2048 个字符'
    if (baseUrl && !/^https?:\/\//.test(baseUrl)) return 'baseUrl 必须以 http:// 或 https:// 开头'
  }

  if (raw.defaultModel !== undefined) {
    if (typeof raw.defaultModel !== 'string') return 'defaultModel 必须为字符串'
    if (raw.defaultModel.trim().length > 200) return 'defaultModel 不能超过 200 个字符'
  }

  if (raw.models !== undefined) {
    if (!Array.isArray(raw.models)) return 'models 必须为字符串数组'
    let count = 0
    for (const item of raw.models) {
      if (typeof item !== 'string') return 'models 每项必须为字符串'
      const t = item.trim()
      if (t.length > 200) return 'models 每项不能超过 200 个字符'
      if (t) count += 1
    }
    if (count > 200) return 'models 最多 200 个'
  }

  if (raw.api !== undefined) {
    if (typeof raw.api !== 'string') return 'api 必须为字符串'
    if (raw.api.trim().length > 64) return 'api 不能超过 64 个字符'
  }

  if (raw.npm !== undefined) {
    if (typeof raw.npm !== 'string') return 'npm 必须为字符串'
    if (raw.npm.trim().length > 128) return 'npm 不能超过 128 个字符'
  }

  if (raw.apiKey !== undefined && raw.apiKey !== null && typeof raw.apiKey !== 'string') {
    return 'apiKey 必须为字符串'
  }

  if (raw.costMultiplier !== undefined) {
    if (typeof raw.costMultiplier !== 'number' || !Number.isFinite(raw.costMultiplier)) {
      return 'costMultiplier 必须为有限数'
    }
    if (!(raw.costMultiplier > 0) || raw.costMultiplier > 100) {
      return 'costMultiplier 必须大于 0 且不超过 100'
    }
  }

  if (raw.useAdvanced === true) {
    if (!isPlainObject(raw.advancedConfig)) return 'advancedConfig 必须为 JSON 对象'
  }

  return null
}

// ---------------------------------------------------------------------------
// 配置构建
// ---------------------------------------------------------------------------

type ApiKeyAction = { kind: 'keep' } | { kind: 'clear' } | { kind: 'set'; value: string }

function apiKeyAction(input: ProviderInput): ApiKeyAction {
  if (input.clearApiKey === true) return { kind: 'clear' }
  if (input.apiKey === null) return { kind: 'clear' }
  if (typeof input.apiKey === 'string') {
    const t = input.apiKey.trim()
    if (t) return { kind: 'set', value: t }
  }
  return { kind: 'keep' }
}

function applyClaudeApiKey(raw: Record<string, unknown>, action: ApiKeyAction, ensureEnvOnClear: boolean): void {
  if (action.kind === 'keep') return
  if (action.kind === 'clear') {
    if (isPlainObject(raw.env)) {
      for (const key of Object.keys(raw.env)) {
        if (isClaudeSecretEnvKey(key)) delete raw.env[key]
      }
    } else if (ensureEnvOnClear) {
      raw.env = {}
    }
    return
  }
  const env = isPlainObject(raw.env) ? raw.env : (raw.env = {})
  const hasAuthToken = nonEmptyString(env.ANTHROPIC_AUTH_TOKEN) !== null
  const hasApiKey = nonEmptyString(env.ANTHROPIC_API_KEY) !== null
  const target = hasAuthToken || !hasApiKey ? 'ANTHROPIC_AUTH_TOKEN' : 'ANTHROPIC_API_KEY'
  defineOwn(env, target, action.value)
}

function buildClaudeRaw(
  existing: Record<string, unknown> | null,
  input: ProviderInput
): Record<string, unknown> {
  const raw = existing ? cloneRecord(existing) : {}
  const action = apiKeyAction(input)
  // 确保 env 为 plain object（非对象则重置）
  if (!isPlainObject(raw.env)) raw.env = {}
  const env = raw.env as Record<string, unknown>

  if (input.baseUrl !== undefined) {
    const trimmed = input.baseUrl.trim()
    if (trimmed) defineOwn(env, 'ANTHROPIC_BASE_URL', trimmed)
    else delete env.ANTHROPIC_BASE_URL
  }
  applyClaudeApiKey(raw, action, true)
  if (input.models !== undefined) {
    raw.models = cleanModelIds(input.models)
  }
  if (input.defaultModel !== undefined) {
    const dm = input.defaultModel.trim()
    if (dm) defineOwn(env, 'ANTHROPIC_MODEL', dm)
    else delete env.ANTHROPIC_MODEL
  }
  return raw
}

function findCodexBearerTarget(parsed: Record<string, unknown>): Record<string, unknown> | null {
  const modelProvider = parsed.model_provider
  if (typeof modelProvider !== 'string' || !modelProvider) return null
  const providers = parsed.model_providers
  if (!isPlainObject(providers)) return null
  const target = providers[modelProvider]
  if (!isPlainObject(target)) return null
  return Object.prototype.hasOwnProperty.call(target, 'experimental_bearer_token') ? target : null
}

/** 设置/清除 API Key 时同步更新/删除目标 provider 表的 experimental_bearer_token。 */
function applyCodexBearerAction(parsed: Record<string, unknown>, action: ApiKeyAction): void {
  if (action.kind === 'keep') return
  const target = findCodexBearerTarget(parsed)
  if (!target) return
  if (action.kind === 'clear') delete target.experimental_bearer_token
  else target.experimental_bearer_token = action.value
}

function syncCodexBearerToken(raw: Record<string, unknown>, action: ApiKeyAction): void {
  if (action.kind === 'keep') return
  if (typeof raw.config !== 'string') return
  const parsed = parseTomlObjectSafe(raw.config)
  if (!parsed) return
  applyCodexBearerAction(parsed, action)
  raw.config = stringifyTomlObject(parsed)
}

function buildCodexRaw(
  existing: Record<string, unknown> | null,
  input: ProviderInput
): Record<string, unknown> {
  const raw = existing ? cloneRecord(existing) : {}
  const existingConfig = typeof raw.config === 'string' ? raw.config : ''
  const parsed = parseTomlObjectSafe(existingConfig) ?? {}
  const action = apiKeyAction(input)

  if (action.kind === 'clear') {
    if (isPlainObject(raw.auth)) delete raw.auth.OPENAI_API_KEY
  } else if (action.kind === 'set') {
    const auth = isPlainObject(raw.auth) ? raw.auth : (raw.auth = {})
    defineOwn(auth, 'OPENAI_API_KEY', action.value)
  }

  if (input.baseUrl !== undefined) {
    const trimmed = input.baseUrl.trim()
    if (trimmed) {
      // 仅 baseUrl 非空时创建/切换 model_provider 与条目，避免官方 OpenAI Provider 被路由到空自定义表
      const providerName = nonEmptyString(parsed.model_provider) ?? 'custom'
      defineOwn(parsed, 'model_provider', providerName)
      const providers = isPlainObject(parsed.model_providers)
        ? parsed.model_providers
        : (parsed.model_providers = {})
      const existingEntry = isPlainObject(providers[providerName]) ? providers[providerName] : null
      const entry = existingEntry ?? (providers[providerName] = {} as Record<string, unknown>)
      if (!existingEntry || Object.keys(existingEntry).length === 0) {
        if (!Object.prototype.hasOwnProperty.call(entry, 'name')) defineOwn(entry, 'name', providerName)
        if (!Object.prototype.hasOwnProperty.call(entry, 'requires_openai_auth')) {
          defineOwn(entry, 'requires_openai_auth', true)
        }
        if (!Object.prototype.hasOwnProperty.call(entry, 'wire_api')) {
          const wire = typeof entry.wire_api === 'string' && entry.wire_api ? entry.wire_api : 'responses'
          defineOwn(entry, 'wire_api', wire)
        }
      }
      defineOwn(entry, 'base_url', trimmed)
    } else {
      // baseUrl 为空：只删除已有条目的 base_url，不创建/切换 model_provider 或空表
      const providerName = nonEmptyString(parsed.model_provider)
      const providers = isPlainObject(parsed.model_providers) ? parsed.model_providers : null
      const entry =
        providerName && providers && isPlainObject(providers[providerName])
          ? providers[providerName]
          : null
      if (entry) delete entry.base_url
    }
  }

  applyCodexBearerAction(parsed, action)

  if (input.defaultModel !== undefined) {
    const dm = input.defaultModel.trim()
    if (dm) defineOwn(parsed, 'model', dm)
    else delete parsed.model
  }

  if (input.models !== undefined) {
    const ids = cleanModelIds(input.models)
    if (ids.length === 0) {
      delete raw.modelCatalog
    } else {
      const existingCatalog = isPlainObject(raw.modelCatalog) ? raw.modelCatalog : null
      const oldModels = existingCatalog && Array.isArray(existingCatalog.models) ? existingCatalog.models : []
      const byModel = new Map<string, Record<string, unknown>>()
      for (const item of oldModels) {
        if (!isPlainObject(item)) continue
        const mid = typeof item.model === 'string' ? item.model.trim() : ''
        if (mid && !byModel.has(mid)) byModel.set(mid, item)
      }
      const models = ids.map((mid) => {
        const prev = byModel.get(mid)
        if (prev) {
          const clone = cloneRecord(prev)
          defineOwn(clone, 'model', mid)
          return clone
        }
        return { model: mid, displayName: mid }
      })
      const catalog: Record<string, unknown> = existingCatalog ? cloneRecord(existingCatalog) : {}
      defineOwn(catalog, 'models', models)
      raw.modelCatalog = catalog
    }
  }

  raw.config = stringifyTomlObject(parsed)
  return raw
}

function isSafeProviderKey(s: string): boolean {
  return /^[A-Za-z0-9._-]+$/.test(s)
}

function piModelsById(existingModels: unknown): Map<string, Record<string, unknown>> {
  const map = new Map<string, Record<string, unknown>>()
  const add = (id: string, entry: Record<string, unknown> | null): void => {
    if (!id || map.has(id)) return
    if (entry) {
      const clone = cloneRecord(entry)
      if (typeof clone.id !== 'string' || !clone.id.trim()) defineOwn(clone, 'id', id)
      map.set(id, clone)
    } else {
      map.set(id, { id, name: id })
    }
  }
  if (Array.isArray(existingModels)) {
    for (const item of existingModels) {
      if (typeof item === 'string') {
        const t = item.trim()
        if (t) add(t, null)
      } else if (isPlainObject(item)) {
        const id = firstNonEmptyModel(item)
        if (id) {
          const clone = cloneRecord(item)
          defineOwn(clone, 'id', id)
          add(id, clone)
        }
      }
    }
  } else if (isPlainObject(existingModels)) {
    for (const [key, value] of Object.entries(existingModels)) {
      const keyTrim = key.trim()
      if (isPlainObject(value)) {
        const id = nonEmptyString(value.id) ?? keyTrim
        if (id) {
          const clone = cloneRecord(value)
          defineOwn(clone, 'id', id)
          add(id, clone)
        }
      } else if (keyTrim) {
        add(keyTrim, null)
      }
    }
  }
  return map
}

function buildPiRaw(
  existing: Record<string, unknown> | null,
  id: string,
  name: string,
  input: ProviderInput
): Record<string, unknown> {
  const raw = existing ? cloneRecord(existing) : {}
  const existingName = typeof raw.name === 'string' ? raw.name.trim() : ''
  const selectedMapKey = piMapSelectionKey(raw, id)
  const key = existingName && isSafeProviderKey(existingName) ? existingName : providerKeyFor('pi', id, name)
  defineOwn(raw, 'name', key)

  const providersMap = piProvidersMapOf(raw)
  if (providersMap) {
    // providers map 形态：简洁表单写回选中的 map 条目，保持与 ompLaunch/全局写入一致
    if (!selectedMapKey) return raw
    const entry = isPlainObject(providersMap[selectedMapKey])
      ? providersMap[selectedMapKey]
      : (providersMap[selectedMapKey] = {} as Record<string, unknown>)

    if (input.baseUrl !== undefined) {
      const trimmed = input.baseUrl.trim()
      if (trimmed) defineOwn(entry, 'baseUrl', trimmed)
      else delete entry.baseUrl
    }
    if (input.api !== undefined) {
      const trimmed = input.api.trim()
      defineOwn(entry, 'api', trimmed || 'openai-completions')
    }

    const action = apiKeyAction(input)
    if (action.kind === 'clear') delete entry.apiKey
    else if (action.kind === 'set') defineOwn(entry, 'apiKey', action.value)

    if (input.models !== undefined) {
      const existingById = piModelsById(entry.models)
      const ids = cleanModelIds(input.models).map((mid) =>
        selectedMapKey && mid.startsWith(`${selectedMapKey}/`)
          ? mid.slice(selectedMapKey.length + 1)
          : mid
      )
      defineOwn(
        entry,
        'models',
        ids.map((mid) => existingById.get(mid) ?? { id: mid, name: mid })
      )
    }
    return raw
  }

  if (input.baseUrl !== undefined) {
    const trimmed = input.baseUrl.trim()
    if (trimmed) defineOwn(raw, 'baseUrl', trimmed)
    else delete raw.baseUrl
  }
  if (input.api !== undefined) {
    const trimmed = input.api.trim()
    defineOwn(raw, 'api', trimmed || 'openai-completions')
  } else if (existing === null) {
    defineOwn(raw, 'api', 'openai-completions')
  }

  const action = apiKeyAction(input)
  if (action.kind === 'clear') delete raw.apiKey
  else if (action.kind === 'set') defineOwn(raw, 'apiKey', action.value)

  if (input.models !== undefined) {
    const existingById = piModelsById(raw.models)
    const ids = cleanModelIds(input.models)
    raw.models = ids.map((mid) => {
      const prev = existingById.get(mid)
      if (prev) return prev
      return { id: mid, name: mid }
    })
  }
  return raw
}

function openCodeModelsMap(existingModels: unknown): Map<string, Record<string, unknown>> {
  const map = new Map<string, Record<string, unknown>>()
  if (isPlainObject(existingModels)) {
    for (const [k, v] of Object.entries(existingModels)) {
      const id = k.trim()
      if (!id || map.has(id)) continue
      map.set(id, isPlainObject(v) ? cloneRecord(v) : { name: id })
    }
  } else if (Array.isArray(existingModels)) {
    for (const item of existingModels) {
      if (typeof item === 'string') {
        const id = item.trim()
        if (id && !map.has(id)) map.set(id, { name: id })
      } else if (isPlainObject(item)) {
        const id = firstNonEmptyModel(item)
        if (id && !map.has(id)) map.set(id, cloneRecord(item))
      }
    }
  }
  return map
}

interface OpenCodeEntryContext {
  merged: Record<string, unknown>
  key: string
  entry: Record<string, unknown>
}

function ensureOpenCodeEntry(
  raw: Record<string, unknown>,
  id: string,
  name: string
): OpenCodeEntryContext {
  const merged = mergedOpenCodeConfig(raw)
  let provider: Record<string, unknown>
  if (isPlainObject(merged.provider)) {
    provider = merged.provider
  } else {
    provider = {}
    defineOwn(merged, 'provider', provider)
  }
  const keys = Object.keys(provider)
  const key = keys.length > 0 ? keys[0] : providerKeyFor('opencode', id, name)
  let entry: Record<string, unknown>
  if (isPlainObject(provider[key])) {
    entry = provider[key]
  } else {
    entry = {}
    defineOwn(provider, key, entry)
  }
  return { merged, key, entry }
}

function applyOpenCodeApiKey(entry: Record<string, unknown>, action: ApiKeyAction): void {
  if (action.kind === 'keep') return
  if (action.kind === 'clear') {
    if (isPlainObject(entry.options)) delete entry.options.apiKey
    return
  }
  const options = isPlainObject(entry.options) ? entry.options : (entry.options = {})
  defineOwn(options, 'apiKey', action.value)
}

function buildOpenCodeRaw(
  existing: Record<string, unknown> | null,
  id: string,
  name: string,
  input: ProviderInput
): Record<string, unknown> {
  const raw = existing ? cloneRecord(existing) : {}
  const { merged, key, entry } = ensureOpenCodeEntry(raw, id, name)
  const action = apiKeyAction(input)

  if (input.npm !== undefined) {
    const trimmed = input.npm.trim()
    if (trimmed) defineOwn(entry, 'npm', trimmed)
    else delete entry.npm
  }
  if (input.baseUrl !== undefined) {
    const options = isPlainObject(entry.options) ? entry.options : (entry.options = {})
    const trimmed = input.baseUrl.trim()
    if (trimmed) defineOwn(options, 'baseURL', trimmed)
    else delete options.baseURL
  }
  applyOpenCodeApiKey(entry, action)

  if (input.models !== undefined) {
    const existingMap = openCodeModelsMap(entry.models)
    const next: Record<string, unknown> = {}
    for (const mid of cleanModelIds(input.models)) {
      const bare = mid.startsWith(`${key}/`) ? mid.slice(key.length + 1) : mid
      const prev = existingMap.get(bare) ?? existingMap.get(mid)
      defineOwn(next, bare, prev ?? { name: bare })
    }
    defineOwn(entry, 'models', next)
  }

  if (input.defaultModel !== undefined) {
    const dm = input.defaultModel.trim()
    if (dm) defineOwn(merged, 'model', dm.startsWith(`${key}/`) ? dm : `${key}/${dm}`)
    else delete merged.model
  }

  raw.config = JSON.stringify(merged)
  return raw
}

function resolveProviderModelInput(input: ProviderInput): ProviderInput {
  if (input.defaultModel === undefined) return input
  const explicit = input.defaultModel.trim()
  const fallback = cleanModelIds(input.models)[0] ?? ''
  const value = explicit || fallback
  if (value === input.defaultModel) return input
  return { ...input, defaultModel: value }
}

function applyClaudeDefaultModel(raw: Record<string, unknown>, value: string): void {
  if (value) {
    const env = isPlainObject(raw.env) ? raw.env : (raw.env = {})
    defineOwn(env, 'ANTHROPIC_MODEL', value)
  } else if (isPlainObject(raw.env)) {
    delete raw.env.ANTHROPIC_MODEL
  }
}

function applyCodexDefaultModel(raw: Record<string, unknown>, value: string): void {
  if (typeof raw.config !== 'string') return
  const parsed = parseTomlObjectSafe(raw.config)
  if (!parsed) return
  if (value) defineOwn(parsed, 'model', value)
  else delete parsed.model
  raw.config = stringifyTomlObject(parsed)
}

function applyOpenCodeDefaultModel(
  raw: Record<string, unknown>,
  id: string,
  name: string,
  value: string
): void {
  if (typeof raw.config === 'string' && raw.config.trim()) {
    const parsed = parseJsonObjectString(raw.config)
    if (!parsed) return
  }
  const { merged, key } = ensureOpenCodeEntry(raw, id, name)
  if (value) defineOwn(merged, 'model', value.startsWith(`${key}/`) ? value : `${key}/${value}`)
  else delete merged.model
  raw.config = JSON.stringify(merged)
}

function applyDefaultModelToRaw(
  agent: AgentKind,
  raw: Record<string, unknown>,
  value: string,
  id: string,
  name: string
): void {
  if (agent === 'claude') applyClaudeDefaultModel(raw, value)
  else if (agent === 'codex') applyCodexDefaultModel(raw, value)
  else if (agent === 'opencode') applyOpenCodeDefaultModel(raw, id, name, value)
  // pi 的默认模型只存在列中，raw 无对应字段
}

export function buildProviderConfig(opts: {
  agent: AgentKind
  id: string
  name: string
  existing: Record<string, unknown> | null
  input: ProviderInput
}): Record<string, unknown> {
  const { agent, id, name, existing } = opts
  const input = resolveProviderModelInput(opts.input)
  const existingRaw = isPlainObject(existing) ? existing : null
  const action = apiKeyAction(input)

  if (input.useAdvanced === true) {
    const submitted = isPlainObject(input.advancedConfig) ? input.advancedConfig : {}
    const raw = restoreSecrets(agent, submitted, existingRaw)
    if (action.kind !== 'keep') {
      if (agent === 'claude') {
        applyClaudeApiKey(raw, action, false)
      } else if (agent === 'codex') {
        if (action.kind === 'clear') {
          if (isPlainObject(raw.auth)) delete raw.auth.OPENAI_API_KEY
        } else {
          const auth = isPlainObject(raw.auth) ? raw.auth : (raw.auth = {})
          defineOwn(auth, 'OPENAI_API_KEY', action.value)
        }
        syncCodexBearerToken(raw, action)
      } else if (agent === 'pi') {
        if (action.kind === 'clear') delete raw.apiKey
        else defineOwn(raw, 'apiKey', action.value)
      } else {
        if (action.kind === 'set') {
          const { merged, entry } = ensureOpenCodeEntry(raw, id, name)
          applyOpenCodeApiKey(entry, action)
          raw.config = JSON.stringify(merged)
        } else {
          const merged = mergedOpenCodeConfig(raw)
          const provider = isPlainObject(merged.provider) ? merged.provider : null
          const first = provider ? Object.values(provider).find((v) => isPlainObject(v)) : null
          if (
            isPlainObject(first) &&
            isPlainObject(first.options) &&
            Object.prototype.hasOwnProperty.call(first.options, 'apiKey')
          ) {
            delete first.options.apiKey
            raw.config = JSON.stringify(merged)
          }
        }
      }
    }
    if (input.defaultModel !== undefined) {
      applyDefaultModelToRaw(agent, raw, input.defaultModel, id, name)
    }
    return raw
  }

  if (agent === 'claude') return buildClaudeRaw(existingRaw, input)
  if (agent === 'codex') return buildCodexRaw(existingRaw, input)
  if (agent === 'pi') return buildPiRaw(existingRaw, id, name, input)
  return buildOpenCodeRaw(existingRaw, id, name, input)
}
