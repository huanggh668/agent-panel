import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  extractModels,
  loadProviderSnapshot,
  readProviderSnapshot,
  redactSnapshot
} from '../../src/main/config/ccSwitch'
import { computeCost, findPrice, loadPricing, parsePricing } from '../../src/main/config/pricing'
import { openDb } from '../../src/main/db/db'
import type { DB } from '../../src/main/db/db'
import { SETTINGS_KEY_CCSWITCH } from '../../src/shared/defaults'

const tmpDirs: string[] = []

interface DirOptions {
  /** undefined = default settings.json; null = no settings.json; string = raw content */
  settings?: unknown
  setup?: (db: Database.Database) => void
}

function makeCcsDir(opts: DirOptions = {}): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ccswitch-'))
  tmpDirs.push(dir)
  const db = new Database(path.join(dir, 'cc-switch.db'))
  try {
    db.exec(`CREATE TABLE providers (id TEXT, app_type TEXT, name TEXT, settings_config TEXT, website_url TEXT, category TEXT, notes TEXT, cost_multiplier TEXT, is_current INTEGER);
             CREATE TABLE provider_endpoints (provider_id TEXT, app_type TEXT, url TEXT)`)
    db.prepare('INSERT INTO providers VALUES (?,?,?,?,?,?,?,?,?)').run(
      'c1', 'claude', 'demo',
      JSON.stringify({ env: { ANTHROPIC_BASE_URL: 'https://ai.example.com', ANTHROPIC_AUTH_TOKEN: 'sk-test', ANTHROPIC_DEFAULT_SONNET_MODEL: 'deepseek-v4-flash[1M]', ANTHROPIC_DEFAULT_SONNET_MODEL_NAME: 'deepseek-v4-flash' } }),
      'https://example.com', 'custom', '备注', '1.5', 1
    )
    db.prepare('INSERT INTO providers VALUES (?,?,?,?,?,?,?,?,?)').run(
      'x1', 'codex', 'demo-codex',
      JSON.stringify({ auth: { OPENAI_API_KEY: 'sk-x' }, config: 'model = "deepseek-flash"\nmodel_provider = "custom"', modelCatalog: { models: [{ model: 'deepseek-flash' }, { model: 'gpt-5' }] } }),
      null, null, null, 1.0, 1
    )
    db.prepare('INSERT INTO providers VALUES (?,?,?,?,?,?,?,?,?)').run('g1', 'gemini', 'ignored', '{}', null, null, null, '1', 1)
    db.prepare('INSERT INTO provider_endpoints VALUES (?,?,?)').run('c1', 'claude', 'https://ai.example.com')
    opts.setup?.(db)
  } finally {
    db.close()
  }
  const settingsPath = path.join(dir, 'settings.json')
  if (opts.settings === undefined) {
    fs.writeFileSync(settingsPath, JSON.stringify({ currentProviderClaude: 'c1', currentProviderCodex: 'x1' }))
  } else if (typeof opts.settings === 'string') {
    fs.writeFileSync(settingsPath, opts.settings)
  } else if (opts.settings !== null) {
    fs.writeFileSync(settingsPath, JSON.stringify(opts.settings))
  }
  return dir
}

function makeCcSwitchDir(): string {
  return makeCcsDir()
}

function putCache(db: DB, raw: string): void {
  db.prepare('INSERT OR REPLACE INTO settings(key, value) VALUES (?, ?)').run(SETTINGS_KEY_CCSWITCH, raw)
}

function missingDir(): string {
  return path.join(os.tmpdir(), `ccswitch-missing-${Date.now()}-${Math.random().toString(36).slice(2)}`)
}

const EMPTY_SNAPSHOT = {
  fetchedAt: 0,
  fromCache: true,
  providers: [],
  defaults: { claude: null, codex: null, opencode: null, pi: null }
}

afterEach(() => {
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

describe('ccSwitch', () => {
  it('reads providers, endpoints, models and defaults', () => {
    const snap = readProviderSnapshot(makeCcSwitchDir(), 123)
    expect(snap.fetchedAt).toBe(123)
    expect(snap.fromCache).toBe(false)
    expect(snap.providers.map((p) => p.id).sort()).toEqual(['c1', 'x1'])
    const c = snap.providers.find((p) => p.id === 'c1')!
    expect(c.isCurrent).toBe(true)
    expect(c.costMultiplier).toBe(1.5)
    expect(c.endpoints).toEqual(['https://ai.example.com'])
    expect(c.models).toEqual(['deepseek-v4-flash[1M]'])
    expect(snap.providers.find((p) => p.id === 'x1')!.models).toEqual(['deepseek-flash', 'gpt-5'])
    expect(snap.defaults).toEqual({ claude: 'c1', codex: 'x1', opencode: null, pi: null })
  })

  it('falls back to cached snapshot when db is unavailable', () => {
    const db = openDb(':memory:')
    const dir = makeCcSwitchDir()
    const live = loadProviderSnapshot(db, dir)
    expect(live.fromCache).toBe(false)
    const cached = loadProviderSnapshot(db, path.join(dir, 'missing'))
    expect(cached.fromCache).toBe(true)
    expect(cached.providers).toHaveLength(2)
    expect(cached.providers.map((p) => p.id).sort()).toEqual(['c1', 'x1'])
    expect(SETTINGS_KEY_CCSWITCH).toBe('ccswitch_snapshot')
  })

  it('extracts models from config strings', () => {
    expect(extractModels('codex', { config: 'model = "gpt-5"\n' })).toEqual(['gpt-5'])
  })

  it('extracts models from claude env, codex catalog and TOML config variants', () => {
    expect(extractModels('codex', { config: "model = 'gpt-5-toml'\n" })).toEqual(['gpt-5-toml'])
    expect(extractModels('codex', { config: 'model_provider = "custom"\nmodel="a"' })).toEqual(['a'])
    expect(extractModels('codex', { config: 'x = 1' })).toEqual([])
    expect(extractModels('codex', { modelCatalog: { models: [{ model: 'a' }, { model: 1 }, null, {}, { model: 'b' }] } })).toEqual(['a', 'b'])
    expect(
      extractModels('claude', {
        env: {
          ANTHROPIC_MODEL: 'm1',
          ANTHROPIC_DEFAULT_SONNET_MODEL: 'm2',
          ANTHROPIC_DEFAULT_SONNET_MODEL_NAME: 'display-name',
          ANTHROPIC_BASE_URL: 'https://example.com',
          EMPTY_MODEL: ''
        }
      })
    ).toEqual(['m1', 'm2'])
    expect(extractModels('claude', { env: 'nope' })).toEqual([])
  })

  it('extracts models for pi and opencode providers', () => {
    expect(
      extractModels('pi', {
        models: [{ id: 'pi-a', name: 'Pi A' }, { id: 'pi-b' }, 'pi-c', { name: 'pi-by-name' }, null, {}]
      })
    ).toEqual(['pi-a', 'pi-b', 'pi-c', 'pi-by-name'])
    expect(
      extractModels('pi', {
        providers: {
          acme: { models: [{ id: 'acme-1' }, 'acme-2', 'acme/already'] },
          other: { models: [{ id: 'other-1' }, { name: 'acme-1' }] }
        }
      })
    ).toEqual(['acme/acme-1', 'acme/acme-2', 'acme/already', 'other/other-1', 'other/acme-1'])

    const cfgJson = JSON.stringify({
      provider: {
        acme: {
          models: { 'gpt-a': { name: 'A' }, 'gpt-b': {} }
        },
        beta: {
          models: [{ id: 'beta-a' }, { name: 'beta-b' }, 'beta-c']
        }
      },
      model: 'acme/gpt-a'
    })
    expect(extractModels('opencode', { config: cfgJson })).toEqual([
      'acme/gpt-a',
      'acme/gpt-b',
      'beta/beta-a',
      'beta/beta-b',
      'beta/beta-c'
    ])
    // config JSON 里的 model 与 provider.models 限定后的 id 匹配
    expect(extractModels('opencode', { config: cfgJson })).toContain('acme/gpt-a')
    expect(
      extractModels('opencode', {
        config: { provider: { p: { models: ['m-array'] } }, models: { 'top-key': {} } },
        model: 'p/m-array'
      })
    ).toEqual(['p/m-array', 'top-key'])
    expect(
      extractModels('opencode', {
        provider: { direct: { models: { 'direct-model': {} } } },
        models: [{ id: 'direct-array' }],
        model: 'direct/direct-model'
      })
    ).toEqual(['direct/direct-model', 'direct-array'])
    // 仅当已以 `<key>/` 开头时原样保留；其它带 / 的 id 仍加 key 前缀
    expect(
      extractModels('opencode', { provider: { p: { models: ['other/model', 'plain', 'p/already'] } } })
    ).toEqual(['p/other/model', 'p/plain', 'p/already'])
    expect(
      extractModels('opencode', {
        provider: {
          openrouter: {
            models: ['anthropic/claude-sonnet-4', 'openrouter/anthropic/claude-sonnet-4']
          }
        }
      })
    ).toEqual(['openrouter/anthropic/claude-sonnet-4'])
    expect(extractModels('opencode', { config: '{not json', models: [], model: '  ' })).toEqual([])
  })

  it('reads opencode/pi providers and their settings default keys with is_current fallback', () => {
    const dir = makeCcsDir({
      settings: { currentProviderOpenCode: 'o1', currentProviderPi: 'p1' },
      setup(db) {
        db.prepare('INSERT INTO providers VALUES (?,?,?,?,?,?,?,?,?)').run(
          'p1', 'pi', 'demo-pi',
          JSON.stringify({ name: 'demo-pi', baseUrl: 'https://pi.example/v1', api: 'openai', apiKey: 'dummy-pi-key', models: [{ id: 'pm1' }, { id: 'pm2' }] }),
          null, null, null, '1', 0
        )
        db.prepare('INSERT INTO providers VALUES (?,?,?,?,?,?,?,?,?)').run(
          'o1', 'opencode', 'demo-opencode',
          JSON.stringify({ config: JSON.stringify({ provider: { acme: { options: { baseURL: 'https://oc.example/v1', apiKey: 'dummy-oc-key' }, models: { 'oc-m1': {} } } } }), model: 'acme/oc-m1' }),
          null, null, null, '1', 0
        )
        db.prepare('INSERT INTO providers VALUES (?,?,?,?,?,?,?,?,?)').run(
          'p2', 'pi', 'other-pi', JSON.stringify({ name: 'other-pi', models: [{ id: 'p2m' }] }), null, null, null, '1', 1
        )
      }
    })
    const snap = readProviderSnapshot(dir, 1)
    expect(snap.providers.map((p) => p.id).sort()).toEqual(['c1', 'o1', 'p1', 'p2', 'x1'])
    expect(snap.defaults).toEqual({ claude: 'c1', codex: 'x1', opencode: 'o1', pi: 'p1' })
    const p1 = snap.providers.find((p) => p.id === 'p1')!
    expect(p1.appType).toBe('pi')
    expect(p1.models).toEqual(['pm1', 'pm2'])
    expect(p1.isCurrent).toBe(true)
    const o1 = snap.providers.find((p) => p.id === 'o1')!
    expect(o1.appType).toBe('opencode')
    expect(o1.models).toEqual(['acme/oc-m1'])
    expect(o1.isCurrent).toBe(true)
    expect(snap.providers.find((p) => p.id === 'p2')!.isCurrent).toBe(false)

    // 缺失 settings 键时回退 is_current
    const fallbackDir = makeCcsDir({
      settings: { currentProviderOpenCode: 'ghost', currentProviderPi: 'ghost-pi' },
      setup(db) {
        db.prepare('INSERT INTO providers VALUES (?,?,?,?,?,?,?,?,?)').run('p1', 'pi', 'demo-pi', '{}', null, null, null, '1', 1)
        db.prepare('INSERT INTO providers VALUES (?,?,?,?,?,?,?,?,?)').run('o1', 'opencode', 'demo-oc', '{}', null, null, null, '1', 1)
      }
    })
    expect(readProviderSnapshot(fallbackDir, 1).defaults).toEqual({
      claude: 'c1', codex: 'x1', opencode: 'o1', pi: 'p1'
    })
  })

  it('filters provider_endpoints by app_type', () => {
    const dir = makeCcsDir({
      setup(db) {
        db.prepare('INSERT INTO provider_endpoints VALUES (?,?,?)').run('c1', 'codex', 'https://wrong.example')
        db.prepare('INSERT INTO provider_endpoints VALUES (?,?,?)').run('c1', 'gemini', 'https://wrong2.example')
        db.prepare('INSERT INTO provider_endpoints VALUES (?,?,?)').run('c1', 'claude', 'https://second.example')
        db.prepare('INSERT INTO provider_endpoints VALUES (?,?,?)').run('x1', 'claude', 'https://wrong3.example')
      }
    })
    const snap = readProviderSnapshot(dir, 1)
    expect(snap.providers.find((p) => p.id === 'c1')!.endpoints).toEqual(['https://ai.example.com', 'https://second.example'])
    expect(snap.providers.find((p) => p.id === 'x1')!.endpoints).toEqual([])
  })

  it('falls back to is_current when settings.json default no longer exists', () => {
    const dir = makeCcsDir({
      settings: { currentProviderClaude: 'ghost', currentProviderCodex: 'ghost2' },
      setup(db) {
        db.prepare('INSERT INTO providers VALUES (?,?,?,?,?,?,?,?,?)').run('c2', 'claude', 'other', '{}', null, null, null, '1', 0)
        db.prepare('INSERT INTO providers VALUES (?,?,?,?,?,?,?,?,?)').run('x2', 'codex', 'other-codex', '{}', null, null, null, '1', 0)
      }
    })
    const snap = readProviderSnapshot(dir, 1)
    expect(snap.defaults).toEqual({ claude: 'c1', codex: 'x1', opencode: null, pi: null })
    expect(snap.providers.find((p) => p.id === 'c1')!.isCurrent).toBe(true)
    expect(snap.providers.find((p) => p.id === 'c2')!.isCurrent).toBe(false)
    expect(snap.providers.find((p) => p.id === 'x1')!.isCurrent).toBe(true)
    expect(snap.providers.find((p) => p.id === 'x2')!.isCurrent).toBe(false)
  })

  it('defaults to null when neither settings default nor is_current resolves', () => {
    const dir = makeCcsDir({
      settings: { currentProviderClaude: 'ghost' },
      setup(db) {
        db.prepare('UPDATE providers SET is_current = 0').run()
      }
    })
    const snap = readProviderSnapshot(dir, 1)
    expect(snap.defaults).toEqual({ claude: null, codex: null, opencode: null, pi: null })
    expect(snap.providers.every((p) => !p.isCurrent)).toBe(true)
  })

  it('falls back to is_current when settings.json is missing or corrupt', () => {
    for (const settings of ['{not json', null]) {
      const dir = makeCcsDir({ settings })
      const snap = readProviderSnapshot(dir, 1)
      expect(snap.defaults).toEqual({ claude: 'c1', codex: 'x1', opencode: null, pi: null })
      expect(snap.providers.find((p) => p.id === 'c1')!.isCurrent).toBe(true)
      expect(snap.providers.find((p) => p.id === 'x1')!.isCurrent).toBe(true)
    }
  })

  it('rejects malformed cached snapshots and returns an empty snapshot', () => {
    const db = openDb(':memory:')
    const invalid = [
      'null',
      '[]',
      '"str"',
      '42',
      '{bad json',
      JSON.stringify({ fetchedAt: 'x', providers: [], defaults: { claude: null, codex: null } }),
      JSON.stringify({ fetchedAt: 1, providers: 'nope', defaults: { claude: null, codex: null } }),
      JSON.stringify({ fetchedAt: 1, providers: [] }),
      JSON.stringify({ fetchedAt: 1, providers: [], defaults: { claude: null } }),
      JSON.stringify({ fetchedAt: 1, providers: [], defaults: { claude: null, codex: null } }),
      JSON.stringify({ fetchedAt: 1, providers: [], defaults: { claude: null, codex: null, opencode: null } }),
      JSON.stringify({ fetchedAt: 1, providers: [], defaults: { claude: null, codex: null, pi: null } }),
      JSON.stringify({ fetchedAt: 1, providers: [], defaults: { claude: null, codex: null, opencode: null, pi: 1 } }),
      JSON.stringify({ fetchedAt: 1, providers: [], defaults: { claude: 1, codex: null, opencode: null, pi: null } }),
      JSON.stringify({ fetchedAt: 1, providers: [], defaults: [] })
    ]
    for (const raw of invalid) {
      putCache(db, raw)
      expect(loadProviderSnapshot(db, missingDir()), raw).toEqual(EMPTY_SNAPSHOT)
    }
  })

  it('accepts a well-formed cached snapshot', () => {
    const db = openDb(':memory:')
    const valid = {
      fetchedAt: 42,
      fromCache: false,
      providers: [],
      defaults: { claude: null, codex: 'x1', opencode: 'o1', pi: null }
    }
    putCache(db, JSON.stringify(valid))
    expect(loadProviderSnapshot(db, missingDir())).toEqual({ ...valid, fromCache: true })
  })

  it('keeps the live snapshot when persisting the cache fails', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const fakeDb = {
        prepare(sql: string) {
          if (sql.startsWith('INSERT')) throw new Error('disk full')
          return { get: () => undefined }
        }
      } as unknown as DB
      const snap = loadProviderSnapshot(fakeDb, makeCcSwitchDir(), 999)
      expect(snap.fromCache).toBe(false)
      expect(snap.fetchedAt).toBe(999)
      expect(snap.providers.map((p) => p.id).sort()).toEqual(['c1', 'x1'])
      expect(warn).toHaveBeenCalled()
    } finally {
      warn.mockRestore()
    }
  })

  it('redacts credentials without mutating the original snapshot', () => {
    const snap = readProviderSnapshot(makeCcSwitchDir(), 7)
    const redacted = redactSnapshot(snap)
    expect(redacted).not.toBe(snap)
    expect(redacted.providers).not.toBe(snap.providers)
    expect(redacted.defaults).not.toBe(snap.defaults)
    expect(redacted.providers.every((p) => Object.keys(p.settingsConfig).length === 0)).toBe(true)

    const r = redacted.providers.find((p) => p.id === 'c1')!
    expect(r.name).toBe('demo')
    expect(r.appType).toBe('claude')
    expect(r.endpoints).toEqual(['https://ai.example.com'])
    expect(r.models).toEqual(['deepseek-v4-flash[1M]'])
    expect(r.costMultiplier).toBe(1.5)
    expect(r.isCurrent).toBe(true)
    expect(redacted.defaults).toEqual({ claude: 'c1', codex: 'x1', opencode: null, pi: null })

    const text = JSON.stringify(redacted)
    expect(text).not.toContain('sk-test')
    expect(text).not.toContain('sk-x')
    expect(text).not.toContain('ANTHROPIC_AUTH_TOKEN')
    expect(text).not.toContain('OPENAI_API_KEY')

    // the original snapshot still carries the credentials for offline spawn
    expect(snap.providers.find((p) => p.id === 'c1')!.settingsConfig).toMatchObject({ env: { ANTHROPIC_AUTH_TOKEN: 'sk-test' } })
    expect(snap.providers.find((p) => p.id === 'x1')!.settingsConfig).toMatchObject({ auth: { OPENAI_API_KEY: 'sk-x' } })

    r.name = 'changed'
    expect(redacted.providers.find((p) => p.id === 'c1')!.settingsConfig).toEqual({})
    expect(snap.providers.find((p) => p.id === 'c1')!.name).toBe('demo')
  })

  it('redacts settingsConfig for all four agent types', () => {
    const dir = makeCcsDir({
      setup(db) {
        db.prepare('INSERT INTO providers VALUES (?,?,?,?,?,?,?,?,?)').run(
          'p1', 'pi', 'demo-pi',
          JSON.stringify({ name: 'demo-pi', baseUrl: 'https://pi.example/v1', apiKey: 'dummy-pi-key', models: [{ id: 'pm1' }] }),
          null, null, null, '1', 0
        )
        db.prepare('INSERT INTO providers VALUES (?,?,?,?,?,?,?,?,?)').run(
          'o1', 'opencode', 'demo-opencode',
          JSON.stringify({ config: JSON.stringify({ provider: { acme: { options: { apiKey: 'dummy-oc-key' } } } }) }),
          null, null, null, '1', 0
        )
      }
    })
    const snap = readProviderSnapshot(dir, 1)
    const redacted = redactSnapshot(snap)
    expect(redacted.providers.map((p) => p.appType).sort()).toEqual(['claude', 'codex', 'opencode', 'pi'])
    expect(redacted.providers.every((p) => Object.keys(p.settingsConfig).length === 0)).toBe(true)
    const text = JSON.stringify(redacted)
    for (const secret of ['sk-test', 'sk-x', 'dummy-pi-key', 'dummy-oc-key', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY']) {
      expect(text).not.toContain(secret)
    }
    // 原始快照仍保留主进程离线启动所需配置
    const original = JSON.stringify(snap)
    expect(original).toContain('dummy-pi-key')
    expect(original).toContain('dummy-oc-key')
  })
})

describe('pricing', () => {
  const prices = parsePricing({
    models: [
      { modelId: 'deepseek-v4-flash', inputCostPerMillion: '1', outputCostPerMillion: '4', cacheReadCostPerMillion: '0.1', cacheCreationCostPerMillion: '1' },
      { modelId: 'claude-fable-5-1', inputCostPerMillion: '10', outputCostPerMillion: '50', cacheReadCostPerMillion: '0.25', cacheCreationCostPerMillion: '12.5' }
    ]
  })

  it('computes cost with multiplier and stripped model suffix', () => {
    const r = computeCost({ input: 1_000_000, output: 500_000, cacheRead: 1_000_000, cacheWrite: 0 }, 'deepseek-v4-flash[1M]', prices, 2)
    expect(r.costUnknown).toBe(false)
    expect(r.costUsd).toBeCloseTo((1 * 1 + 0.5 * 4 + 1 * 0.1) * 2, 5)
  })

  it('marks unknown models', () => {
    expect(computeCost({ input: 10, output: 10, cacheRead: 0, cacheWrite: 0 }, 'nope', prices, 1)).toEqual({ costUsd: null, costUnknown: true })
    expect(computeCost({ input: 10, output: 10, cacheRead: 0, cacheWrite: 0 }, null, prices, 1).costUnknown).toBe(true)
  })

  it('falls back to multiplier 1 for non-positive or non-finite multipliers', () => {
    const base = computeCost({ input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 }, 'deepseek-v4-flash', prices, 1).costUsd!
    expect(base).toBeCloseTo(1, 5)
    for (const m of [0, -2, NaN, Infinity, -Infinity]) {
      const r = computeCost({ input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 }, 'deepseek-v4-flash', prices, m)
      expect(r.costUnknown).toBe(false)
      expect(r.costUsd).toBeCloseTo(base, 5)
    }
  })

  it('matches prices case-insensitively, strips suffixes and prefers the longest forward prefix', () => {
    const p = parsePricing({
      models: [
        { modelId: 'DeepSeek-V4-Flash', inputCostPerMillion: 1, outputCostPerMillion: 2 },
        { modelId: 'gpt-5', inputCostPerMillion: 1.25, outputCostPerMillion: 10 },
        { modelId: 'gpt-5-mini', inputCostPerMillion: 0.25, outputCostPerMillion: 2 }
      ]
    })
    expect(findPrice(p, 'deepseek-v4-flash[1M]')?.inputPerMillion).toBe(1)
    expect(findPrice(p, 'DEEPSEEK-V4-FLASH')?.inputPerMillion).toBe(1)
    expect(findPrice(p, 'gpt-5-mini-2026')?.inputPerMillion).toBe(0.25)
    expect(findPrice(p, 'gpt-5-2026')?.inputPerMillion).toBe(1.25)
    expect(findPrice(p, 'nope')).toBeNull()
    expect(findPrice(p, '')).toBeNull()
    expect(findPrice(p, null)).toBeNull()
  })

  it('uses reverse prefix only when the candidate is unique', () => {
    const unique = parsePricing({
      models: [{ modelId: 'claude-sonnet-4-20250514', inputCostPerMillion: 3, outputCostPerMillion: 15 }]
    })
    expect(findPrice(unique, 'claude-sonnet-4')?.inputPerMillion).toBe(3)

    const ambiguous = parsePricing({
      models: [
        { modelId: 'gpt-5-mini', inputCostPerMillion: 0.25, outputCostPerMillion: 2 },
        { modelId: 'gpt-5-luna', inputCostPerMillion: 0.5, outputCostPerMillion: 4 }
      ]
    })
    expect(findPrice(ambiguous, 'gpt-5')).toBeNull()
  })

  it('validates price entries and fields', () => {
    const p = parsePricing({
      models: [
        { modelId: 'valid-num', inputCostPerMillion: 1, outputCostPerMillion: 2, cacheReadCostPerMillion: 0.5, cacheCreationCostPerMillion: 3 },
        { modelId: 'valid-str', inputCostPerMillion: '1.5', outputCostPerMillion: ' 2 ', cacheReadCostPerMillion: 'bad', cacheCreationCostPerMillion: -1 },
        { modelId: 'missing-output', inputCostPerMillion: 1 },
        { modelId: 'bad-input', inputCostPerMillion: 'abc', outputCostPerMillion: 2 },
        { modelId: 'neg-input', inputCostPerMillion: -1, outputCostPerMillion: 2 },
        { modelId: 'bool-input', inputCostPerMillion: true, outputCostPerMillion: 2 },
        { modelId: 'null-input', inputCostPerMillion: null, outputCostPerMillion: 2 },
        { modelId: 'empty-input', inputCostPerMillion: '', outputCostPerMillion: 2 },
        { modelId: 'nan-input', inputCostPerMillion: 'NaN', outputCostPerMillion: 2 },
        { modelId: '', inputCostPerMillion: 1, outputCostPerMillion: 2 },
        { inputCostPerMillion: 1, outputCostPerMillion: 2 },
        null,
        'string-entry'
      ]
    })
    expect([...p.keys()].sort()).toEqual(['valid-num', 'valid-str'])
    expect(p.get('valid-num')).toEqual({ inputPerMillion: 1, outputPerMillion: 2, cacheReadPerMillion: 0.5, cacheCreationPerMillion: 3 })
    expect(p.get('valid-str')).toEqual({ inputPerMillion: 1.5, outputPerMillion: 2, cacheReadPerMillion: 0, cacheCreationPerMillion: 0 })
    expect(parsePricing(null).size).toBe(0)
    expect(parsePricing({ models: 'x' }).size).toBe(0)
    expect(parsePricing({}).size).toBe(0)
  })

  it('loads pricing from cc-switch first, then falls back when missing, empty or invalid', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pricing-'))
    tmpDirs.push(root)
    const ccDir = path.join(root, 'cc')
    const fallback = path.join(root, 'fallback.json')
    fs.mkdirSync(ccDir)
    const primary = path.join(ccDir, 'model-pricing.json')
    const writeFallback = (content: string) => fs.writeFileSync(fallback, content)
    writeFallback(JSON.stringify({ models: [{ modelId: 'fallback-model', inputCostPerMillion: 2, outputCostPerMillion: 4 }] }))

    // primary missing -> fallback
    expect(loadPricing(ccDir, fallback).get('fallback-model')?.inputPerMillion).toBe(2)
    // primary present but empty object -> fallback
    fs.writeFileSync(primary, '{}')
    expect(loadPricing(ccDir, fallback).get('fallback-model')?.inputPerMillion).toBe(2)
    // primary present with empty models array -> fallback
    fs.writeFileSync(primary, JSON.stringify({ models: [] }))
    expect(loadPricing(ccDir, fallback).get('fallback-model')?.inputPerMillion).toBe(2)
    // primary present but only invalid entries -> fallback
    fs.writeFileSync(primary, JSON.stringify({ models: [{ modelId: 'bad', inputCostPerMillion: 'x', outputCostPerMillion: 1 }] }))
    expect(loadPricing(ccDir, fallback).get('fallback-model')?.inputPerMillion).toBe(2)
    // primary present but malformed JSON -> fallback
    fs.writeFileSync(primary, '{not json')
    expect(loadPricing(ccDir, fallback).get('fallback-model')?.inputPerMillion).toBe(2)
    // valid non-empty primary wins
    fs.writeFileSync(primary, JSON.stringify({ models: [{ modelId: 'primary-model', inputCostPerMillion: '3', outputCostPerMillion: '6' }] }))
    const p = loadPricing(ccDir, fallback)
    expect(p.get('primary-model')?.inputPerMillion).toBe(3)
    expect(p.has('fallback-model')).toBe(false)
    // both empty -> empty map
    fs.writeFileSync(primary, '{}')
    writeFallback('{}')
    expect(loadPricing(ccDir, fallback).size).toBe(0)
  })
})
