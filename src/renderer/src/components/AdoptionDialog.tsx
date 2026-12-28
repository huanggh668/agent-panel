import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AGENT_KINDS, AGENT_META } from '../../../shared/defaults'
import type {
  AdoptDropResult,
  AgentKind,
  ExternalSessionInfo,
  ProviderSnapshot
} from '../../../shared/types'
import { formatIpcError, isImeComposing } from '../utils'

const ADOPTABLE_AGENTS = AGENT_KINDS.filter((a): a is 'claude' | 'codex' | 'pi' => a !== 'opencode')

function sessionKey(info: Pick<ExternalSessionInfo, 'agent' | 'sessionId'>): string {
  return `${info.agent}\u0000${info.sessionId}`
}

function isAdoptable(info: ExternalSessionInfo): boolean {
  return !info.active && !info.existingTaskId
}

function fmtTime(ts: number): string {
  const d = new Date(ts)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function statusText(info: ExternalSessionInfo): { text: string; tone: 'ok' | 'warn' | 'muted' } {
  if (info.existingTaskId) return { text: '已在面板', tone: 'muted' }
  if (info.active) return { text: '活跃中', tone: 'warn' }
  return { text: '可接管', tone: 'ok' }
}

export function AdoptionDialog({
  providers,
  initialDrop,
  onClose,
  onAdopted
}: {
  providers: ProviderSnapshot | null
  initialDrop?: AdoptDropResult | null
  onClose: () => void
  onAdopted: (taskId: string) => void
}): JSX.Element {
  const [sessions, setSessions] = useState<ExternalSessionInfo[]>(initialDrop?.sessions ?? [])
  const [messages, setMessages] = useState<string[]>(initialDrop?.messages ?? [])
  const [loading, setLoading] = useState(initialDrop == null)
  const [refreshing, setRefreshing] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [idleThresholdMs, setIdleThresholdMs] = useState(60_000)
  const [filter, setFilter] = useState<'all' | 'claude' | 'codex' | 'pi'>('all')
  const [selectedKey, setSelectedKey] = useState<string | null>(() => {
    const first = (initialDrop?.sessions ?? []).find(isAdoptable)
    return first ? sessionKey(first) : null
  })
  const mountedRef = useRef(true)
  const busyRef = useRef(false)
  const inFlightRef = useRef(false)
  const loadSeqRef = useRef(0)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const loadList = useCallback(async (fromRefresh: boolean): Promise<void> => {
    if (inFlightRef.current || busyRef.current) return
    inFlightRef.current = true
    const seq = ++loadSeqRef.current
    if (fromRefresh) setRefreshing(true)
    else setLoading(true)
    setLoadError(null)
    try {
      const r = await window.panel.listExternalSessions()
      if (!mountedRef.current || seq !== loadSeqRef.current) return
      setSessions(Array.isArray(r?.sessions) ? r.sessions : [])
      setMessages([])
      if (typeof r?.idleThresholdMs === 'number' && r.idleThresholdMs > 0) {
        setIdleThresholdMs(r.idleThresholdMs)
      }
      setSelectedKey((prev) =>
        prev && (r?.sessions ?? []).some((s) => sessionKey(s) === prev && isAdoptable(s)) ? prev : null
      )
    } catch (e) {
      if (mountedRef.current && seq === loadSeqRef.current) setLoadError(formatIpcError(e))
    } finally {
      if (seq === loadSeqRef.current) {
        inFlightRef.current = false
        if (mountedRef.current) {
          setLoading(false)
          setRefreshing(false)
        }
      }
    }
  }, [])

  useEffect(() => {
    if (initialDrop == null) void loadList(false)
  }, [initialDrop, loadList])

  const applyDrop = useCallback((drop: AdoptDropResult): void => {
    loadSeqRef.current += 1
    inFlightRef.current = false
    const first = drop.sessions.find(isAdoptable)
    setSessions(drop.sessions)
    setMessages(drop.messages)
    setSelectedKey(first ? sessionKey(first) : null)
    setFilter('all')
    setLoading(false)
    setRefreshing(false)
    setLoadError(null)
  }, [])

  // 弹窗已打开时再次拖入新的会话/目录/文本：同步替换列表并定位到新的候选；接管请求进行中先暂存
  const pendingDropRef = useRef<AdoptDropResult | null>(null)
  useEffect(() => {
    if (!initialDrop) return
    if (busyRef.current) {
      pendingDropRef.current = initialDrop
      return
    }
    applyDrop(initialDrop)
  }, [initialDrop, applyDrop])

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || busyRef.current) return
      if (isImeComposing({ isComposing: e.isComposing, keyCode: e.keyCode })) return
      e.stopPropagation()
      onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  const visible = useMemo(
    () => (filter === 'all' ? sessions : sessions.filter((s) => s.agent === filter)),
    [sessions, filter]
  )
  const selected = useMemo(
    () => sessions.find((s) => sessionKey(s) === selectedKey) ?? null,
    [sessions, selectedKey]
  )

  const counts = useMemo(() => {
    const map: Record<string, number> = { all: sessions.length }
    for (const a of ADOPTABLE_AGENTS) map[a] = sessions.filter((s) => s.agent === a).length
    return map
  }, [sessions])

  const handleSelect = (info: ExternalSessionInfo): void => {
    if (busyRef.current || !isAdoptable(info)) return
    setSelectedKey(sessionKey(info))
  }

  const handleBusyChange = useCallback(
    (next: boolean): void => {
      busyRef.current = next
      setBusy(next)
      if (!next && pendingDropRef.current && mountedRef.current) {
        const drop = pendingDropRef.current
        pendingDropRef.current = null
        applyDrop(drop)
      }
    },
    [applyDrop]
  )

  return (
    <div
      className="overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onClose()
      }}
    >
      <div className="modal adopt-modal" role="dialog" aria-label="接管外部会话" onMouseDown={(e) => e.stopPropagation()}>
        <div className="adopt-head">
          <div>
            <h2>接管外部会话</h2>
            <div className="dim adopt-hint">
              扫描本机 Claude / Codex / Pi 标准会话目录；可把会话文件、项目目录或会话路径/ID 直接拖入窗口。
              会话文件最近 {Math.max(1, Math.round(idleThresholdMs / 1000))} 秒内无写入才可接管，请先退出外部终端。
            </div>
          </div>
          <button
            type="button"
            className="btn"
            disabled={loading || refreshing || busy}
            onClick={() => void loadList(true)}
          >
            {refreshing ? '刷新中…' : '刷新'}
          </button>
        </div>

        {messages.length > 0 && (
          <div className="adopt-msg" role="alert">
            {messages.map((msg) => (
              <div key={msg}>{msg}</div>
            ))}
          </div>
        )}
        {loadError && <div className="form-error">{loadError}</div>}

        <div className="adopt-tabs" role="tablist" aria-label="按 Agent 筛选">
          <button
            type="button"
            role="tab"
            aria-selected={filter === 'all'}
            disabled={busy}
            className={`btn adopt-tab ${filter === 'all' ? 'primary' : ''}`}
            onClick={() => setFilter('all')}
          >
            全部 ({counts.all})
          </button>
          {ADOPTABLE_AGENTS.map((a) => (
            <button
              key={a}
              type="button"
              role="tab"
              aria-selected={filter === a}
              disabled={busy}
              className={`btn adopt-tab ${filter === a ? 'primary' : ''}`}
              onClick={() => setFilter(a)}
            >
              {AGENT_META[a].label} ({counts[a] ?? 0})
            </button>
          ))}
        </div>

        <div className="adopt-list" role="listbox" aria-label="最近外部会话">
          {loading ? (
            <div className="dim adopt-empty">正在扫描外部会话…</div>
          ) : visible.length === 0 ? (
            <div className="dim adopt-empty">
              {sessions.length === 0 ? '未发现可接管的外部会话' : '该 Agent 下没有已发现的外部会话'}
            </div>
          ) : (
            visible.map((info) => {
              const key = sessionKey(info)
              const status = statusText(info)
              const selectable = isAdoptable(info)
              const active = key === selectedKey
              return (
                <button
                  key={key}
                  type="button"
                  role="option"
                  aria-selected={active}
                  aria-disabled={!selectable || busy}
                  disabled={!selectable || busy}
                  className={`adopt-row ${active ? 'selected' : ''} ${selectable ? '' : 'disabled'}`}
                  onClick={() => handleSelect(info)}
                >
                  <span className="adopt-row-top">
                    <span className={`badge badge-${info.agent}`}>{AGENT_META[info.agent].label}</span>
                    <span className="adopt-row-title">{info.title}</span>
                    <span className={`adopt-status tone-${status.tone}`}>{status.text}</span>
                  </span>
                  <span className="adopt-row-meta">
                    <span title={info.workdir}>{info.workdir}</span>
                    <span>{fmtTime(info.updatedAt)}</span>
                  </span>
                </button>
              )
            })
          )}
        </div>

        {selected ? (
          <AdoptConfirm
            key={selectedKey}
            info={selected}
            providers={providers}
            busy={busy}
            onBusyChange={handleBusyChange}
            onAdopted={onAdopted}
          />
        ) : (
          <div className="dim adopt-select-hint">
            {sessions.length > 0 ? '选择一个可接管的会话后确认接管。' : '可通过顶栏「接管」或拖入会话来接管外部会话。'}
          </div>
        )}
      </div>
    </div>
  )
}

function AdoptConfirm({
  info,
  providers,
  busy,
  onBusyChange,
  onAdopted
}: {
  info: ExternalSessionInfo
  providers: ProviderSnapshot | null
  busy: boolean
  onBusyChange: (busy: boolean) => void
  onAdopted: (taskId: string) => void
}): JSX.Element {
  const list = useMemo(
    () => (providers?.providers ?? []).filter((p) => p.appType === info.agent),
    [providers, info.agent]
  )
  const allowsNoProvider = info.agent === 'pi'
  const defaultProviderId = useMemo(() => {
    if (allowsNoProvider) return ''
    const fromDefaults = providers?.defaults?.[info.agent as AgentKind]
    if (fromDefaults && list.some((p) => p.id === fromDefaults)) return fromDefaults
    return list.find((p) => p.isCurrent)?.id ?? list[0]?.id ?? ''
  }, [allowsNoProvider, providers, info.agent, list])

  const [title, setTitle] = useState(info.title)
  const [providerId, setProviderId] = useState(defaultProviderId)
  // Pi 外部会话的模型带旧 provider key 前缀，切到面板 Provider 时可能无法解析；留空使用 Provider 默认模型
  const [model, setModel] = useState(info.agent === 'pi' ? '' : (info.model ?? ''))
  const [error, setError] = useState<string | null>(null)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  // 若接管请求进行中因切换/关闭导致本组件卸载，必须释放父级 busy 状态，避免弹窗永久锁死
  useEffect(() => {
    return () => onBusyChange(false)
  }, [onBusyChange])

  useEffect(() => {
    if (allowsNoProvider) return
    setProviderId((cur) => (list.some((p) => p.id === cur) ? cur : defaultProviderId))
  }, [allowsNoProvider, list, defaultProviderId])

  const selectedProvider = list.find((p) => p.id === providerId)
  const modelCandidates = useMemo(
    () =>
      Array.from(
        new Set([
          ...(info.agent !== 'pi' && info.model ? [info.model] : []),
          ...(selectedProvider?.defaultModel ? [selectedProvider.defaultModel] : []),
          ...(selectedProvider?.models ?? [])
        ])
      ),
    [info.agent, info.model, selectedProvider]
  )

  const submit = async (): Promise<void> => {
    if (busy) return
    if (!allowsNoProvider && (!providerId || !list.some((p) => p.id === providerId))) {
      return setError('请选择 Provider（可到 设置 → 模型配置 中添加）')
    }
    if (allowsNoProvider && providerId && !list.some((p) => p.id === providerId)) {
      return setError('请选择 Provider（可到 设置 → 模型配置 中添加）')
    }
    setError(null)
    onBusyChange(true)
    try {
      const r = await window.panel.adoptExternalSession({
        agent: info.agent,
        sessionId: info.sessionId,
        filePath: info.filePath,
        providerId: providerId || null,
        model: model.trim() || null,
        title: title.trim() || undefined
      })
      if (!mountedRef.current) return
      if (r.ok && r.task) {
        onAdopted(r.task.id)
      } else {
        setError(r.error ?? '接管失败')
      }
    } catch (e) {
      if (mountedRef.current) setError(formatIpcError(e))
    } finally {
      if (mountedRef.current) onBusyChange(false)
    }
  }

  return (
    <div className="adopt-confirm">
      <div className="section-title">接管确认</div>
      <div className="adopt-info">
        <div className="kv">
          <span>Agent</span>
          <span>{AGENT_META[info.agent].label}</span>
        </div>
        <div className="kv">
          <span>会话 ID</span>
          <span>{info.sessionId}</span>
        </div>
        <div className="kv">
          <span>工作目录</span>
          <span>{info.workdir}</span>
        </div>
        <div className="kv">
          <span>会话文件</span>
          <span>{info.filePath}</span>
        </div>
        <div className="kv">
          <span>最后写入</span>
          <span>{fmtTime(info.updatedAt)}</span>
        </div>
      </div>
      <div className="field">
        <label htmlFor="adopt-title">任务标题</label>
        <input
          id="adopt-title"
          className="input"
          value={title}
          maxLength={60}
          disabled={busy}
          onChange={(e) => {
            setTitle(e.target.value)
            setError(null)
          }}
        />
      </div>
      <div className="field">
        <label htmlFor="adopt-provider">Provider（面板模型配置）</label>
        <select
          id="adopt-provider"
          className="input"
          value={providerId}
          disabled={busy}
          onChange={(e) => {
            setProviderId(e.target.value)
            setError(null)
          }}
        >
          {allowsNoProvider ? (
            <option value="">（使用本机默认配置）</option>
          ) : (
            list.length === 0 && <option value="">（无可用 provider，请到 设置 → 模型配置 添加）</option>
          )}
          {list.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
              {p.isCurrent ? '（当前默认）' : ''}
            </option>
          ))}
        </select>
      </div>
      <div className="field">
        <label htmlFor="adopt-model">模型（可留空用 Provider 默认）</label>
        <input
          id="adopt-model"
          className="input"
          list="adopt-model-options"
          value={model}
          disabled={busy}
          onChange={(e) => {
            setModel(e.target.value)
            setError(null)
          }}
          placeholder={selectedProvider?.defaultModel ?? selectedProvider?.models[0] ?? '留空使用默认模型'}
        />
        <datalist id="adopt-model-options">
          {modelCandidates.map((m) => (
            <option key={m} value={m} />
          ))}
        </datalist>
      </div>
      {error && <div className="form-error">{error}</div>}
      <div className="row adopt-actions">
        <span className="dim">接管后会用所选 Provider 在新终端中恢复该会话；历史用量不计入本任务。</span>
        <button type="button" className="btn primary" disabled={busy} onClick={() => void submit()}>
          {busy ? '接管中…' : '确认接管'}
        </button>
      </div>
    </div>
  )
}
