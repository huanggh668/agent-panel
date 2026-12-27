import type { DB } from '../db/db'
import { isAgentKind } from '../../shared/defaults'
import type { AgentKind } from '../../shared/types'
import { getProviderRaw, setDefaultProviderId } from './providerStore'
import { applyGlobalDefault } from './globalConfigWriter'

export interface SetDefaultProviderOptions {
  db: DB
  agent: AgentKind
  providerId: string
  backupRoot: string
  homeDir: string
  now?: number
  env?: NodeJS.ProcessEnv
}

export interface SetDefaultProviderResult {
  ok: boolean
  error?: string
  backupDir?: string
}

/**
 * 面板原生「设为默认」：先把 Provider 配置写入对应 Agent 的全局配置（带备份/回滚），
 * 成功后再更新面板数据库中的 is_default；写全局失败时面板默认保持不变。
 */
export function setDefaultProvider(opts: SetDefaultProviderOptions): SetDefaultProviderResult {
  if (!isAgentKind(opts.agent)) return { ok: false, error: '参数无效' }
  if (typeof opts.providerId !== 'string' || !opts.providerId) {
    return { ok: false, error: '未找到对应的 provider' }
  }
  const provider = getProviderRaw(opts.db, opts.providerId)
  if (!provider || provider.appType !== opts.agent) {
    return { ok: false, error: '未找到对应的 provider' }
  }

  const applied = applyGlobalDefault({
    agent: opts.agent,
    provider,
    defaultModel: provider.defaultModel ?? null,
    backupRoot: opts.backupRoot,
    homeDir: opts.homeDir,
    now: opts.now,
    env: opts.env
  })
  if (!applied.ok) {
    return { ok: false, error: applied.error, backupDir: applied.backupDir }
  }

  const updated = setDefaultProviderId(opts.db, opts.agent, opts.providerId)
  if (!updated.ok) {
    return {
      ok: false,
      error: updated.error ?? '更新默认 Provider 失败',
      backupDir: applied.backupDir
    }
  }
  return { ok: true, backupDir: applied.backupDir }
}
