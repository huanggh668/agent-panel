import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, describe, expect, it } from 'vitest'
import {
  CCSWITCH_MIGRATED_KEY,
  ensureCcSwitchMigrated
} from '../../src/main/config/ccSwitchImport'
import { loadProviderSnapshot, saveProvider } from '../../src/main/config/providerStore'
import { listModelPrices, loadPricingFromDb } from '../../src/main/config/pricingRepo'
import { openDb } from '../../src/main/db/db'
import { getSetting } from '../../src/main/db/settingsRepo'

const tmpDirs: string[] = []

afterEach(() => {
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

interface CcRow {
  id: string
  app_type: string
  name: string
  settings_config: string | null
  cost_multiplier?: string | number | null
  is_current?: number | null
  sort_index?: number | null
}

const CLAUDE_C1_SETTINGS = JSON.stringify({
  env: {
    ANTHROPIC_BASE_URL: 'https://claude.example.com',
    ANTHROPIC_AUTH_TOKEN: 'test-secret-token-1',
    ANTHROPIC_MODEL: 'claude-demo'
  }
})
const CODEX_X1_SETTINGS = JSON.stringify({
  auth: { OPENAI_API_KEY: 'sk-demo-codex-123' },
  config: [
    'model = "gpt-demo"',
    'model_provider = "custom"',
    '',
    '[model_providers.custom]',
    'base_url = "https://codex.example.com/v1"',
    'experimental_bearer_token = "test-secret-token-2"'
  ].join('\n'),
  modelCatalog: { models: [{ model: 'gpt-demo', displayName: 'GPT Demo' }] }
})
const OPENCODE_O1_SETTINGS = JSON.stringify({
  config: JSON.stringify({
    provider: {
      acme: {
        options: { baseURL: 'https://oc.example.com/v1', apiKey: 'sk-demo-oc-456' },
        models: { 'oc-m1': { name: 'OC M1' } }
      }
    },
    model: 'acme/oc-m1'
  })
})
const PI_P1_SETTINGS = JSON.stringify({
  name: 'pi-one',
  baseUrl: 'https://pi.example.com/v1',
  api: 'openai-completions',
  apiKey: 'sk-demo-pi-789',
  models: [{ id: 'pi-m1', name: 'Pi M1' }]
})
const PI_P2_SETTINGS = JSON.stringify({ name: 'pi-two', models: [{ id: 'pi-m2' }] })

function makeCcDirs(rows?: CcRow[]): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-panel-ccswitch-import-'))
  tmpDirs.push(dir)
  const db = new Database(path.join(dir, 'cc-switch.db'))
  try {
    db.exec(`CREATE TABLE providers (
      id TEXT,
      app_type TEXT,
      name TEXT,
      settings_config TEXT,
      website_url TEXT,
      category TEXT,
      notes TEXT,
      cost_multiplier TEXT,
      is_current INTEGER,
      sort_index INTEGER
    )`)
    const insert = db.prepare(
      'INSERT INTO providers (id, app_type, name, settings_config, cost_multiplier, is_current, sort_index) VALUES (?, ?, ?, ?, ?, ?, ?)'
    )
    const list: CcRow[] = rows ?? [
      { id: 'c1', app_type: 'claude', name: 'Claude One', settings_config: CLAUDE_C1_SETTINGS, cost_multiplier: '1.5', is_current: 1, sort_index: 0 },
      { id: 'c2', app_type: 'claude', name: 'Claude Two', settings_config: '{bad json', cost_multiplier: 'abc', is_current: 1, sort_index: 1 },
      { id: 'x1', app_type: 'codex', name: 'Codex One', settings_config: CODEX_X1_SETTINGS, cost_multiplier: '2', is_current: 1, sort_index: 0 },
      { id: 'o1', app_type: 'opencode', name: 'OpenCode One', settings_config: OPENCODE_O1_SETTINGS, cost_multiplier: '1', is_current: 1, sort_index: 0 },
      { id: 'p1', app_type: 'pi', name: 'Pi One', settings_config: PI_P1_SETTINGS, cost_multiplier: 1, is_current: 1, sort_index: 0 },
      { id: 'p2', app_type: 'pi', name: 'Pi Two', settings_config: PI_P2_SETTINGS, cost_multiplier: 1, is_current: 0, sort_index: 2 },
      { id: 'g1', app_type: 'gemini', name: 'Ignored', settings_config: '{}', cost_multiplier: 1, is_current: 1, sort_index: 0 }
    ]
    for (const r of list) {
      insert.run(
        r.id,
        r.app_type,
        r.name,
        r.settings_config,
        r.cost_multiplier ?? null,
        r.is_current ?? null,
        r.sort_index ?? null
      )
    }
  } finally {
    db.close()
  }
  fs.writeFileSync(
    path.join(dir, 'settings.json'),
    JSON.stringify({
      language: 'zh',
      currentProviderClaude: 'x1', // 属于 codex，不应被 claude 采用
      currentProviderCodex: 'x1',
      currentProviderOpenCode: 'ghost',
      currentProviderPi: 'p2'
    })
  )
  fs.writeFileSync(
    path.join(dir, 'model-pricing.json'),
    JSON.stringify({
      models: [
        {
          modelId: 'gpt-demo',
          inputCostPerMillion: '1',
          outputCostPerMillion: '4',
          cacheReadCostPerMillion: '0.1',
          cacheCreationCostPerMillion: '1'
        },
        { modelId: 'claude-demo', inputCostPerMillion: 10, outputCostPerMillion: 50 }
      ]
    })
  )
  return dir
}

function makeEmptyDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-panel-ccswitch-empty-'))
  tmpDirs.push(dir)
  return dir
}

describe('ensureCcSwitchMigrated', () => {
  it('imports providers, defaults and prices once, preserving raw settings_config', () => {
    const db = openDb(':memory:')
    const dir = makeCcDirs()
    const result = ensureCcSwitchMigrated(db, dir, 12345)
    expect(result).toEqual({ imported: true, providers: 6, prices: 2 })
    expect(CCSWITCH_MIGRATED_KEY).toBe('ccswitch_migrated')
    expect(getSetting<unknown>(db, CCSWITCH_MIGRATED_KEY, null)).toBeTruthy()

    const snap = loadProviderSnapshot(db, 999)
    expect(snap.providers).toHaveLength(6)
    expect(snap.providers.map((p) => p.name)).toEqual([
      'Claude One',
      'Claude Two',
      'Codex One',
      'OpenCode One',
      'Pi One',
      'Pi Two'
    ])
    expect(snap.providers.map((p) => p.appType)).toEqual([
      'claude',
      'claude',
      'codex',
      'opencode',
      'pi',
      'pi'
    ])

    const byName = new Map(snap.providers.map((p) => [p.name, p]))
    // 新 id 为 UUID，不复用 cc-switch 旧 id
    for (const p of snap.providers) {
      expect(['c1', 'c2', 'x1', 'o1', 'p1', 'p2']).not.toContain(p.id)
      expect(p.id).toMatch(/^[0-9a-f-]{36}$/)
    }
    expect(new Set(snap.providers.map((p) => p.id)).size).toBe(6)

    // 默认映射：settings 命中优先（codex x1、pi p2），缺失/跨 agent 回退首个 is_current=1
    expect(snap.defaults).toEqual({
      claude: byName.get('Claude One')!.id,
      codex: byName.get('Codex One')!.id,
      opencode: byName.get('OpenCode One')!.id,
      pi: byName.get('Pi Two')!.id
    })
    expect(byName.get('Claude One')!.isCurrent).toBe(true)
    expect(byName.get('Claude Two')!.isCurrent).toBe(false)
    expect(byName.get('Pi One')!.isCurrent).toBe(false)
    expect(byName.get('Pi Two')!.isCurrent).toBe(true)

    // cost_multiplier 转换与容错
    expect(byName.get('Claude One')!.costMultiplier).toBe(1.5)
    expect(byName.get('Claude Two')!.costMultiplier).toBe(1)
    expect(byName.get('Codex One')!.costMultiplier).toBe(2)

    // 字段提取与损坏 JSON 容错
    expect(byName.get('Claude One')).toMatchObject({
      baseUrl: 'https://claude.example.com',
      hasApiKey: true,
      models: ['claude-demo'],
      defaultModel: null
    })
    expect(byName.get('Claude Two')!.settingsConfig).toEqual({})
    expect(byName.get('Claude Two')!.models).toEqual([])
    expect(byName.get('Codex One')).toMatchObject({
      baseUrl: 'https://codex.example.com/v1',
      hasApiKey: true,
      models: ['gpt-demo']
    })
    expect(byName.get('OpenCode One')).toMatchObject({
      baseUrl: 'https://oc.example.com/v1',
      hasApiKey: true,
      models: ['acme/oc-m1']
    })
    expect(byName.get('Pi One')).toMatchObject({
      baseUrl: 'https://pi.example.com/v1',
      hasApiKey: true,
      api: 'openai-completions',
      models: ['pi-m1']
    })

    // 数据库内原始 settings_config 保留（不脱敏、不改写）、created_at/updated_at/sort_order
    const row = (name: string) =>
      db.prepare('SELECT * FROM providers WHERE name = ?').get(name) as {
        id: string
        agent: string
        default_model: string | null
        settings_config: string
        sort_order: number
        created_at: number
        updated_at: number
      }
    expect(row('Claude One').settings_config).toBe(CLAUDE_C1_SETTINGS)
    expect(row('Claude One').settings_config).toContain('test-secret-token-1')
    expect(row('Claude Two').settings_config).toBe('{bad json')
    expect(row('Codex One').settings_config).toBe(CODEX_X1_SETTINGS)
    expect(row('OpenCode One').settings_config).toBe(OPENCODE_O1_SETTINGS)
    expect(row('Pi One').settings_config).toBe(PI_P1_SETTINGS)
    expect(row('Pi Two').settings_config).toBe(PI_P2_SETTINGS)
    expect(row('Claude One').default_model).toBeNull()
    expect(row('Claude One').created_at).toBe(12345)
    expect(row('Claude One').updated_at).toBe(12345)
    expect(row('Claude One').sort_order).toBe(0)
    expect(row('Claude Two').sort_order).toBe(1)
    expect(row('Pi One').sort_order).toBe(0)
    expect(row('Pi Two').sort_order).toBe(2)

    // 价格导入
    const prices = listModelPrices(db)
    expect(prices).toEqual([
      {
        modelId: 'claude-demo',
        inputPerMillion: 10,
        outputPerMillion: 50,
        cacheReadPerMillion: 0,
        cacheCreationPerMillion: 0,
        updatedAt: 12345
      },
      {
        modelId: 'gpt-demo',
        inputPerMillion: 1,
        outputPerMillion: 4,
        cacheReadPerMillion: 0.1,
        cacheCreationPerMillion: 1,
        updatedAt: 12345
      }
    ])
    expect(loadPricingFromDb(db).get('gpt-demo')).toEqual({
      inputPerMillion: 1,
      outputPerMillion: 4,
      cacheReadPerMillion: 0.1,
      cacheCreationPerMillion: 1
    })

    // 二次调用 no-op（即使 cc-switch 目录已不可用也不再访问）
    fs.rmSync(dir, { recursive: true, force: true })
    const second = ensureCcSwitchMigrated(db, dir, 99999)
    expect(second).toEqual({ imported: false, providers: 0, prices: 0 })
    expect(loadProviderSnapshot(db).providers).toHaveLength(6)
    expect(listModelPrices(db)).toHaveLength(2)
    expect((db.prepare('SELECT COUNT(*) AS c FROM providers').get() as { c: number }).c).toBe(6)
  })

  it('silently skips when cc-switch directory or database is missing, and writes the marker', () => {
    const db = openDb(':memory:')
    const randomSuffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`
    const missingDir = path.join(os.tmpdir(), `agent-panel-ccswitch-missing-${randomSuffix}`)
    const result = ensureCcSwitchMigrated(db, missingDir, 100)
    expect(result).toEqual({ imported: false, providers: 0, prices: 0 })
    expect(getSetting<unknown>(db, CCSWITCH_MIGRATED_KEY, null)).toBeTruthy()

    const emptyDir = makeEmptyDir()
    const db2 = openDb(':memory:')
    expect(ensureCcSwitchMigrated(db2, emptyDir, 100)).toEqual({
      imported: false,
      providers: 0,
      prices: 0
    })
    expect(getSetting<unknown>(db2, CCSWITCH_MIGRATED_KEY, null)).toBeTruthy()
    expect(loadProviderSnapshot(db2).providers).toEqual([])
  })

  it('does not overwrite existing panel providers and only writes the marker', () => {
    const db = openDb(':memory:')
    const existing = saveProvider(db, {
      agent: 'claude',
      name: 'Existing',
      baseUrl: 'https://existing.example.com',
      apiKey: 'sk-existing-1'
    }).provider!
    const dir = makeCcDirs()
    const result = ensureCcSwitchMigrated(db, dir, 500)
    expect(result).toEqual({ imported: false, providers: 0, prices: 0 })
    expect(getSetting<unknown>(db, CCSWITCH_MIGRATED_KEY, null)).toBeTruthy()
    const snap = loadProviderSnapshot(db)
    expect(snap.providers.map((p) => p.id)).toEqual([existing.id])
    expect(snap.providers[0].name).toBe('Existing')
    expect(listModelPrices(db)).toEqual([])
  })

  it('handles corrupt databases and missing tables without leaking secrets', () => {
    // 1) 非 SQLite 文件
    const badDir = makeEmptyDir()
    fs.writeFileSync(path.join(badDir, 'cc-switch.db'), 'not a sqlite database')
    fs.writeFileSync(path.join(badDir, 'settings.json'), JSON.stringify({ secret: 'test-secret-token-1' }))
    const db1 = openDb(':memory:')
    const r1 = ensureCcSwitchMigrated(db1, badDir, 1)
    expect(r1.imported).toBe(false)
    expect(r1.providers).toBe(0)
    expect(r1.prices).toBe(0)
    expect(r1.error).toBeTruthy()
    expect(r1.error).not.toContain('test-secret-token-1')
    expect(getSetting<unknown>(db1, CCSWITCH_MIGRATED_KEY, null)).toBeTruthy()
    expect(loadProviderSnapshot(db1).providers).toEqual([])

    // 2) 缺少 providers 表
    const noTableDir = makeEmptyDir()
    const rawDb = new Database(path.join(noTableDir, 'cc-switch.db'))
    rawDb.exec('CREATE TABLE other (x TEXT)')
    rawDb.close()
    const db2 = openDb(':memory:')
    const r2 = ensureCcSwitchMigrated(db2, noTableDir, 1)
    expect(r2.imported).toBe(false)
    expect(r2.error).toBeTruthy()
    expect(getSetting<unknown>(db2, CCSWITCH_MIGRATED_KEY, null)).toBeTruthy()

    // 3) 面板 DB 写入阶段失败：错误信息不包含 settings_config 内的密钥
    const panelBroken = new Database(':memory:')
    try {
      panelBroken.exec('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
      const goodDir = makeCcDirs()
      const r3 = ensureCcSwitchMigrated(panelBroken as unknown as ReturnType<typeof openDb>, goodDir, 1)
      expect(r3.imported).toBe(false)
      expect(r3.providers).toBe(0)
      expect(r3.prices).toBe(0)
      expect(r3.error).toBeTruthy()
      for (const secret of [
        'test-secret-token-1',
        'test-secret-token-2',
        'sk-demo-codex-123',
        'sk-demo-oc-456',
        'sk-demo-pi-789'
      ]) {
        expect(r3.error).not.toContain(secret)
      }
      const marker = panelBroken.prepare('SELECT value FROM settings WHERE key = ?').get(CCSWITCH_MIGRATED_KEY) as
        | { value: string }
        | undefined
      expect(marker?.value).toBeTruthy()
    } finally {
      panelBroken.close()
    }
  })

  it('ignores malformed settings.json and model-pricing.json and still imports providers', () => {
    const db = openDb(':memory:')
    const dir = makeCcDirs([
      { id: 'c1', app_type: 'claude', name: 'Claude One', settings_config: CLAUDE_C1_SETTINGS, cost_multiplier: 1, is_current: 1, sort_index: 0 },
      { id: 'c2', app_type: 'claude', name: 'Claude Two', settings_config: CLAUDE_C1_SETTINGS, cost_multiplier: 1, is_current: 0, sort_index: 1 }
    ])
    fs.writeFileSync(path.join(dir, 'settings.json'), '{not json')
    fs.writeFileSync(path.join(dir, 'model-pricing.json'), '{not json')
    const result = ensureCcSwitchMigrated(db, dir, 42)
    expect(result).toEqual({ imported: true, providers: 2, prices: 0 })
    expect(getSetting<unknown>(db, CCSWITCH_MIGRATED_KEY, null)).toBeTruthy()
    const snap = loadProviderSnapshot(db)
    expect(snap.providers.map((p) => p.name)).toEqual(['Claude One', 'Claude Two'])
    expect(snap.defaults.claude).toBe(snap.providers[0].id)
    expect(snap.providers[1].isCurrent).toBe(false)
    expect(listModelPrices(db)).toEqual([])
  })
})
