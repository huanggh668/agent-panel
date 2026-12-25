import { useEffect, useRef, useState } from 'react'
import { AGENT_KINDS, AGENT_META } from '../../../shared/defaults'
import type { AgentKind, AppSettings, ProviderSnapshot } from '../../../shared/types'
import { formatIpcError, isImeComposing } from '../utils'

// 与主进程 validation.ts 的 MAX_PROMPT_LENGTH 保持一致
const MAX_PROMPT_LENGTH = 20_000

export function NewTaskDialog({
  providers,
  settings,
  onClose,
  onCreated
}: {
  providers: ProviderSnapshot | null
  settings: AppSettings | null
  onClose: () => void
  onCreated: () => void
}): JSX.Element {
  const [agent, setAgent] = useState<AgentKind>('claude')
  const [providerId, setProviderId] = useState('')
  const [model, setModel] = useState('')
  const [workdir, setWorkdir] = useState(settings?.recentWorkdirs[0] ?? '')
  const [prompt, setPrompt] = useState('')
  const [batch, setBatch] = useState(false)
  const [runNow, setRunNow] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  // 用户手动修改过工作目录后，settings 晚到或变化时不再覆盖
  const workdirTouchedRef = useRef(false)
  // 弹窗被强制关闭卸载后，在途的异步续体不得再调用 onCreated 或 setState
  const mountedRef = useRef(true)

  const list = (providers?.providers ?? []).filter((p) => p.appType === agent)
  const allowsNoProvider = !AGENT_META[agent].supportsDefaultSwitch
  const recentWorkdirs = settings?.recentWorkdirs ?? []

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    const nextList = (providers?.providers ?? []).filter((p) => p.appType === agent)
    const fallback = AGENT_META[agent].supportsDefaultSwitch
      ? providers?.defaults[agent] ?? nextList[0]?.id ?? ''
      : providers?.defaults[agent] ?? ''
    setProviderId((cur) => (nextList.some((p) => p.id === cur) ? cur : fallback))
  }, [agent, providers])

  useEffect(() => {
    if (workdirTouchedRef.current || workdir) return
    const first = settings?.recentWorkdirs[0]
    if (first) setWorkdir(first)
  }, [settings, workdir])

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || busy) return
      if (isImeComposing({ isComposing: e.isComposing, keyCode: e.keyCode })) return
      onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [busy, onClose])

  const selected = list.find((p) => p.id === providerId)
  const promptCount = (batch ? prompt.split('\n') : [prompt]).map((s) => s.trim()).filter(Boolean).length

  const submit = async (): Promise<void> => {
    const prompts = (batch ? prompt.split('\n') : [prompt]).map((s) => s.trim()).filter(Boolean)
    if (!workdir.trim()) return setError('请填写工作目录')
    if (allowsNoProvider) {
      if (providerId && !list.some((p) => p.id === providerId)) return setError('请选择 Provider')
    } else if (!providerId || !list.some((p) => p.id === providerId)) {
      return setError('请选择 Provider')
    }
    if (prompts.length === 0) return setError('请填写 prompt')
    if (prompts.length > 100) return setError('一次最多创建 100 条任务')
    for (let i = 0; i < prompts.length; i++) {
      if (prompts[i].length > MAX_PROMPT_LENGTH) {
        return setError(
          batch
            ? `第 ${i + 1} 条 prompt 超过 ${MAX_PROMPT_LENGTH} 字`
            : `prompt 超过 ${MAX_PROMPT_LENGTH} 字`
        )
      }
    }
    setError(null)
    setBusy(true)
    try {
      await window.panel.createTasks(
        prompts.map((p) => ({
          prompt: p,
          workdir: workdir.trim(),
          agent,
          providerId,
          model: model.trim() || undefined,
          runNow
        }))
      )
      if (mountedRef.current) onCreated()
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
      <div className="modal" onMouseDown={(e) => e.stopPropagation()}>
        <h2>新建任务</h2>
        <div className="field">
          <label>Agent</label>
          <div className="row">
            {AGENT_KINDS.map((a) => (
              <button
                key={a}
                className={`btn ${agent === a ? 'primary' : ''}`}
                onClick={() => {
                  if (a === agent) return
                  setAgent(a)
                  setModel('')
                  setError(null)
                }}
              >
                {AGENT_META[a].label}
              </button>
            ))}
            <button
              className="btn"
              style={{ marginLeft: 'auto' }}
              disabled={refreshing}
              onClick={async () => {
                setRefreshing(true)
                setError(null)
                try {
                  await window.panel.refreshProviders()
                } catch (e) {
                  if (mountedRef.current) setError(formatIpcError(e))
                } finally {
                  if (mountedRef.current) setRefreshing(false)
                }
              }}
            >
              {refreshing ? '刷新中…' : '刷新配置'}
            </button>
          </div>
        </div>
        <div className="field">
          <label>Provider（来自 cc-switch）</label>
          <select
            className="input"
            value={providerId}
            onChange={(e) => {
              setProviderId(e.target.value)
              setModel('')
              setError(null)
            }}
          >
            {allowsNoProvider ? (
              <option value="">（使用本机默认配置）</option>
            ) : (
              list.length === 0 && <option value="">（无可用 provider）</option>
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
          <label>模型（可留空用 provider 默认）</label>
          <input
            className="input"
            list="model-options"
            value={model}
            onChange={(e) => {
              setModel(e.target.value)
              setError(null)
            }}
            placeholder={
              selected?.models[0] ?? (allowsNoProvider ? '留空使用默认模型' : '')
            }
          />
          <datalist id="model-options">
            {(selected?.models ?? []).map((m) => (
              <option key={m} value={m} />
            ))}
          </datalist>
        </div>
        <div className="field">
          <label>工作目录</label>
          <div className="row">
            <input
              className="input"
              style={{ flex: 1 }}
              value={workdir}
              onChange={(e) => {
                workdirTouchedRef.current = true
                setWorkdir(e.target.value)
                setError(null)
              }}
              placeholder={'C:\\Projects\\my-app'}
            />
            <button
              className="btn"
              onClick={async () => {
                try {
                  const d = await window.panel.pickDirectory()
                  if (d && mountedRef.current) {
                    workdirTouchedRef.current = true
                    setWorkdir(d)
                    setError(null)
                  }
                } catch (e) {
                  if (mountedRef.current) setError(formatIpcError(e))
                }
              }}
            >
              浏览…
            </button>
          </div>
          {recentWorkdirs.length > 0 && (
            <div className="row" style={{ flexWrap: 'wrap' }}>
              {recentWorkdirs.slice(0, 5).map((d) => {
                const label = d.split(/[\\/]/).filter(Boolean).pop() ?? d
                return (
                  <button
                    key={d}
                    className="btn"
                    title={d}
                    onClick={() => {
                      workdirTouchedRef.current = true
                      setWorkdir(d)
                      setError(null)
                    }}
                  >
                    {label}
                  </button>
                )
              })}
            </div>
          )}
        </div>
        <div className="field">
          <label className="row">
            <input type="checkbox" checked={batch} onChange={(e) => setBatch(e.target.checked)} /> 批量模式（每行一条
            prompt，各生成一个任务）
          </label>
          <textarea
            className="input"
            value={prompt}
            onChange={(e) => {
              setPrompt(e.target.value)
              setError(null)
            }}
            placeholder={batch ? '每条 prompt 一行…' : '描述要交给 agent 完成的任务…'}
            autoFocus
          />
        </div>
        <label className="row dim">
          <input type="checkbox" checked={runNow} onChange={(e) => setRunNow(e.target.checked)} /> 立即运行（插到队首并立即尝试调度）
        </label>
        {error && <div style={{ color: 'var(--danger-text)', marginTop: 8 }}>{error}</div>}
        <div className="row" style={{ justifyContent: 'flex-end', marginTop: 14 }}>
          <button className="btn" disabled={busy} onClick={onClose}>
            取消
          </button>
          <button className="btn primary" disabled={busy} onClick={() => void submit()}>
            {batch ? `创建 ${promptCount} 个任务` : '创建任务'}
          </button>
        </div>
      </div>
    </div>
  )
}
