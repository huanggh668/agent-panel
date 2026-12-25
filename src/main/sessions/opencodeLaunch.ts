import type { ProviderInfo } from '../../shared/types'
import { baseEnvObject, type LaunchSpec } from './launchTypes'

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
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
  const model = typeof input.model === 'string' ? input.model.trim() : ''
  if (model) args.push('-m', model)
  const prompt = typeof input.prompt === 'string' ? input.prompt : ''
  if (prompt.trim()) args.push(prompt.startsWith('-') ? ` ${prompt}` : prompt)
  return { command: 'opencode', args, env, codexHome: null }
}
