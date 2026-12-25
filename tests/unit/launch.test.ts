import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  buildClaudeHooksSettings,
  ensureGlobalClaudeHooks,
  hookCommand,
  mergeHooksIntoGlobalSettings,
  writeClaudeHooksSettings
} from '../../src/main/sessions/hooksSettings'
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
  id: 'c1', appType: 'claude', name: 'demo',
  settingsConfig: { env: { ANTHROPIC_BASE_URL: 'https://ai.example.com', ANTHROPIC_AUTH_TOKEN: 'sk-test' } },
  category: null, websiteUrl: null, notes: null, costMultiplier: 1, isCurrent: true, endpoints: [], models: []
}
const codexProvider: ProviderInfo = {
  id: 'x1', appType: 'codex', name: 'demo-codex',
  settingsConfig: {
    auth: { OPENAI_API_KEY: 'sk-x' },
    config: 'model_provider = "custom"\nmodel = "deepseek-flash"\n[model_providers.custom]\nbase_url = "https://api.example.com/v1"',
    modelCatalog: { models: [{ model: 'deepseek-flash' }] }
  },
  category: null, websiteUrl: null, notes: null, costMultiplier: 1, isCurrent: true, endpoints: [], models: []
}

describe('claude hooks settings', () => {
  it('builds hooks for all six events with the exact reporter command', () => {
    const s = buildClaudeHooksSettings('C:\\app\\hook-reporter.cjs')
    expect(Object.keys(s.hooks).sort()).toEqual(['Notification', 'PostToolUse', 'SessionEnd', 'SessionStart', 'Stop', 'UserPromptSubmit'])
    const cmd = (s.hooks.Stop as any)[0].hooks[0].command as string
    expect(cmd).toBe('node "C:\\\\app\\\\hook-reporter.cjs" claude')
    expect(cmd).toBe(hookCommand('C:\\app\\hook-reporter.cjs'))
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

  it('keeps user hooks that merely resemble the reporter command or mix commands', () => {
    const reporter = 'C:\\app\\hook-reporter.cjs'
    const similar = { hooks: [{ type: 'command', command: 'node "D:\\other\\my-hook-reporter.cjs" claude' }] }
    const echo = { hooks: [{ type: 'command', command: 'echo hook-reporter.cjs' }] }
    const mixed = {
      hooks: [
        { type: 'command', command: hookCommand(reporter) },
        { type: 'command', command: 'echo custom' }
      ]
    }
    const existing = { hooks: { Stop: [similar, echo, mixed] } }
    const merged = mergeHooksIntoGlobalSettings(existing, reporter) as any
    const stop = merged.hooks.Stop as any[]
    expect(stop).toHaveLength(4)
    expect(stop[0]).toEqual(similar)
    expect(stop[1]).toEqual(echo)
    expect(stop[2]).toEqual(mixed)
    expect(stop[3]).toEqual({ hooks: [{ type: 'command', command: hookCommand(reporter) }] })
  })

  it('backs up the original settings before writing', () => {
    const dir = tmp()
    const file = path.join(dir, 'settings.json')
    const original = JSON.stringify({ env: { A: '1' } }, null, 2)
    fs.writeFileSync(file, original)
    const backupDir = path.join(dir, 'backup')
    ensureGlobalClaudeHooks(file, 'C:\\app\\hook-reporter.cjs', backupDir)
    const backupFiles = fs.readdirSync(backupDir)
    expect(backupFiles).toHaveLength(1)
    expect(fs.readFileSync(path.join(backupDir, backupFiles[0]), 'utf8')).toBe(original)
    const written = JSON.parse(fs.readFileSync(file, 'utf8'))
    expect(written.env.A).toBe('1')
    expect(written.hooks.Stop).toBeTruthy()
  })

  it('skips backup and write when the merged settings are semantically unchanged', () => {
    const dir = tmp()
    const file = path.join(dir, 'settings.json')
    fs.writeFileSync(file, JSON.stringify({ env: { A: '1' } }))
    const backupDir = path.join(dir, 'backup')
    ensureGlobalClaudeHooks(file, 'C:\\app\\hook-reporter.cjs', backupDir)
    const firstWrite = fs.readFileSync(file, 'utf8')
    const firstBackups = fs.readdirSync(backupDir)
    expect(firstBackups).toHaveLength(1)

    ensureGlobalClaudeHooks(file, 'C:\\app\\hook-reporter.cjs', backupDir)
    expect(fs.readdirSync(backupDir)).toEqual(firstBackups)
    expect(fs.readFileSync(file, 'utf8')).toBe(firstWrite)
  })

  it('strips a UTF-8 BOM before parsing global settings', () => {
    const dir = tmp()
    const file = path.join(dir, 'settings.json')
    fs.writeFileSync(file, '\uFEFF' + JSON.stringify({ env: { B: '2' } }))
    ensureGlobalClaudeHooks(file, 'C:\\app\\hook-reporter.cjs', path.join(dir, 'backup'))
    const written = JSON.parse(fs.readFileSync(file, 'utf8'))
    expect(written.env.B).toBe('2')
    expect(written.hooks.Stop).toBeTruthy()
  })

  it('throws on invalid or non-object JSON without modifying the file', () => {
    const invalidContents = ['{not json', '[]', '"str"', 'null', '42']
    for (const raw of invalidContents) {
      const dir = tmp()
      const file = path.join(dir, 'settings.json')
      const backupDir = path.join(dir, 'backup')
      fs.writeFileSync(file, raw)
      expect(() => ensureGlobalClaudeHooks(file, 'C:\\app\\hook-reporter.cjs', backupDir), raw).toThrow()
      expect(fs.readFileSync(file, 'utf8'), raw).toBe(raw)
      expect(fs.existsSync(backupDir), raw).toBe(false)
      expect(fs.readdirSync(dir), raw).toEqual(['settings.json'])
    }
  })
})

describe('claudeLaunch', () => {
  it('injects provider env, panel env, base env, flags and prompt', () => {
    const baseEnv: NodeJS.ProcessEnv = { PATH: 'C:\\bin', EMPTY: undefined }
    const spec = buildClaudeLaunch({
      provider: claudeProvider, model: 'deepseek-v4-flash[1M]', prompt: '修复 bug',
      hooksSettingsPath: 'C:\\app\\hooks.json', baseEnv, panelEnv: { AGENT_PANEL_TASK_ID: 't1' }
    })
    expect(spec.command).toBe('claude')
    expect(spec.args).toEqual(['--settings', 'C:\\app\\hooks.json', '--model', 'deepseek-v4-flash[1M]', '--', '修复 bug'])
    expect(spec.env.ANTHROPIC_BASE_URL).toBe('https://ai.example.com')
    expect(spec.env.ANTHROPIC_AUTH_TOKEN).toBe('sk-test')
    expect(spec.env.AGENT_PANEL_TASK_ID).toBe('t1')
    expect(spec.env.PATH).toBe('C:\\bin')
    expect(spec.env).not.toHaveProperty('EMPTY')
    expect(spec.codexHome).toBeNull()
    expect(baseEnv).toEqual({ PATH: 'C:\\bin', EMPTY: undefined })
  })

  it('resumes a session with model omitted and separates the prompt with --', () => {
    const hooksPath = 'C:\\app\\hooks.json'
    const resumed = buildClaudeLaunch({
      provider: claudeProvider, model: null, prompt: '继续',
      hooksSettingsPath: hooksPath, baseEnv: {}, panelEnv: {}, resumeSessionId: 'sid-1'
    })
    expect(resumed.args).toEqual(['--settings', hooksPath, '--resume', 'sid-1', '--', '继续'])
  })

  it('omits -- and prompt when the prompt is empty or whitespace-only', () => {
    const hooksPath = 'C:\\app\\hooks.json'
    for (const prompt of ['', '   \n\t ']) {
      const spec = buildClaudeLaunch({
        provider: claudeProvider, model: null, prompt,
        hooksSettingsPath: hooksPath, baseEnv: {}, panelEnv: {}, resumeSessionId: 'sid-1'
      })
      expect(spec.args, JSON.stringify(prompt)).toEqual(['--settings', hooksPath, '--resume', 'sid-1'])
    }
  })

  it('inserts -- before a dash-leading prompt', () => {
    const spec = buildClaudeLaunch({
      provider: null, model: null, prompt: '- hello',
      hooksSettingsPath: null, baseEnv: {}, panelEnv: {}
    })
    expect(spec.args).toEqual(['--', '- hello'])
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
    const catalogLine = lines.findIndex((l) => l.startsWith('model_catalog_json ='))
    const firstTable = lines.findIndex((l) => l.startsWith('['))
    expect(notifyLine).toBeGreaterThanOrEqual(0)
    expect(catalogLine).toBeGreaterThanOrEqual(0)
    expect(firstTable).toBeGreaterThanOrEqual(0)
    expect(notifyLine).toBeLessThan(firstTable)
    expect(catalogLine).toBeLessThan(firstTable)
    expect(config).toContain('model_catalog_json = "cc-switch-model-catalog.json"')
    expect(JSON.parse(fs.readFileSync(path.join(home, 'auth.json'), 'utf8'))).toEqual({ OPENAI_API_KEY: 'sk-x' })
    expect(JSON.parse(fs.readFileSync(path.join(home, 'cc-switch-model-catalog.json'), 'utf8'))).toEqual({ models: [{ model: 'deepseek-flash' }] })
  })

  it('normalizes top-level model_catalog_json and replaces stale notify lines', () => {
    const home = path.join(tmp(), 'codex-home')
    const provider: ProviderInfo = {
      ...codexProvider,
      settingsConfig: {
        config: 'model = "deepseek-flash"\nmodel_catalog_json = "/other/catalog.json"\nnotify = ["old"]\n[model_providers.custom]\nbase_url = "https://api.example.com/v1"',
        modelCatalog: { models: [{ model: 'deepseek-flash' }] }
      }
    }
    buildCodexHome(home, provider, 'C:\\app\\hook-reporter.cjs')
    const config = fs.readFileSync(path.join(home, 'config.toml'), 'utf8')
    expect(config.match(/^\s*model_catalog_json\s*=/gm)).toHaveLength(1)
    expect(config).toContain('model_catalog_json = "cc-switch-model-catalog.json"')
    expect(config).not.toContain('/other/catalog.json')
    expect(config.match(/^\s*notify\s*=/gm)).toHaveLength(1)
    expect(config).toContain('notify = ["node", "C:\\\\app\\\\hook-reporter.cjs", "codex"]')
    expect(config).not.toContain('notify = ["old"]')
    const lines = config.split('\n')
    expect(lines.findIndex((l) => l.startsWith('model_catalog_json ='))).toBeLessThan(lines.findIndex((l) => l.startsWith('[')))
    expect(lines.findIndex((l) => l.startsWith('notify ='))).toBeLessThan(lines.findIndex((l) => l.startsWith('[')))
  })

  it('clears stale auth and catalog when reusing CODEX_HOME but keeps sessions', () => {
    const home = path.join(tmp(), 'codex-home')
    const sessionsDir = path.join(home, 'sessions')
    buildCodexHome(home, codexProvider, 'C:\\app\\hook-reporter.cjs')
    fs.mkdirSync(sessionsDir, { recursive: true })
    fs.writeFileSync(path.join(sessionsDir, 'keep.jsonl'), '{}')

    const emptyAuthProvider: ProviderInfo = {
      ...codexProvider,
      settingsConfig: { auth: {}, config: 'model = "deepseek-flash"' }
    }
    buildCodexHome(home, emptyAuthProvider, 'C:\\app\\hook-reporter.cjs')
    expect(fs.existsSync(path.join(home, 'auth.json'))).toBe(false)
    expect(fs.existsSync(path.join(home, 'cc-switch-model-catalog.json'))).toBe(false)
    expect(fs.readFileSync(path.join(sessionsDir, 'keep.jsonl'), 'utf8')).toBe('{}')

    buildCodexHome(home, codexProvider, 'C:\\app\\hook-reporter.cjs')
    buildCodexHome(home, null, 'C:\\app\\hook-reporter.cjs')
    expect(fs.existsSync(path.join(home, 'auth.json'))).toBe(false)
    expect(fs.existsSync(path.join(home, 'cc-switch-model-catalog.json'))).toBe(false)
    expect(fs.readFileSync(path.join(sessionsDir, 'keep.jsonl'), 'utf8')).toBe('{}')
  })

  it('sets CODEX_HOME and model flag without mutating baseEnv', () => {
    const baseEnv: NodeJS.ProcessEnv = { PATH: 'C:\\bin', EMPTY: undefined }
    const spec = buildCodexLaunch({
      provider: codexProvider, model: 'deepseek-flash', prompt: '写测试', codexHome: 'C:\\homes\\t1',
      baseEnv, panelEnv: { AGENT_PANEL_TASK_ID: 't1' }
    })
    expect(spec.command).toBe('codex')
    expect(spec.args).toEqual(['-m', 'deepseek-flash', '--', '写测试'])
    expect(spec.env.CODEX_HOME).toBe('C:\\homes\\t1')
    expect(spec.env.PATH).toBe('C:\\bin')
    expect(spec.env.AGENT_PANEL_TASK_ID).toBe('t1')
    expect(spec.env).not.toHaveProperty('EMPTY')
    expect(spec.codexHome).toBe('C:\\homes\\t1')
    expect(baseEnv).toEqual({ PATH: 'C:\\bin', EMPTY: undefined })
  })

  it('resumes a session and separates non-empty prompts with --', () => {
    const resumed = buildCodexLaunch({
      provider: codexProvider, model: 'deepseek-flash', prompt: '', codexHome: 'C:\\homes\\t1',
      baseEnv: { PATH: 'C:\\bin', EMPTY: undefined }, panelEnv: { AGENT_PANEL_TASK_ID: 't1' }, resumeSessionId: 'th-1'
    })
    expect(resumed.args).toEqual(['-m', 'deepseek-flash', 'resume', 'th-1'])
    expect(resumed.env.PATH).toBe('C:\\bin')
    expect(resumed.env).not.toHaveProperty('EMPTY')

    const withPrompt = buildCodexLaunch({
      provider: codexProvider, model: 'deepseek-flash', prompt: '继续', codexHome: 'C:\\homes\\t1',
      baseEnv: {}, panelEnv: {}, resumeSessionId: 'th-1'
    })
    expect(withPrompt.args).toEqual(['-m', 'deepseek-flash', 'resume', 'th-1', '--', '继续'])

    const whitespace = buildCodexLaunch({
      provider: codexProvider, model: 'deepseek-flash', prompt: ' \t\n ', codexHome: 'C:\\homes\\t1',
      baseEnv: {}, panelEnv: {}, resumeSessionId: 'th-1'
    })
    expect(whitespace.args).toEqual(['-m', 'deepseek-flash', 'resume', 'th-1'])
  })

  it('inserts -- before a dash-leading prompt', () => {
    const spec = buildCodexLaunch({
      provider: codexProvider, model: 'deepseek-flash', prompt: '- hello', codexHome: 'C:\\homes\\t1',
      baseEnv: {}, panelEnv: {}
    })
    expect(spec.args).toEqual(['-m', 'deepseek-flash', '--', '- hello'])
  })
})

describe('null provider', () => {
  it('claude launch does not throw and omits provider env', () => {
    const spec = buildClaudeLaunch({
      provider: null, model: null, prompt: 'hello',
      hooksSettingsPath: null, baseEnv: { PATH: 'C:\\bin' }, panelEnv: { AGENT_PANEL_TASK_ID: 't1' }
    })
    expect(spec.args).toEqual(['--', 'hello'])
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
    expect(spec.args).toEqual(['--', 'hello'])
    expect(spec.env.CODEX_HOME).toBe(home)
  })
})
