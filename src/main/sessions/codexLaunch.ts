import fs from 'node:fs'
import path from 'node:path'
import type { ProviderInfo } from '../../shared/types'
import { baseEnvObject, syncUserSkillsDir, type LaunchSpec } from './launchTypes'

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

function removeFileIfExists(filePath: string): void {
  try {
    fs.unlinkSync(filePath)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
  }
}

export function buildCodexHome(
  homeDir: string,
  provider: ProviderInfo | null,
  reporterPath: string,
  userSkillsDir?: string | null
): void {
  fs.mkdirSync(homeDir, { recursive: true })
  syncUserSkillsDir(path.join(homeDir, 'skills'), userSkillsDir)
  const authPath = path.join(homeDir, 'auth.json')
  const catalogPath = path.join(homeDir, 'agent-panel-model-catalog.json')
  // Resume / rerun reuses the same CODEX_HOME: drop files managed here so stale
  // credentials or catalog from a previous provider never leak into this launch.
  removeFileIfExists(authPath)
  removeFileIfExists(catalogPath)

  const cfg = provider?.settingsConfig ?? {}
  let lines = (typeof cfg.config === 'string' ? cfg.config : '').split('\n').filter((l) => !/^\s*notify\s*=/.test(l))
  while (lines.length > 0 && lines[lines.length - 1].trim() === '') lines.pop()

  // TOML 顶层键必须写在任何 [table] 之前，否则会被归入最后一个表
  const topLines: string[] = []
  if (cfg.modelCatalog) {
    topLines.push('model_catalog_json = "agent-panel-model-catalog.json"')
    const firstTable = lines.findIndex((l) => /^\s*\[/.test(l))
    const topEnd = firstTable === -1 ? lines.length : firstTable
    lines = [
      ...lines.slice(0, topEnd).filter((l) => !/^\s*model_catalog_json\s*=/.test(l)),
      ...lines.slice(topEnd)
    ]
  }
  topLines.push(`notify = ["node", ${JSON.stringify(reporterPath)}, "codex"]`)
  const body = lines.join('\n').trimEnd()
  const config = `${topLines.join('\n')}\n${body}`.trimEnd() + '\n'
  if (cfg.modelCatalog) {
    fs.writeFileSync(catalogPath, JSON.stringify(cfg.modelCatalog, null, 2))
  }
  const auth = isPlainObject(cfg.auth) ? cfg.auth : {}
  if (Object.keys(auth).length > 0) fs.writeFileSync(authPath, JSON.stringify(auth, null, 2))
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
  const prompt = typeof input.prompt === 'string' ? input.prompt : ''
  if (prompt.trim()) args.push('--', prompt)
  return { command: 'codex', args, env, codexHome: input.codexHome }
}
