import { describe, expect, it } from 'vitest'
import { openDb } from '../../src/main/db/db'
import {
  deleteProvider,
  getProviderRaw,
  loadProviderSnapshot,
  redactSnapshot,
  saveProvider,
  setDefaultProviderId
} from '../../src/main/config/providerStore'
import { maskSecrets } from '../../src/main/config/providerConfig'
import { PROVIDER_SECRET_MASK as MASK } from '../../src/shared/defaults'

function newDb() {
  return openDb(':memory:')
}

describe('providerStore CRUD', () => {
  it('creates, reads, updates and deletes providers', () => {
    const db = newDb()
    const created = saveProvider(
      db,
      {
        agent: 'claude',
        name: '  Demo Claude  ',
        baseUrl: 'https://api.example.com',
        apiKey: 'sk-demo-123',
        models: ['m1', 'm2'],
        defaultModel: 'm1',
        costMultiplier: 1.5
      },
      1000
    )
    expect(created.ok).toBe(true)
    const p = created.provider!
    expect(p.name).toBe('Demo Claude')
    expect(p.appType).toBe('claude')
    expect(p.costMultiplier).toBe(1.5)
    expect(p.isCurrent).toBe(false)
    expect(p.defaultModel).toBe('m1')
    expect(p.baseUrl).toBe('https://api.example.com')
    expect(p.hasApiKey).toBe(true)
    expect(p.api).toBeNull()
    expect(p.npm).toBeNull()
    expect(p.models).toEqual(['m1', 'm2'])
    expect(p.settingsConfig).toMatchObject({
      env: {
        ANTHROPIC_BASE_URL: 'https://api.example.com',
        ANTHROPIC_AUTH_TOKEN: 'sk-demo-123',
        ANTHROPIC_MODEL: 'm1'
      },
      models: ['m1', 'm2']
    })

    const snap = loadProviderSnapshot(db, 2000)
    expect(snap.fetchedAt).toBe(2000)
    expect(snap.fromCache).toBe(false)
    expect(snap.providers).toHaveLength(1)
    expect(snap.providers[0]).toMatchObject({
      id: p.id,
      appType: 'claude',
      name: 'Demo Claude',
      category: null,
      websiteUrl: null,
      notes: null,
      isCurrent: false,
      endpoints: [],
      defaultModel: 'm1',
      baseUrl: 'https://api.example.com',
      hasApiKey: true,
      api: null,
      npm: null,
      models: ['m1', 'm2']
    })
    expect(snap.defaults).toEqual({ claude: null, codex: null, opencode: null, pi: null })

    // 设为默认后更新，不应丢失 is_default / sort_order / created_at
    expect(setDefaultProviderId(db, 'claude', p.id).ok).toBe(true)
    const rowBefore = db.prepare('SELECT * FROM providers WHERE id = ?').get(p.id) as {
      sort_order: number
      created_at: number
      is_default: number
    }
    const updated = saveProvider(
      db,
      {
        id: p.id,
        agent: 'claude',
        name: 'Renamed',
        baseUrl: 'https://new.example.com',
        models: ['m2'],
        defaultModel: 'm2'
      },
      3000
    )
    expect(updated.ok).toBe(true)
    const u = updated.provider!
    expect(u.name).toBe('Renamed')
    expect(u.isCurrent).toBe(true)
    expect(u.defaultModel).toBe('m2')
    expect(u.baseUrl).toBe('https://new.example.com')
    expect(u.hasApiKey).toBe(true)
    // apiKey 未提供 → 保持旧密钥
    expect(JSON.stringify(u.settingsConfig)).toContain('sk-demo-123')
    // costMultiplier 未提供 → 保持旧值
    expect(u.costMultiplier).toBe(1.5)
    const rowAfter = db.prepare('SELECT * FROM providers WHERE id = ?').get(p.id) as {
      sort_order: number
      created_at: number
      is_default: number
      updated_at: number
    }
    expect(rowAfter.is_default).toBe(1)
    expect(rowAfter.sort_order).toBe(rowBefore.sort_order)
    expect(rowAfter.created_at).toBe(rowBefore.created_at)
    expect(rowAfter.updated_at).toBe(3000)

    expect(getProviderRaw(db, p.id)?.name).toBe('Renamed')
    expect(getProviderRaw(db, 'missing')).toBeNull()

    expect(deleteProvider(db, p.id)).toEqual({ ok: true })
    expect(deleteProvider(db, p.id)).toEqual({ ok: false, error: 'Provider 不存在' })
    expect(loadProviderSnapshot(db).providers).toHaveLength(0)
  })

  it('validates inputs and provider existence on save', () => {
    const db = newDb()
    const invalid = saveProvider(db, { agent: 'claude', name: '' })
    expect(invalid.ok).toBe(false)
    expect(invalid.error).toContain('name')

    const badUrl = saveProvider(db, { agent: 'claude', name: 'x', baseUrl: 'ftp://example.com' })
    expect(badUrl.ok).toBe(false)
    expect(badUrl.error).toContain('baseUrl')

    expect(saveProvider(db, { agent: 'claude', name: 'x', id: 'missing' }).error).toBe('Provider 不存在')
    expect(
      saveProvider(db, { agent: 'gemini' as never, name: 'x' }).ok
    ).toBe(false)

    const claude = saveProvider(db, { agent: 'claude', name: 'Claude' }).provider!
    const mismatch = saveProvider(db, { id: claude.id, agent: 'codex', name: 'Codex' })
    expect(mismatch).toEqual({ ok: false, error: 'Provider 不存在' })
    expect(loadProviderSnapshot(db).providers).toHaveLength(1)
  })

  it('keeps defaults unique per agent and clears them', () => {
    const db = newDb()
    const p1 = saveProvider(db, { agent: 'claude', name: 'P1' }).provider!
    const p2 = saveProvider(db, { agent: 'claude', name: 'P2' }).provider!
    const c1 = saveProvider(db, { agent: 'codex', name: 'C1' }).provider!

    expect(setDefaultProviderId(db, 'claude', p1.id)).toEqual({ ok: true })
    let snap = loadProviderSnapshot(db)
    expect(snap.defaults).toEqual({ claude: p1.id, codex: null, opencode: null, pi: null })
    expect(snap.providers.find((p) => p.id === p1.id)!.isCurrent).toBe(true)
    expect(snap.providers.find((p) => p.id === p2.id)!.isCurrent).toBe(false)

    expect(setDefaultProviderId(db, 'claude', p2.id)).toEqual({ ok: true })
    snap = loadProviderSnapshot(db)
    expect(snap.defaults.claude).toBe(p2.id)
    expect(snap.providers.find((p) => p.id === p1.id)!.isCurrent).toBe(false)
    expect(snap.providers.find((p) => p.id === p2.id)!.isCurrent).toBe(true)
    const defaultsCount = (
      db.prepare("SELECT COUNT(*) AS c FROM providers WHERE agent = 'claude' AND is_default = 1").get() as {
        c: number
      }
    ).c
    expect(defaultsCount).toBe(1)

    // 其它 agent 的默认不受影响
    expect(setDefaultProviderId(db, 'codex', c1.id).ok).toBe(true)
    snap = loadProviderSnapshot(db)
    expect(snap.defaults).toEqual({ claude: p2.id, codex: c1.id, opencode: null, pi: null })

    // 无效的 agent/provider 组合
    expect(setDefaultProviderId(db, 'codex', p1.id)).toEqual({ ok: false, error: 'Provider 不存在' })
    expect(setDefaultProviderId(db, 'claude', 'missing')).toEqual({ ok: false, error: 'Provider 不存在' })

    // 清除默认
    expect(setDefaultProviderId(db, 'claude', null)).toEqual({ ok: true })
    snap = loadProviderSnapshot(db)
    expect(snap.defaults).toEqual({ claude: null, codex: c1.id, opencode: null, pi: null })
    expect(snap.providers.find((p) => p.id === p2.id)!.isCurrent).toBe(false)

    // 删除默认 provider 只移除该行，其它 provider 保持非默认
    expect(deleteProvider(db, c1.id)).toEqual({ ok: true })
    snap = loadProviderSnapshot(db)
    expect(snap.defaults).toEqual({ claude: null, codex: null, opencode: null, pi: null })
    expect(snap.providers.every((p) => !p.isCurrent)).toBe(true)
  })

  it('orders providers by fixed agent order then sort_order and extracts agent-specific fields', () => {
    const db = newDb()
    const pi = saveProvider(db, {
      agent: 'pi',
      name: 'Pi One',
      baseUrl: 'https://pi.example/v1',
      apiKey: 'sk-demo-pi',
      api: 'openai-completions',
      models: ['pi-m1']
    }).provider!
    const codex = saveProvider(db, {
      agent: 'codex',
      name: 'Codex One',
      baseUrl: 'https://codex.example/v1',
      apiKey: 'sk-demo-codex',
      defaultModel: 'gpt-demo',
      models: ['gpt-demo']
    }).provider!
    const claude1 = saveProvider(db, { agent: 'claude', name: 'Claude One' }).provider!
    const opencode = saveProvider(db, {
      agent: 'opencode',
      name: 'My OpenCode',
      baseUrl: 'https://oc.example/v1',
      apiKey: 'sk-demo-oc',
      npm: '@ai-sdk/openai-compatible',
      defaultModel: 'oc-m1',
      models: ['oc-m1']
    }).provider!
    const claude2 = saveProvider(db, { agent: 'claude', name: 'Claude Two' }).provider!

    const snap = loadProviderSnapshot(db, 5)
    expect(snap.providers.map((p) => p.id)).toEqual([claude1.id, claude2.id, codex.id, opencode.id, pi.id])
    expect(snap.providers.map((p) => p.appType)).toEqual(['claude', 'claude', 'codex', 'opencode', 'pi'])

    const codexSnap = snap.providers.find((p) => p.id === codex.id)!
    expect(codexSnap).toMatchObject({
      baseUrl: 'https://codex.example/v1',
      hasApiKey: true,
      defaultModel: 'gpt-demo',
      api: null,
      npm: null,
      models: ['gpt-demo']
    })
    const piSnap = snap.providers.find((p) => p.id === pi.id)!
    expect(piSnap).toMatchObject({
      baseUrl: 'https://pi.example/v1',
      hasApiKey: true,
      api: 'openai-completions',
      npm: null,
      models: ['pi-m1']
    })
    const ocSnap = snap.providers.find((p) => p.id === opencode.id)!
    expect(ocSnap).toMatchObject({
      baseUrl: 'https://oc.example/v1',
      hasApiKey: true,
      npm: '@ai-sdk/openai-compatible',
      defaultModel: 'oc-m1',
      models: ['my-opencode/oc-m1']
    })
  })

  it('tolerates malformed settings_config JSON in the database', () => {
    const db = newDb()
    db.prepare(
      `INSERT INTO providers (id, agent, name, default_model, settings_config, cost_multiplier, is_default, sort_order, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run('broken-1', 'claude', 'Broken', null, '{not json', 1, 0, 0, 1, 1)
    db.prepare(
      `INSERT INTO providers (id, agent, name, default_model, settings_config, cost_multiplier, is_default, sort_order, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run('gemini-1', 'gemini', 'Ignored', null, '{}', 1, 1, 0, 1, 1)
    const snap = loadProviderSnapshot(db)
    expect(snap.providers.map((p) => p.id)).toEqual(['broken-1'])
    expect(snap.providers[0].settingsConfig).toEqual({})
    expect(snap.providers[0].models).toEqual([])
    expect(snap.providers[0].baseUrl).toBeNull()
    expect(snap.providers[0].hasApiKey).toBe(false)
  })
})

describe('redactSnapshot', () => {
  function buildSnapshotWithSecrets() {
    const db = newDb()
    saveProvider(db, {
      agent: 'claude',
      name: 'Claude',
      baseUrl: 'https://claude.example.com',
      apiKey: 'test-secret-token-1',
      models: ['claude-m1']
    })
    saveProvider(db, {
      agent: 'codex',
      name: 'Codex',
      baseUrl: 'https://codex.example.com/v1',
      apiKey: 'sk-demo-codex-123',
      defaultModel: 'gpt-demo',
      models: ['gpt-demo']
    })
    saveProvider(db, {
      agent: 'pi',
      name: 'Pi',
      baseUrl: 'https://pi.example.com/v1',
      apiKey: 'sk-demo-pi-456',
      models: ['pi-m1']
    })
    saveProvider(db, {
      agent: 'opencode',
      name: 'OpenCode',
      baseUrl: 'https://oc.example.com/v1',
      apiKey: 'sk-demo-oc-789',
      npm: '@ai-sdk/openai-compatible',
      models: ['oc-m1']
    })
    return loadProviderSnapshot(db, 77)
  }

  it('strips settingsConfig, adds maskedConfig and never leaks secrets', () => {
    const snap = buildSnapshotWithSecrets()
    const originalText = JSON.stringify(snap)
    for (const secret of [
      'test-secret-token-1',
      'sk-demo-codex-123',
      'sk-demo-pi-456',
      'sk-demo-oc-789'
    ]) {
      expect(originalText).toContain(secret)
    }

    const redacted = redactSnapshot(snap)
    expect(redacted).not.toBe(snap)
    expect(redacted.providers).not.toBe(snap.providers)
    expect(redacted.defaults).not.toBe(snap.defaults)
    expect(redacted.fetchedAt).toBe(77)
    expect(redacted.fromCache).toBe(false)

    for (const p of redacted.providers) {
      expect(p.settingsConfig).toEqual({})
      expect(p.maskedConfig).toBeDefined()
      expect(p.hasApiKey).toBe(true)
    }
    expect(redacted.providers.every((p) => p.hasApiKey === true)).toBe(true)
    expect(redacted.providers.find((p) => p.appType === 'claude')!.baseUrl).toBe('https://claude.example.com')
    expect(redacted.providers.find((p) => p.appType === 'opencode')!.npm).toBe('@ai-sdk/openai-compatible')

    const redactedText = JSON.stringify(redacted)
    for (const secret of [
      'test-secret-token-1',
      'sk-demo-codex-123',
      'sk-demo-pi-456',
      'sk-demo-oc-789'
    ]) {
      expect(redactedText).not.toContain(secret)
      expect(originalText).toContain(secret)
    }
    expect(redactedText).toContain(MASK)

    // 修改脱敏结果不影响原 snapshot / defaults
    redacted.defaults.claude = 'changed'
    expect(snap.defaults.claude).toBeNull()
    ;(redacted.providers[0].maskedConfig as Record<string, unknown>).extra = 1
    expect((snap.providers[0].settingsConfig as Record<string, unknown>).extra).toBeUndefined()
  })
})

describe('advanced (masked) config save', () => {
  it('restores existing secrets while applying edited non-secret fields', () => {
    const db = newDb()
    const created = saveProvider(db, {
      agent: 'claude',
      name: 'Claude',
      baseUrl: 'https://old.example.com',
      apiKey: 'test-secret-token-1',
      models: ['m1'],
      defaultModel: 'm1'
    }).provider!

    const snap = loadProviderSnapshot(db)
    const redacted = redactSnapshot(snap)
    const target = redacted.providers.find((p) => p.id === created.id)!
    const masked = target.maskedConfig!
    expect(JSON.stringify(masked)).not.toContain('test-secret-token-1')
    expect(JSON.stringify(masked)).toContain(MASK)

    const edited = JSON.parse(JSON.stringify(masked)) as { env: Record<string, unknown>; extra?: string }
    edited.env.ANTHROPIC_BASE_URL = 'https://new.example.com'
    edited.extra = 'added'
    const saved = saveProvider(db, {
      id: created.id,
      agent: 'claude',
      name: 'Claude',
      useAdvanced: true,
      advancedConfig: edited as Record<string, unknown>
    })
    expect(saved.ok).toBe(true)
    expect(saved.provider!.settingsConfig).toEqual({
      env: {
        ANTHROPIC_AUTH_TOKEN: 'test-secret-token-1',
        ANTHROPIC_BASE_URL: 'https://new.example.com',
        ANTHROPIC_MODEL: 'm1'
      },
      models: ['m1'],
      extra: 'added'
    })
    expect(saved.provider!.baseUrl).toBe('https://new.example.com')
    expect(saved.provider!.hasApiKey).toBe(true)
    // 未提供 defaultModel → 保留原列值
    expect(saved.provider!.defaultModel).toBe('m1')

    const rawInDb = db.prepare('SELECT settings_config FROM providers WHERE id = ?').get(created.id) as {
      settings_config: string
    }
    expect(rawInDb.settings_config).toContain('test-secret-token-1')
    expect(rawInDb.settings_config).not.toContain(MASK)

    // 脱敏结果仍不泄露
    const again = redactSnapshot(loadProviderSnapshot(db))
    expect(JSON.stringify(again)).not.toContain('test-secret-token-1')
  })

  it('does not carry old secrets into advanced config without masks', () => {
    const db = newDb()
    const created = saveProvider(db, {
      agent: 'pi',
      name: 'Pi',
      baseUrl: 'https://pi.example.com/v1',
      apiKey: 'sk-demo-pi-456'
    }).provider!
    const snap = loadProviderSnapshot(db)
    const edited = maskSecrets('pi', snap.providers[0].settingsConfig)
    delete (edited as Record<string, unknown>).apiKey
    edited.baseUrl = 'https://pi-new.example.com/v1'
    const saved = saveProvider(db, {
      id: created.id,
      agent: 'pi',
      name: 'Pi',
      useAdvanced: true,
      advancedConfig: edited
    })
    expect(saved.ok).toBe(true)
    expect(saved.provider!.settingsConfig).toEqual({
      name: 'pi',
      api: 'openai-completions',
      baseUrl: 'https://pi-new.example.com/v1'
    })
    expect(saved.provider!.hasApiKey).toBe(false)
  })
})
