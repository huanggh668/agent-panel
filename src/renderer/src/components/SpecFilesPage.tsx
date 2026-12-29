import { useEffect, useMemo, useRef, useState } from 'react'
import type { SpecFileInfo, SpecFileScope } from '../../../shared/types'
import { formatIpcError } from '../utils'

interface Props {
  workspace: string
}

const GROUP_META: { key: SpecFileScope; label: string }[] = [
  { key: 'global', label: '全局用户级' },
  { key: 'workspace', label: '工作区根目录' },
  { key: 'project', label: '项目级（两层内）' }
]

const MAX_BYTES = 256 * 1024

function fmtSize(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KiB`
  return `${(n / (1024 * 1024)).toFixed(2)} MiB`
}

function byteLength(s: string): number {
  try {
    return new TextEncoder().encode(s).length
  } catch {
    return s.length
  }
}

export function SpecFilesPage({ workspace }: Props): JSX.Element {
  const [list, setList] = useState<SpecFileInfo[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [content, setContent] = useState('')
  const [original, setOriginal] = useState('')
  const [listLoading, setListLoading] = useState(true)
  const [fileLoading, setFileLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const tokenRef = useRef(0)

  const dirty = selectedId !== null && content !== original
  const selected = useMemo(() => list.find((f) => f.id === selectedId) ?? null, [list, selectedId])

  const readIntoEditor = async (ws: string, file: SpecFileInfo, token: number): Promise<void> => {
    setFileLoading(true)
    setError(null)
    try {
      const r = await window.panel.readSpecFile(ws, file.path)
      if (token !== tokenRef.current) return
      if (r.ok) {
        const text = r.content ?? ''
        setContent(text)
        setOriginal(text)
      } else {
        setError(r.error ?? '读取失败')
        setContent('')
        setOriginal('')
      }
    } catch (e) {
      if (token !== tokenRef.current) return
      setError(formatIpcError(e))
      setContent('')
      setOriginal('')
    } finally {
      if (token === tokenRef.current) setFileLoading(false)
    }
  }

  useEffect(() => {
    let cancelled = false
    const token = ++tokenRef.current
    setListLoading(true)
    setError(null)
    setMessage(null)
    setSelectedId(null)
    setContent('')
    setOriginal('')
    setFileLoading(false)
    void window.panel
      .listSpecFiles(workspace)
      .then((items) => {
        if (cancelled || token !== tokenRef.current) return
        const safe = Array.isArray(items) ? items : []
        setList(safe)
        const first = safe[0]
        if (first) {
          setSelectedId(first.id)
          void readIntoEditor(workspace, first, token)
        }
      })
      .catch((e) => {
        if (cancelled || token !== tokenRef.current) return
        setList([])
        setError(formatIpcError(e))
      })
      .finally(() => {
        if (!cancelled && token === tokenRef.current) setListLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [workspace])

  const selectFile = async (file: SpecFileInfo): Promise<void> => {
    if (file.id === selectedId) return
    if (dirty && !window.confirm('当前文件有未保存修改，确定放弃并切换？')) return
    const token = ++tokenRef.current
    setSelectedId(file.id)
    setMessage(null)
    setContent('')
    setOriginal('')
    await readIntoEditor(workspace, file, token)
  }

  const reloadList = async (): Promise<void> => {
    try {
      const items = await window.panel.listSpecFiles(workspace)
      if (Array.isArray(items)) setList(items)
    } catch {
      // 列表刷新失败不覆盖已保存结果
    }
  }

  const save = async (): Promise<void> => {
    if (!selected || saving || fileLoading) return
    setSaving(true)
    setError(null)
    setMessage(null)
    try {
      const res = await window.panel.saveSpecFile(workspace, selected.path, content)
      if (!res.ok) {
        setError(res.error ?? '保存失败')
        return
      }
      const normalized = content.replace(/^\uFEFF/, '')
      setContent(normalized)
      setOriginal(normalized)
      const time = new Date(res.savedAt ?? Date.now()).toLocaleTimeString()
      setMessage(res.backupPath ? `已保存（原文件已备份） · ${time}` : `已保存 · ${time}`)
      await reloadList()
    } catch (e) {
      setError(formatIpcError(e))
    } finally {
      setSaving(false)
    }
  }

  const bytes = byteLength(content)
  const overLimit = bytes > MAX_BYTES

  return (
    <div className="page-scroll specs-page">
      <div className="page-head">
        <div>
          <h1 className="page-title">规范文件</h1>
          <div className="page-sub">
            管理全局与工作区的 CLAUDE.md / AGENTS.md；全局文件保存前备份到数据目录，写入采用原子替换。
          </div>
        </div>
      </div>
      {!workspace && <div className="page-hint">当前未选择工作区，仅显示全局用户级规范文件。</div>}
      {error && <div className="page-error">{error}</div>}

      <div className="specs-layout">
        <section className="specs-list-pane">
          {listLoading && list.length === 0 && <div className="dim specs-empty">加载中…</div>}
          {GROUP_META.map((g) => {
            const items = list.filter((f) => f.scope === g.key)
            if (items.length === 0) return null
            return (
              <div key={g.key} className="spec-group">
                <div className="spec-group-title">{g.label}</div>
                {items.map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    className={`spec-row ${selectedId === f.id ? 'active' : ''}`}
                    onClick={() => void selectFile(f)}
                  >
                    <div className="spec-row-top">
                      <span className="spec-row-name">{f.fileName}</span>
                      {!f.exists && <span className="spec-badge new">未创建</span>}
                      {f.exists && f.sizeBytes > 0 && <span className="spec-badge">{fmtSize(f.sizeBytes)}</span>}
                    </div>
                    <div className="spec-row-desc">{f.description}</div>
                    <div className="spec-row-path" title={f.path}>
                      {f.path}
                    </div>
                    {f.exists && f.updatedAt != null && (
                      <div className="spec-row-time">{new Date(f.updatedAt).toLocaleString()}</div>
                    )}
                  </button>
                ))}
              </div>
            )
          })}
          {!listLoading && list.length === 0 && <div className="dim specs-empty">没有可管理的规范文件</div>}
        </section>

        <section className="specs-editor-pane">
          {!selected ? (
            <div className="specs-empty-editor dim">选择左侧文件开始编辑</div>
          ) : (
            <>
              <div className="specs-editor-head">
                <div className="specs-editor-info">
                  <div className="specs-editor-name">
                    <b>{selected.fileName}</b>
                    <span className="spec-scope-pill">{selected.description}</span>
                    {!selected.exists && <span className="spec-badge new">未创建（保存后创建）</span>}
                  </div>
                  <div className="specs-editor-path" title={selected.path}>
                    {selected.path}
                  </div>
                </div>
                <div className="specs-editor-actions">
                  <span className={`specs-dirty ${dirty ? 'dirty' : ''}`}>
                    {dirty ? '● 有未保存修改' : message ? message : '已同步'}
                  </span>
                  <button
                    type="button"
                    className="btn sm"
                    disabled={!dirty || saving || fileLoading}
                    onClick={() => setContent(original)}
                  >
                    重置
                  </button>
                  <button
                    type="button"
                    className="btn sm primary"
                    disabled={!dirty || saving || fileLoading || overLimit}
                    onClick={() => void save()}
                  >
                    {saving ? '保存中…' : '保存'}
                  </button>
                </div>
              </div>
              <textarea
                className="input specs-textarea"
                spellCheck={false}
                disabled={fileLoading}
                placeholder="在此编辑规范文件内容…（保存后写入原文件）"
                value={content}
                onChange={(e) => {
                  setContent(e.target.value)
                  setMessage(null)
                }}
              />
              <div className="specs-editor-foot">
                <span className={overLimit ? 'specs-over' : ''}>
                  {fmtSize(bytes)} / 256 KiB（UTF-8 无 BOM）
                </span>
                {selected.exists && selected.sizeBytes > 0 && <span>原文件 {fmtSize(selected.sizeBytes)}</span>}
                {fileLoading && <span>读取中…</span>}
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  )
}
