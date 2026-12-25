import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { parse as parseToml } from 'smol-toml'
import { afterEach, describe, expect, it } from 'vitest'
import {
  backupFiles,
  mergeClaudeSettings,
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
  permissions: { allow: ['Read'], deny: ['Bash'], defaultMode: 'acceptEdits' },
  hooks: {
    Stop: [{ name: 'keep' }],
    PreToolUse: [{ name: 'keep-pre' }]
  }
}

// 真机常见结构：多行数组、多行字符串（内含看起来像配置的文本）、[[profiles]]、
// 点分键、带引号表头、值内 # 与 =、\uXXXX 转义键/section
const CODEX_EXISTING = `# user codex config
model_provider = "custom"
model = "m1"
approval_policy = "never"
sandbox_mode = "workspace-write"
model_context_window = 100000
model_auto_compact_token_limit = 80000
model_catalog_json = "/old/catalog.json"
notes = "a = b # c"
notify = [
  "node",
  "C:/tools/notify.js",
  "codex"
]
developer_instructions = """
line one
model = "should-not-parse"
[model_providers.custom]
base_url = "https://not-a-table.example"
"""
"\\u0074heme" = "dark"
model_providers.custom.name = "Old"
model_providers.custom.wire_api = "chat"
model_providers.custom.requires_openai_auth = false
model_providers.custom.base_url = "https://old.example/v1"
model_providers.custom.experimental_bearer_token = "sk-old"
model_providers.custom.extra_user_key = "keep-me"

[[profiles]]
name = "work"
model = "m1"

[[profiles]]
name = "personal"

[projects.'c:\\demo']
trust_level = "trusted"

[tui]
notifications = true

[windows]
sandbox = "elevated"

[custom_section."\\u5bfc\\u5165"]
enabled = true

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
notify = [
  "node",
  "C:/tools/new-notify.js",
]
developer_instructions = """
new instructions
model = "not-real"
"""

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

const PROVIDER_CODEX_CONFIG_BEARER_5 = `model = "m5"
model_provider = "custom"

[model_providers.custom]
name = "Five"
base_url = "https://five.example/v1"
experimental_bearer_token = "sk-provider"
`

const PROVIDER_CODEX_CONFIG_BEARER_6 = `model = "m6"
model_provider = "custom"

[model_providers.custom]
name = "Six"
base_url = "https://six.example/v1"
experimental_bearer_token = "sk-provider"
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
  const dbFile = path.join(ccDir, 'cc-switch.db')

  fs.writeFileSync(claudeSettings, opts.claudeRaw ?? JSON.stringify(CLAUDE_EXISTING))
  if (opts.codexRaw !== null) {
    fs.writeFileSync(codexConfig, opts.codexRaw ?? CODEX_EXISTING)
  }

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
  ins.run(
    'x5',
    'codex',
    'xfive',
    JSON.stringify({
      auth: { OPENAI_API_KEY: 'sk-auth-key' },
      config: PROVIDER_CODEX_CONFIG_BEARER_5
    }),
    null,
    null,
    null,
    '1.0',
    0
  )
  ins.run(
    'x6',
    'codex',
    'xsix',
    JSON.stringify({ config: PROVIDER_CODEX_CONFIG_BEARER_6 }),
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
    dbFile,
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

function plainToml(toml: string): Record<string, any> {
  return JSON.parse(JSON.stringify(parseToml(toml))) as Record<string, any>
}

function parseJsonFile(file: string): any {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

function readCurrentRows(dbFile: string, agent: string): Record<string, number | null> {
  const db = new Database(dbFile, { readonly: true, fileMustExist: true, timeout: 5000 })
  try {
    const rows = db
      .prepare('SELECT id, is_current FROM providers WHERE app_type = ?')
      .all(agent) as { id: string; is_current: number | null }[]
    return Object.fromEntries(rows.map((r) => [r.id, r.is_current]))
  } finally {
    db.close()
  }
}

function expectOnlyCurrent(dbFile: string, agent: string, targetId: string): void {
  const rows = readCurrentRows(dbFile, agent)
  expect(Object.prototype.hasOwnProperty.call(rows, targetId)).toBe(true)
  for (const [id, isCurrent] of Object.entries(rows)) {
    expect(isCurrent, `provider ${id} is_current`).toBe(id === targetId ? 1 : 0)
  }
}

function updateProviderConfig(
  ctx: ReturnType<typeof setup>,
  id: string,
  appType: string,
  cfg: unknown
): void {
  const db = new Database(ctx.dbFile)
  try {
    db.prepare('UPDATE providers SET settings_config = ? WHERE id = ? AND app_type = ?').run(
      JSON.stringify(cfg),
      id,
      appType
    )
  } finally {
    db.close()
  }
}

/** 构造 WAL 模式数据库并写入仅存在于 WAL 的数据，保持读连接打开使 -wal/-shm 留存 */
function prepareWalDb(ctx: ReturnType<typeof setup>): Database.Database {
  const writer = new Database(ctx.dbFile)
  writer.pragma('journal_mode = WAL')
  writer.pragma('wal_autocheckpoint = 0')
  writer
    .prepare("UPDATE providers SET notes = 'wal-marker' WHERE id = 'c1' AND app_type = 'claude'")
    .run()
  const reader = new Database(ctx.dbFile, { readonly: true })
  reader.prepare('SELECT id FROM providers').all()
  writer.close()
  return reader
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
    expectOnlyCurrent(ctx.dbFile, 'claude', 'c2')

    const ccSettings = parseJsonFile(ctx.ccSettings)
    expect(ccSettings.currentProviderClaude).toBe('c2')
    expect(ccSettings.currentProviderCodex).toBe('x1')
    expect(ccSettings.language).toBe('zh')
    expect(ccSettings.visibleApps).toEqual(['claude', 'codex'])

    const claude = parseJsonFile(ctx.claudeSettings)
    expect(claude.env).toEqual({
      ANTHROPIC_BASE_URL: 'https://two.example',
      ANTHROPIC_AUTH_TOKEN: 'k2',
      ANTHROPIC_MODEL: 'm2'
    })
    expect(claude.env.OLD_ENV_KEY).toBeUndefined()
    expect(claude.autoMode).toEqual({ enabled: true })
    expect(claude.modelSettings).toEqual({ default: 'x' })
    expect(claude.permissions).toEqual(CLAUDE_EXISTING.permissions)
    expect(claude.hooks).toEqual(CLAUDE_EXISTING.hooks)
    // provider settingsConfig 的其它顶层键合并进来
    expect(claude.includeCoAuthoredBy).toBe(false)
  })

  it('Claude 写回保留既有 env（provider 无 env 时）', () => {
    const ctx = setup()
    updateProviderConfig(ctx, 'c2', 'claude', { model: 'only-model' })
    const r = setDefaultProvider({
      ccSwitchDir: ctx.ccDir,
      agent: 'claude',
      providerId: 'c2',
      backupRoot: ctx.backupRoot,
      homeDir: ctx.home,
      now: 7
    })
    expect(r.ok).toBe(true)
    const claude = parseJsonFile(ctx.claudeSettings)
    expect(claude.env).toEqual(CLAUDE_EXISTING.env)
    expect(claude.model).toBe('only-model')
    expect(claude.autoMode).toEqual({ enabled: true })
    expectOnlyCurrent(ctx.dbFile, 'claude', 'c2')
  })

  it('Claude 非 env 嵌套对象深合并，env 仍整体替换', () => {
    const ctx = setup()
    updateProviderConfig(ctx, 'c2', 'claude', {
      env: {
        ANTHROPIC_BASE_URL: 'https://two.example',
        ANTHROPIC_AUTH_TOKEN: 'k2',
        ANTHROPIC_MODEL: 'm2'
      },
      permissions: { allow: ['Write', 'Edit'] },
      hooks: { Stop: [{ name: 'new-stop' }], SessionStart: [{ name: 'new-session' }] }
    })
    const r = setDefaultProvider({
      ccSwitchDir: ctx.ccDir,
      agent: 'claude',
      providerId: 'c2',
      backupRoot: ctx.backupRoot,
      homeDir: ctx.home,
      now: 8
    })
    expect(r.ok).toBe(true)
    const claude = parseJsonFile(ctx.claudeSettings)
    expect(claude.env).toEqual({
      ANTHROPIC_BASE_URL: 'https://two.example',
      ANTHROPIC_AUTH_TOKEN: 'k2',
      ANTHROPIC_MODEL: 'm2'
    })
    expect(claude.permissions).toEqual({
      allow: ['Write', 'Edit'],
      deny: ['Bash'],
      defaultMode: 'acceptEdits'
    })
    expect(claude.hooks).toEqual({
      Stop: [{ name: 'new-stop' }],
      PreToolUse: [{ name: 'keep-pre' }],
      SessionStart: [{ name: 'new-session' }]
    })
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
    expectOnlyCurrent(ctx.dbFile, 'claude', 'c1')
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
    expectOnlyCurrent(ctx.dbFile, 'claude', 'c1')
  })
})

describe('mergeClaudeSettings (纯函数)', () => {
  it('非 env plain object 深合并并保留既有未知子键，env 整体替换', () => {
    const existing = {
      env: { A: '1', B: '2' },
      permissions: { allow: ['Read'], deny: ['Bash'], nested: { x: 1, y: 2 } },
      hooks: { Stop: [{ name: 'old' }] },
      custom: { a: 1, b: 2 },
      scalar: 1,
      arr: [1, 2]
    }
    const provider = {
      env: { A: '9' },
      permissions: { allow: ['Write'], nested: { y: 9, z: 3 } },
      hooks: { Stop: [{ name: 'new' }] },
      custom: { b: 5, c: 6 },
      scalar: 2,
      arr: [3],
      added: { q: 1 }
    }
    const r = mergeClaudeSettings(existing, provider)
    expect(r.env).toEqual({ A: '9' })
    expect(r.permissions).toEqual({
      allow: ['Write'],
      deny: ['Bash'],
      nested: { x: 1, y: 9, z: 3 }
    })
    expect(r.hooks).toEqual({ Stop: [{ name: 'new' }] })
    expect(r.custom).toEqual({ a: 1, b: 5, c: 6 })
    expect(r.scalar).toBe(2)
    expect(r.arr).toEqual([3])
    expect(r.added).toEqual({ q: 1 })
    // 不修改入参
    expect(existing.permissions.nested.y).toBe(2)
    expect(existing.env.B).toBe('2')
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
    expect(toml.endsWith('\n')).toBe(true)
    expect(toml).not.toContain('sk-old')
    expect(countMatches(toml, /^\[model_providers\.custom\]$/gm)).toBe(1)
    expect(countMatches(toml, /^model = "m2"$/gm)).toBe(1)
    expect(countMatches(toml, /^experimental_bearer_token\s*=/gm)).toBe(1)

    const t = plainToml(toml)
    // provider 顶层键覆盖/追加
    expect(t.model).toBe('m2')
    expect(t.model_provider).toBe('custom')
    expect(t.model_context_window).toBe(200000)
    expect(t.model_auto_compact_token_limit).toBe(160000)
    // S1：catalog 存在时指向面板管理的 catalog
    expect(t.model_catalog_json).toBe('cc-switch-model-catalog.json')
    // provider 覆盖多行数组与多行字符串
    expect(t.notify).toEqual(['node', 'C:/tools/new-notify.js'])
    expect(t.developer_instructions).toContain('new instructions')
    expect(t.developer_instructions).not.toContain('should-not-parse')
    // provider 表生效并与既有表内键合并
    expect(t.agents).toEqual({ default_subagent_model: 'gpt-5-mini' })
    expect(t.model_providers.custom).toEqual({
      name: 'New',
      wire_api: 'responses',
      requires_openai_auth: true,
      base_url: 'https://two.example/v1',
      experimental_bearer_token: 'sk-new',
      extra_user_key: 'keep-me'
    })
    // 用户内容保留（语义）
    expect(t.approval_policy).toBe('never')
    expect(t.sandbox_mode).toBe('workspace-write')
    expect(t.notes).toBe('a = b # c')
    expect(t.theme).toBe('dark')
    expect(t.profiles).toEqual([
      { name: 'work', model: 'm1' },
      { name: 'personal' }
    ])
    expect(t.projects['c:\\demo']).toEqual({ trust_level: 'trusted' })
    expect(t.tui).toEqual({ notifications: true })
    expect(t.windows).toEqual({ sandbox: 'elevated' })
    expect(t.custom_section).toEqual({ 导入: { enabled: true } })
    expect(t.mcp_servers).toEqual({ rea: { command: 'rea', args: ['mcp'] } })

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
    expectOnlyCurrent(ctx.dbFile, 'codex', 'x2')
    const ccSettings = parseJsonFile(ctx.ccSettings)
    expect(ccSettings.currentProviderCodex).toBe('x2')
    expect(ccSettings.currentProviderClaude).toBe('c1')
    expect(ccSettings.language).toBe('zh')
  })

  it('bearer 场景不覆盖已有 auth.json', () => {
    const ctx = setup()
    const existingAuth = JSON.stringify({
      tokens: { access_token: 'keep-token' },
      OPENAI_API_KEY: 'keep-existing'
    })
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

  it('非 bearer 场景合并已有 auth.json：保留 tokens/last_refresh，更新 OPENAI_API_KEY', () => {
    const ctx = setup({ codexRaw: CODEX_NO_BEARER })
    const existingAuth = {
      tokens: { access_token: 'tok', refresh_token: 'ref' },
      last_refresh: '2025-01-01T00:00:00Z',
      OPENAI_API_KEY: 'old'
    }
    fs.writeFileSync(ctx.codexAuth, '\uFEFF' + JSON.stringify(existingAuth))
    const r = setDefaultProvider({
      ccSwitchDir: ctx.ccDir,
      agent: 'codex',
      providerId: 'x3',
      backupRoot: ctx.backupRoot,
      homeDir: ctx.home,
      now: 11
    })
    expect(r.ok).toBe(true)
    expect(parseJsonFile(ctx.codexAuth)).toEqual({
      tokens: { access_token: 'tok', refresh_token: 'ref' },
      last_refresh: '2025-01-01T00:00:00Z',
      OPENAI_API_KEY: 'sk-new'
    })
    const toml = fs.readFileSync(ctx.codexConfig, 'utf8')
    expect(toml.endsWith('\n')).toBe(true)
    expect(countMatches(toml, /^\[model_providers\.custom\]$/gm)).toBe(1)
    const t = plainToml(toml)
    expect(t.model).toBe('m3')
    expect(t.model_provider).toBe('custom')
    expect(t.model_providers.custom).toEqual({
      name: 'Three',
      wire_api: 'responses',
      requires_openai_auth: true,
      base_url: 'https://three.example/v1'
    })
    expect(t.approval_policy).toBe('on-request')
    expect(t.mcp_servers.x).toEqual({ command: 'x' })
    expect(t.experimental_bearer_token).toBeUndefined()
    expect(t.model_providers.custom.experimental_bearer_token).toBeUndefined()
    expect(t.model_catalog_json).toBeUndefined()
    expect(fs.existsSync(ctx.codexCatalog)).toBe(false)
    expectOnlyCurrent(ctx.dbFile, 'codex', 'x3')
  })

  it('已有 auth.json 为坏 JSON 时失败并恢复原配置', () => {
    const ctx = setup({ codexRaw: CODEX_NO_BEARER })
    const badAuth = '{ broken auth json'
    fs.writeFileSync(ctx.codexAuth, badAuth)
    const configBefore = fs.readFileSync(ctx.codexConfig, 'utf8')
    const r = setDefaultProvider({
      ccSwitchDir: ctx.ccDir,
      agent: 'codex',
      providerId: 'x3',
      backupRoot: ctx.backupRoot,
      homeDir: ctx.home,
      now: 19
    })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('已恢复原配置')
    expect(fs.readFileSync(ctx.codexAuth, 'utf8')).toBe(badAuth)
    expect(fs.readFileSync(ctx.codexConfig, 'utf8')).toBe(configBefore)
    expectOnlyCurrent(ctx.dbFile, 'codex', 'x1')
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
    expect(parseJsonFile(ctx.codexAuth)).toEqual({ OPENAI_API_KEY: 'sk-new' })
    const toml = fs.readFileSync(ctx.codexConfig, 'utf8')
    expect(toml.endsWith('\n')).toBe(true)
    const t = plainToml(toml)
    expect(t.model).toBe('m3')
    expect(t.model_provider).toBe('custom')
    expect(t.model_providers.custom).toEqual({
      name: 'Three',
      wire_api: 'responses',
      requires_openai_auth: true,
      base_url: 'https://three.example/v1'
    })
    expect(fs.existsSync(ctx.codexCatalog)).toBe(false)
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
    expect(plainToml(fs.readFileSync(ctx.codexConfig, 'utf8')).model).toBe('m4')
  })

  it('provider 的 auth 为非空对象但没有 OPENAI_API_KEY 时仍合并进 auth.json', () => {
    const ctx = setup({ codexRaw: CODEX_NO_BEARER })
    fs.writeFileSync(
      ctx.codexAuth,
      JSON.stringify({ tokens: { access_token: 'old-token' }, OPENAI_API_KEY: 'old-key' })
    )
    updateProviderConfig(ctx, 'x4', 'codex', {
      config: `model = "m4"
model_provider = "custom"

[model_providers.custom]
name = "Four"
base_url = "https://four.example/v1"
`,
      auth: { custom_field: 'v', tokens: { access_token: 'provider-token' } }
    })
    const r = setDefaultProvider({
      ccSwitchDir: ctx.ccDir,
      agent: 'codex',
      providerId: 'x4',
      backupRoot: ctx.backupRoot,
      homeDir: ctx.home,
      now: 18
    })
    expect(r.ok).toBe(true)
    expect(parseJsonFile(ctx.codexAuth)).toEqual({
      tokens: { access_token: 'provider-token' },
      OPENAI_API_KEY: 'old-key',
      custom_field: 'v'
    })
  })

  it('S1：无 modelCatalog 时移除面板管理的 model_catalog_json 并删除 catalog 文件（备份保留）', () => {
    const existing = `model = "m1"
model_provider = "custom"
model_catalog_json = "cc-switch-model-catalog.json"

[model_providers.custom]
name = "Old"
`
    const ctx = setup({ codexRaw: existing })
    fs.writeFileSync(ctx.codexCatalog, '{"old":true}')
    const r = setDefaultProvider({
      ccSwitchDir: ctx.ccDir,
      agent: 'codex',
      providerId: 'x3',
      backupRoot: ctx.backupRoot,
      homeDir: ctx.home,
      now: 14
    })
    expect(r.ok).toBe(true)
    const t = plainToml(fs.readFileSync(ctx.codexConfig, 'utf8'))
    expect(t.model).toBe('m3')
    expect(t.model_catalog_json).toBeUndefined()
    expect(fs.existsSync(ctx.codexCatalog)).toBe(false)
    const backupCatalog = path.join(ctx.backupRoot, 'ccswitch-14', 'codex-model-catalog.json')
    expect(fs.existsSync(backupCatalog)).toBe(true)
    expect(fs.readFileSync(backupCatalog, 'utf8')).toBe('{"old":true}')
  })

  it('S1：无 modelCatalog 且 model_catalog_json 指向其它路径时保留该键与文件', () => {
    const existing = `model = "m1"
model_provider = "custom"
model_catalog_json = "/user/catalog.json"

[model_providers.custom]
name = "Old"
`
    const ctx = setup({ codexRaw: existing })
    fs.writeFileSync(ctx.codexCatalog, '{"keep":true}')
    const r = setDefaultProvider({
      ccSwitchDir: ctx.ccDir,
      agent: 'codex',
      providerId: 'x3',
      backupRoot: ctx.backupRoot,
      homeDir: ctx.home,
      now: 15
    })
    expect(r.ok).toBe(true)
    const t = plainToml(fs.readFileSync(ctx.codexConfig, 'utf8'))
    expect(t.model_catalog_json).toBe('/user/catalog.json')
    expect(fs.readFileSync(ctx.codexCatalog, 'utf8')).toBe('{"keep":true}')
  })

  it('S3：provider 自带 bearer 且 auth 有 key 时用 auth key 覆盖且不写 auth.json', () => {
    const ctx = setup({ codexRaw: CODEX_NO_BEARER })
    const r = setDefaultProvider({
      ccSwitchDir: ctx.ccDir,
      agent: 'codex',
      providerId: 'x5',
      backupRoot: ctx.backupRoot,
      homeDir: ctx.home,
      now: 16
    })
    expect(r.ok).toBe(true)
    const t = plainToml(fs.readFileSync(ctx.codexConfig, 'utf8'))
    expect(t.model).toBe('m5')
    expect(t.model_providers.custom).toEqual({
      name: 'Five',
      base_url: 'https://five.example/v1',
      experimental_bearer_token: 'sk-auth-key'
    })
    expect(fs.existsSync(ctx.codexAuth)).toBe(false)
    expect(fs.existsSync(ctx.codexCatalog)).toBe(false)
  })

  it('S3：provider 自带 bearer 且 auth 无 key 时保留 provider bearer，不写 auth.json', () => {
    const ctx = setup({ codexRaw: CODEX_NO_BEARER })
    const r = setDefaultProvider({
      ccSwitchDir: ctx.ccDir,
      agent: 'codex',
      providerId: 'x6',
      backupRoot: ctx.backupRoot,
      homeDir: ctx.home,
      now: 17
    })
    expect(r.ok).toBe(true)
    const t = plainToml(fs.readFileSync(ctx.codexConfig, 'utf8'))
    expect(t.model).toBe('m6')
    expect(t.model_providers.custom).toEqual({
      name: 'Six',
      base_url: 'https://six.example/v1',
      experimental_bearer_token: 'sk-provider'
    })
    expect(fs.existsSync(ctx.codexAuth)).toBe(false)
    expectOnlyCurrent(ctx.dbFile, 'codex', 'x6')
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

    const t = plainToml(r.toml)
    expect(t.model).toBe('m2')
    expect(t.model_provider).toBe('custom')
    expect(t.model_context_window).toBe(200000)
    expect(t.model_auto_compact_token_limit).toBe(160000)
    expect(t.model_catalog_json).toBe('/new/catalog.json')
    expect(t.agents).toEqual({ default_subagent_model: 'gpt-5-mini' })
    expect(t.notify).toEqual(['node', 'C:/tools/new-notify.js'])
    expect(t.developer_instructions).toContain('new instructions')
    expect(t.developer_instructions).not.toContain('should-not-parse')
    expect(t.model_providers.custom).toEqual({
      name: 'New',
      wire_api: 'responses',
      requires_openai_auth: true,
      base_url: 'https://two.example/v1',
      experimental_bearer_token: 'sk-new',
      extra_user_key: 'keep-me'
    })
    // 保留未知顶层键、未知表、[[profiles]]、引号表头、转义键与未知子键
    expect(t.approval_policy).toBe('never')
    expect(t.sandbox_mode).toBe('workspace-write')
    expect(t.notes).toBe('a = b # c')
    expect(t.theme).toBe('dark')
    expect(t.profiles).toEqual([
      { name: 'work', model: 'm1' },
      { name: 'personal' }
    ])
    expect(t.projects['c:\\demo']).toEqual({ trust_level: 'trusted' })
    expect(t.tui).toEqual({ notifications: true })
    expect(t.windows).toEqual({ sandbox: 'elevated' })
    expect(t.custom_section).toEqual({ 导入: { enabled: true } })
    expect(t.mcp_servers).toEqual({ rea: { command: 'rea', args: ['mcp'] } })

    // 不重复表头/键（parse 成功已保证合法且无重复 key）
    expect(countMatches(r.toml, /^\[model_providers\.custom\]$/gm)).toBe(1)
    expect(countMatches(r.toml, /^\[agents\]$/gm)).toBe(1)
    expect(countMatches(r.toml, /^base_url\s*=/gm)).toBe(1)
    expect(countMatches(r.toml, /^experimental_bearer_token\s*=/gm)).toBe(1)
    expect(countMatches(r.toml, /^model = "m2"$/gm)).toBe(1)

    const again = mergeCodexConfig(r.toml, PROVIDER_CODEX_CONFIG, 'sk-new')
    expect(again.bearerUpdated).toBe(true)
    expect(plainToml(again.toml)).toEqual(t)
    expect(again.toml).toBe(r.toml)
  })

  it('现有表无 bearer 时 bearerUpdated=false 且不注入 token', () => {
    const r = mergeCodexConfig(CODEX_NO_BEARER, PROVIDER_CODEX_CONFIG, 'sk-new')
    expect(r.bearerUpdated).toBe(false)
    expect(r.toml).not.toContain('experimental_bearer_token')
    expect(countMatches(r.toml, /^\[model_providers\.custom\]$/gm)).toBe(1)
    const t = plainToml(r.toml)
    expect(t.model).toBe('m2')
    expect(t.model_providers.custom).toEqual({
      name: 'New',
      wire_api: 'responses',
      requires_openai_auth: true,
      base_url: 'https://two.example/v1'
    })
    expect(t.approval_policy).toBe('on-request')
    expect(t.mcp_servers.x).toEqual({ command: 'x' })
    expect(t.model_catalog_json).toBe('/new/catalog.json')
  })

  it('无 apiKey 时保留原有 bearer 其它键不被改动', () => {
    const r = mergeCodexConfig(CODEX_EXISTING, PROVIDER_CODEX_CONFIG)
    expect(r.bearerUpdated).toBe(false)
    const t = plainToml(r.toml)
    expect(t.model_providers.custom.experimental_bearer_token).toBe('sk-old')
    expect(t.model_providers.custom.extra_user_key).toBe('keep-me')
    expect(t.model_providers.custom.name).toBe('New')
    expect(t.model_providers.custom.base_url).toBe('https://two.example/v1')
  })

  it('空 provider config 保留现有内容（解析规范化换行）', () => {
    const existing = '\uFEFF' + CODEX_EXISTING.replace(/\n/g, '\r\n')
    const r = mergeCodexConfig(existing, '')
    expect(r.bearerUpdated).toBe(false)
    expect(r.toml).not.toContain('\r')
    expect(r.toml.endsWith('\n')).toBe(true)
    expect(plainToml(r.toml)).toEqual(plainToml(CODEX_EXISTING))
    const withKey = mergeCodexConfig(existing, '', 'sk-z')
    expect(withKey.bearerUpdated).toBe(true)
    expect(plainToml(withKey.toml).model_providers.custom.experimental_bearer_token).toBe('sk-z')
    expect(plainToml(withKey.toml).approval_policy).toBe('never')
  })

  it('空输入与空 provider', () => {
    expect(mergeCodexConfig('', '')).toEqual({ toml: '', bearerUpdated: false })
    expect(mergeCodexConfig('  \n\t\r\n', '')).toEqual({ toml: '', bearerUpdated: false })
    const r = mergeCodexConfig('', 'model = "m2"\n')
    expect(r).toEqual({ toml: 'model = "m2"\n', bearerUpdated: false })
    expect(plainToml(r.toml)).toEqual({ model: 'm2' })
  })

  it('现有无 model_provider 表时添加新表但不注入 bearer', () => {
    const existing = 'approval_policy = "never"\n\n[tui]\nx = 1\n'
    const r = mergeCodexConfig(existing, PROVIDER_CODEX_CONFIG, 'sk-new')
    expect(r.bearerUpdated).toBe(false)
    expect(r.toml).not.toContain('experimental_bearer_token')
    expect(r.toml.indexOf('model = "m2"')).toBeLessThan(r.toml.indexOf('[tui]'))
    const t = plainToml(r.toml)
    expect(t.model).toBe('m2')
    expect(t.approval_policy).toBe('never')
    expect(t.tui).toEqual({ x: 1 })
    expect(t.agents).toEqual({ default_subagent_model: 'gpt-5-mini' })
    expect(t.model_providers.custom.name).toBe('New')
    expect(countMatches(r.toml, /^\[model_providers\.custom\]$/gm)).toBe(1)
    const again = mergeCodexConfig(r.toml, PROVIDER_CODEX_CONFIG, 'sk-new')
    expect(again.toml).toBe(r.toml)
    expect(again.bearerUpdated).toBe(false)
  })

  it('现有表内未知键与 provider 表键按键合并，保留未知键', () => {
    const existing = `model_provider = "custom"
[model_providers.custom]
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
    const t = plainToml(r.toml)
    expect(t.model_providers.custom).toEqual({
      name: 'New',
      base_url: 'https://new.example',
      experimental_bearer_token: 'sk-injected',
      custom_flag: true
    })
    expect(countMatches(r.toml, /^\[model_providers\.custom\]$/gm)).toBe(1)
    const again = mergeCodexConfig(r.toml, provider, 'sk-injected')
    expect(again.toml).toBe(r.toml)
    expect(again.bearerUpdated).toBe(true)
  })

  it('值内含 = 与 # 的内容语义保持不变', () => {
    const existing = `base_url = "https://old.example/v1?x=1#frag"
token_comment = 'a = b # c'
`
    const provider = `base_url = "https://new.example/v1?x=1#frag"
`
    const r = mergeCodexConfig(existing, provider)
    const t = plainToml(r.toml)
    expect(t.base_url).toBe('https://new.example/v1?x=1#frag')
    expect(t.token_comment).toBe('a = b # c')
    expect(r.toml.endsWith('\n')).toBe(true)
  })

  it('S3：provider 自带 bearer 时有 apiKey 覆盖，无 apiKey 保留 provider bearer', () => {
    const provider = `model_provider = "custom"

[model_providers.custom]
name = "Five"
base_url = "https://five.example/v1"
experimental_bearer_token = "sk-provider"
`
    const withKey = mergeCodexConfig(CODEX_NO_BEARER, provider, 'sk-auth')
    expect(withKey.bearerUpdated).toBe(true)
    expect(plainToml(withKey.toml).model_providers.custom.experimental_bearer_token).toBe(
      'sk-auth'
    )

    const withoutKey = mergeCodexConfig(CODEX_NO_BEARER, provider)
    expect(withoutKey.bearerUpdated).toBe(false)
    expect(plainToml(withoutKey.toml).model_providers.custom.experimental_bearer_token).toBe(
      'sk-provider'
    )
  })

  it('非法 existing/provider TOML 抛错', () => {
    expect(() => mergeCodexConfig('model = ', '')).toThrow(/合法 TOML/)
    expect(() => mergeCodexConfig('model = "a"\nmodel = "b"\n', '')).toThrow(/合法 TOML/)
    expect(() => mergeCodexConfig('', '[broken')).toThrow(/合法 TOML/)
    expect(() => mergeCodexConfig('', 'model = ')).toThrow(/合法 TOML/)
    expect(() => mergeCodexConfig('model = "a"\nmodel = "a"\n', '')).toThrow(/合法 TOML/)
  })
})

describe('ccSwitchWriter - 拒绝与备份', () => {
  it('拒绝未知 provider、assertNotRunning 返回串，不落盘也不更新 db', () => {
    const ctx = setup()
    const dbBefore = fs.readFileSync(ctx.dbFile)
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
    expect(fs.readFileSync(ctx.dbFile).equals(dbBefore)).toBe(true)
    expect(readProviderSnapshot(ctx.ccDir, 1).defaults.claude).toBe('c1')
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
    expect(restoreBackups(backup)).toEqual([])
    expect(fs.readFileSync(a, 'utf8')).toBe('orig-a')
    expect(fs.existsSync(missing)).toBe(false)
  })

  it('restoreBackups 返回恢复失败项并继续尽力恢复其余文件', () => {
    const ctx = setup()
    const bkDir = path.join(ctx.root, 'manual-bk')
    fs.mkdirSync(bkDir)
    const goodOriginal = path.join(ctx.root, 'good.txt')
    const badOriginal = path.join(ctx.root, 'bad-target-dir')
    fs.mkdirSync(badOriginal)
    fs.writeFileSync(path.join(bkDir, 'good.txt'), 'good-orig')
    fs.writeFileSync(path.join(bkDir, 'bad.txt'), 'bad-orig')

    const failures = restoreBackups({
      dir: bkDir,
      files: [
        { name: 'good.txt', original: goodOriginal, existed: true },
        { name: 'bad.txt', original: badOriginal, existed: true }
      ]
    })
    expect(failures).toHaveLength(1)
    expect(failures[0].name).toBe('bad.txt')
    expect(failures[0].error).toBeTruthy()
    expect(fs.readFileSync(goodOriginal, 'utf8')).toBe('good-orig')
    expect(fs.statSync(badOriginal).isDirectory()).toBe(true)
  })

  it('备份目录冲突时递增且不复用旧目录', () => {
    const ctx = setup()
    const root = path.join(ctx.root, 'bk')
    fs.mkdirSync(path.join(root, 'ccswitch-50'), { recursive: true })
    fs.writeFileSync(path.join(root, 'ccswitch-50', 'marker.txt'), 'old')
    fs.mkdirSync(path.join(root, 'ccswitch-50-1'), { recursive: true })
    fs.writeFileSync(path.join(root, 'ccswitch-50-1', 'marker.txt'), 'old1')
    const a = path.join(ctx.root, 'a.txt')
    fs.writeFileSync(a, 'v1')

    const b = backupFiles([{ name: 'a.txt', path: a }], root, 50)
    expect(b.dir).toBe(path.join(root, 'ccswitch-50-2'))
    expect(fs.readFileSync(path.join(root, 'ccswitch-50', 'marker.txt'), 'utf8')).toBe('old')
    expect(fs.readFileSync(path.join(root, 'ccswitch-50-1', 'marker.txt'), 'utf8')).toBe('old1')
    expect(fs.readFileSync(path.join(b.dir, 'a.txt'), 'utf8')).toBe('v1')

    // setDefaultProvider 同样避开已存在的目录
    fs.mkdirSync(path.join(ctx.backupRoot, 'ccswitch-60'), { recursive: true })
    fs.writeFileSync(path.join(ctx.backupRoot, 'ccswitch-60', 'marker.txt'), 'keep')
    const r = setDefaultProvider({
      ccSwitchDir: ctx.ccDir,
      agent: 'claude',
      providerId: 'c2',
      backupRoot: ctx.backupRoot,
      homeDir: ctx.home,
      now: 60
    })
    expect(r.ok).toBe(true)
    expect(r.backupDir).toBe(path.join(ctx.backupRoot, 'ccswitch-60-1'))
    expect(fs.readFileSync(path.join(ctx.backupRoot, 'ccswitch-60', 'marker.txt'), 'utf8')).toBe(
      'keep'
    )
  })

  it('备份复制失败时清理本次创建的目录', () => {
    const ctx = setup()
    const root = path.join(ctx.root, 'bk-cleanup')
    const okFile = path.join(ctx.root, 'ok.txt')
    fs.writeFileSync(okFile, 'ok')
    const badDir = path.join(ctx.root, 'bad-dir')
    fs.mkdirSync(badDir)
    expect(() =>
      backupFiles(
        [
          { name: 'ok.txt', path: okFile },
          { name: 'bad.txt', path: badDir }
        ],
        root,
        30
      )
    ).toThrow()
    expect(fs.existsSync(path.join(root, 'ccswitch-30'))).toBe(false)
  })

  it('备份按实际存在情况覆盖 codex-config/auth/catalog 等文件', () => {
    // claude 切换：auth.json 与 catalog 均存在 => 备份包含全部文件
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
    expect(fs.existsSync(path.join(dir1, 'cc-switch.db-wal'))).toBe(false)
    expect(fs.existsSync(path.join(dir1, 'cc-switch.db-shm'))).toBe(false)
    expect(fs.readFileSync(path.join(dir1, 'codex-auth.json'), 'utf8')).toBe(
      '{"OPENAI_API_KEY":"existing"}'
    )
    expect(fs.readFileSync(path.join(dir1, 'codex-model-catalog.json'), 'utf8')).toBe(
      '{"models":[]}'
    )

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

describe('ccSwitchWriter - OpenCode / Pi 不支持设为默认', () => {
  it('opencode/pi 直接返回失败且不触碰任何文件', () => {
    for (const agent of ['opencode', 'pi'] as const) {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ccw-unsupported-'))
      dirs.push(root)
      const ccDir = path.join(root, 'cc')
      const backupRoot = path.join(root, 'backups')
      const homeDir = path.join(root, 'home')
      fs.mkdirSync(ccDir, { recursive: true })
      fs.writeFileSync(path.join(ccDir, 'settings.json'), JSON.stringify({ keep: true }))
      const before = fs.readFileSync(path.join(ccDir, 'settings.json'), 'utf8')
      const r = setDefaultProvider({
        ccSwitchDir: ccDir,
        agent,
        providerId: 'p1',
        backupRoot,
        homeDir,
        assertNotRunning: () => {
          throw new Error('should not be called')
        }
      })
      expect(r.ok).toBe(false)
      expect(r.error).toContain('暂不支持')
      expect(fs.readdirSync(root).sort()).toEqual(['cc'])
      expect(fs.readFileSync(path.join(ccDir, 'settings.json'), 'utf8')).toBe(before)
      expect(fs.existsSync(backupRoot)).toBe(false)
      expect(fs.existsSync(homeDir)).toBe(false)
    }
  })
})

describe('ccSwitchWriter - WAL 备份与恢复', () => {
  it('WAL 模式下成功切换：备份包含 -wal/-shm 且切换生效', () => {
    const ctx = setup()
    const reader = prepareWalDb(ctx)
    expect(fs.existsSync(ctx.dbFile + '-wal')).toBe(true)
    let r: ReturnType<typeof setDefaultProvider>
    try {
      r = setDefaultProvider({
        ccSwitchDir: ctx.ccDir,
        agent: 'claude',
        providerId: 'c2',
        backupRoot: ctx.backupRoot,
        homeDir: ctx.home,
        now: 31
      })
    } finally {
      reader.close()
    }
    expect(r!.ok).toBe(true)
    expect(r!.backupDir).toBe(path.join(ctx.backupRoot, 'ccswitch-31'))
    const dir = r!.backupDir!
    expect(fs.existsSync(path.join(dir, 'cc-switch.db'))).toBe(true)
    expect(fs.existsSync(path.join(dir, 'cc-switch.db-wal'))).toBe(true)
    expect(fs.existsSync(path.join(dir, 'cc-switch.db-shm'))).toBe(true)
    expect(fs.statSync(path.join(dir, 'cc-switch.db-wal')).size).toBeGreaterThan(0)

    const snap = readProviderSnapshot(ctx.ccDir, 1)
    expect(snap.defaults.claude).toBe('c2')
    expectOnlyCurrent(ctx.dbFile, 'claude', 'c2')
    const db = new Database(ctx.dbFile, { readonly: true })
    try {
      const row = db
        .prepare("SELECT notes FROM providers WHERE id = 'c1' AND app_type = 'claude'")
        .get() as { notes: string }
      expect(row.notes).toBe('wal-marker')
    } finally {
      db.close()
    }
  })

  it('WAL 模式下后续步骤失败：回滚后原 db 行值（含 WAL 中的数据）与切换前一致', () => {
    const ctx = setup()
    const reader = prepareWalDb(ctx)
    const bad = '{ broken json'
    fs.writeFileSync(ctx.claudeSettings, bad)
    let r: ReturnType<typeof setDefaultProvider>
    try {
      r = setDefaultProvider({
        ccSwitchDir: ctx.ccDir,
        agent: 'claude',
        providerId: 'c2',
        backupRoot: ctx.backupRoot,
        homeDir: ctx.home,
        now: 32
      })
    } finally {
      reader.close()
    }
    expect(r!.ok).toBe(false)
    expect(r!.error).toContain('设为默认失败')
    expect(r!.backupDir).toBe(path.join(ctx.backupRoot, 'ccswitch-32'))
    expect(fs.existsSync(path.join(r!.backupDir!, 'cc-switch.db-wal'))).toBe(true)

    const db = new Database(ctx.dbFile, { readonly: true })
    try {
      const rows = db
        .prepare('SELECT id, is_current, notes FROM providers WHERE app_type = ?')
        .all('claude') as { id: string; is_current: number; notes: string | null }[]
      expect(rows.find((x) => x.id === 'c1')).toEqual({
        id: 'c1',
        is_current: 1,
        notes: 'wal-marker'
      })
      expect(rows.find((x) => x.id === 'c2')).toEqual({
        id: 'c2',
        is_current: 0,
        notes: null
      })
    } finally {
      db.close()
    }
    expect(fs.readFileSync(ctx.claudeSettings, 'utf8')).toBe(bad)
  })

  it('backupFiles/restoreBackups 自动收集并恢复 cc-switch.db 的 WAL sidecar', () => {
    const ctx = setup()
    const reader = prepareWalDb(ctx)
    const bkRoot = path.join(ctx.root, 'wal-bk')
    let backup: ReturnType<typeof backupFiles>
    try {
      backup = backupFiles([{ name: 'cc-switch.db', path: ctx.dbFile }], bkRoot, 40)
    } finally {
      reader.close()
    }
    expect(backup!.dir).toBe(path.join(bkRoot, 'ccswitch-40'))
    expect(backup!.files.map((f) => [f.name, f.existed])).toEqual([
      ['cc-switch.db', true],
      ['cc-switch.db-wal', true],
      ['cc-switch.db-shm', true]
    ])
    expect(fs.readFileSync(path.join(backup!.dir, 'cc-switch.db-wal')).length).toBeGreaterThan(0)

    // 备份后修改数据库
    const db = new Database(ctx.dbFile)
    try {
      db.prepare("UPDATE providers SET is_current = 0, notes = 'changed' WHERE app_type = 'claude'").run()
    } finally {
      db.close()
    }

    expect(restoreBackups(backup!)).toEqual([])
    expect(readCurrentRows(ctx.dbFile, 'claude')).toEqual({ c1: 1, c2: 0 })
    const check = new Database(ctx.dbFile, { readonly: true })
    try {
      const row = check
        .prepare("SELECT notes FROM providers WHERE id = 'c1' AND app_type = 'claude'")
        .get() as { notes: string }
      expect(row.notes).toBe('wal-marker')
    } finally {
      check.close()
    }
  })
})
