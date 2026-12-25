import type { ProviderInfo } from '../../shared/types'
import { baseEnvObject, type LaunchSpec } from './launchTypes'

export function buildClaudeLaunch(input: {
  provider: ProviderInfo | null
  model: string | null
  prompt: string
  hooksSettingsPath: string | null
  baseEnv: NodeJS.ProcessEnv
  panelEnv: Record<string, string>
  resumeSessionId?: string | null
}): LaunchSpec {
  const env = baseEnvObject(input.baseEnv)
  const rawEnv = input.provider?.settingsConfig?.env
  const providerEnv = rawEnv && typeof rawEnv === 'object' && !Array.isArray(rawEnv) ? (rawEnv as Record<string, unknown>) : {}
  for (const [k, v] of Object.entries(providerEnv)) if (typeof v === 'string') env[k] = v
  Object.assign(env, input.panelEnv)
  const args: string[] = []
  if (input.hooksSettingsPath) args.push('--settings', input.hooksSettingsPath)
  if (input.model) args.push('--model', input.model)
  if (input.resumeSessionId) args.push('--resume', input.resumeSessionId)
  const prompt = typeof input.prompt === 'string' ? input.prompt : ''
  if (prompt.trim()) args.push('--', prompt)
  return { command: 'claude', args, env, codexHome: null }
}
