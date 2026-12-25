import fs from 'node:fs'
import path from 'node:path'
import type { ProviderInfo } from '../../shared/types'
import { baseEnvObject, type LaunchSpec } from './launchTypes'

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

export function buildCodexHome(homeDir: string, provider: ProviderInfo | null, reporterPath: string): void {
  fs.mkdirSync(homeDir, { recursive: true })
  const cfg = provider?.settingsConfig ?? {}
  let config = typeof cfg.config === 'string' ? cfg.config : ''
  config = config.split('\n').filter((l) => !/^\s*notify\s*=/.test(l)).join('\n').trimEnd()
  // TOML 顶层键必须写在任何 [table] 之前，否则会被归入最后一个表
  const topLines: string[] = []
  if (cfg.modelCatalog && !/^\s*model_catalog_json\s*=/m.test(config)) {
    topLines.push('model_catalog_json = "cc-switch-model-catalog.json"')
  }
  topLines.push(`notify = ["node", ${JSON.stringify(reporterPath)}, "codex"]`)
  config = `${topLines.join('\n')}\n${config}`.trimEnd() + '\n'
  if (cfg.modelCatalog) {
    fs.writeFileSync(path.join(homeDir, 'cc-switch-model-catalog.json'), JSON.stringify(cfg.modelCatalog, null, 2))
  }
  const auth = isPlainObject(cfg.auth) ? cfg.auth : {}
  if (Object.keys(auth).length > 0) fs.writeFileSync(path.join(homeDir, 'auth.json'), JSON.stringify(auth, null, 2))
  fs.writeFileSync(path.join(homeDir, 'config.toml'), config)
}

export function buildCodexLaunch(input: {
  provider: ProviderInfo | null
  model: string | null
  prompt: string
  codexHome: string
  baseEnv: NodeJS.ProcessEnv
  panelEnv: Record<string, string>
  resumeSessionId?: string | null
}): LaunchSpec {
  const env = baseEnvObject(input.baseEnv)
  Object.assign(env, input.panelEnv)
  env.CODEX_HOME = input.codexHome
  const args: string[] = []
  if (input.model) args.push('-m', input.model)
  if (input.resumeSessionId) args.push('resume', input.resumeSessionId)
  if (input.prompt) args.push(input.prompt)
  return { command: 'codex', args, env, codexHome: input.codexHome }
}
