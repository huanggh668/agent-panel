import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, describe, expect, it } from 'vitest'
import {
  backupFiles,
  mergeCodexConfig,
  restoreBackups,
  setDefaultProvider
} from '../../src/main/config/ccSwitchWriter'
import { readProviderSnapshot } from '../../src/main/config/ccSwitch'

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

const CLAUDE_EXISTING = {
  env: {
    ANTHROPIC_BASE_URL: 'https://old.example',
    ANTHROPIC_AUTH_TOKEN: 'old-token',
    OLD_ENV_KEY: 'stale'
  },
  autoMode: { enabled: true },
  modelSettings: { default: 'x' },
  hooks: { Stop: [{ name: 'keep' }] }
}

const CODEX_EXISTING = `# user codex config
model_provider = "custom"
model = "m1"
approval_policy = "never"
sandbox_mode = "workspace-write"
model_context_window = 100000
model_auto_compact_token_limit = 80000
model_catalog_json = "/old/catalog.json"
notes = "a = b # c"

[projects.'c:\\demo']
trust_level = "trusted"

[tui]
notifications = true

[windows]
sandbox = "elevated"

[model_providers.custom]
name = "Old"
wire_api = "chat"
requires_openai_auth = false
base_url = "https://old.example/v1"
experimental_bearer_token = "sk-old"
extra_user_key = "keep-me"

[mcp_servers.rea]
command = "rea"
args = ["mcp"]
`

const CODEX_NO_BEARER = `model = "m1"
model_provider = "custom"
approval_policy = "on-request"

[model_providers.custom]
name = "Old"
base_url = "https://old.example/v1"

[mcp_servers.x]
command = "x"
`

const PROVIDER_CODEX_CONFIG = `model = "m2"
model_provider = "custom"
model_context_window = 200000
model_auto_compact_token_limit = 160000
model_catalog_json = "/new/catalog.json"

[agents]
default_subagent_model = "gpt-5-mini"

[model_providers.custom]
name = "New"
wire_api = "responses"
requires_openai_auth = true
base_url = "https://two.example/v1"
`

const PROVIDER_CODEX_CONFIG_3 = `model = "m3"
model_provider = "custom"

[model_providers.custom]
name = "Three"
wire_api = "responses"
requires_openai_auth = true
base_url = "https://three.example/v1"
`

const X2_CATALOG = { models: [{ model: 'm2', displayName: 'M2' }] }

interface SetupOptions {
  claudeRaw?: string
  /** undefined: use default fixture, null: no config.toml */
  codexRaw?: string | null
}

function setup(opts: SetupOptions = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ccw-'))
  dirs.push(root)
  const ccDir = path.join(root, 'cc-switch')
  const home = path.join(root, 'home')
  const backupRoot = path.join(root, 'backups')
  fs.mkdirSync(ccDir, { recursive: true })
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true })
  fs.mkdirSync(path.join(home, '.codex'), { recursive: true })

  const claudeSettings = path.join(home, '.claude', 'settings.json')
  const codexConfig = path.join(home, '.codex', 'config.toml')
  const codexAuth = path.join(home, '.codex', 'auth.json')
  const codexCatalog = path.join(home, '.codex', 'cc-switch-model-catalog.json')

  fs.writeFileSync(claudeSettings, opts.claudeRaw ?? JSON.stringify(CLAUDE_EXISTING))
  if (opts.codexRaw !== null) {
    fs.writeFileSync(codexConfig, opts.codexRaw ?? CODEX_EXISTING)
  }

  const dbFile = path.join(ccDir, 'cc-switch.db')
  const db = new Database(dbFile)
  db.exec(`CREATE TABLE providers (
             id TEXT NOT NULL,
             app_type TEXT NOT NULL,
             name TEXT NOT NULL,
             settings_config TEXT,
             website_url TEXT,
             category TEXT,
             notes TEXT,
             cost_multiplier TEXT,
             is_current INTEGER,
             PRIMARY KEY (id, app_type)
           );
           CREATE TABLE provider_endpoints (
             provider_id TEXT NOT NULL,
             app_type TEXT,
             url TEXT NOT NULL
           );`)
  const ins = db.prepare('INSERT INTO providers VALUES (?,?,?,?,?,?,?,?,?)')
  ins.run(
    'c1',
    'claude',
    'one',
    JSON.stringify({ env: { ANTHROPIC_BASE_URL: 'https://one.example', ANTHROPIC_AUTH_TOKEN: 'k1' } }),
    null,
    null,
    null,
    '1.0',
    1
  )
  ins.run(
    'c2',
    'claude',
    'two',
    JSON.stringify({
      env: {
        ANTHROPIC_BASE_URL: 'https://two.example',
        ANTHROPIC_AUTH_TOKEN: 'k2',
        ANTHROPIC_MODEL: 'm2'
      },
      includeCoAuthoredBy: false
    }),
    null,
    null,
    null,
    '1.0',
    0
  )
  ins.run(
    'x1',
    'codex',
    'xone',
    JSON.stringify({
      auth: { OPENAI_API_KEY: 'sk-x' },
      config: 'model = "m1"\n',
      modelCatalog: { models: [] }
    }),
    null,
    null,
    null,
    '1.0',
    1
  )
  ins.run(
    'x2',
    'codex',
    'xtwo',
    JSON.stringify({
      auth: { OPENAI_API_KEY: 'sk-new' },
      config: PROVIDER_CODEX_CONFIG,
      modelCatalog: X2_CATALOG
    }),
    null,
    null,
    null,
    '2.0',
    0
  )
  ins.run(
    'x3',
    'codex',
    'xthree',
    JSON.stringify({
      auth: { OPENAI_API_KEY: 'sk-new' },
      config: PROVIDER_CODEX_CONFIG_3
    }),
    null,
    null,
    null,
    '1.0',
    0
  )
  ins.run(
    'x4',
    'codex',
    'xfour',
    JSON.stringify({ config: 'model = "m4"\n' }),
    null,
    null,
    null,
    '1.0',
    0
  )
  const insEp = db.prepare('INSERT INTO provider_endpoints VALUES (?,?,?)')
  insEp.run('c1', 'claude', 'https://one.example')
  insEp.run('x1', 'codex', 'https://xone.example')
  db.close()

  const ccSettings = path.join(ccDir, 'settings.json')
  fs.writeFileSync(
    ccSettings,
    JSON.stringify({
      currentProviderClaude: 'c1',
      currentProviderCodex: 'x1',
      language: 'zh',
      visibleApps: ['claude', 'codex']
    })
  )
  return {
    root,
    ccDir,
    home,
    backupRoot,
    claudeSettings,
    codexConfig,
    codexAuth,
    codexCatalog,
    ccSettings
  }
}

function countMatches(text: string, re: RegExp): number {
  return (text.match(re) ?? []).length
}

describe('ccSwitchWriter - Claude 设为默认', () => {
  it('切换成功：写回 env 合并、保留未知顶层键、备份并校验，支持 BOM', () => {
    const ctx = setup({
      claudeRaw: '\uFEFF' + JSON.stringify(CLAUDE_EXISTING, null, 2)
    })
    const beforeRaw = fs.readFileSync(ctx.claudeSettings, 'utf8')
    const r = setDefaultProvider({
      ccSwitchDir: ctx.ccDir,
      agent: 'claude',
      providerId: 'c2',
      backupRoot: ctx.backupRoot,
      homeDir: ctx.home,
      now: 1234
    })
    expect(r.ok).toBe(true)
    expect(r.backupDir).toBe(path.join(ctx.backupRoot, 'ccswitch-1234'))
    const backupClaude = path.join(ctx.backupRoot, 'ccswitch-1234', 'claude-settings.json')
    expect(fs.existsSync(backupClaude)).toBe(true)
    expect(fs.readFileSync(backupClaude, 'utf8')).toBe(beforeRaw)
    expect(fs.existsSync(path.join(ctx.backupRoot, 'ccswitch-1234', 'cc-switch.db'))).toBe(true)

    const snap = readProviderSnapshot(ctx.ccDir, 1)
    expect(snap.defaults.claude).toBe('c2')
    expect(snap.providers.find((p) => p.id === 'c2' && p.appType === 'claude')?.isCurrent).toBe(true)
    expect(snap.providers.find((p) => p.id === 'c1' && p.appType === 'claude')?.isCurrent).toBe(false)
    expect(snap.defaults.codex).toBe('x1')

    const ccSettings = JSON.parse(fs.readFileSync(ctx.ccSettings, 'utf8'))
    expect(ccSettings.currentProviderClaude).toBe('c2')
    expect(ccSettings.currentProviderCodex).toBe('x1')
    expect(ccSettings.language).toBe('zh')
    expect(ccSettings.visibleApps).toEqual(['claude', 'codex'])

    const claude = JSON.parse(fs.readFileSync(ctx.claudeSettings, 'utf8'))
    expect(claude.env).toEqual({
      ANTHROPIC_BASE_URL: 'https://two.example',
      ANTHROPIC_AUTH_TOKEN: 'k2',
      ANTHROPIC_MODEL: 'm2'
    })
    expect(claude.env.OLD_ENV_KEY).toBeUndefined()
    expect(claude.autoMode).toEqual({ enabled: true })
    expect(claude.modelSettings).toEqual({ default: 'x' })
    expect(claude.hooks).toEqual({ Stop: [{ name: 'keep' }] })
    // provider settingsConfig 的其它顶层键合并进来
    expect(claude.includeCoAuthoredBy).toBe(false)
  })

  it('Claude 写回保留既有 env（provider 无 env 时）', () => {
    const ctx = setup()
    const db = new Database(path.join(ctx.ccDir, 'cc-switch.db'))
    db.prepare('UPDATE providers SET settings_config = ? WHERE id = ? AND app_type = ?').run(
      JSON.stringify({ model: 'only-model' }),
      'c2',
      'claude'
    )
    db.close()
    const r = setDefaultProvider({
      ccSwitchDir: ctx.ccDir,
      agent: 'claude',
      providerId: 'c2',
      backupRoot: ctx.backupRoot,
      homeDir: ctx.home,
      now: 7
    })
    expect(r.ok).toBe(true)
    const claude = JSON.parse(fs.readFileSync(ctx.claudeSettings, 'utf8'))
    expect(claude.env).toEqual(CLAUDE_EXISTING.env)
    expect(claude.model).toBe('only-model')
    expect(claude.autoMode).toEqual({ enabled: true })
  })

  it('Claude settings 为坏 JSON 时恢复原配置并返回失败', () => {
    const bad = '{ this is not valid json'
    const ctx = setup({ claudeRaw: bad })
    const ccBefore = fs.readFileSync(ctx.ccSettings, 'utf8')
    const r = setDefaultProvider({
      ccSwitchDir: ctx.ccDir,
      agent: 'claude',
      providerId: 'c2',
      backupRoot: ctx.backupRoot,
      homeDir: ctx.home,
      now: 1234
    })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('已恢复原配置')
    expect(r.backupDir).toBe(path.join(ctx.backupRoot, 'ccswitch-1234'))
    expect(fs.readFileSync(ctx.claudeSettings, 'utf8')).toBe(bad)
    expect(fs.readFileSync(ctx.ccSettings, 'utf8')).toBe(ccBefore)
    const snap = readProviderSnapshot(ctx.ccDir, 1)
    expect(snap.defaults.claude).toBe('c1')
    expect(snap.providers.find((p) => p.id === 'c1' && p.appType === 'claude')?.isCurrent).toBe(true)
    expect(snap.providers.find((p) => p.id === 'c2' && p.appType === 'claude')?.isCurrent).toBe(false)
  })

  it('写入阶段抛错（父路径不可写）时恢复 db 与 settings 并返回失败', () => {
    const ctx = setup()
    fs.rmSync(path.join(ctx.home, '.claude'), { recursive: true, force: true })
    // 用同名文件占位，令 mkdirSync 失败
    fs.writeFileSync(path.join(ctx.home, '.claude'), 'blocker')
    const ccBefore = fs.readFileSync(ctx.ccSettings, 'utf8')
    const r = setDefaultProvider({
      ccSwitchDir: ctx.ccDir,
      agent: 'claude',
      providerId: 'c2',
      backupRoot: ctx.backupRoot,
      homeDir: ctx.home,
      now: 99
    })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('已恢复原配置')
    expect(fs.readFileSync(ctx.ccSettings, 'utf8')).toBe(ccBefore)
    const snap = readProviderSnapshot(ctx.ccDir, 1)
    expect(snap.defaults.claude).toBe('c1')
    expect(fs.statSync(path.join(ctx.home, '.claude')).isFile()).toBe(true)
  })
})

describe('ccSwitchWriter - Codex 设为默认', () => {
  it('bearer 场景：合并 config.toml、更新 token、保留用户段、不创建 auth.json、写 catalog', () => {
    const ctx = setup()
    const r = setDefaultProvider({
      ccSwitchDir: ctx.ccDir,
      agent: 'codex',
      providerId: 'x2',
      backupRoot: ctx.backupRoot,
      homeDir: ctx.home,
      now: 5
    })
    expect(r.ok).toBe(true)
    expect(r.backupDir).toBe(path.join(ctx.backupRoot, 'ccswitch-5'))

    const toml = fs.readFileSync(ctx.codexConfig, 'utf8')
    // provider 顶层键覆盖/追加
    expect(toml).toContain('model = "m2"')
    expect(toml).not.toContain('model = "m1"')
    expect(countMatches(toml, /^model\s*=/gm)).toBe(1)
    expect(toml).toContain('model_provider = "custom"')
    expect(toml).toContain('model_context_window = 200000')
    expect(toml).toContain('model_auto_compact_token_limit = 160000')
    expect(toml).toContain('model_catalog_json = "/new/catalog.json"')
    // provider 表生效
    expect(toml).toContain('[agents]')
    expect(toml).toContain('default_subagent_model = "gpt-5-mini"')
    expect(toml).toContain('name = "New"')
    expect(toml).toContain('wire_api = "responses"')
    expect(toml).toContain('requires_openai_auth = true')
    expect(toml).toContain('base_url = "https://two.example/v1"')
    // bearer 更新
    expect(toml).toContain('experimental_bearer_token = "sk-new"')
    expect(toml).not.toContain('sk-old')
    // 用户内容保留
    expect(toml).toContain('# user codex config')
    expect(toml).toContain('approval_policy = "never"')
    expect(toml).toContain('sandbox_mode = "workspace-write"')
    expect(toml).toContain("[projects.'c:\\demo']")
    expect(toml).toContain('trust_level = "trusted"')
    expect(toml).toContain('[tui]')
    expect(toml).toContain('notifications = true')
    expect(toml).toContain('[windows]')
    expect(toml).toContain('sandbox = "elevated"')
    expect(toml).toContain('[mcp_servers.rea]')
    expect(toml).toContain('command = "rea"')
    expect(toml).toContain('args = ["mcp"]')
    expect(toml).toContain('extra_user_key = "keep-me"')
    expect(toml).toContain('notes = "a = b # c"')
    // 无重复表头
    expect(countMatches(toml, /^\[model_providers\.custom\]$/gm)).toBe(1)
    expect(countMatches(toml, /^\[agents\]$/gm)).toBe(1)
    expect(countMatches(toml, /^\[mcp_servers\.rea\]$/gm)).toBe(1)
    expect(toml.endsWith('\n')).toBe(true)

    // auth.json 不存在时不被创建
    expect(fs.existsSync(ctx.codexAuth)).toBe(false)
    // catalog 写入
    expect(fs.existsSync(ctx.codexCatalog)).toBe(true)
    expect(fs.readFileSync(ctx.codexCatalog, 'utf8')).toBe(JSON.stringify(X2_CATALOG, null, 2))

    const snap = readProviderSnapshot(ctx.ccDir, 1)
    expect(snap.defaults.codex).toBe('x2')
    expect(snap.providers.find((p) => p.id === 'x2' && p.appType === 'codex')?.isCurrent).toBe(true)
    expect(snap.providers.find((p) => p.id === 'x1' && p.appType === 'codex')?.isCurrent).toBe(false)
    expect(snap.defaults.claude).toBe('c1')
    const ccSettings = JSON.parse(fs.readFileSync(ctx.ccSettings, 'utf8'))
    expect(ccSettings.currentProviderCodex).toBe('x2')
    expect(ccSettings.currentProviderClaude).toBe('c1')
    expect(ccSettings.language).toBe('zh')
  })

  it('bearer 场景不覆盖已有 auth.json', () => {
    const ctx = setup()
    const existingAuth = JSON.stringify({ OPENAI_API_KEY: 'keep-existing' })
    fs.writeFileSync(ctx.codexAuth, existingAuth)
    const r = setDefaultProvider({
      ccSwitchDir: ctx.ccDir,
      agent: 'codex',
      providerId: 'x2',
      backupRoot: ctx.backupRoot,
      homeDir: ctx.home,
      now: 6
    })
    expect(r.ok).toBe(true)
    expect(fs.readFileSync(ctx.codexAuth, 'utf8')).toBe(existingAuth)
  })

  it('现有 config 无 experimental_bearer_token 时写 auth.json 并合并 config', () => {
    const ctx = setup({ codexRaw: CODEX_NO_BEARER })
    const r = setDefaultProvider({
      ccSwitchDir: ctx.ccDir,
      agent: 'codex',
      providerId: 'x3',
      backupRoot: ctx.backupRoot,
      homeDir: ctx.home,
      now: 11
    })
    expect(r.ok).toBe(true)
    expect(JSON.parse(fs.readFileSync(ctx.codexAuth, 'utf8'))).toEqual({ OPENAI_API_KEY: 'sk-new' })
    const toml = fs.readFileSync(ctx.codexConfig, 'utf8')
    expect(toml).toContain('model = "m3"')
    expect(toml).toContain('name = "Three"')
    expect(toml).toContain('requires_openai_auth = true')
    expect(toml).toContain('base_url = "https://three.example/v1"')
    expect(toml).toContain('approval_policy = "on-request"')
    expect(toml).toContain('[mcp_servers.x]')
    expect(toml).toContain('command = "x"')
    expect(toml).not.toContain('experimental_bearer_token')
    expect(countMatches(toml, /^\[model_providers\.custom\]$/gm)).toBe(1)
    expect(fs.existsSync(ctx.codexCatalog)).toBe(false)
  })

  it('现有 config.toml 不存在时创建 config、写 auth.json', () => {
    const ctx = setup({ codexRaw: null })
    expect(fs.existsSync(ctx.codexConfig)).toBe(false)
    const r = setDefaultProvider({
      ccSwitchDir: ctx.ccDir,
      agent: 'codex',
      providerId: 'x3',
      backupRoot: ctx.backupRoot,
      homeDir: ctx.home,
      now: 12
    })
    expect(r.ok).toBe(true)
    expect(JSON.parse(fs.readFileSync(ctx.codexAuth, 'utf8'))).toEqual({ OPENAI_API_KEY: 'sk-new' })
    const toml = fs.readFileSync(ctx.codexConfig, 'utf8')
    expect(toml).toContain('model = "m3"')
    expect(toml).toContain('model_provider = "custom"')
    expect(toml).toContain('[model_providers.custom]')
    expect(toml).toContain('base_url = "https://three.example/v1"')
    expect(toml.endsWith('\n')).toBe(true)
  })

  it('provider 无 auth.OPENAI_API_KEY 时不创建 auth.json', () => {
    const ctx = setup({ codexRaw: null })
    const r = setDefaultProvider({
      ccSwitchDir: ctx.ccDir,
      agent: 'codex',
      providerId: 'x4',
      backupRoot: ctx.backupRoot,
      homeDir: ctx.home,
      now: 13
    })
    expect(r.ok).toBe(true)
    expect(fs.existsSync(ctx.codexAuth)).toBe(false)
    expect(fs.existsSync(ctx.codexCatalog)).toBe(false)
    expect(fs.readFileSync(ctx.codexConfig, 'utf8')).toContain('model = "m4"')
  })
})

describe('mergeCodexConfig (纯函数)', () => {
  it('合并顶层与表、注入 bearer、保留未知内容，并幂等', () => {
    const input = '\uFEFF' + CODEX_EXISTING.replace(/\n/g, '\r\n')
    const provider = PROVIDER_CODEX_CONFIG.replace(/\n/g, '\r\n')
    const r = mergeCodexConfig(input, provider, 'sk-new')
    expect(r.bearerUpdated).toBe(true)
    expect(r.toml.startsWith('\uFEFF')).toBe(false)
    expect(r.toml).not.toContain('\r')
    expect(r.toml.endsWith('\n')).toBe(true)

    expect(r.toml).toContain('model = "m2"')
    expect(r.toml).toContain('model_provider = "custom"')
    expect(r.toml).toContain('model_context_window = 200000')
    expect(r.toml).toContain('model_auto_compact_token_limit = 160000')
    expect(r.toml).toContain('model_catalog_json = "/new/catalog.json"')
    expect(r.toml).toContain('[agents]')
    expect(r.toml).toContain('default_subagent_model = "gpt-5-mini"')
    expect(r.toml).toContain('experimental_bearer_token = "sk-new"')
    // 保留未知顶层键、未知表、表内未知键与注释
    expect(r.toml).toContain('approval_policy = "never"')
    expect(r.toml).toContain('sandbox_mode = "workspace-write"')
    expect(r.toml).toContain("[projects.'c:\\demo']")
    expect(r.toml).toContain('trust_level = "trusted"')
    expect(r.toml).toContain('[tui]')
    expect(r.toml).toContain('[windows]')
    expect(r.toml).toContain('[mcp_servers.rea]')
    expect(r.toml).toContain('extra_user_key = "keep-me"')
    expect(r.toml).toContain('# user codex config')
    expect(r.toml).toContain('notes = "a = b # c"')
    // 不重复表头/键
    expect(countMatches(r.toml, /^\[model_providers\.custom\]$/gm)).toBe(1)
    expect(countMatches(r.toml, /^\[agents\]$/gm)).toBe(1)
    expect(countMatches(r.toml, /^base_url\s*=/gm)).toBe(1)
    expect(countMatches(r.toml, /^experimental_bearer_token\s*=/gm)).toBe(1)
    expect(countMatches(r.toml, /^model\s*=/gm)).toBe(1)

    const again = mergeCodexConfig(r.toml, PROVIDER_CODEX_CONFIG, 'sk-new')
    expect(again.bearerUpdated).toBe(true)
    expect(again.toml).toBe(r.toml)
  })

  it('现有表无 bearer 时 bearerUpdated=false 且不注入 token', () => {
    const r = mergeCodexConfig(CODEX_NO_BEARER, PROVIDER_CODEX_CONFIG, 'sk-new')
    expect(r.bearerUpdated).toBe(false)
    expect(r.toml).not.toContain('experimental_bearer_token')
    expect(r.toml).toContain('model = "m2"')
    expect(r.toml).toContain('name = "New"')
    expect(r.toml).toContain('base_url = "https://two.example/v1"')
    expect(r.toml).toContain('approval_policy = "on-request"')
    expect(r.toml).toContain('[mcp_servers.x]')
    expect(r.toml).toContain('command = "x"')
    expect(countMatches(r.toml, /^\[model_providers\.custom\]$/gm)).toBe(1)
  })

  it('无 apiKey 时保留原有 bearer 其它键不被改动', () => {
    const r = mergeCodexConfig(CODEX_EXISTING, PROVIDER_CODEX_CONFIG)
    expect(r.bearerUpdated).toBe(false)
    expect(r.toml).toContain('experimental_bearer_token = "sk-old"')
    expect(r.toml).toContain('extra_user_key = "keep-me"')
    expect(r.toml).toContain('name = "New"')
    expect(r.toml).toContain('base_url = "https://two.example/v1"')
  })

  it('空 provider config 保留现有文件（仅规范换行）', () => {
    const existing = '\uFEFF' + CODEX_EXISTING.replace(/\n/g, '\r\n')
    const r = mergeCodexConfig(existing, '')
    expect(r.bearerUpdated).toBe(false)
    expect(r.toml).not.toContain('\r')
    expect(r.toml).toBe(CODEX_EXISTING)
    const withKey = mergeCodexConfig(existing, '', 'sk-z')
    expect(withKey.bearerUpdated).toBe(true)
    expect(withKey.toml).toContain('experimental_bearer_token = "sk-z"')
    expect(withKey.toml).toContain('approval_policy = "never"')
  })

  it('空输入与空 provider', () => {
    expect(mergeCodexConfig('', '')).toEqual({ toml: '', bearerUpdated: false })
    const r = mergeCodexConfig('', 'model = "m2"\n')
    expect(r).toEqual({ toml: 'model = "m2"\n', bearerUpdated: false })
  })

  it('现有无 model_provider 表时添加新表但不注入 bearer', () => {
    const existing = 'approval_policy = "never"\n\n[tui]\nx = 1\n'
    const r = mergeCodexConfig(existing, PROVIDER_CODEX_CONFIG, 'sk-new')
    expect(r.bearerUpdated).toBe(false)
    expect(r.toml).not.toContain('experimental_bearer_token')
    expect(r.toml).toContain('model = "m2"')
    // 新增顶层键位于首个表头之前
    expect(r.toml.indexOf('model = "m2"')).toBeLessThan(r.toml.indexOf('[tui]'))
    expect(r.toml).toContain('approval_policy = "never"')
    expect(r.toml).toContain('[tui]\nx = 1')
    expect(r.toml).toContain('[agents]')
    expect(r.toml).toContain('[model_providers.custom]')
    expect(countMatches(r.toml, /^\[model_providers\.custom\]$/gm)).toBe(1)
    const again = mergeCodexConfig(r.toml, PROVIDER_CODEX_CONFIG, 'sk-new')
    expect(again.toml).toBe(r.toml)
    expect(again.bearerUpdated).toBe(false)
  })

  it('现有表内未知键与 provider 表键按键合并，保留注释', () => {
    const existing = `model_provider = "custom"
[model_providers.custom]
# keep this comment
name = "Old"
base_url = "https://old.example"
experimental_bearer_token = "sk-old"
custom_flag = true
`
    const provider = `[model_providers.custom]
name = "New"
base_url = "https://new.example"
`
    const r = mergeCodexConfig(existing, provider, 'sk-injected')
    expect(r.bearerUpdated).toBe(true)
    expect(r.toml).toContain('# keep this comment')
    expect(r.toml).toContain('name = "New"')
    expect(r.toml).toContain('base_url = "https://new.example"')
    expect(r.toml).toContain('experimental_bearer_token = "sk-injected"')
    expect(r.toml).toContain('custom_flag = true')
    expect(countMatches(r.toml, /^\[model_providers\.custom\]$/gm)).toBe(1)
    const again = mergeCodexConfig(r.toml, provider, 'sk-injected')
    expect(again.toml).toBe(r.toml)
    expect(again.bearerUpdated).toBe(true)
  })

  it('值内含 = 与 # 的单行内容按原样保存', () => {
    const existing = `base_url = "https://old.example/v1?x=1#frag"
token_comment = 'a = b # c'
`
    const provider = `base_url = "https://new.example/v1?x=1#frag"
`
    const r = mergeCodexConfig(existing, provider)
    expect(r.toml).toContain('base_url = "https://new.example/v1?x=1#frag"')
    expect(r.toml).toContain("token_comment = 'a = b # c'")
    expect(r.toml.endsWith('\n')).toBe(true)
  })
})

describe('ccSwitchWriter - 拒绝与备份', () => {
  it('拒绝未知 provider、assertNotRunning 返回串，不落盘也不更新 db', () => {
    const ctx = setup()
    const dbBefore = fs.readFileSync(path.join(ctx.ccDir, 'cc-switch.db'))
    const ccBefore = fs.readFileSync(ctx.ccSettings, 'utf8')
    const claudeBefore = fs.readFileSync(ctx.claudeSettings, 'utf8')

    const unknown = setDefaultProvider({
      ccSwitchDir: ctx.ccDir,
      agent: 'claude',
      providerId: 'nope',
      backupRoot: ctx.backupRoot,
      homeDir: ctx.home,
      now: 1
    })
    expect(unknown.ok).toBe(false)
    expect(unknown.error).toBeTruthy()

    const running = setDefaultProvider({
      ccSwitchDir: ctx.ccDir,
      agent: 'claude',
      providerId: 'c2',
      backupRoot: ctx.backupRoot,
      homeDir: ctx.home,
      now: 2,
      assertNotRunning: () => 'cc-switch 正在运行'
    })
    expect(running.ok).toBe(false)
    expect(running.error).toBe('cc-switch 正在运行')

    expect(fs.existsSync(path.join(ctx.backupRoot, 'ccswitch-1'))).toBe(false)
    expect(fs.existsSync(path.join(ctx.backupRoot, 'ccswitch-2'))).toBe(false)
    expect(fs.readFileSync(ctx.ccSettings, 'utf8')).toBe(ccBefore)
    expect(fs.readFileSync(ctx.claudeSettings, 'utf8')).toBe(claudeBefore)
    expect(fs.readFileSync(path.join(ctx.ccDir, 'cc-switch.db')).equals(dbBefore)).toBe(true)
    const snap = readProviderSnapshot(ctx.ccDir, 1)
    expect(snap.defaults.claude).toBe('c1')
  })

  it('assertNotRunning 返回 null 时允许继续', () => {
    const ctx = setup()
    const r = setDefaultProvider({
      ccSwitchDir: ctx.ccDir,
      agent: 'claude',
      providerId: 'c2',
      backupRoot: ctx.backupRoot,
      homeDir: ctx.home,
      now: 3,
      assertNotRunning: () => null
    })
    expect(r.ok).toBe(true)
    expect(readProviderSnapshot(ctx.ccDir, 1).defaults.claude).toBe('c2')
  })

  it('读取快照失败时返回失败且不写文件', () => {
    const ctx = setup()
    const r = setDefaultProvider({
      ccSwitchDir: path.join(ctx.root, 'missing-cc'),
      agent: 'claude',
      providerId: 'c2',
      backupRoot: ctx.backupRoot,
      homeDir: ctx.home,
      now: 4
    })
    expect(r.ok).toBe(false)
    expect(r.error).toBeTruthy()
    expect(fs.existsSync(path.join(ctx.backupRoot, 'ccswitch-4'))).toBe(false)
  })

  it('backupFiles / restoreBackups 往返：已存在文件恢复，原本不存在文件恢复后删除', () => {
    const ctx = setup()
    const a = path.join(ctx.root, 'a.txt')
    const missing = path.join(ctx.root, 'nested', 'missing.txt')
    fs.writeFileSync(a, 'orig-a')
    const backup = backupFiles(
      [
        { name: 'a.txt', path: a },
        { name: 'missing.txt', path: missing }
      ],
      path.join(ctx.root, 'bk'),
      1
    )
    expect(backup.dir).toBe(path.join(ctx.root, 'bk', 'ccswitch-1'))
    expect(backup.files).toEqual([
      { name: 'a.txt', original: a, existed: true },
      { name: 'missing.txt', original: missing, existed: false }
    ])
    expect(fs.readFileSync(path.join(backup.dir, 'a.txt'), 'utf8')).toBe('orig-a')
    expect(fs.existsSync(path.join(backup.dir, 'missing.txt'))).toBe(false)

    fs.writeFileSync(a, 'changed')
    fs.mkdirSync(path.dirname(missing), { recursive: true })
    fs.writeFileSync(missing, 'new')
    restoreBackups(backup)
    expect(fs.readFileSync(a, 'utf8')).toBe('orig-a')
    expect(fs.existsSync(missing)).toBe(false)
  })

  it('备份按实际存在情况覆盖 codex-config/auth/catalog 等文件', () => {
    // claude 切换：auth.json 与 catalog 均存在 => 备份包含全部 6 个文件
    const ctx1 = setup()
    fs.writeFileSync(ctx1.codexAuth, '{"OPENAI_API_KEY":"existing"}')
    fs.writeFileSync(ctx1.codexCatalog, '{"models":[]}')
    const r1 = setDefaultProvider({
      ccSwitchDir: ctx1.ccDir,
      agent: 'claude',
      providerId: 'c2',
      backupRoot: ctx1.backupRoot,
      homeDir: ctx1.home,
      now: 21
    })
    expect(r1.ok).toBe(true)
    const dir1 = path.join(ctx1.backupRoot, 'ccswitch-21')
    for (const name of [
      'cc-switch.db',
      'cc-switch-settings.json',
      'claude-settings.json',
      'codex-config.toml',
      'codex-auth.json',
      'codex-model-catalog.json'
    ]) {
      expect(fs.existsSync(path.join(dir1, name))).toBe(true)
    }
    expect(fs.readFileSync(path.join(dir1, 'codex-auth.json'), 'utf8')).toBe('{"OPENAI_API_KEY":"existing"}')
    expect(fs.readFileSync(path.join(dir1, 'codex-model-catalog.json'), 'utf8')).toBe('{"models":[]}')

    // codex 切换：原本无 auth.json / catalog => 备份中不存在，仅记录 existed:false
    const ctx2 = setup()
    expect(fs.existsSync(ctx2.codexAuth)).toBe(false)
    expect(fs.existsSync(ctx2.codexCatalog)).toBe(false)
    const r2 = setDefaultProvider({
      ccSwitchDir: ctx2.ccDir,
      agent: 'codex',
      providerId: 'x3',
      backupRoot: ctx2.backupRoot,
      homeDir: ctx2.home,
      now: 22
    })
    expect(r2.ok).toBe(true)
    const dir2 = path.join(ctx2.backupRoot, 'ccswitch-22')
    expect(fs.existsSync(path.join(dir2, 'cc-switch.db'))).toBe(true)
    expect(fs.existsSync(path.join(dir2, 'cc-switch-settings.json'))).toBe(true)
    expect(fs.existsSync(path.join(dir2, 'claude-settings.json'))).toBe(true)
    expect(fs.existsSync(path.join(dir2, 'codex-config.toml'))).toBe(true)
    expect(fs.existsSync(path.join(dir2, 'codex-auth.json'))).toBe(false)
    expect(fs.existsSync(path.join(dir2, 'codex-model-catalog.json'))).toBe(false)

    // direct backupFiles 记录 existed 标志
    const b = backupFiles(
      [
        { name: 'present.bin', path: path.join(ctx2.ccDir, 'cc-switch.db') },
        { name: 'absent.bin', path: path.join(ctx2.root, 'absent.bin') }
      ],
      path.join(ctx2.root, 'direct-bk'),
      23
    )
    expect(b.files.map((f) => [f.name, f.existed])).toEqual([
      ['present.bin', true],
      ['absent.bin', false]
    ])
  })
})
