import type { ProviderInfo } from '../../shared/types'
import { baseEnvObject, type LaunchSpec } from './launchTypes'

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

function openCodeProviderMap(provider: ProviderInfo): Record<string, unknown> | null {
  const cfg = provider.settingsConfig
  if (!isPlainObject(cfg)) return null
  if (typeof cfg.config === 'string') {
    try {
      const parsed: unknown = JSON.parse(cfg.config)
      if (
        isPlainObject(parsed) &&
        isPlainObject(parsed.provider) &&
        Object.keys(parsed.provider).length > 0
      ) {
        return parsed.provider
      }
    } catch {
      // 非法 config 字符串忽略，继续尝试顶层 provider 映射
    }
  } else if (
    isPlainObject(cfg.config) &&
    isPlainObject(cfg.config.provider) &&
    Object.keys(cfg.config.provider).length > 0
  ) {
    return cfg.config.provider
  }
  if (isPlainObject(cfg.provider) && Object.keys(cfg.provider).length > 0) {
    return cfg.provider
  }
  return null
}

/** 取 Provider 配置的 provider map key（优先 config 里的 provider，其次顶层 provider 映射）。 */
export function openCodeProviderKey(provider: ProviderInfo): string | null {
  const map = openCodeProviderMap(provider)
  if (!map) return null
  return Object.keys(map)[0] ?? null
}

/**
 * 把模型解析为 OpenCode 的 `<provider>/<model>` 引用：
 * - 空模型返回 null；
 * - 模型首段已是 provider map 中任一 key 时原样返回（多 provider 场景不叠前缀）；
 * - 已带首个 provider key 前缀时幂等返回；
 * - 无 provider key 时原样返回。
 */
export function resolveOpenCodeModelRef(provider: ProviderInfo, model: string | null): string | null {
  const raw = typeof model === 'string' ? model.trim() : ''
  if (!raw) return null
  const map = openCodeProviderMap(provider)
  if (!map) return raw
  const keys = Object.keys(map)
  const primaryKey = keys[0]
  if (!primaryKey) return raw
  const slash = raw.indexOf('/')
  if (slash > 0) {
    const head = raw.slice(0, slash)
    if (keys.includes(head)) return raw
  }
  return raw.startsWith(`${primaryKey}/`) ? raw : `${primaryKey}/${raw}`
}

export function buildOpenCodeConfig(provider: ProviderInfo | null): Record<string, unknown> | null {
  const cfg = provider?.settingsConfig
  if (!isPlainObject(cfg)) return null
  let result: Record<string, unknown> | null = null
  if (typeof cfg.config === 'string') {
    try {
      const parsed: unknown = JSON.parse(cfg.config)
      if (isPlainObject(parsed)) result = { ...parsed }
    } catch {
      // 解析失败忽略，继续尝试 provider 映射
    }
  } else if (isPlainObject(cfg.config)) {
    result = { ...cfg.config }
  }
  if (result && Object.keys(result).length === 0) result = null
  if (isPlainObject(cfg.provider)) {
    if (!result) {
      result = { provider: cfg.provider }
    } else if (isPlainObject(result.provider)) {
      // 两边都有 provider：按 provider id 浅合并，config 内的同名条目优先
      result = { ...result, provider: { ...cfg.provider, ...result.provider } }
    } else {
      result = { ...result, provider: cfg.provider }
    }
  }
  if (!result) return null
  if (typeof cfg.model === 'string' && cfg.model.trim() && result.model === undefined) {
    result.model = cfg.model.trim()
  }
  return result
}

export function buildOpenCodeLaunch(input: {
  provider: ProviderInfo | null
  model: string | null
  prompt: string
  baseEnv: NodeJS.ProcessEnv
  panelEnv: Record<string, string>
  resumeSessionId?: string | null
}): LaunchSpec {
  const env = baseEnvObject(input.baseEnv)
  Object.assign(env, input.panelEnv)
  const cfg = buildOpenCodeConfig(input.provider)
  if (cfg) env.OPENCODE_CONFIG_CONTENT = JSON.stringify(cfg)

  // 非交互 run：session idle 后退出，便于面板按进程退出判定完成
  const args: string[] = ['run']
  // 当前面板不捕获 opencode sessionId，因此无法恢复；若后续捕获可直接使用 -s。
  if (input.resumeSessionId) args.push('-s', input.resumeSessionId)
  const rawModel = typeof input.model === 'string' ? input.model.trim() : ''
  const modelRef = rawModel
    ? input.provider
      ? resolveOpenCodeModelRef(input.provider, rawModel)
      : rawModel
    : null
  if (modelRef) args.push('-m', modelRef)
  const prompt = typeof input.prompt === 'string' ? input.prompt : ''
  if (prompt.trim()) args.push(prompt.startsWith('-') ? ` ${prompt}` : prompt)
  return { command: 'opencode', args, env, codexHome: null }
}
