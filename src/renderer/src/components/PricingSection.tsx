import { useCallback, useEffect, useRef, useState } from 'react'
import type { ModelPriceInput, ModelPriceRow } from '../../../shared/types'
import { formatIpcError } from '../utils'

const MAX_VISIBLE_ROWS = 100

interface Feedback {
  ok: boolean
  text: string
}

interface PriceFormState {
  modelId: string
  isEdit: boolean
  input: string
  output: string
  cacheRead: string
  cacheCreation: string
}

function parseNonNegative(raw: string): number | null {
  const trimmed = raw.trim()
  if (trimmed === '') return null
  const n = Number(trimmed)
  return Number.isFinite(n) && n >= 0 ? n : null
}

const EMPTY_FORM: PriceFormState = {
  modelId: '',
  isEdit: false,
  input: '',
  output: '',
  cacheRead: '',
  cacheCreation: ''
}

export function PricingSection(): JSX.Element {
  const [rows, setRows] = useState<ModelPriceRow[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [form, setForm] = useState<PriceFormState | null>(null)
  const [msg, setMsg] = useState<Feedback | null>(null)
  const [busy, setBusy] = useState(false)

  const mountedRef = useRef(true)
  const loadSeqRef = useRef(0)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const load = useCallback(async (): Promise<void> => {
    const seq = ++loadSeqRef.current
    setLoading(true)
    setLoadError(null)
    try {
      const list = await window.panel.listModelPrices()
      if (!mountedRef.current || loadSeqRef.current !== seq) return
      setRows(Array.isArray(list) ? list : [])
    } catch (e) {
      if (!mountedRef.current || loadSeqRef.current !== seq) return
      setLoadError(formatIpcError(e))
    } finally {
      if (mountedRef.current && loadSeqRef.current === seq) setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const trimmedQuery = query.trim().toLowerCase()
  const filtered = trimmedQuery
    ? rows.filter((r) => r.modelId.toLowerCase().includes(trimmedQuery))
    : rows
  const visible = filtered.slice(0, MAX_VISIBLE_ROWS)

  const setField = (key: 'modelId' | 'input' | 'output' | 'cacheRead' | 'cacheCreation', value: string): void => {
    setForm((f) => (f ? { ...f, [key]: value } : f))
  }

  const openCreate = (): void => {
    setForm({ ...EMPTY_FORM })
    setMsg(null)
  }

  const openEdit = (row: ModelPriceRow): void => {
    setForm({
      modelId: row.modelId,
      isEdit: true,
      input: String(row.inputPerMillion),
      output: String(row.outputPerMillion),
      cacheRead: String(row.cacheReadPerMillion),
      cacheCreation: String(row.cacheCreationPerMillion)
    })
    setMsg(null)
  }

  const save = async (): Promise<void> => {
    if (!form || busy) return
    const modelId = form.modelId.trim()
    if (!form.isEdit && !modelId) {
      setMsg({ ok: false, text: '请输入模型 ID' })
      return
    }
    const inputVal = parseNonNegative(form.input)
    if (inputVal === null) {
      setMsg({ ok: false, text: '输入单价必须为不小于 0 的数字' })
      return
    }
    const outputVal = parseNonNegative(form.output)
    if (outputVal === null) {
      setMsg({ ok: false, text: '输出单价必须为不小于 0 的数字' })
      return
    }
    let cacheReadVal = 0
    if (form.cacheRead.trim() !== '') {
      const parsed = parseNonNegative(form.cacheRead)
      if (parsed === null) {
        setMsg({ ok: false, text: '缓存读单价必须为不小于 0 的数字' })
        return
      }
      cacheReadVal = parsed
    }
    let cacheCreationVal = 0
    if (form.cacheCreation.trim() !== '') {
      const parsed = parseNonNegative(form.cacheCreation)
      if (parsed === null) {
        setMsg({ ok: false, text: '缓存写单价必须为不小于 0 的数字' })
        return
      }
      cacheCreationVal = parsed
    }
    const payload: ModelPriceInput = {
      modelId,
      inputPerMillion: inputVal,
      outputPerMillion: outputVal,
      cacheReadPerMillion: cacheReadVal,
      cacheCreationPerMillion: cacheCreationVal
    }
    setMsg(null)
    setBusy(true)
    try {
      const r = await window.panel.saveModelPrice(payload)
      if (!mountedRef.current) return
      if (!r.ok) {
        setMsg({ ok: false, text: r.error ?? '保存失败' })
        return
      }
      setForm(null)
      setMsg({ ok: true, text: '已保存，已有任务费用已按新价格重算' })
      await load()
    } catch (e) {
      if (mountedRef.current) setMsg({ ok: false, text: formatIpcError(e) })
    } finally {
      if (mountedRef.current) setBusy(false)
    }
  }

  const remove = async (modelId: string): Promise<void> => {
    if (busy) return
    if (!window.confirm(`确定删除模型「${modelId}」的价格？`)) return
    setMsg(null)
    setBusy(true)
    try {
      const r = await window.panel.deleteModelPrice(modelId)
      if (!mountedRef.current) return
      if (!r.ok) {
        setMsg({ ok: false, text: r.error ?? '删除失败' })
        return
      }
      setForm((f) => (f && f.modelId === modelId ? null : f))
      setMsg({ ok: true, text: `已删除模型「${modelId}」的价格` })
      await load()
    } catch (e) {
      if (mountedRef.current) setMsg({ ok: false, text: formatIpcError(e) })
    } finally {
      if (mountedRef.current) setBusy(false)
    }
  }

  return (
    <div className="pricing-section">
      <div className="section-title-row">
        <span className="section-title">模型价格（每百万 token，USD）</span>
        <button className="btn" disabled={busy} onClick={openCreate}>
          新增价格
        </button>
      </div>
      <div className="row pricing-toolbar">
        <input
          className="input"
          style={{ flex: 1, minWidth: 0 }}
          type="text"
          spellCheck={false}
          placeholder="搜索模型 ID…"
          aria-label="搜索模型 ID"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      {form && (
        <div className="price-form">
          <div className="price-form-grid">
            <div className="field">
              <label htmlFor="price-form-model-id">模型 ID</label>
              <input
                id="price-form-model-id"
                className="input"
                type="text"
                spellCheck={false}
                disabled={form.isEdit || busy}
                placeholder="例如 claude-sonnet-4-5"
                value={form.modelId}
                onChange={(e) => setField('modelId', e.target.value)}
                autoFocus={!form.isEdit}
              />
            </div>
            <div className="field">
              <label htmlFor="price-form-input">输入单价</label>
              <input
                id="price-form-input"
                className="input"
                type="number"
                min={0}
                step="any"
                disabled={busy}
                value={form.input}
                onChange={(e) => setField('input', e.target.value)}
                autoFocus={form.isEdit}
              />
            </div>
            <div className="field">
              <label htmlFor="price-form-output">输出单价</label>
              <input
                id="price-form-output"
                className="input"
                type="number"
                min={0}
                step="any"
                disabled={busy}
                value={form.output}
                onChange={(e) => setField('output', e.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="price-form-cache-read">缓存读单价</label>
              <input
                id="price-form-cache-read"
                className="input"
                type="number"
                min={0}
                step="any"
                disabled={busy}
                placeholder="留空按 0"
                value={form.cacheRead}
                onChange={(e) => setField('cacheRead', e.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="price-form-cache-creation">缓存写单价</label>
              <input
                id="price-form-cache-creation"
                className="input"
                type="number"
                min={0}
                step="any"
                disabled={busy}
                placeholder="留空按 0"
                value={form.cacheCreation}
                onChange={(e) => setField('cacheCreation', e.target.value)}
              />
            </div>
          </div>
          <div className="row price-form-actions">
            <button className="btn" disabled={busy} onClick={() => setForm(null)}>
              取消
            </button>
            <button className="btn primary" disabled={busy} onClick={() => void save()}>
              {busy ? '保存中…' : '保存'}
            </button>
          </div>
        </div>
      )}
      {msg && (
        <div
          className="price-msg"
          style={{ color: msg.ok ? 'var(--success)' : 'var(--danger-text)' }}
          role={msg.ok ? undefined : 'alert'}
        >
          {msg.text}
        </div>
      )}
      {loadError && (
        <div className="price-load-error">
          <span style={{ color: 'var(--danger-text)' }} role="alert">
            加载模型价格失败：{loadError}
          </span>
          <button className="btn" disabled={loading} onClick={() => void load()}>
            {loading ? '重试中…' : '重试'}
          </button>
        </div>
      )}
      {loading && rows.length === 0 ? (
        <div className="dim">加载中…</div>
      ) : loadError && rows.length === 0 ? null : filtered.length === 0 ? (
        <div className="dim">{rows.length === 0 ? '（暂无模型价格）' : '（未找到匹配的模型）'}</div>
      ) : (
        <>
          {filtered.length > MAX_VISIBLE_ROWS && (
            <div className="dim price-hint">共 {filtered.length} 条，输入搜索缩小范围</div>
          )}
          <div className="price-list">
            {visible.map((r) => (
              <div key={r.modelId} className="price-row">
                <div className="price-row-main">
                  <b>{r.modelId}</b>
                  <div className="dim">
                    {`入 $${r.inputPerMillion} · 出 $${r.outputPerMillion} · 缓存读 $${r.cacheReadPerMillion} · 缓存写 $${r.cacheCreationPerMillion}`}
                  </div>
                </div>
                <div className="provider-actions">
                  <button className="btn" disabled={busy} onClick={() => openEdit(r)}>
                    编辑
                  </button>
                  <button className="btn danger" disabled={busy} onClick={() => void remove(r.modelId)}>
                    删除
                  </button>
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  )
}
