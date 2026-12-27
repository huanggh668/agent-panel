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
import {
  buildOmpLaunch,
  ompModelRef,
  ompProviderKey,
  resolveMapModelRef,
  writeOmpHome
} from '../../src/main/sessions/ompLaunch'
import {
  buildOpenCodeConfig,
  buildOpenCodeLaunch,
  openCodeProviderKey,
  resolveOpenCodeModelRef
} from '../../src/main/sessions/opencodeLaunch'
import type { ProviderInfo } from '../../src/shared/types'

const dirs: string[] = []
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'launch-'))
  dirs.push(d)
  return d
}

function writeFakeSkill(skillsRoot: string, dirName: string, name: string): void {
  fs.mkdirSync(path.join(skillsRoot, dirName), { recursive: true })
  fs.writeFileSync(path.join(skillsRoot, dirName, 'SKILL.md'), `---\nname: ${name}\n---\n`)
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
    expect(config).toContain('model_catalog_json = "agent-panel-model-catalog.json"')
    expect(JSON.parse(fs.readFileSync(path.join(home, 'auth.json'), 'utf8'))).toEqual({ OPENAI_API_KEY: 'sk-x' })
    expect(JSON.parse(fs.readFileSync(path.join(home, 'agent-panel-model-catalog.json'), 'utf8'))).toEqual({ models: [{ model: 'deepseek-flash' }] })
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
    expect(config).toContain('model_catalog_json = "agent-panel-model-catalog.json"')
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
    expect(fs.existsSync(path.join(home, 'agent-panel-model-catalog.json'))).toBe(false)
    expect(fs.readFileSync(path.join(sessionsDir, 'keep.jsonl'), 'utf8')).toBe('{}')

    buildCodexHome(home, codexProvider, 'C:\\app\\hook-reporter.cjs')
    buildCodexHome(home, null, 'C:\\app\\hook-reporter.cjs')
    expect(fs.existsSync(path.join(home, 'auth.json'))).toBe(false)
    expect(fs.existsSync(path.join(home, 'agent-panel-model-catalog.json'))).toBe(false)
    expect(fs.readFileSync(path.join(sessionsDir, 'keep.jsonl'), 'utf8')).toBe('{}')
  })

  it('atomically syncs user skills into CODEX_HOME/skills and honors undefined/null source semantics', () => {
    const base = tmp()
    const src = path.join(base, 'user-skills')
    writeFakeSkill(src, 'a', 'skill-a')
    const home = path.join(base, 'codex-home')
    fs.mkdirSync(path.join(home, 'skills', 'stale'), { recursive: true })
    fs.writeFileSync(path.join(home, 'skills', 'stale', 'SKILL.md'), 'old')
    const leftovers = () =>
      fs.readdirSync(home).filter((n) => n.startsWith('skills.tmp-') || n.startsWith('skills.bak-'))

    buildCodexHome(home, codexProvider, 'C:\\app\\hook-reporter.cjs', src)
    expect(fs.readFileSync(path.join(home, 'skills', 'a', 'SKILL.md'), 'utf8')).toContain('name: skill-a')
    expect(fs.existsSync(path.join(home, 'skills', 'stale'))).toBe(false)
    expect(leftovers()).toEqual([])

    // 4th 参数未传（undefined）：完全不动 dest
    buildCodexHome(home, codexProvider, 'C:\\app\\hook-reporter.cjs')
    expect(fs.readFileSync(path.join(home, 'skills', 'a', 'SKILL.md'), 'utf8')).toContain('name: skill-a')

    // 显式 null / 空串 / 源不存在：清除旧 dest
    buildCodexHome(home, codexProvider, 'C:\\app\\hook-reporter.cjs', null)
    expect(fs.existsSync(path.join(home, 'skills'))).toBe(false)

    writeFakeSkill(path.join(home, 'skills'), 'b', 'skill-b')
    buildCodexHome(home, codexProvider, 'C:\\app\\hook-reporter.cjs', '')
    expect(fs.existsSync(path.join(home, 'skills'))).toBe(false)

    writeFakeSkill(path.join(home, 'skills'), 'b', 'skill-b')
    buildCodexHome(home, codexProvider, 'C:\\app\\hook-reporter.cjs', path.join(base, 'missing'))
    expect(fs.existsSync(path.join(home, 'skills'))).toBe(false)

    // 有效源再次同步：替换旧内容且不残留 staging/backup
    fs.mkdirSync(path.join(home, 'skills', 'old'), { recursive: true })
    fs.writeFileSync(path.join(home, 'skills', 'old', 'SKILL.md'), 'old')
    writeFakeSkill(src, 'c', 'skill-c')
    buildCodexHome(home, codexProvider, 'C:\\app\\hook-reporter.cjs', src)
    expect(fs.existsSync(path.join(home, 'skills', 'old'))).toBe(false)
    expect(fs.readFileSync(path.join(home, 'skills', 'c', 'SKILL.md'), 'utf8')).toContain('name: skill-c')
    expect(leftovers()).toEqual([])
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

const piProvider: ProviderInfo = {
  id: 'p1', appType: 'pi', name: 'demo-pi',
  settingsConfig: {
    name: 'pi-demo',
    baseUrl: 'https://pi.example/v1',
    api: 'openai-completions',
    apiKey: 'dummy-key',
    models: [{ id: 'm1', name: 'Model One', reasoning: true }, { id: 'm2', name: 'Model Two' }]
  },
  category: null, websiteUrl: null, notes: null, costMultiplier: 1, isCurrent: false, endpoints: [], models: ['m1', 'm2']
}

const opencodeProvider: ProviderInfo = {
  id: 'o1', appType: 'opencode', name: 'demo-opencode',
  settingsConfig: {
    config: JSON.stringify({
      provider: {
        acme: {
          npm: '@ai-sdk/openai-compatible',
          options: { baseURL: 'https://oc.example/v1', apiKey: 'dummy-key' },
          models: { 'gpt-x': { name: 'GPT X' } }
        }
      }
    }),
    model: 'acme/gpt-x'
  },
  category: null, websiteUrl: null, notes: null, costMultiplier: 1, isCurrent: false, endpoints: [], models: []
}

describe('ompLaunch', () => {
  it('derives provider key from settingsConfig.name with id fallback', () => {
    expect(ompProviderKey(piProvider)).toBe('pi-demo')
    expect(ompProviderKey({ ...piProvider, settingsConfig: { name: '   ' } })).toBe('p1')
    expect(ompProviderKey({ ...piProvider, settingsConfig: {} })).toBe('p1')
  })

  it('builds model refs with provider key prefix', () => {
    expect(ompModelRef(piProvider, 'm2')).toBe('pi-demo/m2')
    expect(ompModelRef(piProvider, ' pi-demo/m2 ')).toBe('pi-demo/m2')
    expect(ompModelRef(piProvider, null)).toBe('pi-demo/m1')
    expect(ompModelRef(piProvider, '   ')).toBe('pi-demo/m1')
    const fromCfg: ProviderInfo = {
      ...piProvider,
      settingsConfig: { name: 'cfg', models: [{ id: 'cfg-model' }] },
      models: []
    }
    expect(ompModelRef(fromCfg, null)).toBe('cfg/cfg-model')
    const noModels: ProviderInfo = {
      ...piProvider,
      settingsConfig: { name: 'empty', models: [] },
      models: []
    }
    expect(ompModelRef(noModels, null)).toBeNull()
  })

  it('writes isolated omp home models.json and minimal config.yml, overwriting stale content', () => {
    const home = path.join(tmp(), 'omp-home')
    writeOmpHome(home, piProvider)
    const models = JSON.parse(fs.readFileSync(path.join(home, 'models.json'), 'utf8'))
    expect(models).toEqual({
      providers: {
        'pi-demo': {
          name: 'pi-demo',
          baseUrl: 'https://pi.example/v1',
          api: 'openai-completions',
          apiKey: 'dummy-key',
          models: piProvider.settingsConfig.models
        }
      }
    })
    expect(fs.readFileSync(path.join(home, 'config.yml'), 'utf8')).toBe('skills:\n  enableClaudeUser: true\n')

    fs.writeFileSync(path.join(home, 'models.json'), JSON.stringify({ providers: { old: { apiKey: 'old-secret' } } }))
    writeOmpHome(home, piProvider)
    const rewritten = fs.readFileSync(path.join(home, 'models.json'), 'utf8')
    expect(rewritten).not.toContain('old-secret')
    expect(rewritten).not.toContain('old')
  })

  it('keeps an explicit providers map as-is when writing omp home', () => {
    const home = path.join(tmp(), 'omp-home')
    const providers = {
      acme: { name: 'Acme', baseUrl: 'https://acme.example/v1', apiKey: 'dummy-key', models: [{ id: 'a1' }] }
    }
    writeOmpHome(home, { ...piProvider, settingsConfig: { providers } })
    expect(JSON.parse(fs.readFileSync(path.join(home, 'models.json'), 'utf8'))).toEqual({ providers })
    expect(fs.readFileSync(path.join(home, 'config.yml'), 'utf8')).toBe('skills:\n  enableClaudeUser: true\n')
  })

  it('atomically syncs user skills into omp home skills and honors undefined/null source semantics', () => {
    const base = tmp()
    const src = path.join(base, 'omp-user', 'skills')
    writeFakeSkill(src, 'a', 'skill-a')
    const home = path.join(base, 'omp-home')
    fs.mkdirSync(path.join(home, 'skills', 'stale'), { recursive: true })
    fs.writeFileSync(path.join(home, 'skills', 'stale', 'SKILL.md'), 'old')
    const leftovers = () =>
      fs.readdirSync(home).filter((n) => n.startsWith('skills.tmp-') || n.startsWith('skills.bak-'))

    writeOmpHome(home, piProvider, { userSkillsDir: src })
    expect(fs.readFileSync(path.join(home, 'skills', 'a', 'SKILL.md'), 'utf8')).toContain('name: skill-a')
    expect(fs.existsSync(path.join(home, 'skills', 'stale'))).toBe(false)
    expect(leftovers()).toEqual([])

    // 未传 opts / userSkillsDir 为 undefined：完全不动 dest
    writeOmpHome(home, piProvider)
    expect(fs.readFileSync(path.join(home, 'skills', 'a', 'SKILL.md'), 'utf8')).toContain('name: skill-a')
    writeOmpHome(home, piProvider, {})
    expect(fs.existsSync(path.join(home, 'skills', 'a'))).toBe(true)

    // 显式 null / 源不存在：清除旧 dest
    writeOmpHome(home, piProvider, { userSkillsDir: null })
    expect(fs.existsSync(path.join(home, 'skills'))).toBe(false)

    writeFakeSkill(path.join(home, 'skills'), 'b', 'skill-b')
    writeOmpHome(home, piProvider, { userSkillsDir: path.join(base, 'missing-skills') })
    expect(fs.existsSync(path.join(home, 'skills'))).toBe(false)

    // 有效源再次同步：替换旧内容且不残留 staging/backup
    fs.mkdirSync(path.join(home, 'skills', 'old'), { recursive: true })
    fs.writeFileSync(path.join(home, 'skills', 'old', 'SKILL.md'), 'old')
    writeFakeSkill(src, 'c', 'skill-c')
    writeOmpHome(home, piProvider, { userSkillsDir: src })
    expect(fs.existsSync(path.join(home, 'skills', 'old'))).toBe(false)
    expect(fs.readFileSync(path.join(home, 'skills', 'c', 'SKILL.md'), 'utf8')).toContain('name: skill-c')
    expect(leftovers()).toEqual([])
  })

  it('selects the providers-map key by name, then id, then first key and uses its first model', () => {
    const providers = {
      alpha: { name: 'Alpha', models: [{ id: 'alpha-1' }, { id: 'alpha-2' }] },
      beta: { name: 'Beta', models: ['beta-1', { id: 'beta-2' }] },
      gamma: { name: 'Gamma', models: [{ id: 'gamma-1' }] }
    }
    const mk = (over: Partial<ProviderInfo>): ProviderInfo => ({
      ...piProvider,
      id: 'p1',
      models: ['provider-first'],
      settingsConfig: { name: 'beta', providers, models: [{ id: 'cfg-first' }] },
      ...over
    })

    // cfg.name 命中 map key，默认模型取该条目的 models[0]（优先于 provider.models / cfg.models）
    const byName = mk({})
    expect(ompProviderKey(byName)).toBe('beta')
    expect(ompModelRef(byName, null)).toBe('beta/beta-1')
    expect(ompModelRef(byName, 'explicit')).toBe('beta/explicit')

    // name 未命中时用 provider.id 命中的 key
    const byId = mk({ id: 'alpha', settingsConfig: { name: 'nope', providers, models: [{ id: 'cfg-first' }] } })
    expect(ompProviderKey(byId)).toBe('alpha')
    expect(ompModelRef(byId, null)).toBe('alpha/alpha-1')

    // 都不命中时取第一个 key
    const byFirst = mk({ id: 'p1', settingsConfig: { providers, models: [{ id: 'cfg-first' }] } })
    expect(ompProviderKey(byFirst)).toBe('alpha')
    expect(ompModelRef(byFirst, null)).toBe('alpha/alpha-1')

    // map 条目缺 models 时回退 provider.models[0] / cfg.models[0]
    const emptyEntry = mk({
      id: 'p1',
      settingsConfig: { name: 'gamma', providers: { gamma: { name: 'Gamma' } }, models: [{ id: 'cfg-first' }] }
    })
    expect(ompProviderKey(emptyEntry)).toBe('gamma')
    expect(ompModelRef(emptyEntry, null)).toBe('gamma/provider-first')
    const noProviderModels = mk({
      id: 'p1',
      models: [],
      settingsConfig: { name: 'gamma', providers: { gamma: { name: 'Gamma', models: [] } }, models: [{ id: 'cfg-first' }] }
    })
    expect(ompModelRef(noProviderModels, null)).toBe('gamma/cfg-first')

    // writeOmpHome 与 --model 使用同一个 key
    const home = path.join(tmp(), 'omp-map-home')
    writeOmpHome(home, byName)
    expect(JSON.parse(fs.readFileSync(path.join(home, 'models.json'), 'utf8'))).toEqual({ providers })
    const spec = buildOmpLaunch({
      provider: byName, model: null, prompt: 'p', ompHome: home,
      baseEnv: {}, panelEnv: {}, sessionId: 'uuid-1'
    })
    expect(spec.args.slice(0, 2)).toEqual(['--model', 'beta/beta-1'])
    const modelRef = spec.args[1]!
    expect(modelRef.split('/')[0]).toBe(ompProviderKey(byName))
    expect(Object.prototype.hasOwnProperty.call(providers, modelRef.split('/')[0])).toBe(true)
  })

  it('resolves explicit model ownership across providers map entries', () => {
    const providers = {
      alpha: { models: ['a1', { id: 'a2' }] },
      beta: { models: ['b1', { id: 'b2' }] },
      openrouter: { models: ['anthropic/claude-sonnet-4'] }
    }
    const provider: ProviderInfo = {
      ...piProvider,
      id: 'p1',
      settingsConfig: { name: 'alpha', providers },
      models: ['fallback']
    }
    expect(ompModelRef(provider, 'b1')).toBe('beta/b1')
    expect(ompModelRef(provider, 'b2')).toBe('beta/b2')
    expect(ompModelRef(provider, 'beta/b1')).toBe('beta/b1')
    expect(ompModelRef(provider, 'alpha/a1')).toBe('alpha/a1')
    expect(ompModelRef(provider, 'alpha/a2')).toBe('alpha/a2')
    expect(ompModelRef(provider, null)).toBe('alpha/a1')
    expect(ompModelRef(provider, 'anthropic/claude-sonnet-4')).toBe('openrouter/anthropic/claude-sonnet-4')
    expect(ompModelRef(provider, 'openrouter/anthropic/claude-sonnet-4')).toBe(
      'openrouter/anthropic/claude-sonnet-4'
    )
    expect(ompModelRef(provider, 'unknown-model')).toBe('alpha/unknown-model')
  })

  it('resolves prefixed fallback models and same-named provider keys by exact ownership', () => {
    // 场景 A：选中 beta 但 models 为空，provider.models[0] 为 alpha/a1，不应叠成 beta/alpha/a1
    const mapA = { alpha: { models: ['a1'] }, beta: { models: [] } }
    const pA: ProviderInfo = {
      ...piProvider,
      id: 'p1',
      settingsConfig: { name: 'beta', providers: mapA },
      models: ['alpha/a1']
    }
    expect(ompProviderKey(pA)).toBe('beta')
    expect(ompModelRef(pA, null)).toBe('alpha/a1')

    // 场景 B：provider key 与上游厂商前缀同名，精确归属 openrouter 优先于 anthropic 前缀
    const mapB = {
      anthropic: { models: ['claude-3'] },
      openrouter: { models: ['anthropic/claude-sonnet-4'] }
    }
    const pB: ProviderInfo = {
      ...piProvider,
      id: 'p1',
      settingsConfig: { name: 'anthropic', providers: mapB },
      models: []
    }
    expect(ompProviderKey(pB)).toBe('anthropic')
    expect(resolveMapModelRef(mapB, 'anthropic/claude-sonnet-4')).toBe(
      'openrouter/anthropic/claude-sonnet-4'
    )
    expect(ompModelRef(pB, 'anthropic/claude-sonnet-4')).toBe(
      'openrouter/anthropic/claude-sonnet-4'
    )

    // beta/b1 原样；裸 b1 归属 beta；未知裸 id 回退 selectedKey
    const mapC = { beta: { models: ['b1'] } }
    const pC: ProviderInfo = {
      ...piProvider,
      id: 'p1',
      settingsConfig: { name: 'beta', providers: mapC },
      models: []
    }
    expect(ompModelRef(pC, 'beta/b1')).toBe('beta/b1')
    expect(ompModelRef(pC, 'b1')).toBe('beta/b1')
    expect(ompModelRef(pC, 'unknown-model')).toBe('beta/unknown-model')

    // 带 map key 前缀但该条目不含对应后缀：视为未归属，不重复叠加
    const mapD = { alpha: { models: ['a1'] }, beta: { models: [] } }
    const pD: ProviderInfo = {
      ...piProvider,
      id: 'p1',
      settingsConfig: { name: 'alpha', providers: mapD },
      models: []
    }
    expect(resolveMapModelRef(mapD, 'beta/missing')).toBeNull()
    expect(ompModelRef(pD, 'beta/missing')).toBe('beta/missing')
  })

  it('treats an empty providers map as single-provider shape', () => {
    const provider: ProviderInfo = {
      ...piProvider,
      id: 'p1',
      settingsConfig: {
        providers: {},
        name: 'solo',
        baseUrl: 'https://solo.example/v1',
        api: 'openai',
        apiKey: 'dummy-key',
        models: [{ id: 's1' }, 's2']
      },
      models: []
    }
    expect(ompProviderKey(provider)).toBe('solo')
    expect(ompModelRef(provider, null)).toBe('solo/s1')
    const home = path.join(tmp(), 'omp-empty-map')
    writeOmpHome(home, provider)
    expect(JSON.parse(fs.readFileSync(path.join(home, 'models.json'), 'utf8'))).toEqual({
      providers: {
        solo: {
          name: 'solo',
          baseUrl: 'https://solo.example/v1',
          api: 'openai',
          apiKey: 'dummy-key',
          models: [{ id: 's1' }, 's2']
        }
      }
    })

    const byId: ProviderInfo = {
      ...provider,
      settingsConfig: { providers: {}, models: [{ id: 's1' }] },
      models: ['prov-m1']
    }
    expect(ompProviderKey(byId)).toBe('p1')
    expect(ompModelRef(byId, null)).toBe('p1/prov-m1')

    const cfgFirst: ProviderInfo = {
      ...provider,
      settingsConfig: { providers: {}, models: [{ id: 's1' }] },
      models: []
    }
    expect(ompModelRef(cfgFirst, null)).toBe('p1/s1')
  })

  it('normalizes keyed model maps for omp model refs and single-provider models.json', () => {
    const provider: ProviderInfo = {
      ...piProvider,
      id: 'p1',
      models: [],
      settingsConfig: {
        name: 'p',
        baseUrl: 'https://p.example/v1',
        api: 'openai-completions',
        apiKey: 'dummy-key',
        models: { m1: { name: 'M1' }, m2: {} }
      }
    }
    expect(ompModelRef(provider, null)).toBe('p/m1')
    expect(ompModelRef(provider, 'm2')).toBe('p/m2')

    const home = path.join(tmp(), 'omp-map-models')
    writeOmpHome(home, provider)
    const written = JSON.parse(fs.readFileSync(path.join(home, 'models.json'), 'utf8'))
    expect(written.providers.p.models).toEqual([{ name: 'M1', id: 'm1' }, { id: 'm2' }])

    const providers = {
      alpha: { name: 'Alpha', models: { a1: { name: 'A1' }, a2: {} } },
      beta: { name: 'Beta', models: { b1: { id: 'custom-b', name: 'B1' }, b2: { name: 'B2' } } }
    }
    expect(resolveMapModelRef(providers, 'a1')).toBe('alpha/a1')
    expect(resolveMapModelRef(providers, 'custom-b')).toBe('beta/custom-b')
    expect(resolveMapModelRef(providers, 'b2')).toBe('beta/b2')
    expect(resolveMapModelRef(providers, 'missing')).toBeNull()

    const byName: ProviderInfo = {
      ...piProvider,
      id: 'p1',
      models: [],
      settingsConfig: { name: 'beta', providers }
    }
    expect(ompProviderKey(byName)).toBe('beta')
    expect(ompModelRef(byName, null)).toBe('beta/custom-b')
    expect(ompModelRef(byName, 'beta/custom-b')).toBe('beta/custom-b')
    expect(ompModelRef(byName, 'a1')).toBe('alpha/a1')

    // providers map 形态原样写入 models.json
    const mapHome = path.join(tmp(), 'omp-providers-map-models')
    writeOmpHome(mapHome, byName)
    expect(JSON.parse(fs.readFileSync(path.join(mapHome, 'models.json'), 'utf8'))).toEqual({ providers })
  })

  it('builds a new omp session with model, session dir, session id and prompt', () => {
    const home = path.join(tmp(), 'omp-home')
    const baseEnv: NodeJS.ProcessEnv = { PATH: 'C:\\bin', EMPTY: undefined }
    const spec = buildOmpLaunch({
      provider: piProvider, model: null, prompt: '修复 bug', ompHome: home,
      baseEnv, panelEnv: { AGENT_PANEL_TASK_ID: 't1' }, sessionId: 'uuid-1'
    })
    expect(spec.command).toBe('omp')
    expect(spec.args).toEqual([
      '--model', 'pi-demo/m1',
      '--session-dir', path.join(home, 'sessions'),
      '--session-id', 'uuid-1',
      '修复 bug'
    ])
    expect(spec.env.PI_CODING_AGENT_DIR).toBe(home)
    expect(spec.env.PATH).toBe('C:\\bin')
    expect(spec.env.AGENT_PANEL_TASK_ID).toBe('t1')
    expect(spec.env).not.toHaveProperty('EMPTY')
    expect(spec.codexHome).toBe(home)
    expect(baseEnv).toEqual({ PATH: 'C:\\bin', EMPTY: undefined })
  })

  it('resumes an omp session and passes prompt without --', () => {
    const home = path.join(tmp(), 'omp-home')
    const spec = buildOmpLaunch({
      provider: piProvider, model: 'm2', prompt: '继续', ompHome: home,
      baseEnv: {}, panelEnv: {}, resumeSessionId: 'uuid-1', sessionId: 'should-be-ignored'
    })
    expect(spec.args).toEqual([
      '--model', 'pi-demo/m2',
      '--session-dir', path.join(home, 'sessions'),
      '--resume', 'uuid-1',
      '继续'
    ])
  })

  it('keeps inherited PI_CODING_AGENT_DIR when ompHome is null and omits --session-dir', () => {
    const baseEnv: NodeJS.ProcessEnv = { PATH: 'C:\\bin', PI_CODING_AGENT_DIR: 'C:\\existing-omp' }
    const spec = buildOmpLaunch({
      provider: null, model: null, prompt: 'hello', ompHome: null,
      baseEnv, panelEnv: { AGENT_PANEL_TASK_ID: 't1' }, sessionId: 'uuid-1'
    })
    expect(spec.env.PI_CODING_AGENT_DIR).toBe('C:\\existing-omp')
    expect(spec.codexHome).toBeNull()
    expect(spec.args).toEqual(['--session-id', 'uuid-1', 'hello'])

    const plain = buildOmpLaunch({
      provider: null, model: null, prompt: 'hello', ompHome: null,
      baseEnv: { PATH: 'C:\\bin' }, panelEnv: {}
    })
    expect(plain.env).not.toHaveProperty('PI_CODING_AGENT_DIR')
    expect(plain.args).toEqual(['hello'])
  })

  it('prefixes a space for dash-leading prompts and omits whitespace-only prompts', () => {
    const dash = buildOmpLaunch({
      provider: piProvider, model: null, prompt: '- hello', ompHome: null,
      baseEnv: {}, panelEnv: {}, sessionId: 'uuid-1'
    })
    expect(dash.args).toEqual(['--model', 'pi-demo/m1', '--session-id', 'uuid-1', ' - hello'])
    expect(dash.args).not.toContain('--')

    for (const prompt of ['', '  \n\t ']) {
      const empty = buildOmpLaunch({
        provider: piProvider, model: null, prompt, ompHome: null,
        baseEnv: {}, panelEnv: {}, sessionId: 'uuid-1'
      })
      expect(empty.args, JSON.stringify(prompt)).toEqual(['--model', 'pi-demo/m1', '--session-id', 'uuid-1'])
    }
  })
})

describe('opencodeLaunch', () => {
  it('builds inline config from JSON config string and appends model', () => {
    const cfg = buildOpenCodeConfig(opencodeProvider)
    expect(cfg).toEqual({
      provider: {
        acme: {
          npm: '@ai-sdk/openai-compatible',
          options: { baseURL: 'https://oc.example/v1', apiKey: 'dummy-key' },
          models: { 'gpt-x': { name: 'GPT X' } }
        }
      },
      model: 'acme/gpt-x'
    })
  })

  it('merges cfg.provider with config.provider and supplements missing model', () => {
    const merged = buildOpenCodeConfig({
      ...opencodeProvider,
      settingsConfig: {
        config: JSON.stringify({
          theme: 'dark',
          provider: {
            fromCfg: { npm: 'x' },
            shared: { options: { baseURL: 'https://cfg.example/v1' } }
          }
        }),
        provider: {
          fromProvider: { npm: 'y' },
          shared: { options: { baseURL: 'https://provider.example/v1' }, npm: 'provider-npm' }
        },
        model: ' p/m '
      }
    })
    expect(merged).toEqual({
      theme: 'dark',
      provider: {
        fromProvider: { npm: 'y' },
        shared: { options: { baseURL: 'https://cfg.example/v1' } },
        fromCfg: { npm: 'x' }
      },
      model: 'p/m'
    })

    // config 内已有非对象 provider：用 cfg.provider 覆盖，保留同级其它键
    const overwritten = buildOpenCodeConfig({
      ...opencodeProvider,
      settingsConfig: {
        config: { provider: 'legacy', theme: 'x' },
        provider: { p: { npm: 'n' } },
        model: 'keep-out'
      }
    })
    expect(overwritten).toEqual({ provider: { p: { npm: 'n' } }, theme: 'x', model: 'keep-out' })

    // config 无 provider 时补充 provider，其它键保留
    const supplemented = buildOpenCodeConfig({
      ...opencodeProvider,
      settingsConfig: {
        config: JSON.stringify({ theme: 'light' }),
        provider: { p: { npm: 'n' } }
      }
    })
    expect(supplemented).toEqual({ theme: 'light', provider: { p: { npm: 'n' } } })
  })

  it('accepts config objects, provider maps and preserves existing model', () => {
    const direct = buildOpenCodeConfig({
      ...opencodeProvider,
      settingsConfig: { config: { provider: { p: { options: { baseURL: 'https://x' } } }, model: 'inside' }, model: 'outside' }
    })
    expect(direct).toEqual({ provider: { p: { options: { baseURL: 'https://x' } } }, model: 'inside' })

    const fromProvider = buildOpenCodeConfig({
      ...opencodeProvider,
      settingsConfig: { provider: { p: { npm: 'x', options: { apiKey: 'dummy-key' } } }, model: ' p/m ' }
    })
    expect(fromProvider).toEqual({ provider: { p: { npm: 'x', options: { apiKey: 'dummy-key' } } }, model: 'p/m' })
  })

  it('returns null when there is no usable config', () => {
    expect(buildOpenCodeConfig(null)).toBeNull()
    expect(buildOpenCodeConfig({ ...opencodeProvider, settingsConfig: {} })).toBeNull()
    expect(buildOpenCodeConfig({ ...opencodeProvider, settingsConfig: { config: '{not json' } })).toBeNull()
    expect(buildOpenCodeConfig({ ...opencodeProvider, settingsConfig: { config: '[]' } })).toBeNull()
    expect(buildOpenCodeConfig({ ...opencodeProvider, settingsConfig: { model: 'only-model' } })).toBeNull()
  })

  it('injects OPENCODE_CONFIG_CONTENT and builds non-interactive run args', () => {
    const baseEnv: NodeJS.ProcessEnv = { PATH: 'C:\\bin', EMPTY: undefined }
    const spec = buildOpenCodeLaunch({
      provider: opencodeProvider, model: ' acme/gpt-x ', prompt: 'hello', baseEnv,
      panelEnv: { AGENT_PANEL_TASK_ID: 't1' }, resumeSessionId: 'sid-1'
    })
    expect(spec.command).toBe('opencode')
    expect(spec.args).toEqual(['run', '-s', 'sid-1', '-m', 'acme/gpt-x', 'hello'])
    expect(JSON.parse(spec.env.OPENCODE_CONFIG_CONTENT)).toEqual(buildOpenCodeConfig(opencodeProvider))
    expect(spec.env.PATH).toBe('C:\\bin')
    expect(spec.env.AGENT_PANEL_TASK_ID).toBe('t1')
    expect(spec.env).not.toHaveProperty('EMPTY')
    expect(spec.codexHome).toBeNull()
    expect(baseEnv).toEqual({ PATH: 'C:\\bin', EMPTY: undefined })
  })

  it('prepends provider key to unprefixed models and keeps prefixed models unchanged', () => {
    expect(openCodeProviderKey(opencodeProvider)).toBe('acme')
    expect(resolveOpenCodeModelRef(opencodeProvider, 'gpt-y')).toBe('acme/gpt-y')
    expect(resolveOpenCodeModelRef(opencodeProvider, ' acme/gpt-y ')).toBe('acme/gpt-y')
    expect(resolveOpenCodeModelRef(opencodeProvider, '')).toBeNull()
    expect(resolveOpenCodeModelRef({ ...opencodeProvider, settingsConfig: {} }, 'm')).toBe('m')

    const unprefixed = buildOpenCodeLaunch({
      provider: opencodeProvider, model: 'gpt-y', prompt: 'p', baseEnv: {}, panelEnv: {}
    })
    expect(unprefixed.args).toEqual(['run', '-m', 'acme/gpt-y', 'p'])
    const explicit = buildOpenCodeLaunch({
      provider: opencodeProvider, model: 'acme/gpt-y', prompt: 'p', baseEnv: {}, panelEnv: {}
    })
    expect(explicit.args).toEqual(['run', '-m', 'acme/gpt-y', 'p'])
    const noProvider = buildOpenCodeLaunch({
      provider: null, model: 'acme/gpt-y', prompt: 'p', baseEnv: {}, panelEnv: {}
    })
    expect(noProvider.args).toEqual(['run', '-m', 'acme/gpt-y', 'p'])
  })

  it('does not double-prefix models that already start with any provider map key', () => {
    const multi: ProviderInfo = {
      ...opencodeProvider,
      settingsConfig: {
        config: JSON.stringify({
          provider: {
            acme: { options: { baseURL: 'https://acme.example/v1' } },
            beta: {
              options: { baseURL: 'https://beta.example/v1' },
              models: { bm1: { name: 'BM1' } }
            }
          }
        }),
        model: 'beta/bm1'
      }
    }
    expect(openCodeProviderKey(multi)).toBe('acme')
    expect(resolveOpenCodeModelRef(multi, ' beta/bm1 ')).toBe('beta/bm1')
    expect(resolveOpenCodeModelRef(multi, 'acme/am1')).toBe('acme/am1')
    expect(resolveOpenCodeModelRef(multi, 'bm1')).toBe('acme/bm1')
    expect(resolveOpenCodeModelRef(multi, 'openai/gpt-x')).toBe('acme/openai/gpt-x')

    const launch = buildOpenCodeLaunch({
      provider: multi, model: 'beta/bm1', prompt: 'p', baseEnv: {}, panelEnv: {}
    })
    expect(launch.args).toEqual(['run', '-m', 'beta/bm1', 'p'])
  })

  it('omits config env without provider and skips empty model/prompt', () => {
    const spec = buildOpenCodeLaunch({
      provider: null, model: '  ', prompt: ' \n ', baseEnv: { PATH: 'C:\\bin' }, panelEnv: {}
    })
    expect(spec.env).not.toHaveProperty('OPENCODE_CONFIG_CONTENT')
    expect(spec.args).toEqual(['run'])

    const withModel = buildOpenCodeLaunch({
      provider: { ...opencodeProvider, settingsConfig: {} }, model: 'm', prompt: 'p', baseEnv: {}, panelEnv: {}
    })
    expect(withModel.env).not.toHaveProperty('OPENCODE_CONFIG_CONTENT')
    expect(withModel.args).toEqual(['run', '-m', 'm', 'p'])
  })

  it('passes dash-leading opencode prompts with a leading space and never uses --prompt', () => {
    const dash = buildOpenCodeLaunch({
      provider: null, model: null, prompt: '- hello', baseEnv: {}, panelEnv: {}
    })
    expect(dash.args).toEqual(['run', ' - hello'])
    expect(dash.args).not.toContain('--prompt')
    expect(dash.args).not.toContain('--')

    const resumeOnly = buildOpenCodeLaunch({
      provider: null, model: null, prompt: '继续', baseEnv: {}, panelEnv: {}, resumeSessionId: 'sid-2'
    })
    expect(resumeOnly.args).toEqual(['run', '-s', 'sid-2', '继续'])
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
    expect(fs.existsSync(path.join(home, 'agent-panel-model-catalog.json'))).toBe(false)

    const spec = buildCodexLaunch({
      provider: null, model: null, prompt: 'hello', codexHome: home, baseEnv: {}, panelEnv: {}
    })
    expect(spec.args).toEqual(['--', 'hello'])
    expect(spec.env.CODEX_HOME).toBe(home)
  })
})
