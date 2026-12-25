import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { buildClaudeHooksSettings, ensureGlobalClaudeHooks, mergeHooksIntoGlobalSettings, writeClaudeHooksSettings } from '../../src/main/sessions/hooksSettings'
import { buildClaudeLaunch } from '../../src/main/sessions/claudeLaunch'
import { buildCodexHome, buildCodexLaunch } from '../../src/main/sessions/codexLaunch'
import type { ProviderInfo } from '../../src/shared/types'

const dirs: string[] = []
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'launch-'))
  dirs.push(d)
  return d
}

afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

const claudeProvider: ProviderInfo = {
  id: 'c1', appType: 'claude', name: 'oksec',
  settingsConfig: { env: { ANTHROPIC_BASE_URL: 'https://ai.oksec.com', ANTHROPIC_AUTH_TOKEN: 'sk-test' } },
  category: null, websiteUrl: null, notes: null, costMultiplier: 1, isCurrent: true, endpoints: [], models: []
}
const codexProvider: ProviderInfo = {
  id: 'x1', appType: 'codex', name: 'oksec-codex',
  settingsConfig: {
    auth: { OPENAI_API_KEY: 'sk-x' },
    config: 'model_provider = "custom"\nmodel = "deepseek-flash"\n[model_providers.custom]\nbase_url = "https://ai.hangxia.cc/v1"',
    modelCatalog: { models: [{ model: 'deepseek-flash' }] }
  },
  category: null, websiteUrl: null, notes: null, costMultiplier: 1, isCurrent: true, endpoints: [], models: []
}

describe('claude hooks settings', () => {
  it('builds hooks for all six events', () => {
    const s = buildClaudeHooksSettings('C:\\app\\hook-reporter.cjs')
    expect(Object.keys(s.hooks).sort()).toEqual(['Notification', 'PostToolUse', 'SessionEnd', 'SessionStart', 'Stop', 'UserPromptSubmit'])
    const cmd = (s.hooks.Stop as any)[0].hooks[0].command as string
    expect(cmd).toContain('hook-reporter.cjs')
    expect(cmd).toContain('claude')
  })

  it('writes hooks settings to disk and creates missing parent directories', () => {
    const file = path.join(tmp(), 'nested', 'hooks.json')
    writeClaudeHooksSettings(file, 'C:\\app\\hook-reporter.cjs')
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    expect(Object.keys(parsed.hooks).sort()).toEqual(['Notification', 'PostToolUse', 'SessionEnd', 'SessionStart', 'Stop', 'UserPromptSubmit'])
  })

  it('merges hooks without dropping existing entries and is idempotent', () => {
    const existing = {
      env: { A: '1' },
      hooks: {
        Stop: [
          { hooks: [{ type: 'command', command: 'echo custom' }] },
          { hooks: [{ type: 'command', command: 'node "old/hook-reporter.cjs" claude' }] }
        ]
      }
    }
    const once = mergeHooksIntoGlobalSettings(existing, 'C:\\app\\hook-reporter.cjs')
    const twice = mergeHooksIntoGlobalSettings(once, 'C:\\app\\hook-reporter.cjs')
    expect((twice as any).env.A).toBe('1')
    const stop = (twice as any).hooks.Stop as any[]
    expect(stop).toHaveLength(2)
    expect(JSON.stringify(stop)).toContain('echo custom')
    expect(JSON.stringify(stop)).not.toContain('old/hook-reporter.cjs')
    expect(JSON.stringify(twice)).toBe(JSON.stringify(once))
  })

  it('backups before writing global settings', () => {
    const dir = tmp()
    const file = path.join(dir, 'settings.json')
    fs.writeFileSync(file, JSON.stringify({ env: { A: '1' } }))
    ensureGlobalClaudeHooks(file, 'C:\\app\\hook-reporter.cjs', path.join(dir, 'backup'))
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).hooks.Stop).toBeTruthy()
    expect(fs.readdirSync(path.join(dir, 'backup'))).toHaveLength(1)
  })
})

describe('claudeLaunch', () => {
  it('injects provider env, panel env, base env, flags and prompt', () => {
    const spec = buildClaudeLaunch({
      provider: claudeProvider, model: 'deepseek-v4-flash[1M]', prompt: '修复 bug',
      hooksSettingsPath: 'C:\\app\\hooks.json', baseEnv: { PATH: 'C:\\bin', EMPTY: undefined }, panelEnv: { AGENT_PANEL_TASK_ID: 't1' }
    })
    expect(spec.command).toBe('claude')
    expect(spec.args).toEqual(['--settings', 'C:\\app\\hooks.json', '--model', 'deepseek-v4-flash[1M]', '修复 bug'])
    expect(spec.env.ANTHROPIC_BASE_URL).toBe('https://ai.oksec.com')
    expect(spec.env.ANTHROPIC_AUTH_TOKEN).toBe('sk-test')
    expect(spec.env.AGENT_PANEL_TASK_ID).toBe('t1')
    expect(spec.env.PATH).toBe('C:\\bin')
    expect(spec.env).not.toHaveProperty('EMPTY')
    expect(spec.codexHome).toBeNull()
  })

  it('resumes a session with model omitted and keeps empty prompt out of args', () => {
    const hooksPath = 'C:\\app\\hooks.json'
    const resumed = buildClaudeLaunch({
      provider: claudeProvider, model: null, prompt: '继续',
      hooksSettingsPath: hooksPath, baseEnv: {}, panelEnv: {}, resumeSessionId: 'sid-1'
    })
    expect(resumed.args).toEqual(['--settings', hooksPath, '--resume', 'sid-1', '继续'])

    const emptyPrompt = buildClaudeLaunch({
      provider: claudeProvider, model: null, prompt: '',
      hooksSettingsPath: hooksPath, baseEnv: {}, panelEnv: {}, resumeSessionId: 'sid-1'
    })
    expect(emptyPrompt.args).toEqual(['--settings', hooksPath, '--resume', 'sid-1'])
  })
})

describe('codexLaunch', () => {
  it('generates isolated CODEX_HOME with config, notify, auth and catalog', () => {
    const home = path.join(tmp(), 'codex-home')
    buildCodexHome(home, codexProvider, 'C:\\app\\hook-reporter.cjs')
    const config = fs.readFileSync(path.join(home, 'config.toml'), 'utf8')
    expect(config).toContain('model = "deepseek-flash"')
    expect(config).toContain('notify = ["node", "C:\\\\app\\\\hook-reporter.cjs", "codex"]')
    const lines = config.split('\n')
    const notifyLine = lines.findIndex((l) => l.startsWith('notify ='))
    const firstTable = lines.findIndex((l) => l.startsWith('['))
    expect(notifyLine).toBeGreaterThanOrEqual(0)
    expect(firstTable).toBeGreaterThanOrEqual(0)
    expect(notifyLine).toBeLessThan(firstTable)
    expect(config).toContain('model_catalog_json = "cc-switch-model-catalog.json"')
    expect(JSON.parse(fs.readFileSync(path.join(home, 'auth.json'), 'utf8'))).toEqual({ OPENAI_API_KEY: 'sk-x' })
    expect(JSON.parse(fs.readFileSync(path.join(home, 'cc-switch-model-catalog.json'), 'utf8'))).toEqual({ models: [{ model: 'deepseek-flash' }] })
  })

  it('does not duplicate model_catalog_json or notify when provider config already has them', () => {
    const home = path.join(tmp(), 'codex-home')
    const provider: ProviderInfo = {
      ...codexProvider,
      settingsConfig: {
        config: 'model = "deepseek-flash"\nmodel_catalog_json = "cc-switch-model-catalog.json"\nnotify = ["old"]\n[model_providers.custom]\nbase_url = "https://ai.hangxia.cc/v1"',
        modelCatalog: { models: [{ model: 'deepseek-flash' }] }
      }
    }
    buildCodexHome(home, provider, 'C:\\app\\hook-reporter.cjs')
    const config = fs.readFileSync(path.join(home, 'config.toml'), 'utf8')
    expect(config.match(/model_catalog_json\s*=/g)).toHaveLength(1)
    expect(config.match(/^\s*notify\s*=/gm)).toHaveLength(1)
    expect(config).toContain('notify = ["node", "C:\\\\app\\\\hook-reporter.cjs", "codex"]')
    expect(config).not.toContain('notify = ["old"]')
  })

  it('sets CODEX_HOME and model flag', () => {
    const spec = buildCodexLaunch({
      provider: codexProvider, model: 'deepseek-flash', prompt: '写测试', codexHome: 'C:\\homes\\t1',
      baseEnv: {}, panelEnv: { AGENT_PANEL_TASK_ID: 't1' }
    })
    expect(spec.command).toBe('codex')
    expect(spec.args).toEqual(['-m', 'deepseek-flash', '写测试'])
    expect(spec.env.CODEX_HOME).toBe('C:\\homes\\t1')
    expect(spec.env.AGENT_PANEL_TASK_ID).toBe('t1')
    expect(spec.codexHome).toBe('C:\\homes\\t1')
  })

  it('resumes a session with empty prompt and keeps base env', () => {
    const spec = buildCodexLaunch({
      provider: codexProvider, model: 'deepseek-flash', prompt: '', codexHome: 'C:\\homes\\t1',
      baseEnv: { PATH: 'C:\\bin', EMPTY: undefined }, panelEnv: { AGENT_PANEL_TASK_ID: 't1' }, resumeSessionId: 'th-1'
    })
    expect(spec.args).toEqual(['-m', 'deepseek-flash', 'resume', 'th-1'])
    expect(spec.env.PATH).toBe('C:\\bin')
    expect(spec.env).not.toHaveProperty('EMPTY')
  })
})

describe('null provider', () => {
  it('claude launch does not throw and omits provider env', () => {
    const spec = buildClaudeLaunch({
      provider: null, model: null, prompt: 'hello',
      hooksSettingsPath: null, baseEnv: { PATH: 'C:\\bin' }, panelEnv: { AGENT_PANEL_TASK_ID: 't1' }
    })
    expect(spec.args).toEqual(['hello'])
    expect(spec.env.PATH).toBe('C:\\bin')
    expect(spec.env.AGENT_PANEL_TASK_ID).toBe('t1')
    expect(spec.env.ANTHROPIC_BASE_URL).toBeUndefined()
  })

  it('codex home writes only a notify config and no auth.json', () => {
    const home = path.join(tmp(), 'codex-home')
    expect(() => buildCodexHome(home, null, 'C:\\app\\hook-reporter.cjs')).not.toThrow()
    const config = fs.readFileSync(path.join(home, 'config.toml'), 'utf8')
    expect(config).toBe('notify = ["node", "C:\\\\app\\\\hook-reporter.cjs", "codex"]\n')
    expect(fs.existsSync(path.join(home, 'auth.json'))).toBe(false)
    expect(fs.existsSync(path.join(home, 'cc-switch-model-catalog.json'))).toBe(false)

    const spec = buildCodexLaunch({
      provider: null, model: null, prompt: 'hello', codexHome: home, baseEnv: {}, panelEnv: {}
    })
    expect(spec.args).toEqual(['hello'])
    expect(spec.env.CODEX_HOME).toBe(home)
  })
})
