import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parse as parseToml } from 'smol-toml'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  LEGACY_CODEX_CATALOG,
  MANAGED_CODEX_CATALOG,
  applyGlobalDefault,
  buildPiModelsJson,
  codexTargetHasBearer,
  extractOpenAiApiKey,
  mergeClaudeSettings,
  mergeCodexConfig,
  mergeOpenCodeGlobalConfig,
  parseJsonc,
  reconcileCodexCatalog,
  setYamlDefaultModel
} from '../../src/main/config/globalConfigWriter'
import { backupFiles, restoreBackups } from '../../src/main/config/configWriteUtils'
import { setDefaultProvider } from '../../src/main/config/defaultProviderService'
import { openDb } from '../../src/main/db/db'
import { loadProviderSnapshot, saveProvider } from '../../src/main/config/providerStore'
import type { AgentKind, ProviderInfo } from '../../src/shared/types'

type Obj = Record<string, unknown>

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

function tmpRoot(): { root: string; home: string; backupRoot: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ap-global-config-'))
  dirs.push(root)
  return { root, home: path.join(root, 'home'), backupRoot: path.join(root, 'backups') }
}

function writeText(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content, 'utf8')
}

function readJsonFile(file: string): Obj {
  return JSON.parse(fs.readFileSync(file, 'utf8')) as Obj
}

function plainToml(toml: string): Obj {
  return JSON.parse(JSON.stringify(parseToml(toml))) as Obj
}

function asObj(v: unknown): Obj {
  return v as Obj
}

function countMatches(text: string, re: RegExp): number {
  return (text.match(re) ?? []).length
}

function makeProvider(
  agent: AgentKind,
  settingsConfig: Obj,
  opts: Partial<ProviderInfo> = {}
): ProviderInfo {
  return {
    id: `${agent}-p1`,
    appType: agent,
    name: `${agent} provider`,
    settingsConfig,
    category: null,
    websiteUrl: null,
    notes: null,
    costMultiplier: 1,
    isCurrent: false,
    endpoints: [],
    models: [],
    defaultModel: null,
    ...opts
  }
}

const CLAUDE_EXISTING: Obj = {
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

const CLAUDE_PROVIDER: Obj = {
  env: {
    ANTHROPIC_BASE_URL: 'https://two.example',
    ANTHROPIC_AUTH_TOKEN: 'test-token-2',
    ANTHROPIC_MODEL: 'm2'
  },
  includeCoAuthoredBy: false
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

const PROVIDER_CODEX_CONFIG_BEARER = `${PROVIDER_CODEX_CONFIG}
experimental_bearer_token = "sk-provider"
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

// ---------------------------------------------------------------------------
// Claude
// ---------------------------------------------------------------------------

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

  it('provider 无 env 时保留既有 env 与未知顶层键', () => {
    const existing = { env: { KEEP: '1' }, autoMode: { enabled: true } }
    const r = mergeClaudeSettings(existing, { model: 'only-model' })
    expect(r.env).toEqual({ KEEP: '1' })
    expect(r.model).toBe('only-model')
    expect(r.autoMode).toEqual({ enabled: true })
  })
})

describe('applyGlobalDefault - Claude', () => {
  it('合并 settings.json、保留未知键与 hooks、备份原文件并支持 BOM 输入', () => {
    const { home, backupRoot } = tmpRoot()
    const settingsPath = path.join(home, '.claude', 'settings.json')
    const beforeRaw = `\uFEFF${JSON.stringify(CLAUDE_EXISTING, null, 2)}`
    writeText(settingsPath, beforeRaw)

    const provider = makeProvider('claude', {
      ...CLAUDE_PROVIDER,
      permissions: { allow: ['Write', 'Edit'] },
      hooks: { Stop: [{ name: 'new-stop' }], SessionStart: [{ name: 'new-session' }] }
    })
    const r = applyGlobalDefault({
      agent: 'claude',
      provider,
      defaultModel: 'm2',
      backupRoot,
      homeDir: home,
      now: 1234
    })
    expect(r.ok).toBe(true)
    expect(r.backupDir).toBe(path.join(backupRoot, 'config-1234'))
    const backupFile = path.join(backupRoot, 'config-1234', 'claude-settings.json')
    expect(fs.readFileSync(backupFile, 'utf8')).toBe(beforeRaw)

    const outputText = fs.readFileSync(settingsPath, 'utf8')
    expect(outputText.startsWith('\uFEFF')).toBe(false)
    const claude = JSON.parse(outputText) as Obj
    expect(claude.env).toEqual(CLAUDE_PROVIDER.env)
    expect(asObj(claude.env).OLD_ENV_KEY).toBeUndefined()
    expect(claude.autoMode).toEqual({ enabled: true })
    expect(claude.modelSettings).toEqual({ default: 'x' })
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
    expect(claude.includeCoAuthoredBy).toBe(false)
  })

  it('settings 不存在时创建，且不写入 cc-switch 等无关文件', () => {
    const { home, backupRoot } = tmpRoot()
    const r = applyGlobalDefault({
      agent: 'claude',
      provider: makeProvider('claude', CLAUDE_PROVIDER),
      defaultModel: null,
      backupRoot,
      homeDir: home,
      now: 2
    })
    expect(r.ok).toBe(true)
    const settingsPath = path.join(home, '.claude', 'settings.json')
    expect(readJsonFile(settingsPath)).toEqual(CLAUDE_PROVIDER)
    const backupEntries = fs.readdirSync(path.join(backupRoot, 'config-2'))
    expect(backupEntries).toEqual([])
  })

  it('现有 settings 为坏 JSON 时返回失败，不写文件也不备份', () => {
    const { home, backupRoot } = tmpRoot()
    const settingsPath = path.join(home, '.claude', 'settings.json')
    const bad = '{ this is not valid json'
    writeText(settingsPath, bad)
    const r = applyGlobalDefault({
      agent: 'claude',
      provider: makeProvider('claude', CLAUDE_PROVIDER),
      defaultModel: null,
      backupRoot,
      homeDir: home,
      now: 3
    })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('不是合法 JSON')
    expect(fs.readFileSync(settingsPath, 'utf8')).toBe(bad)
    expect(fs.existsSync(backupRoot)).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// Codex
// ---------------------------------------------------------------------------

describe('mergeCodexConfig / reconcileCodexCatalog (纯函数)', () => {
  it('合并顶层与表、注入 bearer、整体替换 provider 表，并幂等', () => {
    const input = `\uFEFF${CODEX_EXISTING.replace(/\n/g, '\r\n')}`
    const provider = PROVIDER_CODEX_CONFIG_BEARER.replace(/\n/g, '\r\n')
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
    expect(String(t.developer_instructions)).toContain('new instructions')
    expect(String(t.developer_instructions)).not.toContain('should-not-parse')
    expect(t.model_providers).toEqual({
      custom: {
        name: 'New',
        wire_api: 'responses',
        requires_openai_auth: true,
        base_url: 'https://two.example/v1',
        experimental_bearer_token: 'sk-new'
      }
    })
    expect(t.approval_policy).toBe('never')
    expect(t.sandbox_mode).toBe('workspace-write')
    expect(t.notes).toBe('a = b # c')
    expect(t.theme).toBe('dark')
    expect(t.profiles).toEqual([
      { name: 'work', model: 'm1' },
      { name: 'personal' }
    ])
    expect(asObj(t.projects)['c:\\demo']).toEqual({ trust_level: 'trusted' })
    expect(t.tui).toEqual({ notifications: true })
    expect(t.windows).toEqual({ sandbox: 'elevated' })
    expect(t.custom_section).toEqual({ 导入: { enabled: true } })
    expect(t.mcp_servers).toEqual({ rea: { command: 'rea', args: ['mcp'] } })

    expect(countMatches(r.toml, /^\[model_providers\.custom\]$/gm)).toBe(1)
    expect(countMatches(r.toml, /^\[agents\]$/gm)).toBe(1)
    expect(countMatches(r.toml, /^base_url\s*=/gm)).toBe(1)
    expect(countMatches(r.toml, /^experimental_bearer_token\s*=/gm)).toBe(1)
    expect(countMatches(r.toml, /^model = "m2"$/gm)).toBe(1)

    const again = mergeCodexConfig(r.toml, PROVIDER_CODEX_CONFIG_BEARER, 'sk-new')
    expect(again.bearerUpdated).toBe(true)
    expect(plainToml(again.toml)).toEqual(t)
    expect(again.toml).toBe(r.toml)
  })

  it('现有表无 bearer 时 bearerUpdated=false 且不注入 token', () => {
    const r = mergeCodexConfig(CODEX_NO_BEARER, PROVIDER_CODEX_CONFIG, 'sk-new')
    expect(r.bearerUpdated).toBe(false)
    expect(r.toml).not.toContain('experimental_bearer_token')
    const t = plainToml(r.toml)
    expect(t.model).toBe('m2')
    expect(t.model_providers).toEqual({
      custom: {
        name: 'New',
        wire_api: 'responses',
        requires_openai_auth: true,
        base_url: 'https://two.example/v1'
      }
    })
    expect(t.approval_policy).toBe('on-request')
    expect(t.mcp_servers).toEqual({ x: { command: 'x' } })
  })

  it('无 apiKey 时 provider 表整体替换（旧 bearer/未知键移除），空 provider 保留现有内容', () => {
    const r = mergeCodexConfig(CODEX_EXISTING, PROVIDER_CODEX_CONFIG)
    expect(r.bearerUpdated).toBe(false)
    const t = plainToml(r.toml)
    expect(asObj(asObj(t.model_providers).custom).experimental_bearer_token).toBeUndefined()
    expect(asObj(asObj(t.model_providers).custom).extra_user_key).toBeUndefined()
    expect(asObj(t.model_providers).custom).toEqual({
      name: 'New',
      wire_api: 'responses',
      requires_openai_auth: true,
      base_url: 'https://two.example/v1'
    })

    const existing = `\uFEFF${CODEX_EXISTING.replace(/\n/g, '\r\n')}`
    const empty = mergeCodexConfig(existing, '')
    expect(empty.bearerUpdated).toBe(false)
    expect(empty.toml).not.toContain('\r')
    expect(plainToml(empty.toml)).toEqual(plainToml(CODEX_EXISTING))
    const withKey = mergeCodexConfig(existing, '', 'sk-z')
    expect(withKey.bearerUpdated).toBe(true)
    expect(asObj(asObj(plainToml(withKey.toml).model_providers).custom).experimental_bearer_token).toBe('sk-z')
  })

  it('空输入、无 model_provider 表、provider 表整体替换与特殊字符值', () => {
    expect(mergeCodexConfig('', '')).toEqual({ toml: '', bearerUpdated: false })
    expect(mergeCodexConfig('  \n\t\r\n', '')).toEqual({ toml: '', bearerUpdated: false })
    expect(mergeCodexConfig('', 'model = "m2"\n')).toEqual({ toml: 'model = "m2"\n', bearerUpdated: false })

    const noProvider = 'approval_policy = "never"\n\n[tui]\nx = 1\n'
    const added = mergeCodexConfig(noProvider, PROVIDER_CODEX_CONFIG, 'sk-new')
    expect(added.bearerUpdated).toBe(false)
    expect(added.toml).not.toContain('experimental_bearer_token')
    expect(added.toml.indexOf('model = "m2"')).toBeLessThan(added.toml.indexOf('[tui]'))
    const addedToml = plainToml(added.toml)
    expect(addedToml.approval_policy).toBe('never')
    expect(addedToml.tui).toEqual({ x: 1 })
    expect(asObj(asObj(addedToml.model_providers).custom).name).toBe('New')
    const addedAgain = mergeCodexConfig(added.toml, PROVIDER_CODEX_CONFIG, 'sk-new')
    expect(addedAgain.toml).toBe(added.toml)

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
    const merged = mergeCodexConfig(existing, provider, 'sk-injected')
    expect(merged.bearerUpdated).toBe(false)
    expect(plainToml(merged.toml).model_providers).toEqual({
      custom: {
        name: 'New',
        base_url: 'https://new.example'
      }
    })

    const providerWithBearer = `${provider}experimental_bearer_token = "sk-provider"\n`
    const mergedBearer = mergeCodexConfig(existing, providerWithBearer, 'sk-injected')
    expect(mergedBearer.bearerUpdated).toBe(true)
    expect(plainToml(mergedBearer.toml).model_providers).toEqual({
      custom: {
        name: 'New',
        base_url: 'https://new.example',
        experimental_bearer_token: 'sk-injected'
      }
    })

    const special = mergeCodexConfig(
      'base_url = "https://old.example/v1?x=1#frag"\ntoken_comment = \'a = b # c\'\n',
      'base_url = "https://new.example/v1?x=1#frag"\n'
    )
    const specialToml = plainToml(special.toml)
    expect(specialToml.base_url).toBe('https://new.example/v1?x=1#frag')
    expect(specialToml.token_comment).toBe('a = b # c')
  })

  it('provider 自带 bearer 时有 apiKey 覆盖，无 apiKey 保留', () => {
    const provider = PROVIDER_CODEX_CONFIG_BEARER_5
    const withKey = mergeCodexConfig(CODEX_NO_BEARER, provider, 'sk-auth')
    expect(withKey.bearerUpdated).toBe(true)
    expect(asObj(asObj(plainToml(withKey.toml).model_providers).custom).experimental_bearer_token).toBe('sk-auth')
    const withoutKey = mergeCodexConfig(CODEX_NO_BEARER, provider)
    expect(withoutKey.bearerUpdated).toBe(false)
    expect(asObj(asObj(plainToml(withoutKey.toml).model_providers).custom).experimental_bearer_token).toBe('sk-provider')
  })

  it('非法 existing/provider TOML 抛错', () => {
    expect(() => mergeCodexConfig('model = ', '')).toThrow(/合法 TOML/)
    expect(() => mergeCodexConfig('model = "a"\nmodel = "b"\n', '')).toThrow(/合法 TOML/)
    expect(() => mergeCodexConfig('', '[broken')).toThrow(/合法 TOML/)
    expect(() => mergeCodexConfig('', 'model = ')).toThrow(/合法 TOML/)
    expect(() => mergeCodexConfig('model = "a"\nmodel = "a"\n', '')).toThrow(/合法 TOML/)
  })

  it('reconcileCodexCatalog 使用面板目录名；codexTargetHasBearer / extractOpenAiApiKey', () => {
    const withCatalog = reconcileCodexCatalog('model = "m1"\n', true)
    expect(withCatalog.removedManagedCatalog).toBe(false)
    expect(plainToml(withCatalog.toml).model_catalog_json).toBe(MANAGED_CODEX_CATALOG)
    expect(MANAGED_CODEX_CATALOG).toBe('agent-panel-model-catalog.json')

    const managed = reconcileCodexCatalog(`model_catalog_json = "${MANAGED_CODEX_CATALOG}"\nmodel = "m1"\n`, false)
    expect(managed.removedManagedCatalog).toBe(true)
    expect(managed.toml).not.toContain('model_catalog_json')
    expect(plainToml(managed.toml).model).toBe('m1')

    const other = reconcileCodexCatalog('model_catalog_json = "/user/catalog.json"\n', false)
    expect(other.removedManagedCatalog).toBe(false)
    expect(other.toml).toContain('/user/catalog.json')

    // legacy 托管名同样识别为托管
    const legacy = reconcileCodexCatalog(
      `model_catalog_json = "${LEGACY_CODEX_CATALOG}"\nmodel = "m1"\n`,
      false
    )
    expect(legacy.removedManagedCatalog).toBe(true)
    expect(legacy.toml).not.toContain('model_catalog_json')
    const legacyToNew = reconcileCodexCatalog(
      `model_catalog_json = "${LEGACY_CODEX_CATALOG}"\nmodel = "m1"\n`,
      true
    )
    expect(plainToml(legacyToNew.toml).model_catalog_json).toBe(MANAGED_CODEX_CATALOG)

    expect(codexTargetHasBearer(CODEX_EXISTING)).toBe(true)
    expect(codexTargetHasBearer(CODEX_NO_BEARER)).toBe(false)
    expect(codexTargetHasBearer('')).toBe(false)
    expect(extractOpenAiApiKey({ OPENAI_API_KEY: 'sk-demo' })).toBe('sk-demo')
    expect(extractOpenAiApiKey({ OPENAI_API_KEY: '' })).toBeNull()
    expect(extractOpenAiApiKey(null)).toBeNull()
  })
})

describe('applyGlobalDefault - Codex', () => {
  it('bearer 场景：写 config.toml/catalog、保留用户段、不创建 auth.json、备份', () => {
    const { home, backupRoot } = tmpRoot()
    const codexConfig = path.join(home, '.codex', 'config.toml')
    const codexAuth = path.join(home, '.codex', 'auth.json')
    const codexCatalog = path.join(home, '.codex', MANAGED_CODEX_CATALOG)
    writeText(codexConfig, CODEX_EXISTING)

    const provider = makeProvider('codex', {
      auth: { OPENAI_API_KEY: 'sk-new' },
      config: PROVIDER_CODEX_CONFIG_BEARER,
      modelCatalog: X2_CATALOG
    })
    const r = applyGlobalDefault({
      agent: 'codex',
      provider,
      defaultModel: 'm2',
      backupRoot,
      homeDir: home,
      now: 5
    })
    expect(r.ok).toBe(true)
    expect(r.backupDir).toBe(path.join(backupRoot, 'config-5'))
    expect(fs.readFileSync(path.join(backupRoot, 'config-5', 'codex-config.toml'), 'utf8')).toBe(CODEX_EXISTING)

    const toml = fs.readFileSync(codexConfig, 'utf8')
    expect(toml.endsWith('\n')).toBe(true)
    expect(toml).not.toContain('sk-old')
    expect(countMatches(toml, /^\[model_providers\.custom\]$/gm)).toBe(1)
    expect(countMatches(toml, /^model = "m2"$/gm)).toBe(1)
    expect(countMatches(toml, /^experimental_bearer_token\s*=/gm)).toBe(1)
    const t = plainToml(toml)
    expect(t.model).toBe('m2')
    expect(t.model_provider).toBe('custom')
    expect(t.model_context_window).toBe(200000)
    expect(t.model_auto_compact_token_limit).toBe(160000)
    expect(t.model_catalog_json).toBe(MANAGED_CODEX_CATALOG)
    expect(t.notify).toEqual(['node', 'C:/tools/new-notify.js'])
    expect(String(t.developer_instructions)).not.toContain('should-not-parse')
    expect(t.agents).toEqual({ default_subagent_model: 'gpt-5-mini' })
    expect(asObj(asObj(t.model_providers).custom)).toEqual({
      name: 'New',
      wire_api: 'responses',
      requires_openai_auth: true,
      base_url: 'https://two.example/v1',
      experimental_bearer_token: 'sk-new'
    })
    expect(t.approval_policy).toBe('never')
    expect(t.sandbox_mode).toBe('workspace-write')
    expect(t.notes).toBe('a = b # c')
    expect(t.theme).toBe('dark')
    expect(t.profiles).toEqual([
      { name: 'work', model: 'm1' },
      { name: 'personal' }
    ])
    expect(t.mcp_servers).toEqual({ rea: { command: 'rea', args: ['mcp'] } })

    expect(fs.existsSync(codexAuth)).toBe(false)
    expect(fs.existsSync(codexCatalog)).toBe(true)
    expect(fs.readFileSync(codexCatalog, 'utf8')).toBe(JSON.stringify(X2_CATALOG, null, 2))
  })

  it('bearer 场景不覆盖已有 auth.json', () => {
    const { home, backupRoot } = tmpRoot()
    writeText(path.join(home, '.codex', 'config.toml'), CODEX_EXISTING)
    const codexAuth = path.join(home, '.codex', 'auth.json')
    const existingAuth = JSON.stringify({
      tokens: { access_token: 'keep-token' },
      OPENAI_API_KEY: 'keep-existing'
    })
    writeText(codexAuth, existingAuth)
    const r = applyGlobalDefault({
      agent: 'codex',
      provider: makeProvider('codex', {
        auth: { OPENAI_API_KEY: 'sk-new' },
        config: PROVIDER_CODEX_CONFIG_BEARER,
        modelCatalog: X2_CATALOG
      }),
      defaultModel: null,
      backupRoot,
      homeDir: home,
      now: 6
    })
    expect(r.ok).toBe(true)
    expect(fs.readFileSync(codexAuth, 'utf8')).toBe(existingAuth)
    expect(fs.readFileSync(path.join(backupRoot, 'config-6', 'codex-auth.json'), 'utf8')).toBe(existingAuth)
  })

  it('provider 移除 base_url / bearer 后全局 TOML 不再残留旧字段', () => {
    const { home, backupRoot } = tmpRoot()
    const codexConfig = path.join(home, '.codex', 'config.toml')
    writeText(codexConfig, CODEX_EXISTING)
    const r = applyGlobalDefault({
      agent: 'codex',
      provider: makeProvider('codex', {
        auth: { OPENAI_API_KEY: 'sk-new' },
        config: `model = "m2"
model_provider = "custom"

[model_providers.custom]
name = "Clean"
`
      }),
      defaultModel: null,
      backupRoot,
      homeDir: home,
      now: 12
    })
    expect(r.ok).toBe(true)
    const t = plainToml(fs.readFileSync(codexConfig, 'utf8'))
    expect(asObj(t.model_providers).custom).toEqual({ name: 'Clean' })
    const toml = fs.readFileSync(codexConfig, 'utf8')
    expect(toml).not.toContain('sk-old')
    expect(toml).not.toContain('extra_user_key')
    expect(countMatches(toml, /^base_url\s*=/gm)).toBe(0)
    expect(readJsonFile(path.join(home, '.codex', 'auth.json'))).toEqual({ OPENAI_API_KEY: 'sk-new' })
  })

  it('非 bearer 场景合并已有 auth.json（支持 BOM）：保留 tokens/last_refresh，更新 OPENAI_API_KEY', () => {
    const { home, backupRoot } = tmpRoot()
    writeText(path.join(home, '.codex', 'config.toml'), CODEX_NO_BEARER)
    const codexAuth = path.join(home, '.codex', 'auth.json')
    const existingAuth = {
      tokens: { access_token: 'tok', refresh_token: 'ref' },
      last_refresh: '2025-01-01T00:00:00Z',
      OPENAI_API_KEY: 'old'
    }
    writeText(codexAuth, `\uFEFF${JSON.stringify(existingAuth)}`)
    const r = applyGlobalDefault({
      agent: 'codex',
      provider: makeProvider('codex', {
        auth: { OPENAI_API_KEY: 'sk-new' },
        config: PROVIDER_CODEX_CONFIG_3
      }),
      defaultModel: null,
      backupRoot,
      homeDir: home,
      now: 11
    })
    expect(r.ok).toBe(true)
    expect(readJsonFile(codexAuth)).toEqual({
      tokens: { access_token: 'tok', refresh_token: 'ref' },
      last_refresh: '2025-01-01T00:00:00Z',
      OPENAI_API_KEY: 'sk-new'
    })
    const toml = fs.readFileSync(path.join(home, '.codex', 'config.toml'), 'utf8')
    const t = plainToml(toml)
    expect(t.model).toBe('m3')
    expect(t.model_provider).toBe('custom')
    expect(asObj(asObj(t.model_providers).custom)).toEqual({
      name: 'Three',
      wire_api: 'responses',
      requires_openai_auth: true,
      base_url: 'https://three.example/v1'
    })
    expect(t.approval_policy).toBe('on-request')
    expect(t.mcp_servers).toEqual({ x: { command: 'x' } })
    expect(t.model_catalog_json).toBeUndefined()
    expect(fs.existsSync(path.join(home, '.codex', MANAGED_CODEX_CATALOG))).toBe(false)
  })

  it('已有 auth.json 为坏 JSON 时返回失败且不写/不备份', () => {
    const { home, backupRoot } = tmpRoot()
    const codexConfig = path.join(home, '.codex', 'config.toml')
    writeText(codexConfig, CODEX_NO_BEARER)
    const codexAuth = path.join(home, '.codex', 'auth.json')
    const badAuth = '{ broken auth json'
    writeText(codexAuth, badAuth)
    const r = applyGlobalDefault({
      agent: 'codex',
      provider: makeProvider('codex', {
        auth: { OPENAI_API_KEY: 'sk-new' },
        config: PROVIDER_CODEX_CONFIG_3
      }),
      defaultModel: null,
      backupRoot,
      homeDir: home,
      now: 19
    })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('不是合法 JSON')
    expect(fs.readFileSync(codexAuth, 'utf8')).toBe(badAuth)
    expect(fs.readFileSync(codexConfig, 'utf8')).toBe(CODEX_NO_BEARER)
    expect(fs.existsSync(backupRoot)).toBe(false)
  })

  it('config.toml 不存在时创建 config、写 auth.json', () => {
    const { home, backupRoot } = tmpRoot()
    const r = applyGlobalDefault({
      agent: 'codex',
      provider: makeProvider('codex', {
        auth: { OPENAI_API_KEY: 'sk-new' },
        config: PROVIDER_CODEX_CONFIG_3
      }),
      defaultModel: null,
      backupRoot,
      homeDir: home,
      now: 12
    })
    expect(r.ok).toBe(true)
    expect(readJsonFile(path.join(home, '.codex', 'auth.json'))).toEqual({ OPENAI_API_KEY: 'sk-new' })
    const t = plainToml(fs.readFileSync(path.join(home, '.codex', 'config.toml'), 'utf8'))
    expect(t.model).toBe('m3')
    expect(asObj(asObj(t.model_providers).custom)).toEqual({
      name: 'Three',
      wire_api: 'responses',
      requires_openai_auth: true,
      base_url: 'https://three.example/v1'
    })
    expect(fs.existsSync(path.join(home, '.codex', MANAGED_CODEX_CATALOG))).toBe(false)
  })

  it('provider 无 auth 时不创建 auth.json；非空 auth 无 OPENAI_API_KEY 时仍合并', () => {
    const { home, backupRoot } = tmpRoot()
    const noAuth = applyGlobalDefault({
      agent: 'codex',
      provider: makeProvider('codex', { config: 'model = "m4"\n' }),
      defaultModel: null,
      backupRoot,
      homeDir: home,
      now: 13
    })
    expect(noAuth.ok).toBe(true)
    expect(fs.existsSync(path.join(home, '.codex', 'auth.json'))).toBe(false)
    expect(plainToml(fs.readFileSync(path.join(home, '.codex', 'config.toml'), 'utf8')).model).toBe('m4')

    const second = tmpRoot()
    writeText(path.join(second.home, '.codex', 'config.toml'), CODEX_NO_BEARER)
    const authPath = path.join(second.home, '.codex', 'auth.json')
    writeText(
      authPath,
      JSON.stringify({ tokens: { access_token: 'old-token' }, OPENAI_API_KEY: 'old-key' })
    )
    const mergedAuth = applyGlobalDefault({
      agent: 'codex',
      provider: makeProvider('codex', {
        config: `model = "m4"
model_provider = "custom"

[model_providers.custom]
name = "Four"
base_url = "https://four.example/v1"
`,
        auth: { custom_field: 'v', tokens: { access_token: 'provider-token' } }
      }),
      defaultModel: null,
      backupRoot: second.backupRoot,
      homeDir: second.home,
      now: 18
    })
    expect(mergedAuth.ok).toBe(true)
    expect(readJsonFile(authPath)).toEqual({
      tokens: { access_token: 'provider-token' },
      OPENAI_API_KEY: 'old-key',
      custom_field: 'v'
    })
  })

  it('无 modelCatalog 时移除面板管理的 model_catalog_json 并删除 catalog（备份保留）', () => {
    const { home, backupRoot } = tmpRoot()
    const existing = `model = "m1"
model_provider = "custom"
model_catalog_json = "${MANAGED_CODEX_CATALOG}"

[model_providers.custom]
name = "Old"
`
    const codexConfig = path.join(home, '.codex', 'config.toml')
    const codexCatalog = path.join(home, '.codex', MANAGED_CODEX_CATALOG)
    writeText(codexConfig, existing)
    writeText(codexCatalog, '{"old":true}')
    const r = applyGlobalDefault({
      agent: 'codex',
      provider: makeProvider('codex', {
        auth: { OPENAI_API_KEY: 'sk-new' },
        config: PROVIDER_CODEX_CONFIG_3
      }),
      defaultModel: null,
      backupRoot,
      homeDir: home,
      now: 14
    })
    expect(r.ok).toBe(true)
    const t = plainToml(fs.readFileSync(codexConfig, 'utf8'))
    expect(t.model).toBe('m3')
    expect(t.model_catalog_json).toBeUndefined()
    expect(fs.existsSync(codexCatalog)).toBe(false)
    const backupCatalog = path.join(backupRoot, 'config-14', 'codex-model-catalog.json')
    expect(fs.readFileSync(backupCatalog, 'utf8')).toBe('{"old":true}')
  })

  it('无 modelCatalog 且 model_catalog_json 指向其它路径时保留该键与文件', () => {
    const { home, backupRoot } = tmpRoot()
    const existing = `model = "m1"
model_provider = "custom"
model_catalog_json = "/user/catalog.json"

[model_providers.custom]
name = "Old"
`
    const codexConfig = path.join(home, '.codex', 'config.toml')
    const codexCatalog = path.join(home, '.codex', MANAGED_CODEX_CATALOG)
    writeText(codexConfig, existing)
    writeText(codexCatalog, '{"keep":true}')
    const r = applyGlobalDefault({
      agent: 'codex',
      provider: makeProvider('codex', {
        auth: { OPENAI_API_KEY: 'sk-new' },
        config: PROVIDER_CODEX_CONFIG_3
      }),
      defaultModel: null,
      backupRoot,
      homeDir: home,
      now: 15
    })
    expect(r.ok).toBe(true)
    const t = plainToml(fs.readFileSync(codexConfig, 'utf8'))
    expect(t.model_catalog_json).toBe('/user/catalog.json')
    expect(fs.readFileSync(codexCatalog, 'utf8')).toBe('{"keep":true}')
  })

  it('legacy 托管 catalog：无 catalog 时移除键并删除旧文件（备份含旧文件）；有 catalog 时写新文件并清理旧文件', () => {
    const { home, backupRoot } = tmpRoot()
    const codexConfig = path.join(home, '.codex', 'config.toml')
    const catalogFile = path.join(home, '.codex', MANAGED_CODEX_CATALOG)
    const legacyCatalogFile = path.join(home, '.codex', LEGACY_CODEX_CATALOG)
    const existing = `model = "m1"
model_provider = "custom"
model_catalog_json = "${LEGACY_CODEX_CATALOG}"

[model_providers.custom]
name = "Old"
base_url = "https://old.example/v1"
`
    writeText(codexConfig, existing)
    writeText(legacyCatalogFile, '{"legacy":true}')

    const noCatalog = applyGlobalDefault({
      agent: 'codex',
      provider: makeProvider('codex', {
        auth: { OPENAI_API_KEY: 'sk-new' },
        config: PROVIDER_CODEX_CONFIG_3
      }),
      defaultModel: null,
      backupRoot,
      homeDir: home,
      now: 41
    })
    expect(noCatalog.ok).toBe(true)
    const t1 = plainToml(fs.readFileSync(codexConfig, 'utf8'))
    expect(t1.model).toBe('m3')
    expect(t1.model_catalog_json).toBeUndefined()
    expect(fs.existsSync(legacyCatalogFile)).toBe(false)
    expect(fs.existsSync(catalogFile)).toBe(false)
    expect(fs.readFileSync(path.join(backupRoot, 'config-41', 'codex-legacy-model-catalog.json'), 'utf8')).toBe(
      '{"legacy":true}'
    )

    // 有 catalog：写新文件、config 指向新名、旧文件被清理且备份
    const withCatalogRoot = tmpRoot()
    const cConfig = path.join(withCatalogRoot.home, '.codex', 'config.toml')
    const cNew = path.join(withCatalogRoot.home, '.codex', MANAGED_CODEX_CATALOG)
    const cLegacy = path.join(withCatalogRoot.home, '.codex', LEGACY_CODEX_CATALOG)
    writeText(cConfig, existing)
    writeText(cLegacy, '{"legacy":true}')
    const withCatalog = applyGlobalDefault({
      agent: 'codex',
      provider: makeProvider('codex', {
        auth: { OPENAI_API_KEY: 'sk-new' },
        config: PROVIDER_CODEX_CONFIG,
        modelCatalog: X2_CATALOG
      }),
      defaultModel: null,
      backupRoot: withCatalogRoot.backupRoot,
      homeDir: withCatalogRoot.home,
      now: 42
    })
    expect(withCatalog.ok).toBe(true)
    const t2 = plainToml(fs.readFileSync(cConfig, 'utf8'))
    expect(t2.model_catalog_json).toBe(MANAGED_CODEX_CATALOG)
    expect(fs.readFileSync(cNew, 'utf8')).toBe(JSON.stringify(X2_CATALOG, null, 2))
    expect(fs.existsSync(cLegacy)).toBe(false)
    expect(
      fs.readFileSync(path.join(withCatalogRoot.backupRoot, 'config-42', 'codex-legacy-model-catalog.json'), 'utf8')
    ).toBe('{"legacy":true}')
  })

  it('空 catalog（models 为空数组）视为无 catalog：移除引用与托管 catalog 文件', () => {
    const { home, backupRoot } = tmpRoot()
    const codexConfig = path.join(home, '.codex', 'config.toml')
    const catalogFile = path.join(home, '.codex', MANAGED_CODEX_CATALOG)
    writeText(
      codexConfig,
      `model = "m1"
model_provider = "custom"
model_catalog_json = "${MANAGED_CODEX_CATALOG}"

[model_providers.custom]
name = "Old"
base_url = "https://old.example/v1"
`
    )
    writeText(catalogFile, '{"old":true}')
    const r = applyGlobalDefault({
      agent: 'codex',
      provider: makeProvider('codex', {
        auth: { OPENAI_API_KEY: 'sk-new' },
        config: PROVIDER_CODEX_CONFIG_3,
        modelCatalog: { models: [] }
      }),
      defaultModel: null,
      backupRoot,
      homeDir: home,
      now: 43
    })
    expect(r.ok).toBe(true)
    const t = plainToml(fs.readFileSync(codexConfig, 'utf8'))
    expect(t.model).toBe('m3')
    expect(t.model_catalog_json).toBeUndefined()
    expect(fs.existsSync(catalogFile)).toBe(false)
    expect(fs.existsSync(path.join(home, '.codex', LEGACY_CODEX_CATALOG))).toBe(false)
    expect(fs.readFileSync(path.join(backupRoot, 'config-43', 'codex-model-catalog.json'), 'utf8')).toBe(
      '{"old":true}'
    )
  })

  it('provider 自带 bearer：auth key 覆盖且不写 auth.json；无 key 保留 provider bearer', () => {
    const withKey = tmpRoot()
    writeText(path.join(withKey.home, '.codex', 'config.toml'), CODEX_NO_BEARER)
    const r5 = applyGlobalDefault({
      agent: 'codex',
      provider: makeProvider('codex', {
        auth: { OPENAI_API_KEY: 'sk-auth-key' },
        config: PROVIDER_CODEX_CONFIG_BEARER_5
      }),
      defaultModel: null,
      backupRoot: withKey.backupRoot,
      homeDir: withKey.home,
      now: 16
    })
    expect(r5.ok).toBe(true)
    expect(asObj(asObj(plainToml(fs.readFileSync(path.join(withKey.home, '.codex', 'config.toml'), 'utf8')).model_providers).custom)).toEqual({
      name: 'Five',
      base_url: 'https://five.example/v1',
      experimental_bearer_token: 'sk-auth-key'
    })
    expect(fs.existsSync(path.join(withKey.home, '.codex', 'auth.json'))).toBe(false)

    const noKey = tmpRoot()
    writeText(path.join(noKey.home, '.codex', 'config.toml'), CODEX_NO_BEARER)
    const r6 = applyGlobalDefault({
      agent: 'codex',
      provider: makeProvider('codex', { config: PROVIDER_CODEX_CONFIG_BEARER_6 }),
      defaultModel: null,
      backupRoot: noKey.backupRoot,
      homeDir: noKey.home,
      now: 17
    })
    expect(r6.ok).toBe(true)
    expect(asObj(asObj(plainToml(fs.readFileSync(path.join(noKey.home, '.codex', 'config.toml'), 'utf8')).model_providers).custom)).toEqual({
      name: 'Six',
      base_url: 'https://six.example/v1',
      experimental_bearer_token: 'sk-provider'
    })
    expect(fs.existsSync(path.join(noKey.home, '.codex', 'auth.json'))).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// OpenCode
// ---------------------------------------------------------------------------

function makeOpenCodeProviderFromStore(opts?: {
  defaultModel?: string
  models?: string[]
  name?: string
}): { db: ReturnType<typeof openDb>; provider: ProviderInfo } {
  const db = openDb(':memory:')
  const result = saveProvider(db, {
    agent: 'opencode',
    name: opts?.name ?? 'Acme',
    baseUrl: 'https://oc.example/v1',
    apiKey: 'sk-demo-oc',
    npm: '@ai-sdk/openai-compatible',
    defaultModel: opts?.defaultModel ?? 'oc-m1',
    models: opts?.models ?? ['oc-m1']
  })
  expect(result.ok).toBe(true)
  return { db, provider: result.provider! }
}

describe('mergeOpenCodeGlobalConfig / applyGlobalDefault - OpenCode', () => {
  it('纯函数：保留其它顶层键与其它 provider，设置带前缀的 model，已带前缀不重复', () => {
    const existing: Obj = {
      theme: 'demo',
      provider: {
        other: { options: { baseURL: 'https://other.example' } }
      },
      keybindings: { a: 'b' }
    }
    const provider = makeProvider('opencode', {
      config: JSON.stringify({
        provider: {
          acme: {
            npm: '@ai-sdk/openai-compatible',
            options: { baseURL: 'https://acme.example/v1', apiKey: 'sk-demo-oc' },
            models: { 'oc-m1': { name: 'oc-m1' } }
          }
        }
      })
    })
    const merged = mergeOpenCodeGlobalConfig(existing, provider, 'oc-m1')
    expect(merged.theme).toBe('demo')
    expect(merged.keybindings).toEqual({ a: 'b' })
    expect(asObj(merged.provider).other).toEqual({ options: { baseURL: 'https://other.example' } })
    expect(asObj(asObj(merged.provider).acme)).toEqual({
      npm: '@ai-sdk/openai-compatible',
      options: { baseURL: 'https://acme.example/v1', apiKey: 'sk-demo-oc' },
      models: { 'oc-m1': { name: 'oc-m1' } }
    })
    expect(merged.model).toBe('acme/oc-m1')
    expect(existing.model).toBeUndefined()

    // 已带前缀 / 首段是已有 provider 键时原样保留
    expect(mergeOpenCodeGlobalConfig(existing, provider, 'acme/oc-m1').model).toBe('acme/oc-m1')
    expect(mergeOpenCodeGlobalConfig(existing, provider, 'other/m1').model).toBe('other/m1')

    // 无 defaultModel 时使用 providerConfig.model / provider.models
    const withCfgModel = makeProvider('opencode', {
      config: JSON.stringify({ model: 'acme/from-config' })
    })
    expect(mergeOpenCodeGlobalConfig({}, withCfgModel, null).model).toBe('acme/from-config')
    const withModels = makeProvider('opencode', {
      config: JSON.stringify({ provider: { beta: { models: { 'b-m1': {} } } } })
    }, { models: ['beta/b-m1'] })
    expect(mergeOpenCodeGlobalConfig({}, withModels, null).model).toBe('beta/b-m1')
  })

  it('无默认模型/模型列表时抛错', () => {
    const provider = makeProvider('opencode', { config: JSON.stringify({ provider: { acme: {} } }) })
    expect(() => mergeOpenCodeGlobalConfig({}, provider, null)).toThrow('请先为该 Provider 设置默认模型或模型列表')
  })

  it('applyGlobalDefault 写已有 opencode.json：保留其它键/provider，备份原文件', () => {
    const { home, backupRoot } = tmpRoot()
    const file = path.join(home, '.config', 'opencode', 'opencode.json')
    const before = JSON.stringify({
      theme: 'demo',
      provider: { other: { options: { baseURL: 'https://other.example' } } },
      keybindings: { a: 'b' }
    }, null, 2)
    writeText(file, before)
    const { provider } = makeOpenCodeProviderFromStore()
    const r = applyGlobalDefault({
      agent: 'opencode',
      provider,
      defaultModel: provider.defaultModel ?? null,
      backupRoot,
      homeDir: home,
      now: 21
    })
    expect(r.ok).toBe(true)
    expect(r.backupDir).toBe(path.join(backupRoot, 'config-21'))
    expect(fs.readFileSync(path.join(backupRoot, 'config-21', 'opencode.json'), 'utf8')).toBe(before)

    const text = fs.readFileSync(file, 'utf8')
    expect(text.endsWith('\n')).toBe(true)
    const out = JSON.parse(text) as Obj
    expect(out.theme).toBe('demo')
    expect(out.keybindings).toEqual({ a: 'b' })
    expect(asObj(out.provider).other).toEqual({ options: { baseURL: 'https://other.example' } })
    expect(asObj(asObj(out.provider).acme)).toEqual({
      npm: '@ai-sdk/openai-compatible',
      options: { baseURL: 'https://oc.example/v1', apiKey: 'sk-demo-oc' },
      models: { 'oc-m1': { name: 'oc-m1' } }
    })
    expect(out.model).toBe('acme/oc-m1')
  })

  it('provider 清理 apiKey/baseURL 后写回全局文件不残留旧字段，其它 provider 保持', () => {
    const { home, backupRoot } = tmpRoot()
    const file = path.join(home, '.config', 'opencode', 'opencode.json')
    writeText(file, JSON.stringify({
      theme: 'demo',
      provider: {
        acme: {
          npm: '@ai-sdk/openai-compatible',
          options: { baseURL: 'https://old.example/v1', apiKey: 'sk-old-oc', timeout: 1000 },
          models: { old: { name: 'Old' } },
          extra: 'stale'
        },
        other: { options: { baseURL: 'https://other.example/v1' } }
      }
    }, null, 2))
    const cleared = makeProvider('opencode', {
      config: JSON.stringify({
        provider: {
          acme: {
            options: { baseURL: 'https://new.example/v1' },
            models: { 'oc-m1': { name: 'oc-m1' } }
          }
        }
      })
    })
    const r = applyGlobalDefault({
      agent: 'opencode',
      provider: cleared,
      defaultModel: 'acme/oc-m1',
      backupRoot,
      homeDir: home,
      now: 26
    })
    expect(r.ok).toBe(true)
    const out = readJsonFile(file)
    expect(out.theme).toBe('demo')
    expect(asObj(out.provider).other).toEqual({ options: { baseURL: 'https://other.example/v1' } })
    expect(asObj(out.provider).acme).toEqual({
      options: { baseURL: 'https://new.example/v1' },
      models: { 'oc-m1': { name: 'oc-m1' } }
    })
    const text = fs.readFileSync(file, 'utf8')
    expect(text).not.toContain('sk-old-oc')
    expect(text).not.toContain('apiKey')
    expect(text).not.toContain('"extra"')
    expect(text).not.toContain('"timeout"')
  })

  it('已有 opencode.jsonc 时写 jsonc，支持注释与尾随逗号并保持 json 不变', () => {
    const { home, backupRoot } = tmpRoot()
    const dir = path.join(home, '.config', 'opencode')
    const jsonc = path.join(dir, 'opencode.jsonc')
    const json = path.join(dir, 'opencode.json')
    const jsoncBefore = `// 顶部注释
{
  "theme": "jsonc", // 行尾注释
  "provider": {
    "other": {},
  },
  "url": "https://example.com/a//b", /* 块注释 */
}
`
    const jsonBefore = '{"theme":"json"}\n'
    writeText(jsonc, jsoncBefore)
    writeText(json, jsonBefore)
    const { provider } = makeOpenCodeProviderFromStore()
    const r = applyGlobalDefault({
      agent: 'opencode',
      provider,
      defaultModel: provider.defaultModel ?? null,
      backupRoot,
      homeDir: home,
      now: 22
    })
    expect(r.ok).toBe(true)
    expect(fs.readFileSync(json, 'utf8')).toBe(jsonBefore)
    expect(fs.readFileSync(path.join(backupRoot, 'config-22', 'opencode.jsonc'), 'utf8')).toBe(jsoncBefore)
    const out = readJsonFile(jsonc)
    expect(out.theme).toBe('jsonc')
    expect(out.url).toBe('https://example.com/a//b')
    expect(asObj(out.provider).other).toEqual({})
    expect(out.model).toBe('acme/oc-m1')
  })

  it('parseJsonc 跳过字符串中的注释符号并处理注释与尾逗号', () => {
    const parsed = parseJsonc(`\uFEFF{
      // line
      "a": "http://x/*not-comment*/ //also",
      "b": [1, 2,],
      /* block
         comment */
      "c": { "d": "// keep", },
    }`)
    expect(parsed).toEqual({ a: 'http://x/*not-comment*/ //also', b: [1, 2], c: { d: '// keep' } })
    expect(() => parseJsonc('{ bad')).toThrow()
  })

  it('文件不存在时新建 opencode.json；非法 JSON 返回失败且不写不改', () => {
    const created = tmpRoot()
    const { provider } = makeOpenCodeProviderFromStore()
    const ok = applyGlobalDefault({
      agent: 'opencode',
      provider,
      defaultModel: provider.defaultModel ?? null,
      backupRoot: created.backupRoot,
      homeDir: created.home,
      now: 23
    })
    expect(ok.ok).toBe(true)
    const file = path.join(created.home, '.config', 'opencode', 'opencode.json')
    expect(readJsonFile(file).model).toBe('acme/oc-m1')

    const bad = tmpRoot()
    const badFile = path.join(bad.home, '.config', 'opencode', 'opencode.json')
    writeText(badFile, '{ broken json')
    const fail = applyGlobalDefault({
      agent: 'opencode',
      provider,
      defaultModel: provider.defaultModel ?? null,
      backupRoot: bad.backupRoot,
      homeDir: bad.home,
      now: 24
    })
    expect(fail.ok).toBe(false)
    expect(fail.error).toContain('不是合法 JSON')
    expect(fs.readFileSync(badFile, 'utf8')).toBe('{ broken json')
    expect(fs.existsSync(bad.backupRoot)).toBe(false)
  })

  it('无默认模型/模型列表时返回失败，不写文件也不备份', () => {
    const { home, backupRoot } = tmpRoot()
    const { provider } = makeOpenCodeProviderFromStore({ defaultModel: '', models: [] })
    const r = applyGlobalDefault({
      agent: 'opencode',
      provider,
      defaultModel: null,
      backupRoot,
      homeDir: home,
      now: 25
    })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('请先为该 Provider 设置默认模型或模型列表')
    expect(fs.existsSync(path.join(home, '.config'))).toBe(false)
    expect(fs.existsSync(backupRoot)).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// Pi (omp)
// ---------------------------------------------------------------------------

function makePiProviderFromStore(opts?: { defaultModel?: string; models?: string[]; name?: string }): ProviderInfo {
  const db = openDb(':memory:')
  const result = saveProvider(db, {
    agent: 'pi',
    name: opts?.name ?? 'My Pi',
    baseUrl: 'https://pi.example/v1',
    apiKey: 'sk-demo-pi',
    api: 'openai-completions',
    defaultModel: opts?.defaultModel ?? 'pi-m1',
    models: opts?.models ?? ['pi-m1']
  })
  expect(result.ok).toBe(true)
  return result.provider!
}

describe('buildPiModelsJson / setYamlDefaultModel - Pi', () => {
  it('单 provider 合并：保留 existing 其它顶层键与其它 provider，models map 归一化为数组', () => {
    const existing: Obj = {
      providers: { other: { name: 'Other', baseUrl: 'https://other.example' } },
      extra: 1
    }
    const provider = makeProvider('pi', {
      name: 'my-pi',
      baseUrl: 'https://pi.example/v1',
      api: 'openai-completions',
      apiKey: 'sk-demo-pi',
      models: { m1: { name: 'M1' }, m2: { name: 'M2', id: 'existing-id' } }
    })
    const out = buildPiModelsJson(existing, provider)
    expect(out.extra).toBe(1)
    expect(asObj(out.providers).other).toEqual({ name: 'Other', baseUrl: 'https://other.example' })
    expect(asObj(out.providers)['my-pi']).toEqual({
      name: 'my-pi',
      baseUrl: 'https://pi.example/v1',
      api: 'openai-completions',
      apiKey: 'sk-demo-pi',
      models: [
        { name: 'M1', id: 'm1' },
        { name: 'M2', id: 'existing-id' }
      ]
    })
    // 不修改入参
    expect(existing.providers).toEqual({ other: { name: 'Other', baseUrl: 'https://other.example' } })
  })

  it('providers map 合并：保留其它 provider，合并 map 条目', () => {
    const existing: Obj = { providers: { old: { name: 'Old' } } }
    const provider = makeProvider('pi', {
      providers: {
        a: { name: 'A', models: [{ id: 'am' }] },
        b: { name: 'B', models: [{ id: 'bm' }] }
      }
    })
    const out = buildPiModelsJson(existing, provider)
    expect(asObj(out.providers)).toEqual({
      old: { name: 'Old' },
      a: { name: 'A', models: [{ id: 'am' }] },
      b: { name: 'B', models: [{ id: 'bm' }] }
    })
  })

  it('setYamlDefaultModel：替换已有 default，保留其它行/其它 role，去 BOM/CRLF', () => {
    const input = `\uFEFFskills:\r
  enableClaudeUser: true\r
modelRoles:\r
  default: old/model\r
  reviewer: other/reviewer\r
theme: dark\r
`
    const out = setYamlDefaultModel(input, 'my-pi/pi-m1')
    expect(out.startsWith('\uFEFF')).toBe(false)
    expect(out).not.toContain('\r')
    expect(out).toBe(
      `skills:
  enableClaudeUser: true
modelRoles:
  default: my-pi/pi-m1
  reviewer: other/reviewer
theme: dark
`
    )
  })

  it('setYamlDefaultModel：modelRoles 无 default 时插入；无 modelRoles 时追加；特殊 ref 加引号', () => {
    const noDefault = 'modelRoles:\n  reviewer: other/reviewer\nskills:\n  x: 1\n'
    expect(setYamlDefaultModel(noDefault, 'p/m')).toBe(
      'modelRoles:\n  default: p/m\n  reviewer: other/reviewer\nskills:\n  x: 1\n'
    )
    const noBlock = 'skills:\n  enableClaudeUser: true'
    expect(setYamlDefaultModel(noBlock, 'p/m')).toBe(
      'skills:\n  enableClaudeUser: true\nmodelRoles:\n  default: p/m\n'
    )
    expect(setYamlDefaultModel('', 'p/m')).toBe('modelRoles:\n  default: p/m\n')
    expect(setYamlDefaultModel('a: 1\n\n', 'p/m')).toBe('a: 1\n\nmodelRoles:\n  default: p/m\n')
    expect(setYamlDefaultModel(noBlock, "my provider/model's m")).toContain(
      "default: 'my provider/model''s m'"
    )
    const withComment = 'modelRoles:\n  default: old # comment\n'
    expect(setYamlDefaultModel(withComment, 'a/b')).toBe('modelRoles:\n  default: a/b\n')
  })
})

describe('applyGlobalDefault - Pi', () => {
  it('合并 models.json 与 config.yml，保留未知键与其它内容并备份', () => {
    const { home, backupRoot } = tmpRoot()
    const modelsFile = path.join(home, '.omp', 'agent', 'models.json')
    const configFile = path.join(home, '.omp', 'agent', 'config.yml')
    const existingModels = {
      providers: { other: { name: 'Other', models: [{ id: 'om' }] } },
      extra: { keep: true }
    }
    const modelsBefore = `\uFEFF${JSON.stringify(existingModels, null, 2)}`
    const configBefore = `\uFEFFskills:\r
  enableClaudeUser: true\r
modelRoles:\r
  default: old/model\r
  reviewer: other/reviewer\r
`
    writeText(modelsFile, modelsBefore)
    writeText(configFile, configBefore)

    const provider = makePiProviderFromStore()
    const r = applyGlobalDefault({
      agent: 'pi',
      provider,
      defaultModel: provider.defaultModel ?? null,
      backupRoot,
      homeDir: home,
      now: 31,
      env: {}
    })
    expect(r.ok).toBe(true)
    expect(r.backupDir).toBe(path.join(backupRoot, 'config-31'))
    expect(fs.readFileSync(path.join(backupRoot, 'config-31', 'pi-models.json'), 'utf8')).toBe(modelsBefore)
    expect(fs.readFileSync(path.join(backupRoot, 'config-31', 'pi-config.yml'), 'utf8')).toBe(configBefore)

    const models = readJsonFile(modelsFile)
    expect(models.extra).toEqual({ keep: true })
    expect(asObj(models.providers).other).toEqual({ name: 'Other', models: [{ id: 'om' }] })
    expect(asObj(models.providers)['my-pi']).toEqual({
      name: 'my-pi',
      baseUrl: 'https://pi.example/v1',
      api: 'openai-completions',
      apiKey: 'sk-demo-pi',
      models: [{ id: 'pi-m1', name: 'pi-m1' }]
    })

    const yaml = fs.readFileSync(configFile, 'utf8')
    expect(yaml.startsWith('\uFEFF')).toBe(false)
    expect(yaml).not.toContain('\r')
    expect(yaml).toBe(
      `skills:
  enableClaudeUser: true
modelRoles:
  default: my-pi/pi-m1
  reviewer: other/reviewer
`
    )
  })

  it('文件不存在时创建；无 modelRoles 时追加；无默认模型/模型列表时失败且不写不备份', () => {
    const created = tmpRoot()
    const provider = makePiProviderFromStore({ models: ['pi-m1'], defaultModel: 'pi-m1' })
    const ok = applyGlobalDefault({
      agent: 'pi',
      provider,
      defaultModel: 'pi-m1',
      backupRoot: created.backupRoot,
      homeDir: created.home,
      now: 32,
      env: {}
    })
    expect(ok.ok).toBe(true)
    const modelsFile = path.join(created.home, '.omp', 'agent', 'models.json')
    const configFile = path.join(created.home, '.omp', 'agent', 'config.yml')
    expect(asObj(readJsonFile(modelsFile).providers)['my-pi']).toBeTruthy()
    expect(fs.readFileSync(configFile, 'utf8')).toBe('modelRoles:\n  default: my-pi/pi-m1\n')

    const emptyProvider = makePiProviderFromStore({ defaultModel: '', models: [] })
    expect(emptyProvider.models).toEqual([])
    const empty = tmpRoot()
    const fail = applyGlobalDefault({
      agent: 'pi',
      provider: emptyProvider,
      defaultModel: null,
      backupRoot: empty.backupRoot,
      homeDir: empty.home,
      now: 33,
      env: {}
    })
    expect(fail.ok).toBe(false)
    expect(fail.error).toContain('请先为该 Provider 设置默认模型或模型列表')
    expect(fs.existsSync(path.join(empty.home, '.omp'))).toBe(false)
    expect(fs.existsSync(empty.backupRoot)).toBe(false)
  })

  it('models.json 非法 JSON 时返回失败且不写不改', () => {
    const { home, backupRoot } = tmpRoot()
    const modelsFile = path.join(home, '.omp', 'agent', 'models.json')
    const configFile = path.join(home, '.omp', 'agent', 'config.yml')
    writeText(modelsFile, '{ broken json')
    writeText(configFile, 'skills:\n  keep: true\n')
    const provider = makePiProviderFromStore()
    const fail = applyGlobalDefault({
      agent: 'pi',
      provider,
      defaultModel: provider.defaultModel ?? null,
      backupRoot,
      homeDir: home,
      now: 34,
      env: {}
    })
    expect(fail.ok).toBe(false)
    expect(fail.error).toContain('不是合法 JSON')
    expect(fs.readFileSync(modelsFile, 'utf8')).toBe('{ broken json')
    expect(fs.readFileSync(configFile, 'utf8')).toBe('skills:\n  keep: true\n')
    expect(fs.existsSync(backupRoot)).toBe(false)
  })

  it('写入阶段失败时回滚已写文件并返回备份目录', () => {
    const { home, backupRoot } = tmpRoot()
    const modelsFile = path.join(home, '.omp', 'agent', 'models.json')
    const configFile = path.join(home, '.omp', 'agent', 'config.yml')
    const modelsBefore = JSON.stringify({ providers: { other: { name: 'Other' } } }, null, 2)
    const configBefore = 'modelRoles:\n  default: old/model\n'
    writeText(modelsFile, modelsBefore)
    writeText(configFile, configBefore)

    const provider = makePiProviderFromStore()
    const originalRename = fs.renameSync.bind(fs)
    const spy = vi.spyOn(fs, 'renameSync').mockImplementation((oldPath, newPath) => {
      if (String(newPath).endsWith('config.yml')) throw new Error('rename boom')
      originalRename(oldPath, newPath)
    })
    try {
      const r = applyGlobalDefault({
        agent: 'pi',
        provider,
        defaultModel: provider.defaultModel ?? null,
        backupRoot,
        homeDir: home,
        now: 35,
        env: {}
      })
      expect(r.ok).toBe(false)
      expect(r.error).toContain('已恢复原配置')
      expect(r.error).toContain('rename boom')
      expect(r.backupDir).toBe(path.join(backupRoot, 'config-35'))
      expect(fs.readFileSync(modelsFile, 'utf8')).toBe(modelsBefore)
      expect(fs.readFileSync(configFile, 'utf8')).toBe(configBefore)
      expect(fs.readFileSync(path.join(backupRoot, 'config-35', 'pi-models.json'), 'utf8')).toBe(modelsBefore)
    } finally {
      spy.mockRestore()
    }
  })

  it('遵循注入环境中的 PI_CODING_AGENT_DIR 写入自定义目录而不写 home/.omp', () => {
    const { root, home, backupRoot } = tmpRoot()
    const customAgentDir = path.join(root, 'custom-pi-agent')
    const provider = makePiProviderFromStore({ models: ['pi-m1'], defaultModel: 'pi-m1' })
    const r = applyGlobalDefault({
      agent: 'pi',
      provider,
      defaultModel: 'pi-m1',
      backupRoot,
      homeDir: home,
      now: 36,
      env: { PI_CODING_AGENT_DIR: customAgentDir }
    })
    expect(r.ok).toBe(true)
    expect(fs.existsSync(path.join(customAgentDir, 'models.json'))).toBe(true)
    expect(fs.existsSync(path.join(customAgentDir, 'config.yml'))).toBe(true)
    expect(asObj(readJsonFile(path.join(customAgentDir, 'models.json')).providers)['my-pi']).toBeTruthy()
    expect(fs.readFileSync(path.join(customAgentDir, 'config.yml'), 'utf8')).toBe(
      'modelRoles:\n  default: my-pi/pi-m1\n'
    )
    expect(fs.existsSync(path.join(home, '.omp'))).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// backupFiles / restoreBackups
// ---------------------------------------------------------------------------

describe('configWriteUtils - 备份与恢复', () => {
  it('backupFiles / restoreBackups 往返：已存在恢复，原本不存在恢复后删除', () => {
    const { root } = tmpRoot()
    const a = path.join(root, 'a.txt')
    const missing = path.join(root, 'nested', 'missing.txt')
    fs.writeFileSync(a, 'orig-a')
    const backup = backupFiles(
      [
        { name: 'a.txt', path: a },
        { name: 'missing.txt', path: missing }
      ],
      path.join(root, 'bk'),
      1
    )
    expect(backup.dir).toBe(path.join(root, 'bk', 'config-1'))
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
    const { root } = tmpRoot()
    const bkDir = path.join(root, 'manual-bk')
    fs.mkdirSync(bkDir)
    const goodOriginal = path.join(root, 'good.txt')
    const badOriginal = path.join(root, 'bad-target-dir')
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

  it('备份目录冲突时递增不复用旧目录；复制失败时清理本次目录', () => {
    const { root } = tmpRoot()
    const backupRoot = path.join(root, 'bk')
    fs.mkdirSync(path.join(backupRoot, 'config-50'), { recursive: true })
    fs.writeFileSync(path.join(backupRoot, 'config-50', 'marker.txt'), 'old')
    fs.mkdirSync(path.join(backupRoot, 'config-50-1'), { recursive: true })
    fs.writeFileSync(path.join(backupRoot, 'config-50-1', 'marker.txt'), 'old1')
    const a = path.join(root, 'a.txt')
    fs.writeFileSync(a, 'v1')
    const b = backupFiles([{ name: 'a.txt', path: a }], backupRoot, 50)
    expect(b.dir).toBe(path.join(backupRoot, 'config-50-2'))
    expect(fs.readFileSync(path.join(backupRoot, 'config-50', 'marker.txt'), 'utf8')).toBe('old')
    expect(fs.readFileSync(path.join(backupRoot, 'config-50-1', 'marker.txt'), 'utf8')).toBe('old1')
    expect(fs.readFileSync(path.join(b.dir, 'a.txt'), 'utf8')).toBe('v1')

    const cleanupRoot = path.join(root, 'bk-cleanup')
    const okFile = path.join(root, 'ok.txt')
    fs.writeFileSync(okFile, 'ok')
    const badDir = path.join(root, 'bad-dir')
    fs.mkdirSync(badDir)
    expect(() =>
      backupFiles(
        [
          { name: 'ok.txt', path: okFile },
          { name: 'bad.txt', path: badDir }
        ],
        cleanupRoot,
        30
      )
    ).toThrow()
    expect(fs.existsSync(path.join(cleanupRoot, 'config-30'))).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// defaultProviderService
// ---------------------------------------------------------------------------

describe('defaultProviderService.setDefaultProvider', () => {
  it('成功：写全局配置、更新 DB 默认并返回 backupDir', () => {
    const { home, backupRoot } = tmpRoot()
    const db = openDb(':memory:')
    const saved = saveProvider(db, {
      agent: 'claude',
      name: 'Demo',
      baseUrl: 'https://demo.example',
      apiKey: 'test-token-demo',
      defaultModel: 'm1'
    })
    expect(saved.ok).toBe(true)
    const providerId = saved.provider!.id
    const settingsPath = path.join(home, '.claude', 'settings.json')
    writeText(settingsPath, JSON.stringify({ env: { OLD: '1' }, keep: true }, null, 2))
    const original = fs.readFileSync(settingsPath, 'utf8')

    const r = setDefaultProvider({
      db,
      agent: 'claude',
      providerId,
      backupRoot,
      homeDir: home,
      now: 1234
    })
    expect(r.ok).toBe(true)
    expect(r.backupDir).toBe(path.join(backupRoot, 'config-1234'))
    expect(fs.readFileSync(path.join(backupRoot, 'config-1234', 'claude-settings.json'), 'utf8')).toBe(original)
    const snap = loadProviderSnapshot(db)
    expect(snap.defaults.claude).toBe(providerId)
    expect(snap.providers.find((p) => p.id === providerId)?.isCurrent).toBe(true)
    const claude = readJsonFile(settingsPath)
    expect(claude.keep).toBe(true)
    expect(claude.env).toMatchObject({
      ANTHROPIC_BASE_URL: 'https://demo.example',
      ANTHROPIC_AUTH_TOKEN: 'test-token-demo',
      ANTHROPIC_MODEL: 'm1'
    })
  })

  it('全局写入失败时返回 ok:false 且 DB 默认不变；provider 不存在/agent 错误/参数无效', () => {
    const { home, backupRoot } = tmpRoot()
    const db = openDb(':memory:')
    const p1 = saveProvider(db, { agent: 'claude', name: 'P1', baseUrl: 'https://p1.example', apiKey: 'sk-demo-1' }).provider!
    const p2 = saveProvider(db, { agent: 'claude', name: 'P2', baseUrl: 'https://p2.example', apiKey: 'sk-demo-2' }).provider!
    const codex = saveProvider(db, { agent: 'codex', name: 'C1', baseUrl: 'https://c1.example', apiKey: 'sk-demo-3' }).provider!

    const settingsPath = path.join(home, '.claude', 'settings.json')
    const first = setDefaultProvider({ db, agent: 'claude', providerId: p1.id, backupRoot, homeDir: home, now: 1 })
    expect(first.ok).toBe(true)
    expect(loadProviderSnapshot(db).defaults.claude).toBe(p1.id)

    writeText(settingsPath, '{ broken json')
    const fail = setDefaultProvider({ db, agent: 'claude', providerId: p2.id, backupRoot, homeDir: home, now: 2 })
    expect(fail.ok).toBe(false)
    expect(fail.error).toContain('不是合法 JSON')
    expect(loadProviderSnapshot(db).defaults.claude).toBe(p1.id)
    expect(loadProviderSnapshot(db).providers.find((p) => p.id === p1.id)?.isCurrent).toBe(true)
    expect(loadProviderSnapshot(db).providers.find((p) => p.id === p2.id)?.isCurrent).toBe(false)
    expect(fs.existsSync(path.join(backupRoot, 'config-2'))).toBe(false)

    expect(setDefaultProvider({ db, agent: 'claude', providerId: 'missing', backupRoot, homeDir: home })).toEqual({
      ok: false,
      error: '未找到对应的 provider'
    })
    expect(setDefaultProvider({ db, agent: 'codex', providerId: p2.id, backupRoot, homeDir: home })).toEqual({
      ok: false,
      error: '未找到对应的 provider'
    })
    expect(setDefaultProvider({ db, agent: 'claude', providerId: codex.id, backupRoot, homeDir: home })).toEqual({
      ok: false,
      error: '未找到对应的 provider'
    })
    expect(
      setDefaultProvider({
        db,
        agent: 'gemini' as unknown as AgentKind,
        providerId: p2.id,
        backupRoot,
        homeDir: home
      })
    ).toEqual({ ok: false, error: '参数无效' })
  })

  it('Pi 默认全局配置遵循注入的 PI_CODING_AGENT_DIR', () => {
    const { root, home, backupRoot } = tmpRoot()
    const db = openDb(':memory:')
    const saved = saveProvider(db, {
      agent: 'pi',
      name: 'Pi Env',
      baseUrl: 'https://pi.example/v1',
      apiKey: 'sk-demo-pi',
      api: 'openai-completions',
      defaultModel: 'pm1',
      models: ['pm1']
    })
    expect(saved.ok).toBe(true)
    const customAgentDir = path.join(root, 'pi-env-agent')
    const r = setDefaultProvider({
      db,
      agent: 'pi',
      providerId: saved.provider!.id,
      backupRoot,
      homeDir: home,
      now: 9,
      env: { PI_CODING_AGENT_DIR: customAgentDir }
    })
    expect(r.ok).toBe(true)
    expect(fs.existsSync(path.join(customAgentDir, 'models.json'))).toBe(true)
    expect(fs.existsSync(path.join(customAgentDir, 'config.yml'))).toBe(true)
    expect(fs.existsSync(path.join(home, '.omp'))).toBe(false)
    expect(loadProviderSnapshot(db).defaults.pi).toBe(saved.provider!.id)
  })
})
