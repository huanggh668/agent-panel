import { describe, expect, it } from 'vitest'
import { parse as parseTomlText } from 'smol-toml'
import {
  buildProviderConfig,
  extractModels,
  extractProviderFields,
  inferDefaultModel,
  maskSecrets,
  providerKeyFor,
  restoreSecrets,
  validateProviderInput
} from '../../src/main/config/providerConfig'
import { PROVIDER_SECRET_MASK as MASK } from '../../src/shared/defaults'
import type { ProviderInput } from '../../src/shared/types'

function badInput(v: unknown): ProviderInput {
  return v as ProviderInput
}

function parseToml(text: unknown): Record<string, unknown> {
  expect(typeof text).toBe('string')
  return parseTomlText(text as string) as Record<string, unknown>
}

describe('extractModels', () => {
  it('extracts claude env *_MODEL values and top-level models metadata', () => {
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
    expect(extractModels('claude', { env: { ANTHROPIC_MODEL: 'm1' }, models: ['m2', 'm1', '', 3] })).toEqual(['m1', 'm2'])
  })

  it('extracts codex catalog, TOML model and top-level models', () => {
    expect(extractModels('codex', { config: 'model = "gpt-5"\n' })).toEqual(['gpt-5'])
    expect(extractModels('codex', { config: "model = 'gpt-5-toml'\n" })).toEqual(['gpt-5-toml'])
    expect(extractModels('codex', { config: 'model_provider = "custom"\nmodel="a"' })).toEqual(['a'])
    expect(extractModels('codex', { config: 'x = 1' })).toEqual([])
    expect(
      extractModels('codex', {
        modelCatalog: { models: [{ model: 'a' }, { model: 1 }, null, {}, { model: 'b' }] }
      })
    ).toEqual(['a', 'b'])
    expect(
      extractModels('codex', {
        config: 'model = "a"\n',
        modelCatalog: { models: [{ model: 'a' }] },
        models: ['b', { id: 'c' }, 'a']
      })
    ).toEqual(['a', 'b', 'c'])
  })

  it('extracts pi models from arrays, key maps and provider maps', () => {
    expect(
      extractModels('pi', {
        models: [{ id: 'pi-a', name: 'Pi A' }, { id: 'pi-b' }, 'pi-c', { name: 'pi-by-name' }, null, {}]
      })
    ).toEqual(['pi-a', 'pi-b', 'pi-c', 'pi-by-name'])
    expect(extractModels('pi', { models: { 'map-a': { id: 'map-a' }, 'map-b': {} } })).toEqual(['map-a', 'map-b'])
    expect(
      extractModels('pi', {
        providers: {
          acme: { models: [{ id: 'acme-1' }, 'acme-2', 'acme/already'] },
          other: { models: [{ id: 'other-1' }, { name: 'acme-1' }] }
        }
      })
    ).toEqual(['acme/acme-1', 'acme/acme-2', 'acme/already', 'other/other-1', 'other/acme-1'])
  })

  it('extracts opencode models from config JSON/object, provider maps and top-level keys', () => {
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
})

describe('extractProviderFields', () => {
  it('extracts claude baseUrl and api key presence', () => {
    expect(
      extractProviderFields('claude', {
        env: { ANTHROPIC_BASE_URL: 'https://api.example.com', ANTHROPIC_AUTH_TOKEN: 'test-secret-token-1' }
      })
    ).toEqual({ baseUrl: 'https://api.example.com', hasApiKey: true, api: null, npm: null })
    expect(
      extractProviderFields('claude', {
        env: { ANTHROPIC_BASE_URL: 'https://api.example.com', ANTHROPIC_API_KEY: 'sk-demo-123' }
      }).hasApiKey
    ).toBe(true)
    expect(
      extractProviderFields('claude', {
        env: { ANTHROPIC_BASE_URL: 'https://api.example.com', ANTHROPIC_MODEL: 'm1' }
      })
    ).toEqual({ baseUrl: 'https://api.example.com', hasApiKey: false, api: null, npm: null })
    expect(extractProviderFields('claude', { env: { CUSTOM_API_KEY: 'sk-demo-123' } }).hasApiKey).toBe(true)
    expect(extractProviderFields('claude', { env: 'nope' })).toEqual({
      baseUrl: null,
      hasApiKey: false,
      api: null,
      npm: null
    })
  })

  it('extracts codex baseUrl and api key presence from auth and TOML', () => {
    const fields = extractProviderFields('codex', {
      auth: { OPENAI_API_KEY: 'sk-demo-123' },
      config: [
        'model = "gpt-demo"',
        'model_provider = "custom"',
        '',
        '[model_providers.custom]',
        'base_url = "https://api.example.com/v1"',
        'experimental_bearer_token = "test-secret-token-1"'
      ].join('\n')
    })
    expect(fields).toEqual({ baseUrl: 'https://api.example.com/v1', hasApiKey: true, api: null, npm: null })
    expect(
      extractProviderFields('codex', {
        config: 'model_provider = "custom"\n[model_providers.custom]\nbase_url = "https://api.example.com/v1"'
      }).hasApiKey
    ).toBe(false)
    expect(
      extractProviderFields('codex', {
        config: 'model_provider = "custom"\n[model_providers.custom]\nexperimental_bearer_token = "tok-1"'
      }).hasApiKey
    ).toBe(true)
    expect(
      extractProviderFields('codex', {
        config: 'model_provider = "custom"\n[model_providers.other]\nbase_url = "https://wrong.example.com"'
      }).baseUrl
    ).toBeNull()
    expect(extractProviderFields('codex', { config: 'not = [' })).toEqual({
      baseUrl: null,
      hasApiKey: false,
      api: null,
      npm: null
    })
  })

  it('extracts pi and opencode fields', () => {
    expect(
      extractProviderFields('pi', {
        baseUrl: 'https://pi.example/v1',
        apiKey: 'sk-demo-123',
        api: 'openai-completions'
      })
    ).toEqual({ baseUrl: 'https://pi.example/v1', hasApiKey: true, api: 'openai-completions', npm: null })
    expect(extractProviderFields('pi', {})).toEqual({ baseUrl: null, hasApiKey: false, api: null, npm: null })

    const inner = {
      provider: {
        acme: {
          npm: '@ai-sdk/openai-compatible',
          options: { baseURL: 'https://opencode.example/v1', apiKey: 'sk-demo-123' }
        }
      }
    }
    expect(extractProviderFields('opencode', { config: JSON.stringify(inner) })).toEqual({
      baseUrl: 'https://opencode.example/v1',
      hasApiKey: true,
      api: null,
      npm: '@ai-sdk/openai-compatible'
    })
    expect(
      extractProviderFields('opencode', {
        provider: { beta: { options: { baseURL: 'https://beta.example/v1' } } }
      })
    ).toEqual({ baseUrl: 'https://beta.example/v1', hasApiKey: false, api: null, npm: null })
    expect(extractProviderFields('opencode', { config: '{not json' })).toEqual({
      baseUrl: null,
      hasApiKey: false,
      api: null,
      npm: null
    })
  })

  it('extracts fields from the selected pi providers map entry', () => {
    const raw: Record<string, unknown> = {
      providers: {
        acme: { baseUrl: 'https://acme.example/v1', apiKey: 'sk-demo-acme', api: 'openai-completions' },
        beta: { baseUrl: 'https://beta.example/v1', models: [] }
      }
    }
    expect(extractProviderFields('pi', raw, 'beta')).toEqual({
      baseUrl: 'https://beta.example/v1',
      hasApiKey: false,
      api: null,
      npm: null
    })
    // name 命中 map 键时优先于 providerId
    expect(extractProviderFields('pi', { ...raw, name: 'acme' }, 'beta')).toEqual({
      baseUrl: 'https://acme.example/v1',
      hasApiKey: true,
      api: 'openai-completions',
      npm: null
    })
  })

  it('does not treat plural token limit env vars as claude secrets', () => {
    const raw: Record<string, unknown> = {
      env: {
        ANTHROPIC_BASE_URL: 'https://api.example.com',
        MAX_THINKING_TOKENS: '1024',
        CLAUDE_CODE_MAX_OUTPUT_TOKENS: '32000',
        ANTHROPIC_AUTH_TOKEN: 'test-token-6'
      }
    }
    expect(extractProviderFields('claude', raw)).toEqual({
      baseUrl: 'https://api.example.com',
      hasApiKey: true,
      api: null,
      npm: null
    })
    expect(
      extractProviderFields('claude', {
        env: { MAX_THINKING_TOKENS: '1024', CLAUDE_CODE_MAX_OUTPUT_TOKENS: '32000' }
      }).hasApiKey
    ).toBe(false)

    const masked = maskSecrets('claude', raw)
    const maskedEnv = (masked as { env: Record<string, string> }).env
    expect(maskedEnv.MAX_THINKING_TOKENS).toBe('1024')
    expect(maskedEnv.CLAUDE_CODE_MAX_OUTPUT_TOKENS).toBe('32000')
    expect(maskedEnv.ANTHROPIC_AUTH_TOKEN).toBe(MASK)
    expect(restoreSecrets('claude', masked, raw)).toEqual(raw)

    const cleared = buildProviderConfig({
      agent: 'claude',
      id: 'id-1',
      name: 'Claude',
      existing: raw,
      input: { agent: 'claude', name: 'Claude', apiKey: null }
    })
    const clearedEnv = cleared.env as Record<string, string>
    expect(clearedEnv.MAX_THINKING_TOKENS).toBe('1024')
    expect(clearedEnv.CLAUDE_CODE_MAX_OUTPUT_TOKENS).toBe('32000')
    expect(clearedEnv.ANTHROPIC_AUTH_TOKEN).toBeUndefined()
    expect(clearedEnv.ANTHROPIC_BASE_URL).toBe('https://api.example.com')
    expect(extractProviderFields('claude', cleared).hasApiKey).toBe(false)
  })
})

describe('inferDefaultModel', () => {
  it('infers default models from raw config for all four agents', () => {
    expect(
      inferDefaultModel('claude', {
        env: { ANTHROPIC_MODEL: ' m-direct ', ANTHROPIC_DEFAULT_SONNET_MODEL: 'm-sonnet' }
      })
    ).toBe('m-direct')
    expect(
      inferDefaultModel('claude', {
        env: { ANTHROPIC_BASE_URL: 'https://x', ANTHROPIC_DEFAULT_SONNET_MODEL: 'm-sonnet' }
      })
    ).toBe('m-sonnet')
    expect(
      inferDefaultModel('claude', { env: { ANTHROPIC_MODEL: '  ' }, models: [{ id: 'm-list' }] })
    ).toBe('m-list')
    expect(inferDefaultModel('claude', { env: 'nope' })).toBeNull()

    expect(inferDefaultModel('codex', { config: 'model = "gpt-toml"\n' })).toBe('gpt-toml')
    expect(inferDefaultModel('codex', { config: 'model = "  "\n', models: ['gpt-list'] })).toBe('gpt-list')
    expect(inferDefaultModel('codex', { config: 'not = [', models: ['gpt-list'] })).toBe('gpt-list')
    expect(inferDefaultModel('codex', {})).toBeNull()

    expect(
      inferDefaultModel('opencode', {
        config: JSON.stringify({ provider: { acme: {} }, model: 'acme/oc-m1' })
      })
    ).toBe('acme/oc-m1')
    expect(inferDefaultModel('opencode', { config: { model: 'beta/oc-m2' } })).toBe('beta/oc-m2')
    expect(
      inferDefaultModel('opencode', { config: JSON.stringify({ provider: { acme: {} } }) })
    ).toBeNull()

    expect(inferDefaultModel('pi', { models: [{ id: 'pi-a', name: 'A' }, 'pi-b'] })).toBe('pi-a')
    expect(inferDefaultModel('pi', { models: ['pi-s'] })).toBe('pi-s')
    expect(inferDefaultModel('pi', { models: [] })).toBeNull()
  })
})

describe('providerKeyFor', () => {
  it('generates safe slugs from names', () => {
    expect(providerKeyFor('pi', 'id-1', 'My Provider')).toBe('my-provider')
    expect(providerKeyFor('pi', 'id-1', '  A  B--C  ')).toBe('a-b-c')
    expect(providerKeyFor('pi', 'id-1', '...Foo.Bar...')).toBe('foo.bar')
    expect(providerKeyFor('pi', 'id-1', '123-abc')).toBe('123-abc')
    expect(providerKeyFor('pi', 'id-1', 'a'.repeat(40))).toBe('a'.repeat(32))
    expect(providerKeyFor('pi', 'id-1', `${'a'.repeat(31)}-tail`)).toBe('a'.repeat(31))
  })

  it('falls back to id prefix for unusable names', () => {
    expect(providerKeyFor('pi', '1234-eyeball-5678', '中文名称')).toBe('p1234eyeb')
    expect(providerKeyFor('opencode', 'abcd-efgh-ijkl', '中文')).toBe('pabcdefgh')
    expect(providerKeyFor('pi', 'id-1', '__foo')).toBe('pid1')
    expect(providerKeyFor('pi', '---', '中文')).toBe('p')
  })
})

describe('maskSecrets / restoreSecrets', () => {
  it('masks and restores claude config without mutating the source', () => {
    const raw: Record<string, unknown> = {
      env: {
        ANTHROPIC_BASE_URL: 'https://api.example.com',
        ANTHROPIC_AUTH_TOKEN: 'test-secret-token-1',
        MY_KEY: 'env-secret-abc',
        ANTHROPIC_MODEL: 'claude-demo',
        CUSTOM_SETTING: 'value'
      },
      extra: { apiKey: 'sk-demo-123', custom_key: 'plain', normal: 'ok' },
      models: ['m1']
    }
    const snapshot = JSON.stringify(raw)
    const masked = maskSecrets('claude', raw)
    expect(masked).not.toBe(raw)
    expect(JSON.stringify(raw)).toBe(snapshot)
    const maskedText = JSON.stringify(masked)
    expect(maskedText).not.toContain('test-secret-token-1')
    expect(maskedText).not.toContain('sk-demo-123')
    expect(maskedText).not.toContain('env-secret-abc')
    expect(maskedText).toContain(MASK)
    expect(maskedText).toContain('claude-demo')
    expect(maskedText).toContain('https://api.example.com')
    expect(maskedText).toContain('CUSTOM_SETTING')
    expect(maskedText).toContain('"custom_key":"plain"')
    expect(maskedText).toContain('"normal":"ok"')

    expect(restoreSecrets('claude', masked, raw)).toEqual(raw)

    // 修改非密钥字段后仍保留密钥
    const edited = JSON.parse(JSON.stringify(masked)) as {
      env: Record<string, unknown>
      extra: Record<string, unknown>
    }
    edited.env.ANTHROPIC_MODEL = 'claude-new'
    edited.extra.normal = 'changed'
    const restoredEdit = restoreSecrets('claude', edited, raw)
    expect(restoredEdit).toMatchObject({
      env: {
        ANTHROPIC_BASE_URL: 'https://api.example.com',
        ANTHROPIC_AUTH_TOKEN: 'test-secret-token-1',
        ANTHROPIC_MODEL: 'claude-new'
      },
      extra: { apiKey: 'sk-demo-123', normal: 'changed' }
    })

    // 用新值替换 MASK 时采用新值
    const replaced = JSON.parse(JSON.stringify(masked)) as { env: Record<string, unknown> }
    replaced.env.ANTHROPIC_AUTH_TOKEN = 'sk-new-demo-456'
    const restoredNew = restoreSecrets('claude', replaced, raw)
    expect((restoredNew.env as Record<string, unknown>).ANTHROPIC_AUTH_TOKEN).toBe('sk-new-demo-456')
    expect(JSON.stringify(restoredNew)).not.toContain('test-secret-token-1')

    // 不含 MASK 的新高级配置不会带入旧密钥
    const fresh = restoreSecrets(
      'claude',
      { env: { ANTHROPIC_BASE_URL: 'https://fresh.example.com' } },
      raw
    )
    expect(fresh).toEqual({ env: { ANTHROPIC_BASE_URL: 'https://fresh.example.com' } })
    expect(JSON.stringify(fresh)).not.toContain('test-secret-token-1')
    expect(JSON.stringify(fresh)).not.toContain('sk-demo-123')

    // existing 不存在时省略占位符键
    const noExisting = restoreSecrets(
      'claude',
      { env: { ANTHROPIC_AUTH_TOKEN: MASK, ANTHROPIC_MODEL: 'x' } },
      null
    )
    expect(noExisting).toEqual({ env: { ANTHROPIC_MODEL: 'x' } })
  })

  it('masks every non-empty string inside auth and restores by path', () => {
    const raw = {
      auth: { OPENAI_API_KEY: 'sk-demo-123', user: 'bob', nested: { token: 'test-secret-token-1' }, scopes: ['read', 'write'] }
    }
    const masked = maskSecrets('codex', raw)
    const text = JSON.stringify(masked)
    expect(text).not.toContain('sk-demo-123')
    expect(text).not.toContain('bob')
    expect(text).not.toContain('read')
    expect(text).not.toContain('test-secret-token-1')
    expect(text).toContain(MASK)
    expect(restoreSecrets('codex', masked as Record<string, unknown>, raw)).toEqual(raw)
  })

  it('masks and restores codex TOML secrets including per-table keys', () => {
    const config = [
      'model = "gpt-demo"',
      'model_provider = "custom"',
      '',
      '[model_providers.custom]',
      'name = "custom"',
      'base_url = "https://api.example.com/v1"',
      'experimental_bearer_token = "test-secret-token-1"',
      'wire_api = "responses"',
      '',
      '[model_providers.other]',
      'experimental_bearer_token = "test-secret-token-2"'
    ].join('\n')
    const raw: Record<string, unknown> = {
      auth: { OPENAI_API_KEY: 'sk-demo-123' },
      config: `${config}\n`,
      modelCatalog: { models: [{ model: 'gpt-demo', displayName: 'GPT Demo' }] }
    }
    const masked = maskSecrets('codex', raw)
    const text = JSON.stringify(masked)
    expect(text).not.toContain('test-secret-token-1')
    expect(text).not.toContain('test-secret-token-2')
    expect(text).not.toContain('sk-demo-123')
    expect(text).toContain(MASK)
    const maskedConfig = masked.config as string
    expect(maskedConfig).toContain('model = "gpt-demo"')
    expect(maskedConfig).toContain('base_url = "https://api.example.com/v1"')

    const restored = restoreSecrets('codex', masked, raw)
    expect(restored.auth).toEqual(raw.auth)
    expect(restored.modelCatalog).toEqual(raw.modelCatalog)
    const parsed = parseToml(restored.config as string)
    const providers = parsed.model_providers as Record<string, Record<string, unknown>>
    expect(providers.custom.experimental_bearer_token).toBe('test-secret-token-1')
    expect(providers.other.experimental_bearer_token).toBe('test-secret-token-2')

    // 修改非密钥字段保留密钥
    const edited = JSON.parse(JSON.stringify(masked)) as { config: string; auth: Record<string, unknown> }
    edited.config = edited.config.replace('model = "gpt-demo"', 'model = "gpt-new"')
    const restoredEdit = restoreSecrets('codex', edited, raw)
    const parsedEdit = parseToml(restoredEdit.config as string)
    expect(parsedEdit.model).toBe('gpt-new')
    expect(
      (parsedEdit.model_providers as Record<string, Record<string, unknown>>).custom.experimental_bearer_token
    ).toBe('test-secret-token-1')

    // 替换 MASK 为新值
    const replaced = JSON.parse(JSON.stringify(masked)) as { config: string }
    replaced.config = replaced.config.replace(`"${MASK}"`, '"new-bearer-token-3"')
    const restoredNew = restoreSecrets('codex', replaced, raw)
    const parsedNew = parseToml(restoredNew.config as string)
    expect(
      (parsedNew.model_providers as Record<string, Record<string, unknown>>).custom.experimental_bearer_token
    ).toBe('new-bearer-token-3')

    // 不含 MASK：不变且不带入旧密钥
    const noMask = 'model = "gpt-demo"\n'
    expect(restoreSecrets('codex', { config: noMask }, raw)).toEqual({ config: noMask })

    // 找不到 existing 时删除敏感键，保持 TOML 合法
    const missing = restoreSecrets(
      'codex',
      { config: `model_provider = "custom"\n[model_providers.custom]\nexperimental_bearer_token = "${MASK}"\n` },
      null
    )
    const parsedMissing = parseToml(missing.config as string)
    const missingCustom = (parsedMissing.model_providers as Record<string, Record<string, unknown>>).custom
    expect(missingCustom).toEqual({})
    expect(Object.prototype.hasOwnProperty.call(missingCustom, 'experimental_bearer_token')).toBe(false)

    // 单引号与 dotted key 同样结构化脱敏/还原
    const single: Record<string, unknown> = {
      config: "model_provider = 'custom'\n[model_providers.custom]\nexperimental_bearer_token = 'single-token-1'\n"
    }
    const singleMasked = maskSecrets('codex', single)
    const singleMaskedToml = parseToml(singleMasked.config as string)
    expect(
      (singleMaskedToml.model_providers as Record<string, Record<string, unknown>>).custom
        .experimental_bearer_token
    ).toBe(MASK)
    expect(JSON.stringify(singleMasked)).not.toContain('single-token-1')
    const singleRestored = restoreSecrets('codex', singleMasked, single)
    expect(parseToml(singleRestored.config as string)).toEqual(parseToml(single.config as string))

    const dotted: Record<string, unknown> = {
      config: 'model_provider = "custom"\nmodel_providers.custom.experimental_bearer_token = "dotted-token-1"\n'
    }
    const dottedMasked = maskSecrets('codex', dotted)
    expect(JSON.stringify(dottedMasked)).not.toContain('dotted-token-1')
    const dottedRestored = restoreSecrets('codex', dottedMasked, dotted)
    expect(parseToml(dottedRestored.config as string)).toEqual(parseToml(dotted.config as string))
  })

  it('structurally masks/restores codex TOML inline tables, arrays and array-of-tables', () => {
    const rawConfig =
      [
        'model = "gpt-demo"',
        'note = "keep •••••••• inside"',
        '',
        '[model_providers.custom]',
        'base_url = "https://api.example.com/v1"',
        'headers = { Authorization = "Bearer test-secret-token-1", "X-Custom" = "keep" }',
        'api_keys = ["key-one", "key-two"]',
        'extra = { token = "inline-token", label = "keep-label" }',
        '',
        '[[profiles]]',
        'name = "work"',
        'api_key = "profile-secret-1"',
        'nested = { password = "pw-secret", note = "visible" }',
        '',
        '[[profiles]]',
        'name = "personal"',
        'api_key = "profile-secret-2"',
        'models = [{ model = "m1", apiKey = "array-table-secret" }]'
      ].join('\n') + '\n'
    const raw: Record<string, unknown> = {
      auth: { OPENAI_API_KEY: 'sk-demo-123' },
      config: rawConfig,
      modelCatalog: { models: [{ model: 'gpt-demo' }] }
    }
    const masked = maskSecrets('codex', raw)
    const text = JSON.stringify(masked)
    for (const secret of [
      'test-secret-token-1',
      'key-one',
      'key-two',
      'inline-token',
      'profile-secret-1',
      'pw-secret',
      'profile-secret-2',
      'array-table-secret',
      'sk-demo-123',
      'Bearer'
    ]) {
      expect(text).not.toContain(secret)
    }
    expect(text).toContain('keep-label')
    expect(text).toContain('visible')

    const maskedToml = parseToml(masked.config as string) as {
      model: string
      note: string
      model_providers: {
        custom: {
          base_url: string
          headers: Record<string, string>
          api_keys: string[]
          extra: Record<string, string>
        }
      }
      profiles: {
        name: string
        api_key: string
        nested?: Record<string, string>
        models?: Record<string, string>[]
      }[]
    }
    expect(maskedToml.model).toBe('gpt-demo')
    expect(maskedToml.note).toBe('keep •••••••• inside')
    expect(maskedToml.model_providers.custom.base_url).toBe('https://api.example.com/v1')
    expect(maskedToml.model_providers.custom.headers).toEqual({
      Authorization: MASK,
      'X-Custom': 'keep'
    })
    expect(maskedToml.model_providers.custom.api_keys).toEqual([MASK, MASK])
    expect(maskedToml.model_providers.custom.extra).toEqual({ token: MASK, label: 'keep-label' })
    expect(maskedToml.profiles[0].api_key).toBe(MASK)
    expect(maskedToml.profiles[0].nested).toEqual({ password: MASK, note: 'visible' })
    expect(maskedToml.profiles[1].models?.[0]).toEqual({ model: 'm1', apiKey: MASK })

    const restored = restoreSecrets('codex', masked, raw)
    expect(restored.auth).toEqual(raw.auth)
    expect(restored.modelCatalog).toEqual(raw.modelCatalog)
    expect(parseToml(restored.config as string)).toEqual(parseToml(rawConfig))
  })

  it('does not reintroduce old TOML secrets for removed keys and blanks missing array entries', () => {
    const existing: Record<string, unknown> = {
      config:
        'model_provider = "custom"\n[model_providers.custom]\nbase_url = "https://old.example/v1"\nexperimental_bearer_token = "old-token"\n[extra]\napi_key = "old-extra"\n'
    }
    const submitted: Record<string, unknown> = {
      config:
        'model_provider = "custom"\n[model_providers.custom]\nbase_url = "https://new.example/v1"\nexperimental_bearer_token = "••••••••"\n'
    }
    const restored = restoreSecrets('codex', submitted, existing)
    const parsed = parseToml(restored.config as string) as {
      model_providers: { custom: { base_url: string; experimental_bearer_token: string } }
      extra?: unknown
    }
    expect(parsed.model_providers.custom.base_url).toBe('https://new.example/v1')
    expect(parsed.model_providers.custom.experimental_bearer_token).toBe('old-token')
    expect(parsed.extra).toBeUndefined()
    expect(JSON.stringify(restored)).not.toContain('old-extra')

    const missingArray = restoreSecrets('codex', { config: `api_keys = ["${MASK}", "kept"]\n` }, null)
    expect(parseToml(missingArray.config as string)).toEqual({ api_keys: ['', 'kept'] })
  })

  it('masks and restores pi and opencode configs', () => {
    const piRaw: Record<string, unknown> = {
      name: 'demo-pi',
      baseUrl: 'https://pi.example/v1',
      api: 'openai-completions',
      apiKey: 'sk-demo-123',
      models: [{ id: 'm1', name: 'M1', extra: 'keep' }, 'm2'],
      providers: { p1: { apiKey: 'test-secret-token-1', baseUrl: 'https://p1.example/v1' } }
    }
    const piMasked = maskSecrets('pi', piRaw)
    expect(JSON.stringify(piMasked)).not.toContain('sk-demo-123')
    expect(JSON.stringify(piMasked)).not.toContain('test-secret-token-1')
    expect(JSON.stringify(piMasked)).toContain('https://pi.example/v1')
    expect(JSON.stringify(piMasked)).toContain('m2')
    expect(restoreSecrets('pi', piMasked, piRaw)).toEqual(piRaw)

    const inner = {
      provider: {
        acme: {
          npm: '@ai-sdk/openai-compatible',
          options: {
            baseURL: 'https://api.example.com/v1',
            apiKey: 'sk-demo-123',
            headers: { Authorization: 'Bearer test-secret-token-1' }
          },
          models: { 'gpt-demo': { name: 'GPT Demo' } }
        }
      },
      model: 'acme/gpt-demo'
    }
    const ocRaw: Record<string, unknown> = {
      config: JSON.stringify(inner),
      model: 'acme/gpt-demo',
      provider: { extra: { options: { apiKey: 'sk-demo-999' } } }
    }
    const ocMasked = maskSecrets('opencode', ocRaw)
    const text = JSON.stringify(ocMasked)
    expect(text).not.toContain('sk-demo-123')
    expect(text).not.toContain('test-secret-token-1')
    expect(text).not.toContain('sk-demo-999')
    for (const needle of ['https://api.example.com/v1', 'GPT Demo', '@ai-sdk/openai-compatible', 'acme/gpt-demo']) {
      expect(text).toContain(needle)
    }
    const ocConfigMasked = JSON.parse(ocMasked.config as string) as typeof inner
    expect(ocConfigMasked.provider.acme.options.apiKey).toBe(MASK)
    expect(ocConfigMasked.provider.acme.options.headers.Authorization).toBe(MASK)
    expect(ocConfigMasked.provider.acme.models).toEqual({ 'gpt-demo': { name: 'GPT Demo' } })

    const ocRestored = restoreSecrets('opencode', ocMasked, ocRaw)
    expect(ocRestored).toEqual(ocRaw)

    // 修改非密钥字段后保留密钥
    const ocEdited = JSON.parse(JSON.stringify(ocMasked)) as { config: string }
    const parsedEdit = JSON.parse(ocEdited.config) as typeof inner
    parsedEdit.provider.acme.options.baseURL = 'https://changed.example.com/v1'
    ocEdited.config = JSON.stringify(parsedEdit)
    const ocRestoredEdit = restoreSecrets('opencode', ocEdited, ocRaw)
    const configEdit = JSON.parse(ocRestoredEdit.config as string) as typeof inner
    expect(configEdit.provider.acme.options.baseURL).toBe('https://changed.example.com/v1')
    expect(configEdit.provider.acme.options.apiKey).toBe('sk-demo-123')
  })

  it('handles unparseable opencode config JSON strings with regex fallback', () => {
    const malformed = '{"provider":{"acme":{"options":{"apiKey":"sk-demo-123","baseURL":"https://api.example.com"}}},}'
    const masked = maskSecrets('opencode', { config: malformed })
    expect(masked.config as string).not.toContain('sk-demo-123')
    expect(masked.config as string).toContain(MASK)
    expect(masked.config as string).toContain('https://api.example.com')

    const existing: Record<string, unknown> = {
      config: JSON.stringify({ provider: { acme: { options: { apiKey: 'sk-demo-123' } } } })
    }
    const restored = restoreSecrets('opencode', masked, existing)
    expect(restored.config as string).toContain('sk-demo-123')
    expect(restored.config as string).not.toContain(MASK)

    const noExisting = restoreSecrets('opencode', masked, null)
    expect(noExisting.config as string).not.toContain(MASK)
    expect(noExisting.config as string).not.toContain('sk-demo-123')
  })

  it('masks singular bearer token but leaves plural max_tokens untouched in codex TOML', () => {
    const cfg = [
      'model = "gpt-demo"',
      '',
      '[model_providers.custom]',
      'max_tokens = 4096',
      'max_output_tokens = 8192',
      'experimental_bearer_token = "test-secret-token-1"'
    ].join('\n')
    const masked = maskSecrets('codex', { config: cfg }) as { config: string }
    const parsed = parseToml(masked.config)
    const custom = (parsed.model_providers as Record<string, Record<string, unknown>>).custom
    expect(custom.max_tokens).toBe(4096)
    expect(custom.max_output_tokens).toBe(8192)
    expect(custom.experimental_bearer_token).toBe(MASK)
    expect(masked.config).not.toContain('test-secret-token-1')

    const restored = restoreSecrets('codex', masked, { config: cfg })
    const restoredCustom = (
      parseToml(restored.config as string).model_providers as Record<string, Record<string, unknown>>
    ).custom
    expect(restoredCustom.experimental_bearer_token).toBe('test-secret-token-1')
    expect(restoredCustom.max_tokens).toBe(4096)
  })
})

describe('validateProviderInput', () => {
  const valid = (): ProviderInput => ({ agent: 'claude', name: 'Demo Provider' })

  it('accepts valid inputs', () => {
    expect(validateProviderInput(valid())).toBeNull()
    expect(
      validateProviderInput({
        agent: 'opencode',
        name: ' Full ',
        baseUrl: ' https://api.example.com ',
        apiKey: 'sk-demo-123',
        defaultModel: 'm1',
        models: ['m1', '', 'm2'],
        api: 'openai-completions',
        npm: '@ai-sdk/openai-compatible',
        costMultiplier: 1.5,
        useAdvanced: true,
        advancedConfig: {}
      })
    ).toBeNull()
    expect(validateProviderInput({ agent: 'pi', name: 'x', baseUrl: '' })).toBeNull()
    expect(validateProviderInput({ agent: 'claude', name: 'x', costMultiplier: 100 })).toBeNull()
  })

  it('rejects invalid names', () => {
    expect(validateProviderInput({ agent: 'claude', name: '' })).toContain('name')
    expect(validateProviderInput({ agent: 'claude', name: '   ' })).toContain('name')
    expect(validateProviderInput({ agent: 'claude', name: 'a'.repeat(101) })).toContain('name')
    expect(validateProviderInput({ agent: 'claude', name: 'bad\nname' })).toContain('name')
    expect(validateProviderInput(badInput({ agent: 'claude', name: 1 }))).toContain('name')
  })

  it('rejects invalid baseUrl, defaultModel, models, api and npm', () => {
    expect(validateProviderInput({ agent: 'claude', name: 'x', baseUrl: 'ftp://example.com' })).toContain('baseUrl')
    expect(validateProviderInput({ agent: 'claude', name: 'x', baseUrl: `https://${'a'.repeat(2042)}` })).toContain(
      'baseUrl'
    )
    expect(validateProviderInput(badInput({ agent: 'claude', name: 'x', baseUrl: 1 }))).toContain('baseUrl')
    expect(validateProviderInput({ agent: 'claude', name: 'x', defaultModel: 'm'.repeat(201) })).toContain(
      'defaultModel'
    )
    expect(validateProviderInput(badInput({ agent: 'claude', name: 'x', defaultModel: 1 }))).toContain('defaultModel')
    expect(validateProviderInput(badInput({ agent: 'claude', name: 'x', models: 'm1' }))).toContain('models')
    expect(validateProviderInput(badInput({ agent: 'claude', name: 'x', models: [1] }))).toContain('models')
    expect(validateProviderInput({ agent: 'claude', name: 'x', models: ['m'.repeat(201)] })).toContain('models')
    expect(
      validateProviderInput({ agent: 'claude', name: 'x', models: Array.from({ length: 201 }, (_, i) => `m${i}`) })
    ).toContain('models')
    expect(validateProviderInput({ agent: 'claude', name: 'x', api: 'a'.repeat(65) })).toContain('api')
    expect(validateProviderInput({ agent: 'claude', name: 'x', npm: 'n'.repeat(129) })).toContain('npm')
    expect(validateProviderInput(badInput({ agent: 'claude', name: 'x', apiKey: 1 }))).toContain('apiKey')
  })

  it('rejects invalid costMultiplier and advanced config', () => {
    for (const costMultiplier of [0, -1, 100.01, NaN, Infinity, -Infinity]) {
      expect(validateProviderInput({ agent: 'claude', name: 'x', costMultiplier })).toContain('costMultiplier')
    }
    expect(validateProviderInput(badInput({ agent: 'claude', name: 'x', costMultiplier: '2' }))).toContain(
      'costMultiplier'
    )
    expect(validateProviderInput({ agent: 'claude', name: 'x', useAdvanced: true })).toContain('advancedConfig')
    expect(
      validateProviderInput(
        badInput({ agent: 'claude', name: 'x', useAdvanced: true, advancedConfig: [] })
      )
    ).toContain('advancedConfig')
    expect(
      validateProviderInput(
        badInput({ agent: 'claude', name: 'x', useAdvanced: true, advancedConfig: 'x' })
      )
    ).toContain('advancedConfig')
  })
})

describe('buildProviderConfig', () => {
  describe('claude', () => {
    it('creates claude config from simple fields', () => {
      const cfg = buildProviderConfig({
        agent: 'claude',
        id: 'id-1',
        name: 'Demo',
        existing: null,
        input: {
          agent: 'claude',
          name: 'Demo',
          baseUrl: ' https://api.example.com ',
          apiKey: 'sk-demo-123',
          models: [' m1 ', 'm2', '', 'm1'],
          defaultModel: ' m1 '
        }
      })
      expect(cfg).toEqual({
        env: {
          ANTHROPIC_BASE_URL: 'https://api.example.com',
          ANTHROPIC_AUTH_TOKEN: 'sk-demo-123',
          ANTHROPIC_MODEL: 'm1'
        },
        models: ['m1', 'm2']
      })
    })

    it('updates claude config preserving unknown fields and api key rules', () => {
      const existing: Record<string, unknown> = {
        env: {
          ANTHROPIC_BASE_URL: 'https://old.example.com',
          ANTHROPIC_API_KEY: 'sk-old-1',
          KEEP_ENV: 'yes',
          ANTHROPIC_MODEL: 'old-model'
        },
        other: 'keep',
        models: ['old']
      }
      const updated = buildProviderConfig({
        agent: 'claude',
        id: 'id-1',
        name: 'Demo',
        existing,
        input: { agent: 'claude', name: 'Demo', baseUrl: 'https://new.example.com', defaultModel: 'new-model' }
      })
      expect(updated).toEqual({
        env: {
          ANTHROPIC_BASE_URL: 'https://new.example.com',
          ANTHROPIC_API_KEY: 'sk-old-1',
          KEEP_ENV: 'yes',
          ANTHROPIC_MODEL: 'new-model'
        },
        other: 'keep',
        models: ['old']
      })

      // 已有 API_KEY 且无 AUTH_TOKEN → 覆盖 API_KEY
      const overwrite = buildProviderConfig({
        agent: 'claude',
        id: 'id-1',
        name: 'Demo',
        existing,
        input: { agent: 'claude', name: 'Demo', apiKey: 'sk-new-2' }
      })
      expect((overwrite.env as Record<string, unknown>).ANTHROPIC_API_KEY).toBe('sk-new-2')
      expect((overwrite.env as Record<string, unknown>).ANTHROPIC_AUTH_TOKEN).toBeUndefined()

      // 已有 AUTH_TOKEN → 覆盖 AUTH_TOKEN
      const withToken: Record<string, unknown> = {
        env: { ANTHROPIC_AUTH_TOKEN: 'test-secret-token-1', ANTHROPIC_API_KEY: 'sk-old-1' }
      }
      const overwriteToken = buildProviderConfig({
        agent: 'claude',
        id: 'id-1',
        name: 'Demo',
        existing: withToken,
        input: { agent: 'claude', name: 'Demo', apiKey: 'sk-new-3' }
      })
      expect((overwriteToken.env as Record<string, unknown>).ANTHROPIC_AUTH_TOKEN).toBe('sk-new-3')
      expect((overwriteToken.env as Record<string, unknown>).ANTHROPIC_API_KEY).toBe('sk-old-1')

      // 空串保持已有
      const keep = buildProviderConfig({
        agent: 'claude',
        id: 'id-1',
        name: 'Demo',
        existing,
        input: { agent: 'claude', name: 'Demo', apiKey: '   ' }
      })
      expect((keep.env as Record<string, unknown>).ANTHROPIC_API_KEY).toBe('sk-old-1')

      // null 清除
      const cleared = buildProviderConfig({
        agent: 'claude',
        id: 'id-1',
        name: 'Demo',
        existing: {
          env: {
            ANTHROPIC_BASE_URL: 'https://api.example.com',
            ANTHROPIC_AUTH_TOKEN: 'test-secret-token-1',
            ANTHROPIC_API_KEY: 'sk-demo-123',
            CUSTOM_API_KEY: 'sk-custom-1',
            KEEP_ENV: 'yes'
          }
        },
        input: { agent: 'claude', name: 'Demo', apiKey: null }
      })
      expect(cleared.env).toEqual({ ANTHROPIC_BASE_URL: 'https://api.example.com', KEEP_ENV: 'yes' })

      // clearApiKey 优先于非空 apiKey
      const clearWins = buildProviderConfig({
        agent: 'claude',
        id: 'id-1',
        name: 'Demo',
        existing,
        input: { agent: 'claude', name: 'Demo', clearApiKey: true, apiKey: 'sk-new-4' }
      })
      expect((clearWins.env as Record<string, unknown>).ANTHROPIC_API_KEY).toBeUndefined()
    })

    it('deletes empty claude fields and resets non-object env', () => {
      const cleared = buildProviderConfig({
        agent: 'claude',
        id: 'id-1',
        name: 'Demo',
        existing: {
          env: {
            ANTHROPIC_BASE_URL: 'https://api.example.com',
            ANTHROPIC_MODEL: 'm1',
            KEEP: '1'
          }
        },
        input: { agent: 'claude', name: 'Demo', baseUrl: '', defaultModel: '', models: [] }
      })
      expect(cleared).toEqual({ env: { KEEP: '1' }, models: [] })

      const reset = buildProviderConfig({
        agent: 'claude',
        id: 'id-1',
        name: 'Demo',
        existing: { env: 'nope', keep: 1 },
        input: { agent: 'claude', name: 'Demo' }
      })
      expect(reset).toEqual({ env: {}, keep: 1 })
    })
  })

  describe('codex', () => {
    it('creates codex config with TOML, auth and catalog', () => {
      const cfg = buildProviderConfig({
        agent: 'codex',
        id: 'id-1',
        name: 'Codex Demo',
        existing: null,
        input: {
          agent: 'codex',
          name: 'Codex Demo',
          baseUrl: 'https://api.example.com/v1',
          apiKey: 'sk-demo-123',
          defaultModel: 'gpt-demo',
          models: ['gpt-demo', 'gpt-5']
        }
      })
      expect(cfg.auth).toEqual({ OPENAI_API_KEY: 'sk-demo-123' })
      expect(cfg.modelCatalog).toEqual({
        models: [
          { model: 'gpt-demo', displayName: 'gpt-demo' },
          { model: 'gpt-5', displayName: 'gpt-5' }
        ]
      })
      expect(typeof cfg.config).toBe('string')
      expect((cfg.config as string).endsWith('\n')).toBe(true)
      const parsed = parseToml(cfg.config)
      expect(parsed.model).toBe('gpt-demo')
      expect(parsed.model_provider).toBe('custom')
      expect(parsed.model_providers).toEqual({
        custom: {
          name: 'custom',
          requires_openai_auth: true,
          wire_api: 'responses',
          base_url: 'https://api.example.com/v1'
        }
      })
    })

    it('updates codex config preserving unknown TOML tables, catalog extras and auth', () => {
      const existing: Record<string, unknown> = {
        auth: { OPENAI_API_KEY: 'sk-old-1', OTHER: 'keep' },
        config: [
          'model = "old-model"',
          'model_provider = "acme"',
          '',
          '[model_providers.acme]',
          'name = "acme"',
          'base_url = "https://old.example.com/v1"',
          'wire_api = "chat"',
          'headers = { "X-Custom" = "keep" }',
          '',
          '[extra]',
          'foo = "bar"'
        ].join('\n'),
        modelCatalog: {
          version: 1,
          models: [
            { model: 'old-model', displayName: 'Old', extra: 'e' },
            { model: 'dropped', displayName: 'D' }
          ]
        },
        unknown: 'keep'
      }
      const updated = buildProviderConfig({
        agent: 'codex',
        id: 'id-1',
        name: 'Codex Demo',
        existing,
        input: {
          agent: 'codex',
          name: 'Codex Demo',
          baseUrl: 'https://new.example.com/v1',
          defaultModel: 'old-model',
          models: ['old-model', 'new-one']
        }
      })
      expect(updated.auth).toEqual({ OPENAI_API_KEY: 'sk-old-1', OTHER: 'keep' })
      expect(updated.unknown).toBe('keep')
      const parsed = parseToml(updated.config)
      expect(parsed.model).toBe('old-model')
      expect(parsed.model_provider).toBe('acme')
      const acme = (parsed.model_providers as Record<string, Record<string, unknown>>).acme
      expect(acme.base_url).toBe('https://new.example.com/v1')
      expect(acme.wire_api).toBe('chat')
      expect(acme.headers).toEqual({ 'X-Custom': 'keep' })
      expect(parsed.extra).toEqual({ foo: 'bar' })
      expect(updated.modelCatalog).toEqual({
        version: 1,
        models: [
          { model: 'old-model', displayName: 'Old', extra: 'e' },
          { model: 'new-one', displayName: 'new-one' }
        ]
      })
    })

    it('handles clear semantics, invalid TOML and apiKey rules', () => {
      const cleared = buildProviderConfig({
        agent: 'codex',
        id: 'id-1',
        name: 'Codex',
        existing: {
          auth: { OPENAI_API_KEY: 'sk-old-1', OTHER: 'keep' },
          config: [
            'model = "old-model"',
            'model_provider = "custom"',
            '',
            '[model_providers.custom]',
            'base_url = "https://old.example.com/v1"'
          ].join('\n'),
          modelCatalog: { models: [{ model: 'old-model' }] }
        },
        input: {
          agent: 'codex',
          name: 'Codex',
          baseUrl: '',
          defaultModel: '',
          apiKey: null,
          models: []
        }
      })
      expect(cleared.auth).toEqual({ OTHER: 'keep' })
      const parsed = parseToml(cleared.config)
      expect(parsed.model).toBeUndefined()
      const custom = (parsed.model_providers as Record<string, Record<string, unknown>>).custom
      expect(custom.base_url).toBeUndefined()
      // models 清洗为空数组时删除 modelCatalog，而不是写入空 models
      expect(cleared.modelCatalog).toBeUndefined()

      // 未提供 models 字段时保留原 modelCatalog
      const keptCatalog = buildProviderConfig({
        agent: 'codex',
        id: 'id-1',
        name: 'Codex',
        existing: {
          auth: { OPENAI_API_KEY: 'sk-old-1' },
          config: 'model = "old-model"\n',
          modelCatalog: { models: [{ model: 'old-model' }] }
        },
        input: { agent: 'codex', name: 'Codex', baseUrl: 'https://new.example.com/v1' }
      })
      expect(keptCatalog.modelCatalog).toEqual({ models: [{ model: 'old-model' }] })

      // 仅提交空/空白模型也会删除 modelCatalog
      const blankModels = buildProviderConfig({
        agent: 'codex',
        id: 'id-1',
        name: 'Codex',
        existing: { modelCatalog: { models: [{ model: 'old-model' }] } },
        input: { agent: 'codex', name: 'Codex', models: ['  ', ''] }
      })
      expect(blankModels.modelCatalog).toBeUndefined()

      const fromBad = buildProviderConfig({
        agent: 'codex',
        id: 'id-1',
        name: 'Codex',
        existing: { config: 'not = [' },
        input: { agent: 'codex', name: 'Codex', baseUrl: 'https://fresh.example.com/v1', apiKey: 'sk-new-1' }
      })
      expect(fromBad.auth).toEqual({ OPENAI_API_KEY: 'sk-new-1' })
      const parsedBad = parseToml(fromBad.config)
      expect(parsedBad.model_provider).toBe('custom')
      expect(
        (parsedBad.model_providers as Record<string, Record<string, unknown>>).custom.base_url
      ).toBe('https://fresh.example.com/v1')
    })

    it('syncs experimental_bearer_token when apiKey is set or cleared', () => {
      const existing: Record<string, unknown> = {
        auth: { OPENAI_API_KEY: 'sk-old-1' },
        config: [
          'model = "gpt-demo"',
          'model_provider = "custom"',
          '',
          '[model_providers.custom]',
          'name = "custom"',
          'base_url = "https://old.example.com/v1"',
          'experimental_bearer_token = "test-old-bearer"'
        ].join('\n')
      }
      const updated = buildProviderConfig({
        agent: 'codex',
        id: 'id-1',
        name: 'Codex',
        existing,
        input: { agent: 'codex', name: 'Codex', baseUrl: 'https://new.example.com/v1', apiKey: 'sk-new-1' }
      })
      expect(updated.auth).toEqual({ OPENAI_API_KEY: 'sk-new-1' })
      const updatedCustom = (
        parseToml(updated.config).model_providers as Record<string, Record<string, unknown>>
      ).custom
      expect(updatedCustom.base_url).toBe('https://new.example.com/v1')
      expect(updatedCustom.experimental_bearer_token).toBe('sk-new-1')
      expect(extractProviderFields('codex', updated).hasApiKey).toBe(true)

      const cleared = buildProviderConfig({
        agent: 'codex',
        id: 'id-1',
        name: 'Codex',
        existing: updated,
        input: { agent: 'codex', name: 'Codex', apiKey: null }
      })
      expect(cleared.auth ?? {}).toEqual({})
      const clearedParsed = parseToml(cleared.config)
      const clearedCustom = (clearedParsed.model_providers as Record<string, Record<string, unknown>>).custom
      expect(Object.prototype.hasOwnProperty.call(clearedCustom, 'experimental_bearer_token')).toBe(false)
      expect(clearedCustom.base_url).toBe('https://new.example.com/v1')
      expect(extractProviderFields('codex', cleared).hasApiKey).toBe(false)
    })

    it('syncs experimental_bearer_token in advanced config when apiKey is cleared', () => {
      const raw: Record<string, unknown> = {
        auth: { OPENAI_API_KEY: 'sk-old-1' },
        config: [
          'model = "gpt-demo"',
          'model_provider = "custom"',
          '',
          '[model_providers.custom]',
          'experimental_bearer_token = "test-secret-token-1"'
        ].join('\n')
      }
      const masked = maskSecrets('codex', raw)
      const cleared = buildProviderConfig({
        agent: 'codex',
        id: 'id-1',
        name: 'Codex',
        existing: raw,
        input: { agent: 'codex', name: 'Codex', useAdvanced: true, advancedConfig: masked, apiKey: null }
      })
      expect(cleared.auth ?? {}).toEqual({})
      const parsed = parseToml(cleared.config)
      const custom = (parsed.model_providers as Record<string, Record<string, unknown>>).custom
      expect(Object.prototype.hasOwnProperty.call(custom, 'experimental_bearer_token')).toBe(false)
      expect(extractProviderFields('codex', cleared).hasApiKey).toBe(false)
    })

    it('does not inject model_provider or an empty custom table when baseUrl is empty', () => {
      const fresh = buildProviderConfig({
        agent: 'codex',
        id: 'id-1',
        name: 'Codex',
        existing: null,
        input: { agent: 'codex', name: 'Codex', baseUrl: '   ', defaultModel: 'gpt-demo' }
      })
      const freshParsed = parseToml(fresh.config)
      expect(freshParsed.model).toBe('gpt-demo')
      expect(freshParsed.model_provider).toBeUndefined()
      expect(freshParsed.model_providers).toBeUndefined()

      const existing: Record<string, unknown> = {
        config: [
          'model = "old-model"',
          'model_provider = "custom"',
          '',
          '[model_providers.custom]',
          'name = "custom"',
          'base_url = "https://old.example.com/v1"'
        ].join('\n')
      }
      const cleared = buildProviderConfig({
        agent: 'codex',
        id: 'id-1',
        name: 'Codex',
        existing,
        input: { agent: 'codex', name: 'Codex', baseUrl: '' }
      })
      const parsed = parseToml(cleared.config)
      const providers = parsed.model_providers as Record<string, Record<string, unknown>>
      expect(Object.keys(providers)).toEqual(['custom'])
      expect(Object.prototype.hasOwnProperty.call(providers.custom, 'base_url')).toBe(false)
      expect(providers.custom.name).toBe('custom')
    })
  })

  describe('pi', () => {
    it('creates pi config with slug, default api and models', () => {
      const cfg = buildProviderConfig({
        agent: 'pi',
        id: 'id-9',
        name: '中文',
        existing: null,
        input: {
          agent: 'pi',
          name: '中文',
          baseUrl: ' https://pi.example/v1 ',
          apiKey: 'sk-demo-123',
          models: ['pi-a', 'pi-b', 'pi-a']
        }
      })
      expect(cfg).toEqual({
        name: 'pid9',
        api: 'openai-completions',
        baseUrl: 'https://pi.example/v1',
        apiKey: 'sk-demo-123',
        models: [
          { id: 'pi-a', name: 'pi-a' },
          { id: 'pi-b', name: 'pi-b' }
        ]
      })

      const explicit = buildProviderConfig({
        agent: 'pi',
        id: 'id-1',
        name: 'My Pi',
        existing: null,
        input: { agent: 'pi', name: 'My Pi', api: ' anthropic-messages ' }
      })
      expect(explicit.name).toBe('my-pi')
      expect(explicit.api).toBe('anthropic-messages')
      expect(explicit.apiKey).toBeUndefined()
    })

    it('updates pi config preserving key, unknown fields and existing model objects', () => {
      const existing: Record<string, unknown> = {
        name: 'acme-pi',
        baseUrl: 'https://old.example.com',
        api: 'old-api',
        apiKey: 'sk-old-1',
        models: [
          { id: 'm1', name: 'M1', contextWindow: 100 },
          'm2',
          { name: 'legacy-model', extra: true }
        ],
        extra: 'keep'
      }
      const updated = buildProviderConfig({
        agent: 'pi',
        id: 'id-1',
        name: 'Renamed Pi',
        existing,
        input: {
          agent: 'pi',
          name: 'Renamed Pi',
          baseUrl: 'https://new.example.com',
          models: ['m1', 'm2', 'm3', 'legacy-model']
        }
      })
      expect(updated).toEqual({
        name: 'acme-pi',
        baseUrl: 'https://new.example.com',
        api: 'old-api',
        apiKey: 'sk-old-1',
        models: [
          { id: 'm1', name: 'M1', contextWindow: 100 },
          { id: 'm2', name: 'm2' },
          { id: 'm3', name: 'm3' },
          { id: 'legacy-model', name: 'legacy-model', extra: true }
        ],
        extra: 'keep'
      })

      const normalizedMap = buildProviderConfig({
        agent: 'pi',
        id: 'id-1',
        name: 'Pi',
        existing: {
          name: 'map-pi',
          models: { 'pi-a': { name: 'Pi A', ctx: 1 }, 'pi-b': { id: 'pi-b', name: 'B' } }
        },
        input: { agent: 'pi', name: 'Pi', models: ['pi-a', 'pi-b', 'pi-c'] }
      })
      expect(normalizedMap.models).toEqual([
        { id: 'pi-a', name: 'Pi A', ctx: 1 },
        { id: 'pi-b', name: 'B' },
        { id: 'pi-c', name: 'pi-c' }
      ])
    })

    it('updates the selected pi providers map entry and preserves other entries', () => {
      const existing: Record<string, unknown> = {
        name: 'beta',
        providers: {
          acme: {
            baseUrl: 'https://acme.example/v1',
            apiKey: 'sk-demo-acme',
            models: [{ id: 'am1', name: 'AM1', ctx: 1 }]
          },
          beta: {
            baseUrl: 'https://old-beta.example/v1',
            apiKey: 'sk-demo-beta',
            api: 'anthropic-messages',
            models: [
              { id: 'bm1', name: 'BM1', ctx: 2 },
              'bm2'
            ],
            extra: 'keep'
          }
        },
        extraTop: 'top'
      }
      const updated = buildProviderConfig({
        agent: 'pi',
        id: 'row-1',
        name: 'beta',
        existing,
        input: {
          agent: 'pi',
          name: 'beta',
          baseUrl: 'https://new-beta.example/v1',
          apiKey: 'sk-demo-new',
          api: '',
          models: ['beta/bm1', 'bm3']
        }
      })
      expect(updated.name).toBe('beta')
      expect(updated.extraTop).toBe('top')
      const providers = updated.providers as Record<string, Record<string, unknown>>
      expect(providers.acme).toEqual((existing.providers as Record<string, unknown>).acme)
      expect(providers.beta).toMatchObject({
        baseUrl: 'https://new-beta.example/v1',
        apiKey: 'sk-demo-new',
        api: 'openai-completions',
        extra: 'keep'
      })
      expect(providers.beta.models).toEqual([
        { id: 'bm1', name: 'BM1', ctx: 2 },
        { id: 'bm3', name: 'bm3' }
      ])

      const cleared = buildProviderConfig({
        agent: 'pi',
        id: 'row-1',
        name: 'beta',
        existing: updated,
        input: { agent: 'pi', name: 'beta', baseUrl: '', apiKey: null }
      })
      const clearedBeta = (cleared.providers as Record<string, Record<string, unknown>>).beta
      expect(clearedBeta.baseUrl).toBeUndefined()
      expect(clearedBeta.apiKey).toBeUndefined()
      expect(clearedBeta.models).toEqual([
        { id: 'bm1', name: 'BM1', ctx: 2 },
        { id: 'bm3', name: 'bm3' }
      ])
    })

    it('replaces unsafe pi names and handles clear semantics', () => {
      const unsafe = buildProviderConfig({
        agent: 'pi',
        id: 'abcd-efgh',
        name: '中文',
        existing: { name: '中文 Key', baseUrl: 'https://old.example.com', apiKey: 'sk-old-1', models: ['m1'] },
        input: {
          agent: 'pi',
          name: '中文',
          baseUrl: '',
          apiKey: null,
          api: '',
          models: []
        }
      })
      expect(unsafe).toEqual({
        name: 'pabcdefgh',
        api: 'openai-completions',
        models: []
      })
    })
  })

  describe('opencode', () => {
    it('creates opencode config JSON with provider entry and model', () => {
      const cfg = buildProviderConfig({
        agent: 'opencode',
        id: 'id-1',
        name: 'My Provider',
        existing: null,
        input: {
          agent: 'opencode',
          name: 'My Provider',
          baseUrl: 'https://api.example.com/v1',
          apiKey: 'sk-demo-123',
          npm: '@ai-sdk/openai-compatible',
          models: ['m1', 'm2'],
          defaultModel: 'm1'
        }
      })
      expect(typeof cfg.config).toBe('string')
      expect(JSON.parse(cfg.config as string)).toEqual({
        provider: {
          'my-provider': {
            npm: '@ai-sdk/openai-compatible',
            options: {
              baseURL: 'https://api.example.com/v1',
              apiKey: 'sk-demo-123'
            },
            models: {
              m1: { name: 'm1' },
              m2: { name: 'm2' }
            }
          }
        },
        model: 'my-provider/m1'
      })
    })

    it('updates opencode config preserving existing provider key, model objects and unknown fields', () => {
      const existingConfig = {
        provider: {
          acme: {
            npm: '@old/npm',
            options: { baseURL: 'https://old.example.com/v1', apiKey: 'sk-old-1', timeout: 30 },
            models: {
              m1: { name: 'Model One', limit: { context: 100 } },
              dropped: { name: 'Dropped' }
            },
            extra: 'keep'
          }
        },
        model: 'acme/m1',
        otherConfig: 'keep'
      }
      const existing: Record<string, unknown> = {
        config: JSON.stringify(existingConfig),
        unknown: 'keep-me'
      }
      const updated = buildProviderConfig({
        agent: 'opencode',
        id: 'id-1',
        name: 'Renamed',
        existing,
        input: {
          agent: 'opencode',
          name: 'Renamed',
          baseUrl: 'https://new.example.com/v1',
          npm: '@new/npm',
          models: ['m1', 'm3'],
          defaultModel: 'm1'
        }
      })
      expect(updated.unknown).toBe('keep-me')
      const parsed = JSON.parse(updated.config as string) as typeof existingConfig
      expect(parsed.otherConfig).toBe('keep')
      expect(parsed.model).toBe('acme/m1')
      expect(parsed.provider.acme.npm).toBe('@new/npm')
      expect(parsed.provider.acme.extra).toBe('keep')
      expect(parsed.provider.acme.options).toEqual({
        baseURL: 'https://new.example.com/v1',
        apiKey: 'sk-old-1',
        timeout: 30
      })
      expect(parsed.provider.acme.models).toEqual({
        m1: { name: 'Model One', limit: { context: 100 } },
        m3: { name: 'm3' }
      })

      // 已带 key 前缀的默认模型不重复加前缀
      const prefixed = buildProviderConfig({
        agent: 'opencode',
        id: 'id-1',
        name: 'Renamed',
        existing,
        input: { agent: 'opencode', name: 'Renamed', defaultModel: 'acme/m1' }
      })
      expect((JSON.parse(prefixed.config as string) as { model: string }).model).toBe('acme/m1')
    })

    it('handles opencode clear semantics and provider-map fallback', () => {
      const cleared = buildProviderConfig({
        agent: 'opencode',
        id: 'id-1',
        name: 'My Provider',
        existing: {
          config: JSON.stringify({
            provider: {
              acme: {
                npm: '@old/npm',
                options: { baseURL: 'https://old.example.com/v1', apiKey: 'sk-old-1' },
                models: { m1: { name: 'M1' } }
              }
            },
            model: 'acme/m1'
          })
        },
        input: {
          agent: 'opencode',
          name: 'My Provider',
          npm: '',
          baseUrl: '',
          apiKey: null,
          defaultModel: '',
          models: []
        }
      })
      const parsed = JSON.parse(cleared.config as string) as {
        provider: Record<string, Record<string, unknown>>
        model?: string
      }
      expect(parsed.model).toBeUndefined()
      expect(parsed.provider.acme.npm).toBeUndefined()
      expect(parsed.provider.acme.options).toEqual({})
      expect(parsed.provider.acme.models).toEqual({})

      const fromProviderMap = buildProviderConfig({
        agent: 'opencode',
        id: 'id-1',
        name: 'Beta',
        existing: {
          provider: {
            beta: {
              options: { apiKey: 'sk-beta-1', timeout: 5 },
              models: { 'beta-m': { name: 'Beta M' } }
            }
          }
        },
        input: {
          agent: 'opencode',
          name: 'Beta',
          baseUrl: 'https://beta.example.com/v1',
          models: ['beta-m', 'beta-new'],
          defaultModel: 'beta-new'
        }
      })
      const parsedMap = JSON.parse(fromProviderMap.config as string) as {
        provider: Record<string, { options: Record<string, unknown>; models: Record<string, unknown> }>
        model: string
      }
      expect(Object.keys(parsedMap.provider)).toEqual(['beta'])
      expect(parsedMap.provider.beta.options).toEqual({
        apiKey: 'sk-beta-1',
        timeout: 5,
        baseURL: 'https://beta.example.com/v1'
      })
      expect(parsedMap.provider.beta.models).toEqual({
        'beta-m': { name: 'Beta M' },
        'beta-new': { name: 'beta-new' }
      })
      expect(parsedMap.model).toBe('beta/beta-new')
      // 原始顶层 provider map 不被修改
      const keptProvider = fromProviderMap.provider as Record<
        string,
        { options?: Record<string, unknown> }
      >
      expect(keptProvider.beta.options?.baseURL).toBeUndefined()

      const chinese = buildProviderConfig({
        agent: 'opencode',
        id: 'xyz-1234-5678',
        name: '中文',
        existing: null,
        input: { agent: 'opencode', name: '中文', defaultModel: 'm1' }
      })
      const parsedChinese = JSON.parse(chinese.config as string) as {
        provider: Record<string, unknown>
        model: string
      }
      expect(Object.keys(parsedChinese.provider)).toEqual(['pxyz12345'])
      expect(parsedChinese.model).toBe('pxyz12345/m1')
    })

    it('normalizes provider key prefix in models keys and preserves existing entries', () => {
      const created = buildProviderConfig({
        agent: 'opencode',
        id: 'id-foo',
        name: 'foo',
        existing: null,
        input: {
          agent: 'opencode',
          name: 'foo',
          baseUrl: 'https://foo.example/v1',
          models: ['m1'],
          defaultModel: ''
        }
      })
      const parsed = JSON.parse(created.config as string) as {
        provider: Record<string, { models: Record<string, unknown> }>
        model: string
      }
      expect(Object.keys(parsed.provider.foo.models)).toEqual(['m1'])
      // 空 defaultModel 回退到 models[0]
      expect(parsed.model).toBe('foo/m1')

      const existing: Record<string, unknown> = {
        config: JSON.stringify({
          provider: {
            foo: {
              models: {
                m1: { name: 'Custom M1', extra: 'keep' },
                'foo/m2': { name: 'Legacy M2', limit: 5 }
              }
            }
          },
          model: 'foo/m1'
        })
      }
      const edited = buildProviderConfig({
        agent: 'opencode',
        id: 'id-foo',
        name: 'Renamed',
        existing,
        input: {
          agent: 'opencode',
          name: 'Renamed',
          models: ['foo/m1', 'foo/m2', 'm3'],
          defaultModel: 'foo/m2'
        }
      })
      const parsedEdit = JSON.parse(edited.config as string) as {
        provider: Record<string, { models: Record<string, unknown> }>
        model: string
      }
      expect(Object.keys(parsedEdit.provider.foo.models)).toEqual(['m1', 'm2', 'm3'])
      expect(parsedEdit.provider.foo.models.m1).toEqual({ name: 'Custom M1', extra: 'keep' })
      expect(parsedEdit.provider.foo.models.m2).toEqual({ name: 'Legacy M2', limit: 5 })
      expect(parsedEdit.provider.foo.models.m3).toEqual({ name: 'm3' })
      expect(parsedEdit.model).toBe('foo/m2')
      expect(Object.keys(parsedEdit.provider.foo.models).some((k) => k.includes('/'))).toBe(false)
    })
  })

  describe('advanced config', () => {
    it('restores secrets, preserves extra fields and applies explicit apiKey changes', () => {
      const existing: Record<string, unknown> = {
        env: {
          ANTHROPIC_AUTH_TOKEN: 'test-secret-token-1',
          ANTHROPIC_BASE_URL: 'https://old.example.com'
        },
        custom: { nested: true }
      }
      const masked = maskSecrets('claude', existing)
      const adv = JSON.parse(JSON.stringify(masked)) as {
        env: Record<string, unknown>
        extra?: string
      }
      adv.env.ANTHROPIC_BASE_URL = 'https://new.example.com'
      adv.extra = 'added'

      const built = buildProviderConfig({
        agent: 'claude',
        id: 'id-1',
        name: 'New Name',
        existing,
        input: {
          agent: 'claude',
          name: 'New Name',
          useAdvanced: true,
          advancedConfig: adv as Record<string, unknown>,
          defaultModel: 'ignored-in-config'
        }
      })
      expect(built).toEqual({
        env: {
          ANTHROPIC_AUTH_TOKEN: 'test-secret-token-1',
          ANTHROPIC_BASE_URL: 'https://new.example.com',
          ANTHROPIC_MODEL: 'ignored-in-config'
        },
        custom: { nested: true },
        extra: 'added'
      })
      expect(JSON.stringify(built)).not.toContain(MASK)

      const withNewKey = buildProviderConfig({
        agent: 'claude',
        id: 'id-1',
        name: 'New Name',
        existing,
        input: {
          agent: 'claude',
          name: 'New Name',
          useAdvanced: true,
          advancedConfig: adv as Record<string, unknown>,
          apiKey: 'sk-new-2'
        }
      })
      expect((withNewKey.env as Record<string, unknown>).ANTHROPIC_AUTH_TOKEN).toBe('sk-new-2')

      const cleared = buildProviderConfig({
        agent: 'claude',
        id: 'id-1',
        name: 'New Name',
        existing,
        input: {
          agent: 'claude',
          name: 'New Name',
          useAdvanced: true,
          advancedConfig: adv as Record<string, unknown>,
          apiKey: null
        }
      })
      expect((cleared.env as Record<string, unknown>).ANTHROPIC_AUTH_TOKEN).toBeUndefined()
    })

    it('applies effective defaultModel to raw in advanced mode and clears when explicitly empty', () => {
      const claudeExisting: Record<string, unknown> = {
        env: { ANTHROPIC_AUTH_TOKEN: 'test-token-1', ANTHROPIC_MODEL: 'old-claude-model' }
      }
      const claudeMasked = maskSecrets('claude', claudeExisting)
      const claudeUpdated = buildProviderConfig({
        agent: 'claude',
        id: 'id-1',
        name: 'C',
        existing: claudeExisting,
        input: {
          agent: 'claude',
          name: 'C',
          useAdvanced: true,
          advancedConfig: claudeMasked,
          defaultModel: 'new-claude-model'
        }
      })
      expect((claudeUpdated.env as Record<string, unknown>).ANTHROPIC_MODEL).toBe('new-claude-model')
      expect((claudeUpdated.env as Record<string, unknown>).ANTHROPIC_AUTH_TOKEN).toBe('test-token-1')
      const claudeCleared = buildProviderConfig({
        agent: 'claude',
        id: 'id-1',
        name: 'C',
        existing: claudeExisting,
        input: {
          agent: 'claude',
          name: 'C',
          useAdvanced: true,
          advancedConfig: claudeMasked,
          defaultModel: ''
        }
      })
      expect((claudeCleared.env as Record<string, unknown>).ANTHROPIC_MODEL).toBeUndefined()
      expect((claudeCleared.env as Record<string, unknown>).ANTHROPIC_AUTH_TOKEN).toBe('test-token-1')

      const codexExisting: Record<string, unknown> = {
        auth: { OPENAI_API_KEY: 'sk-demo-codex' },
        config:
          'model = "old-codex-model"\nmodel_provider = "custom"\n\n[model_providers.custom]\nbase_url = "https://x.example/v1"\n'
      }
      const codexMasked = maskSecrets('codex', codexExisting)
      const codexUpdated = buildProviderConfig({
        agent: 'codex',
        id: 'id-1',
        name: 'X',
        existing: codexExisting,
        input: {
          agent: 'codex',
          name: 'X',
          useAdvanced: true,
          advancedConfig: codexMasked,
          defaultModel: 'new-codex-model'
        }
      })
      expect(parseToml(codexUpdated.config).model).toBe('new-codex-model')
      const codexCleared = buildProviderConfig({
        agent: 'codex',
        id: 'id-1',
        name: 'X',
        existing: codexExisting,
        input: {
          agent: 'codex',
          name: 'X',
          useAdvanced: true,
          advancedConfig: codexMasked,
          defaultModel: ''
        }
      })
      expect(parseToml(codexCleared.config).model).toBeUndefined()

      const ocExisting: Record<string, unknown> = {
        config: JSON.stringify({
          provider: {
            acme: {
              options: { baseURL: 'https://x.example/v1', apiKey: 'sk-demo-oc' },
              models: { m1: {} }
            }
          },
          model: 'acme/m1'
        })
      }
      const ocMasked = maskSecrets('opencode', ocExisting)
      const ocUpdated = buildProviderConfig({
        agent: 'opencode',
        id: 'id-1',
        name: 'O',
        existing: ocExisting,
        input: {
          agent: 'opencode',
          name: 'O',
          useAdvanced: true,
          advancedConfig: ocMasked,
          defaultModel: 'm2'
        }
      })
      expect((JSON.parse(ocUpdated.config as string) as { model: string }).model).toBe('acme/m2')
      const ocIdempotent = buildProviderConfig({
        agent: 'opencode',
        id: 'id-1',
        name: 'O',
        existing: ocExisting,
        input: {
          agent: 'opencode',
          name: 'O',
          useAdvanced: true,
          advancedConfig: ocMasked,
          defaultModel: 'acme/m2'
        }
      })
      expect((JSON.parse(ocIdempotent.config as string) as { model: string }).model).toBe('acme/m2')
      const ocCleared = buildProviderConfig({
        agent: 'opencode',
        id: 'id-1',
        name: 'O',
        existing: ocExisting,
        input: {
          agent: 'opencode',
          name: 'O',
          useAdvanced: true,
          advancedConfig: ocMasked,
          defaultModel: ''
        }
      })
      expect((JSON.parse(ocCleared.config as string) as { model?: string }).model).toBeUndefined()
    })

    it('restores codex, pi and opencode advanced configs and applies explicit apiKey changes', () => {
      const codexExisting: Record<string, unknown> = {
        auth: { OPENAI_API_KEY: 'sk-old-1' },
        config:
          'model = "gpt-demo"\nmodel_provider = "custom"\n\n[model_providers.custom]\nexperimental_bearer_token = "test-secret-token-1"\n',
        extra: 'keep'
      }
      const codexMasked = maskSecrets('codex', codexExisting)
      const codexAdv = JSON.parse(JSON.stringify(codexMasked)) as { config: string; added?: boolean }
      codexAdv.config = codexAdv.config.replace('model = "gpt-demo"', 'model = "gpt-new"')
      codexAdv.added = true
      const codexBuilt = buildProviderConfig({
        agent: 'codex',
        id: 'id-1',
        name: 'Codex',
        existing: codexExisting,
        input: {
          agent: 'codex',
          name: 'Codex',
          useAdvanced: true,
          advancedConfig: codexAdv as Record<string, unknown>,
          apiKey: 'sk-new-2'
        }
      })
      expect(codexBuilt.auth).toEqual({ OPENAI_API_KEY: 'sk-new-2' })
      expect(codexBuilt.extra).toBe('keep')
      expect(codexBuilt.added).toBe(true)
      const parsed = parseToml(codexBuilt.config)
      expect(parsed.model).toBe('gpt-new')
      expect(
        (parsed.model_providers as Record<string, Record<string, unknown>>).custom
          .experimental_bearer_token
      ).toBe('sk-new-2')

      const piExisting: Record<string, unknown> = {
        name: 'pi-key',
        apiKey: 'sk-old-1',
        models: [{ id: 'm1', name: 'M1' }],
        extra: 'keep'
      }
      const piMasked = maskSecrets('pi', piExisting)
      const piBuilt = buildProviderConfig({
        agent: 'pi',
        id: 'id-1',
        name: 'Pi',
        existing: piExisting,
        input: {
          agent: 'pi',
          name: 'Pi',
          useAdvanced: true,
          advancedConfig: piMasked,
          apiKey: null
        }
      })
      expect(piBuilt.apiKey).toBeUndefined()
      expect(piBuilt.extra).toBe('keep')
      expect(piBuilt.models).toEqual([{ id: 'm1', name: 'M1' }])

      const ocExisting: Record<string, unknown> = {
        config: JSON.stringify({
          provider: { acme: { options: { apiKey: 'sk-old-1', baseURL: 'https://old.example.com' } } }
        }),
        extra: 'keep'
      }
      const ocMasked = maskSecrets('opencode', ocExisting)
      const ocAdv = JSON.parse(JSON.stringify(ocMasked)) as { config: string }
      const advParsed = JSON.parse(ocAdv.config) as {
        provider: { acme: { options: { baseURL: string; apiKey?: string } } }
      }
      advParsed.provider.acme.options.baseURL = 'https://new.example.com'
      delete advParsed.provider.acme.options.apiKey
      ocAdv.config = JSON.stringify(advParsed)
      const ocBuilt = buildProviderConfig({
        agent: 'opencode',
        id: 'id-1',
        name: 'OpenCode',
        existing: ocExisting,
        input: {
          agent: 'opencode',
          name: 'OpenCode',
          useAdvanced: true,
          advancedConfig: ocAdv as Record<string, unknown>,
          apiKey: 'sk-new-3'
        }
      })
      expect(ocBuilt.extra).toBe('keep')
      const ocParsed = JSON.parse(ocBuilt.config as string) as {
        provider: { acme: { options: { baseURL: string; apiKey: string } } }
      }
      expect(ocParsed.provider.acme.options).toEqual({
        baseURL: 'https://new.example.com',
        apiKey: 'sk-new-3'
      })
    })
  })
})
