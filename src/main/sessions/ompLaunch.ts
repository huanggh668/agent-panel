import fs from 'node:fs'
import path from 'node:path'
import type { ProviderInfo } from '../../shared/types'
import { baseEnvObject, type LaunchSpec } from './launchTypes'

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

function providersMapOf(cfg: Record<string, unknown>): Record<string, unknown> | null {
  // 空对象视为非 map 形态，回退单 provider 字段与 name/id
  if (!isPlainObject(cfg.providers)) return null
  return Object.keys(cfg.providers).length > 0 ? cfg.providers : null
}

function firstModelId(raw: unknown): string {
  if (!Array.isArray(raw)) return ''
  const first = raw[0]
  if (typeof first === 'string') return first.trim()
  if (isPlainObject(first) && typeof first.id === 'string') return first.id.trim()
  return ''
}

function findMapModelOwner(map: Record<string, unknown>, model: string): string | null {
  for (const [key, entry] of Object.entries(map)) {
    if (!isPlainObject(entry) || !Array.isArray(entry.models)) continue
    for (const item of entry.models) {
      const id =
        typeof item === 'string'
          ? item.trim()
          : isPlainObject(item) && typeof item.id === 'string'
            ? item.id.trim()
            : ''
      if (id && id === model) return key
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
  const explicit = typeof model === 'string' ? model.trim() : ''
  if (map && explicit) {
    // 已带 map key 前缀的引用原样保留；否则按 map 各条目的模型裸 id 归属
    const slash = explicit.indexOf('/')
    if (slash > 0 && Object.prototype.hasOwnProperty.call(map, explicit.slice(0, slash))) {
      return explicit
    }
    const owner = findMapModelOwner(map, explicit)
    if (owner) return `${owner}/${explicit}`
  }
  const mapEntry = selectedMapEntry(provider, cfg)
  const m =
    explicit ||
    (mapEntry ? firstModelId(mapEntry.models) : '') ||
    (provider.models[0] ?? '').trim() ||
    firstModelId(cfg.models)
  if (!m) return null
  return m.startsWith(`${key}/`) ? m : `${key}/${m}`
}

export function writeOmpHome(homeDir: string, provider: ProviderInfo): void {
  fs.mkdirSync(homeDir, { recursive: true })
  const cfg = provider.settingsConfig ?? {}
  const map = providersMapOf(cfg)
  let modelsJson: Record<string, unknown>
  if (map) {
    modelsJson = { providers: map }
  } else if (Array.isArray(cfg.models) || typeof cfg.baseUrl === 'string') {
    const key = ompProviderKey(provider)
    const entry: Record<string, unknown> = {
      name: typeof cfg.name === 'string' && cfg.name ? cfg.name : key
    }
    if (typeof cfg.baseUrl === 'string') entry.baseUrl = cfg.baseUrl
    if (typeof cfg.api === 'string') entry.api = cfg.api
    if (typeof cfg.apiKey === 'string') entry.apiKey = cfg.apiKey
    if (Array.isArray(cfg.models)) entry.models = cfg.models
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
