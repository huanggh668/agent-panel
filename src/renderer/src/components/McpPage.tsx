import { useCallback, useEffect, useState } from 'react'
import type { McpListResult, McpServerInfo, McpServerInput, McpServerType } from '../../../shared/types'
import { PROVIDER_SECRET_MASK } from '../../../shared/defaults'
import { formatIpcError } from '../utils'

interface EditorState {
  original?: McpServerInfo
  name: string
  type: 'stdio' | 'http' | 'sse'
  command: string
  argsText: string
  url: string
  cwd: string
  envText: string
  envClear: boolean
  saving: boolean
  error: string | null
}

const TYPE_LABEL: Record<McpServerType, string> = {
  stdio: 'stdio',
  http: 'http',
  sse: 'sse',
  unknown: 'unknown'
}

export function McpPage(): JSX.Element {
  const [result, setResult] = useState<McpListResult | null>(null)
  const [loading, setLoading] = useState(true)
  const [busyName, setBusyName] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [editor, setEditor] = useState<EditorState | null>(null)

  const load = useCallback(async (showSpinner = true): Promise<void> => {
    if (showSpinner) setLoading(true)
    try {
      const res = await window.panel.listMcpServers()
      setResult(res)
      if (!res.ok) setError(res.error ?? '读取 MCP 配置失败')
    } catch (e) {
      setResult({ ok: false, error: formatIpcError(e), servers: [] })
      setError(formatIpcError(e))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    if (!editor) return
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || editor.saving) return
      e.stopPropagation()
      setEditor(null)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [editor])

  const servers = result?.servers ?? []
  const enabledCount = servers.filter((s) => s.enabled).length

  const toggle = async (s: McpServerInfo): Promise<void> => {
    if (busyName) return
    setBusyName(s.name)
    setError(null)
    setMessage(null)
    try {
      const r = await window.panel.toggleMcpServer(s.name, !s.enabled)
      if (!r.ok) setError(r.error ?? '操作失败')
      else {
        setMessage(s.enabled ? `已停用 ${s.name}（配置暂存到面板数据库）` : `已启用 ${s.name}`)
        await load(false)
      }
    } catch (e) {
      setError(formatIpcError(e))
    } finally {
      setBusyName(null)
    }
  }

  const remove = async (s: McpServerInfo): Promise<void> => {
    if (busyName) return
    if (!window.confirm(`确定删除 MCP 服务「${s.name}」？\n将从 ~/.claude.json 或停用暂存中移除。`)) return
    setBusyName(s.name)
    setError(null)
    setMessage(null)
    try {
      const r = await window.panel.deleteMcpServer(s.name)
      if (!r.ok) setError(r.error ?? '删除失败')
      else {
        setMessage(`已删除 ${s.name}`)
        await load(false)
      }
    } catch (e) {
      setError(formatIpcError(e))
    } finally {
      setBusyName(null)
    }
  }

  const openAdd = (): void => {
    setEditor({
      name: '',
      type: 'stdio',
      command: '',
      argsText: '',
      url: '',
      cwd: '',
      envText: '',
      envClear: false,
      saving: false,
      error: null
    })
  }

  const openEdit = (s: McpServerInfo): void => {
    setEditor({
      original: s,
      name: s.name,
      type: s.type === 'unknown' ? 'stdio' : s.type,
      command: s.command ?? '',
      argsText: s.args.join('\n'),
      url: s.url ?? '',
      cwd: s.cwd ?? '',
      envText: '',
      envClear: false,
      saving: false,
      error: null
    })
  }

  const saveEditor = async (): Promise<void> => {
    if (!editor || editor.saving) return
    const base: McpServerInput = {
      originalName: editor.original?.name,
      name: editor.name.trim(),
      type: editor.type,
      envText: editor.envText,
      envClear: editor.envClear
    }
    if (editor.type === 'stdio') {
      base.command = editor.command.trim()
      base.args = editor.argsText
        .split(/\r?\n/)
        .map((x) => x.trim())
        .filter((x) => x.length > 0)
      if (editor.cwd.trim()) base.cwd = editor.cwd.trim()
    } else {
      base.url = editor.url.trim()
    }
    setEditor((cur) => (cur ? { ...cur, saving: true, error: null } : cur))
    try {
      const r = await window.panel.saveMcpServer(base)
      if (!r.ok) {
        setEditor((cur) => (cur ? { ...cur, saving: false, error: r.error ?? '保存失败' } : cur))
        return
      }
      const wasEdit = !!editor.original
      setEditor(null)
      setError(null)
      setMessage(wasEdit ? `已更新 ${base.name}` : `已添加 ${base.name}`)
      await load(false)
    } catch (e) {
      const msg = formatIpcError(e)
      setEditor((cur) => (cur ? { ...cur, saving: false, error: msg } : cur))
    }
  }

  return (
    <div className="page-scroll mcp-page">
      <div className="page-head">
        <div>
          <h1 className="page-title">MCP</h1>
          <div className="page-sub">
            管理 Claude Code 的 MCP 服务（~/.claude.json 的 mcpServers）；停用配置暂存到面板，写入前自动备份为 ~/.claude.json.bak。
          </div>
        </div>
        <div className="row">
          <button type="button" className="btn" disabled={loading} onClick={() => void load()}>
            {loading ? '刷新中…' : '刷新'}
          </button>
          <button type="button" className="btn primary" onClick={openAdd}>
            ＋ 添加服务
          </button>
        </div>
      </div>

      <div className="mcp-stats">
        <span className="mcp-stat-pill">
          <b>{enabledCount}</b> / {servers.length} 已启用
        </span>
        <span className="dim">环境变量/请求头的值不会回传到界面，仅显示键名</span>
      </div>
      {error && <div className="page-error">{error}</div>}
      {message && <div className="page-success">{message}</div>}

      {loading && servers.length === 0 && <div className="dim specs-empty">加载中…</div>}
      {!loading && servers.length === 0 && !error && (
        <div className="ov-empty small">
          <div className="empty-desc">未在 ~/.claude.json 中配置 MCP 服务</div>
          <button type="button" className="btn primary" onClick={openAdd}>
            ＋ 添加服务
          </button>
        </div>
      )}

      <div className="mcp-grid">
        {servers.map((s) => {
          const busy = busyName === s.name
          return (
            <div key={s.name} className={`mcp-card ${s.enabled ? '' : 'disabled'}`}>
              <div className="mcp-card-head">
                <span className={`status-pill mcp-status ${s.enabled ? 'enabled' : 'off'}`}>
                  <span
                    className="status-dot"
                    style={{ background: s.enabled ? 'var(--success)' : 'var(--text-dim)' }}
                  />
                  {s.enabled ? '已启用' : '已停用'}
                </span>
                <b className="mcp-name" title={s.name}>
                  {s.name}
                </b>
                <span className="mcp-type">{TYPE_LABEL[s.type] ?? s.type}</span>
                <span className="dim mcp-source" title="配置文件来源">
                  {s.source}
                </span>
              </div>
              <div className="mcp-card-body">
                {s.type === 'stdio' || s.type === 'unknown' ? (
                  <div className="mcp-line" title={[s.command, ...s.args].filter(Boolean).join(' ')}>
                    <span className="mcp-key">命令</span>
                    <code>{s.command ?? '—'}</code>
                    {s.args.length > 0 && <code className="mcp-args"> {s.args.join(' ')}</code>}
                  </div>
                ) : (
                  <div className="mcp-line" title={s.url ?? ''}>
                    <span className="mcp-key">URL</span>
                    <code>{s.url ?? '—'}</code>
                  </div>
                )}
                {s.cwd && (
                  <div className="mcp-line" title={s.cwd}>
                    <span className="mcp-key">目录</span>
                    <span className="mcp-val">{s.cwd}</span>
                  </div>
                )}
                <div className="mcp-line">
                  <span className="mcp-key">环境变量/请求头</span>
                  {s.envKeys.length === 0 ? (
                    <span className="dim">无</span>
                  ) : (
                    <span className="mcp-env-keys">
                      {s.envKeys.map((k) => (
                        <span key={k} className="env-chip">
                          {k}
                        </span>
                      ))}
                    </span>
                  )}
                </div>
              </div>
              <div className="mcp-card-actions">
                <button type="button" className="btn sm" disabled={busy} onClick={() => void toggle(s)}>
                  {busy ? '处理中…' : s.enabled ? '停用' : '启用'}
                </button>
                <button type="button" className="btn sm" disabled={busy} onClick={() => openEdit(s)}>
                  编辑
                </button>
                <button type="button" className="btn sm danger" disabled={busy} onClick={() => void remove(s)}>
                  删除
                </button>
              </div>
            </div>
          )
        })}
      </div>

      {editor && (
        <div
          className="overlay"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !editor.saving) setEditor(null)
          }}
        >
          <div className="modal mcp-modal" onMouseDown={(e) => e.stopPropagation()}>
            <h2>{editor.original ? `编辑 MCP 服务 · ${editor.original.name}` : '添加 MCP 服务'}</h2>
            <div className="field">
              <label>名称（字母、数字、点、下划线、连字符，1-64 字符）</label>
              <input
                className="input"
                value={editor.name}
                maxLength={64}
                spellCheck={false}
                placeholder="例如 filesystem"
                onChange={(e) => setEditor({ ...editor, name: e.target.value })}
              />
            </div>
            <div className="field">
              <label>类型</label>
              <select
                className="input"
                value={editor.type}
                onChange={(e) => setEditor({ ...editor, type: e.target.value as EditorState['type'] })}
              >
                <option value="stdio">stdio（本地命令）</option>
                <option value="http">http（远程 HTTP）</option>
                <option value="sse">sse（远程 SSE）</option>
              </select>
            </div>
            {editor.type === 'stdio' ? (
              <>
                <div className="field">
                  <label>命令 command</label>
                  <input
                    className="input"
                    value={editor.command}
                    spellCheck={false}
                    placeholder="例如 npx 或 node"
                    onChange={(e) => setEditor({ ...editor, command: e.target.value })}
                  />
                </div>
                <div className="field">
                  <label>参数 args（每行一个参数）</label>
                  <textarea
                    className="input code-area mcp-textarea"
                    spellCheck={false}
                    value={editor.argsText}
                    placeholder={'-y\n@modelcontextprotocol/server-filesystem\nC:\\workspace'}
                    onChange={(e) => setEditor({ ...editor, argsText: e.target.value })}
                  />
                </div>
                <div className="field">
                  <label>工作目录 cwd（可选）</label>
                  <input
                    className="input"
                    value={editor.cwd}
                    spellCheck={false}
                    placeholder="例如 C:\\workspace"
                    onChange={(e) => setEditor({ ...editor, cwd: e.target.value })}
                  />
                </div>
              </>
            ) : (
              <div className="field">
                <label>URL（http(s):// 开头）</label>
                <input
                  className="input"
                  value={editor.url}
                  spellCheck={false}
                  placeholder="https://example.com/mcp"
                  onChange={(e) => setEditor({ ...editor, url: e.target.value })}
                />
              </div>
            )}
            <div className="field">
              <label>{editor.type === 'stdio' ? '环境变量（每行 KEY=VALUE）' : '请求头（每行 KEY=VALUE）'}</label>
              <textarea
                className="input code-area mcp-textarea"
                spellCheck={false}
                value={editor.envText}
                placeholder={
                  editor.original && editor.original.envKeys.length > 0
                    ? `留空保留已有 ${editor.original.envKeys.join(', ')}；值填 ${PROVIDER_SECRET_MASK} 或留空也可保留原值`
                    : '每行 KEY=VALUE，例如 API_KEY=...'
                }
                onChange={(e) => setEditor({ ...editor, envText: e.target.value, envClear: false })}
              />
            </div>
            {editor.original && editor.original.envKeys.length > 0 && (
              <label className="row mcp-clear-row">
                <input
                  type="checkbox"
                  checked={editor.envClear}
                  onChange={(e) =>
                    setEditor({ ...editor, envClear: e.target.checked, envText: e.target.checked ? '' : editor.envText })
                  }
                />
                清空已有{editor.type === 'stdio' ? '环境变量' : '请求头'}（{editor.original.envKeys.join(', ')}）
              </label>
            )}
            <div className="dim mcp-modal-hint">
              已有值不会显示在界面中；保存时若值留空或为占位符 {PROVIDER_SECRET_MASK} 将保留原值。
            </div>
            {editor.error && <div className="form-error">{editor.error}</div>}
            <div className="row" style={{ justifyContent: 'flex-end', marginTop: 14 }}>
              <button type="button" className="btn" disabled={editor.saving} onClick={() => setEditor(null)}>
                取消
              </button>
              <button type="button" className="btn primary" disabled={editor.saving} onClick={() => void saveEditor()}>
                {editor.saving ? '保存中…' : '保存'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
