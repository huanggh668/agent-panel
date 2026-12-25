import fs from 'node:fs'
import path from 'node:path'
import type { ProviderInfo } from '../../shared/types'
import { baseEnvObject, syncUserSkillsDir, type LaunchSpec } from './launchTypes'

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

function providersMapOf(cfg: Record<string, unknown>): Record<string, unknown> | null {
  // 空对象视为非 map 形态，回退单 provider 字段与 name/id
  if (!isPlainObject(cfg.providers)) return null
  return Object.keys(cfg.providers).length > 0 ? cfg.providers : null
}

/**
 * 把 omp 的 models 规范化为数组：
 * - 数组原样返回；
 * - 纯对象键值 map → `{ ...value, id }`（value 内已有非空字符串 id 则保留，否则取 key）；
 * - 其它 → 空数组。
 */
function normalizeModels(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw
  if (!isPlainObject(raw)) return []
  return Object.entries(raw).map(([key, value]) => {
    const base = isPlainObject(value) ? value : {}
    const existingId = typeof base.id === 'string' && base.id.trim() ? base.id : key
    return { ...base, id: existingId }
  })
}

function firstModelId(raw: unknown): string {
  const models = normalizeModels(raw)
  const first = models[0]
  if (typeof first === 'string') return first.trim()
  if (isPlainObject(first) && typeof first.id === 'string') return first.id.trim()
  return ''
}

function mapEntryModelsContain(entry: unknown, modelId: string): boolean {
  if (!isPlainObject(entry)) return false
  for (const item of normalizeModels(entry.models)) {
    const id =
      typeof item === 'string'
        ? item.trim()
        : isPlainObject(item) && typeof item.id === 'string'
          ? item.id.trim()
          : ''
    if (id && id === modelId) return true
  }
  return false
}

/**
 * 解析模型在多 provider map 中的精确归属：
 * 1. 某条目 models 中存在 id 严格等于 model → `${key}/${model}`；
 * 2. 若 model 已带 `<key>/<rest>` 且该条目 models 含 rest → 原样返回；
 * 3. 否则返回 null（未归属）。
 */
export function resolveMapModelRef(map: Record<string, unknown>, model: string): string | null {
  for (const [key, entry] of Object.entries(map)) {
    if (mapEntryModelsContain(entry, model)) return `${key}/${model}`
  }
  const slash = model.indexOf('/')
  if (slash > 0) {
    const head = model.slice(0, slash)
    const rest = model.slice(slash + 1)
    if (Object.prototype.hasOwnProperty.call(map, head) && mapEntryModelsContain(map[head], rest)) {
      return model
    }
  }
  return null
}

export function ompProviderKey(provider: ProviderInfo): string {
  const cfg = provider.settingsConfig ?? {}
  const name = typeof cfg.name === 'string' ? cfg.name.trim() : ''
  const map = providersMapOf(cfg)
  if (map) {
    const hasKey = (k: string): boolean => Object.prototype.hasOwnProperty.call(map, k)
    if (name && hasKey(name)) return name
    if (hasKey(provider.id)) return provider.id
    return Object.keys(map)[0]
  }
  return name || provider.id
}

function selectedMapEntry(provider: ProviderInfo, cfg: Record<string, unknown>): Record<string, unknown> | null {
  const map = providersMapOf(cfg)
  if (!map) return null
  const entry = map[ompProviderKey(provider)]
  return isPlainObject(entry) ? entry : null
}

export function ompModelRef(provider: ProviderInfo, model: string | null): string | null {
  const cfg = provider.settingsConfig ?? {}
  const key = ompProviderKey(provider)
  const map = providersMapOf(cfg)
  const mapEntry = selectedMapEntry(provider, cfg)
  const explicit = typeof model === 'string' ? model.trim() : ''
  // 候选模型：显式 model → 所选 key 条目 models[0] → provider.models[0] → cfg.models[0]
  const m =
    explicit ||
    (mapEntry ? firstModelId(mapEntry.models) : '') ||
    (provider.models[0] ?? '').trim() ||
    firstModelId(cfg.models)
  if (!m) return null
  if (map) {
    const resolved = resolveMapModelRef(map, m)
    if (resolved) return resolved
    // 完全找不到归属：裸 id 回退所选 key；已带 `/` 的引用保持原样，避免叠加重复前缀
    return m.includes('/') ? m : `${key}/${m}`
  }
  return m.startsWith(`${key}/`) ? m : `${key}/${m}`
}

export function writeOmpHome(
  homeDir: string,
  provider: ProviderInfo,
  opts?: { userSkillsDir?: string | null }
): void {
  fs.mkdirSync(homeDir, { recursive: true })
  syncUserSkillsDir(path.join(homeDir, 'skills'), opts?.userSkillsDir)
  const cfg = provider.settingsConfig ?? {}
  const map = providersMapOf(cfg)
  let modelsJson: Record<string, unknown>
  if (map) {
    modelsJson = { providers: map }
  } else if (
    Array.isArray(cfg.models) ||
    isPlainObject(cfg.models) ||
    typeof cfg.baseUrl === 'string'
  ) {
    const key = ompProviderKey(provider)
    const entry: Record<string, unknown> = {
      name: typeof cfg.name === 'string' && cfg.name ? cfg.name : key
    }
    if (typeof cfg.baseUrl === 'string') entry.baseUrl = cfg.baseUrl
    if (typeof cfg.api === 'string') entry.api = cfg.api
    if (typeof cfg.apiKey === 'string') entry.apiKey = cfg.apiKey
    entry.models = normalizeModels(cfg.models)
    modelsJson = { providers: { [key]: entry } }
  } else {
    modelsJson = { providers: {} }
  }
  // 每次覆盖写，避免复用目录时残留旧 provider 的凭证或模型
  fs.writeFileSync(path.join(homeDir, 'models.json'), JSON.stringify(modelsJson, null, 2))
  fs.writeFileSync(path.join(homeDir, 'config.yml'), 'skills:\n  enableClaudeUser: true\n')
}

export function buildOmpLaunch(input: {
  provider: ProviderInfo | null
  model: string | null
  prompt: string
  ompHome: string | null
  baseEnv: NodeJS.ProcessEnv
  panelEnv: Record<string, string>
  sessionId?: string | null
  resumeSessionId?: string | null
}): LaunchSpec {
  const env = baseEnvObject(input.baseEnv)
  Object.assign(env, input.panelEnv)
  if (input.ompHome) env.PI_CODING_AGENT_DIR = input.ompHome

  const args: string[] = []
  const modelRef = input.provider ? ompModelRef(input.provider, input.model) : null
  if (modelRef) args.push('--model', modelRef)
  if (input.ompHome) args.push('--session-dir', path.join(input.ompHome, 'sessions'))
  if (input.resumeSessionId) args.push('--resume', input.resumeSessionId)
  else if (input.sessionId) args.push('--session-id', input.sessionId)

  const prompt = typeof input.prompt === 'string' ? input.prompt : ''
  if (prompt.trim()) {
    // omp 未文档化 `--`，以 `-` 开头的 prompt 前加一个空格避免被当作选项
    args.push(prompt.startsWith('-') ? ` ${prompt}` : prompt)
  }
  return { command: 'omp', args, env, codexHome: input.ompHome }
}
