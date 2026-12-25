import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, describe, expect, it } from 'vitest'
import { extractModels, loadProviderSnapshot, readProviderSnapshot } from '../../src/main/config/ccSwitch'
import { computeCost, parsePricing } from '../../src/main/config/pricing'
import { openDb } from '../../src/main/db/db'
import { SETTINGS_KEY_CCSWITCH } from '../../src/shared/defaults'

const tmpDirs: string[] = []
function makeCcSwitchDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ccswitch-'))
  tmpDirs.push(dir)
  const db = new Database(path.join(dir, 'cc-switch.db'))
  db.exec(`CREATE TABLE providers (id TEXT, app_type TEXT, name TEXT, settings_config TEXT, website_url TEXT, category TEXT, notes TEXT, cost_multiplier TEXT, is_current INTEGER);
           CREATE TABLE provider_endpoints (provider_id TEXT, app_type TEXT, url TEXT)`)
  db.prepare('INSERT INTO providers VALUES (?,?,?,?,?,?,?,?,?)').run(
    'c1', 'claude', 'oksec',
    JSON.stringify({ env: { ANTHROPIC_BASE_URL: 'https://ai.oksec.com', ANTHROPIC_AUTH_TOKEN: 'sk-test', ANTHROPIC_DEFAULT_SONNET_MODEL: 'deepseek-v4-flash[1M]', ANTHROPIC_DEFAULT_SONNET_MODEL_NAME: 'deepseek-v4-flash' } }),
    'https://oksec.com', 'custom', '备注', '1.5', 1
  )
  db.prepare('INSERT INTO providers VALUES (?,?,?,?,?,?,?,?,?)').run(
    'x1', 'codex', 'oksec-codex',
    JSON.stringify({ auth: { OPENAI_API_KEY: 'sk-x' }, config: 'model = "deepseek-flash"\nmodel_provider = "custom"', modelCatalog: { models: [{ model: 'deepseek-flash' }, { model: 'gpt-5' }] } }),
    null, null, null, 1.0, 1
  )
  db.prepare('INSERT INTO providers VALUES (?,?,?,?,?,?,?,?,?)').run('g1', 'gemini', 'ignored', '{}', null, null, null, '1', 1)
  db.prepare('INSERT INTO provider_endpoints VALUES (?,?,?)').run('c1', 'claude', 'https://ai.oksec.com')
  db.close()
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ currentProviderClaude: 'c1', currentProviderCodex: 'x1' }))
  return dir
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
    expect(c.endpoints).toEqual(['https://ai.oksec.com'])
    expect(c.models).toEqual(['deepseek-v4-flash[1M]'])
    expect(snap.providers.find((p) => p.id === 'x1')!.models).toEqual(['deepseek-flash', 'gpt-5'])
    expect(snap.defaults).toEqual({ claude: 'c1', codex: 'x1' })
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
})
