import { useEffect, useRef, useState } from 'react'
import { AGENT_META } from '../../../shared/defaults'
import type { AgentKind, ProviderInfo, ProviderInput } from '../../../shared/types'
import { formatIpcError, isImeComposing } from '../utils'

const PI_API_TYPES = ['openai-completions', 'openai-responses', 'anthropic-messages', 'google-generative-ai']

function parseModelsText(text: string): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const part of text.split(/[\n,]+/)) {
    const trimmed = part.trim()
    if (!trimmed || seen.has(trimmed)) continue
    seen.add(trimmed)
    result.push(trimmed)
  }
  return result
}

export function ProviderEditor({
  agent,
  provider,
  onClose,
  onSaved
}: {
  agent: AgentKind
  provider: ProviderInfo | null
  onClose: () => void
  onSaved: (p: ProviderInfo) => void
}): JSX.Element {
  const [name, setName] = useState(provider?.name ?? '')
  const [baseUrl, setBaseUrl] = useState(provider?.baseUrl ?? '')
  const [keyInput, setKeyInput] = useState('')
  const [clearKey, setClearKey] = useState(false)
  const [defaultModel, setDefaultModel] = useState(provider?.defaultModel ?? '')
  const [modelsText, setModelsText] = useState((provider?.models ?? []).join('\n'))
  const [api, setApi] = useState(provider?.api ?? 'openai-completions')
  const [npm, setNpm] = useState(provider?.npm ?? '')
  const [costRaw, setCostRaw] = useState(String(provider?.costMultiplier ?? 1))
  const [advancedText, setAdvancedText] = useState(() =>
    JSON.stringify(provider?.maskedConfig ?? {}, null, 2)
  )
  const [advancedDirty, setAdvancedDirty] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  // capturing 阶段拦截 Escape，避免同时关闭下层的设置弹窗
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      if (isImeComposing({ isComposing: e.isComposing, keyCode: e.keyCode })) return
      // 编辑弹层处于最上层：无论是否 busy 都拦截，避免 Escape 穿透关闭下层设置弹窗
      e.preventDefault()
      e.stopPropagation()
      if (busy) return
      onClose()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [busy, onClose])

  const title = provider ? `编辑 Provider：${provider.name}` : `新增 ${AGENT_META[agent].shortLabel} Provider`
  const previewModels = parseModelsText(modelsText)
  const hasSavedKey = !!provider?.hasApiKey

  const save = async (): Promise<void> => {
    if (busy) return
    const trimmedName = name.trim()
    if (!trimmedName) {
      setError('请输入名称')
      return
    }
    if (trimmedName.length > 100) {
      setError('名称不能超过 100 个字符')
      return
    }
    const multiplier = Number(costRaw.trim())
    if (!Number.isFinite(multiplier) || multiplier <= 0 || multiplier > 100) {
      setError('费用倍率必须为大于 0 且不超过 100 的数字')
      return
    }
    let parsedAdvanced: Record<string, unknown> | null = null
    if (advancedDirty) {
      let parsed: unknown
      try {
        parsed = JSON.parse(advancedText)
      } catch {
        setError('高级配置不是合法的 JSON')
        return
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        setError('高级配置必须是 JSON 对象')
        return
      }
      parsedAdvanced = parsed as Record<string, unknown>
    }
    const input: ProviderInput = {
      ...(provider ? { id: provider.id } : {}),
      agent,
      name: trimmedName,
      baseUrl: baseUrl.trim(),
      ...(clearKey ? { clearApiKey: true, apiKey: null } : keyInput ? { apiKey: keyInput } : {}),
      defaultModel: defaultModel.trim() || previewModels[0] || '',
      models: previewModels,
      ...(agent === 'pi' ? { api: api.trim() } : {}),
      ...(agent === 'opencode' ? { npm: npm.trim() } : {}),
      costMultiplier: multiplier,
      ...(advancedDirty && parsedAdvanced ? { useAdvanced: true, advancedConfig: parsedAdvanced } : {})
    }
    setError(null)
    setBusy(true)
    try {
      const r = await window.panel.saveProvider(input)
      if (!mountedRef.current) return
      if (r.ok && r.provider) {
        onSaved(r.provider)
      } else {
        setError(r.error ?? '保存失败')
      }
    } catch (e) {
      if (mountedRef.current) setError(formatIpcError(e))
    } finally {
      if (mountedRef.current) setBusy(false)
    }
  }

  return (
    <div
      className="overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onClose()
      }}
    >
      <div
        className="modal provider-editor"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <h2>{title}</h2>
        <div className="field">
          <label htmlFor="provider-editor-name">名称 *</label>
          <input
            id="provider-editor-name"
            className="input"
            type="text"
            maxLength={100}
            value={name}
            onChange={(e) => setName(e.target.value)}
            autoFocus
          />
        </div>
        <div className="field">
          <label htmlFor="provider-editor-base-url">Base URL</label>
          <input
            id="provider-editor-base-url"
            className="input"
            type="text"
            spellCheck={false}
            placeholder="https://api.example.com"
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="provider-editor-api-key">API Key</label>
          <input
            id="provider-editor-api-key"
            className="input"
            type="password"
            autoComplete="new-password"
            disabled={clearKey}
            placeholder={hasSavedKey ? '已保存（留空保持不变）' : 'API Key（可留空）'}
            value={keyInput}
            onChange={(e) => setKeyInput(e.target.value)}
          />
          {hasSavedKey && (
            <label className="row provider-check">
              <input
                type="checkbox"
                checked={clearKey}
                onChange={(e) => setClearKey(e.target.checked)}
              />{' '}
              清除已保存的 API Key
            </label>
          )}
        </div>
        <div className="field">
          <label htmlFor="provider-editor-default-model">默认模型</label>
          <input
            id="provider-editor-default-model"
            className="input"
            type="text"
            spellCheck={false}
            list="provider-editor-model-options"
            value={defaultModel}
            placeholder="留空使用模型列表第一项"
            onChange={(e) => setDefaultModel(e.target.value)}
          />
          <datalist id="provider-editor-model-options">
            {previewModels.map((m) => (
              <option key={m} value={m} />
            ))}
          </datalist>
        </div>
        <div className="field">
          <label htmlFor="provider-editor-models">模型列表</label>
          <textarea
            id="provider-editor-models"
            className="input"
            rows={3}
            spellCheck={false}
            placeholder={'每行一个模型 ID（也可用逗号分隔）'}
            value={modelsText}
            onChange={(e) => setModelsText(e.target.value)}
          />
          <div className="dim provider-models-preview">
            解析为 {previewModels.length} 个模型：{previewModels.join(', ') || '—'}
          </div>
        </div>
        {agent === 'pi' && (
          <div className="field">
            <label htmlFor="provider-editor-api">API 类型</label>
            <input
              id="provider-editor-api"
              className="input"
              type="text"
              spellCheck={false}
              list="provider-editor-api-options"
              placeholder="openai-completions"
              value={api}
              onChange={(e) => setApi(e.target.value)}
            />
            <datalist id="provider-editor-api-options">
              {PI_API_TYPES.map((t) => (
                <option key={t} value={t} />
              ))}
            </datalist>
          </div>
        )}
        {agent === 'opencode' && (
          <div className="field">
            <label htmlFor="provider-editor-npm">npm 适配器</label>
            <input
              id="provider-editor-npm"
              className="input"
              type="text"
              spellCheck={false}
              placeholder="@ai-sdk/openai-compatible"
              value={npm}
              onChange={(e) => setNpm(e.target.value)}
            />
          </div>
        )}
        <div className="field">
          <label htmlFor="provider-editor-cost">费用倍率</label>
          <input
            id="provider-editor-cost"
            className="input"
            type="number"
            step={0.1}
            min={0.01}
            max={100}
            value={costRaw}
            onChange={(e) => setCostRaw(e.target.value)}
          />
        </div>
        <details className="provider-advanced">
          <summary>高级配置（JSON）</summary>
          <div className="dim provider-advanced-note">
            底层 settings_config JSON（已脱敏：密钥显示为占位符 ••••••••；保存时占位符会还原为已保存的密钥，不会回显/提交真实密钥）。编辑后保存将以此高级配置为准，不再应用上方
            Base URL/API Key/模型列表/API 类型/npm 的修改；名称、默认模型、费用倍率仍按上方字段保存。
          </div>
          <textarea
            className="input code-area"
            spellCheck={false}
            aria-label="高级配置 JSON"
            value={advancedText}
            onChange={(e) => {
              setAdvancedText(e.target.value)
              setAdvancedDirty(true)
            }}
          />
          {advancedDirty && (
            <div className="dim provider-advanced-note">高级配置已修改，保存时将以此为准。</div>
          )}
        </details>
        {error && (
          <div className="form-error" role="alert">
            {error}
          </div>
        )}
        <div className="row provider-editor-actions">
          <button className="btn" disabled={busy} onClick={onClose}>
            取消
          </button>
          <button className="btn primary" disabled={busy} onClick={() => void save()}>
            {busy ? '保存中…' : '保存'}
          </button>
        </div>
      </div>
    </div>
  )
}
