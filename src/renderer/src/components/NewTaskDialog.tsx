import { useEffect, useMemo, useRef, useState } from 'react'
import { AGENT_KINDS, AGENT_META } from '../../../shared/defaults'
import type { AgentKind, AppSettings, ProviderSnapshot, SkillInfo } from '../../../shared/types'
import { formatIpcError, isImeComposing } from '../utils'
import {
  applySkillInsertion,
  detectSkillTrigger,
  filterSkills,
  type SkillTrigger
} from '../skillAutocomplete'

// 与主进程 validation.ts 的 MAX_PROMPT_LENGTH 保持一致
const MAX_PROMPT_LENGTH = 20_000
const SKILLS_DEBOUNCE_MS = 250

interface SkillMenuState {
  trigger: SkillTrigger | null
  start: number
  end: number
  query: string
}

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
  // ---- skills 自动补全状态 ----
  const [skills, setSkills] = useState<SkillInfo[]>([])
  const [skillsLoading, setSkillsLoading] = useState(false)
  const [menu, setMenu] = useState<SkillMenuState | null>(null)
  const [activeIndex, setActiveIndex] = useState(0)
  const promptRef = useRef<HTMLTextAreaElement | null>(null)
  const skillPopRef = useRef<HTMLDivElement | null>(null)
  const activeItemRef = useRef<HTMLButtonElement | null>(null)
  const lastCaretRef = useRef(0)
  const menuSourceRef = useRef<'trigger' | 'button'>('trigger')
  const skillsSeqRef = useRef(0)

  const list = (providers?.providers ?? []).filter((p) => p.appType === agent)
  const allowsNoProvider = !AGENT_META[agent].supportsDefaultSwitch
  const recentWorkdirs = settings?.recentWorkdirs ?? []
  const filteredSkills = useMemo(
    () => filterSkills(skills, menu?.query ?? '', agent),
    [skills, menu?.query, agent]
  )
  const skillHint = `输入 ${AGENT_META[agent].skillPrefix} 选择 skill`

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    const nextList = (providers?.providers ?? []).filter((p) => p.appType === agent)
    const supportsDefaultSwitch = AGENT_META[agent].supportsDefaultSwitch
    if (!supportsDefaultSwitch) {
      // 不支持默认切换的 Agent：''（本机默认配置）视为合法选择，不自动替换为 provider；旧 Agent 的 id 回退 ''
      setProviderId((cur) => (cur === '' || nextList.some((p) => p.id === cur) ? cur : ''))
      return
    }
    const fallback = providers?.defaults[agent] ?? nextList[0]?.id ?? ''
    setProviderId((cur) => (nextList.some((p) => p.id === cur) ? cur : fallback))
  }, [agent, providers])

  useEffect(() => {
    if (workdirTouchedRef.current || workdir) return
    const first = settings?.recentWorkdirs[0]
    if (first) setWorkdir(first)
  }, [settings, workdir])

  // 监听 agent / workdir 加载 skills：250ms 防抖，序号丢弃过期响应
  useEffect(() => {
    const seq = ++skillsSeqRef.current
    setSkills([])
    setSkillsLoading(true)
    const timer = window.setTimeout(() => {
      window.panel
        .listSkills(agent, workdir.trim())
        .then((res) => {
          if (!mountedRef.current || skillsSeqRef.current !== seq) return
          setSkills(Array.isArray(res) ? res : [])
          setSkillsLoading(false)
        })
        .catch(() => {
          if (!mountedRef.current || skillsSeqRef.current !== seq) return
          setSkills([])
          setSkillsLoading(false)
        })
    }, SKILLS_DEBOUNCE_MS)
    return () => {
      window.clearTimeout(timer)
    }
  }, [agent, workdir])

  // agent 变化时关闭补全弹层
  useEffect(() => {
    setMenu(null)
    setActiveIndex(0)
  }, [agent])

  // 过滤结果变化时把 activeIndex 夹回合法范围
  useEffect(() => {
    setActiveIndex((cur) => {
      if (filteredSkills.length === 0) return 0
      if (cur < 0) return 0
      if (cur >= filteredSkills.length) return filteredSkills.length - 1
      return cur
    })
  }, [filteredSkills])

  // 键盘移动时把当前项滚入弹层可视区域
  useEffect(() => {
    if (!menu) return
    activeItemRef.current?.scrollIntoView({ block: 'nearest' })
  }, [menu, activeIndex, filteredSkills])

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.defaultPrevented) return
      if (e.key !== 'Escape' || busy) return
      if (isImeComposing({ isComposing: e.isComposing, keyCode: e.keyCode })) return
      onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [busy, onClose])

  const selected = list.find((p) => p.id === providerId)
  const modelCandidates = Array.from(
    new Set([...(selected?.defaultModel ? [selected.defaultModel] : []), ...(selected?.models ?? [])])
  )
  const promptCount = (batch ? prompt.split('\n') : [prompt]).map((s) => s.trim()).filter(Boolean).length

  const submit = async (): Promise<void> => {
    const prompts = (batch ? prompt.split('\n') : [prompt]).map((s) => s.trim()).filter(Boolean)
    if (!workdir.trim()) return setError('请填写工作目录')
    if (allowsNoProvider) {
      if (providerId && !list.some((p) => p.id === providerId)) {
        return setError('请选择 Provider（可到 设置 → 模型配置 中添加）')
      }
    } else if (!providerId || !list.some((p) => p.id === providerId)) {
      return setError('请选择 Provider（可到 设置 → 模型配置 中添加）')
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

  const applyTriggerState = (value: string, caret: number): void => {
    const trig = detectSkillTrigger(value, caret, agent)
    if (trig) {
      menuSourceRef.current = 'trigger'
      setMenu({ trigger: trig, start: trig.start, end: trig.end, query: trig.query })
      setActiveIndex(0)
    } else {
      setMenu(null)
    }
  }

  // ⚡ 按钮模式下按当前光标实时更新替换范围，但不关闭弹层、不改变 query（显示全部）、不重置高亮
  const updateButtonRange = (value: string, caret: number): void => {
    const trig = detectSkillTrigger(value, caret, agent)
    setMenu((cur) => {
      if (!cur) return cur
      if (trig) return { trigger: trig, start: trig.start, end: trig.end, query: '' }
      return { trigger: null, start: caret, end: caret, query: '' }
    })
  }

  const syncMenuFromCaret = (el: HTMLTextAreaElement): void => {
    const caret = el.selectionStart ?? el.value.length
    lastCaretRef.current = caret
    // 由 ⚡ 按钮打开的弹层不随光标移动自动开关，只更新替换范围
    if (menu !== null && menuSourceRef.current === 'button') {
      updateButtonRange(el.value, caret)
      return
    }
    applyTriggerState(el.value, caret)
  }

  const restoreTextareaFocus = (caret: number): void => {
    requestAnimationFrame(() => {
      const el = promptRef.current
      if (!el) return
      el.focus()
      const clamped =
        typeof caret !== 'number' || Number.isNaN(caret)
          ? 0
          : Math.max(0, Math.min(el.value.length, Math.trunc(caret)))
      try {
        el.setSelectionRange(clamped, clamped)
      } catch {
        // 某些环境不支持 setSelectionRange，忽略
      }
    })
  }

  const selectSkill = (skill: SkillInfo): void => {
    let start: number
    let end: number
    if (menu !== null) {
      // trigger 模式与 ⚡ 按钮模式都在打开弹层时记录了替换范围
      start = menu.start
      end = menu.end
    } else {
      const textarea = promptRef.current
      const caret = textarea?.selectionStart ?? lastCaretRef.current ?? prompt.length
      start = caret
      end = caret
    }
    const inserted = applySkillInsertion(prompt, start, end, agent, skill.name)
    setPrompt(inserted.text)
    setMenu(null)
    setError(null)
    lastCaretRef.current = inserted.caret
    requestAnimationFrame(() => {
      const el = promptRef.current
      if (!el) return
      el.focus()
      try {
        el.setSelectionRange(inserted.caret, inserted.caret)
      } catch {
        // 某些环境不支持 setSelectionRange，忽略
      }
    })
  }

  const openSkillsFromButton = (): void => {
    const caret = promptRef.current?.selectionStart ?? lastCaretRef.current ?? prompt.length
    const clamped = Math.max(0, Math.min(prompt.length, caret))
    if (menu !== null && menuSourceRef.current === 'button') {
      setMenu(null)
      restoreTextareaFocus(clamped)
      return
    }
    const trig = detectSkillTrigger(prompt, clamped, agent)
    menuSourceRef.current = 'button'
    setActiveIndex(0)
    if (trig) {
      setMenu({ trigger: trig, start: trig.start, end: trig.end, query: '' })
    } else {
      setMenu({ trigger: null, start: clamped, end: clamped, query: '' })
    }
    // 键盘激活按钮时焦点在按钮上：移回 textarea，后续 Escape/方向键/Enter 走 textarea 处理
    restoreTextareaFocus(clamped)
  }

  const emptySkillText = skillsLoading
    ? '正在加载 skills…'
    : skills.length === 0
      ? '未发现可用 skills'
      : '未找到匹配的 skill'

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
              {refreshing ? '刷新中…' : '刷新'}
            </button>
          </div>
        </div>
        <div className="field">
          <label>Provider（面板模型配置）</label>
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
          <label>模型（可留空用 Provider 默认）</label>
          <input
            className="input"
            list="model-options"
            value={model}
            onChange={(e) => {
              setModel(e.target.value)
              setError(null)
            }}
            placeholder={
              selected?.defaultModel ??
              selected?.models[0] ??
              (allowsNoProvider ? '留空使用默认模型' : '')
            }
          />
          <datalist id="model-options">
            {modelCandidates.map((m) => (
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
          <div className="prompt-label-row">
            <label htmlFor="new-task-prompt">Prompt</label>
            <div className="row">
              <span className="dim skill-hint">{skillHint}</span>
              <button
                type="button"
                className="btn skill-btn"
                onMouseDown={(e) => e.preventDefault()}
                aria-haspopup="listbox"
                aria-expanded={menu !== null}
                onClick={openSkillsFromButton}
              >
                ⚡ Skills ({skills.length})
              </button>
            </div>
          </div>
          <label className="row">
            <input type="checkbox" checked={batch} onChange={(e) => setBatch(e.target.checked)} /> 批量模式（每行一条
            prompt，各生成一个任务）
          </label>
          <div className="prompt-wrap">
            <textarea
              id="new-task-prompt"
              ref={promptRef}
              className="input"
              value={prompt}
              onChange={(e) => {
                const nextValue = e.target.value
                const caret = e.target.selectionStart ?? nextValue.length
                setPrompt(nextValue)
                setError(null)
                lastCaretRef.current = caret
                // ⚡ 按钮打开的弹层不随输入自动开关，保持显示全部列表并实时更新替换范围
                if (menu !== null && menuSourceRef.current === 'button') {
                  updateButtonRange(nextValue, caret)
                  return
                }
                applyTriggerState(nextValue, caret)
              }}
              onSelect={(e) => syncMenuFromCaret(e.currentTarget)}
              onClick={(e) => syncMenuFromCaret(e.currentTarget)}
              onBlur={(e) => {
                const next = e.relatedTarget
                if (next instanceof Node && skillPopRef.current?.contains(next)) return
                setMenu(null)
              }}
              onKeyDown={(e) => {
                if (isImeComposing({ isComposing: e.nativeEvent.isComposing, keyCode: e.keyCode })) return
                if (!menu) return
                if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                  if (filteredSkills.length === 0) return
                  e.preventDefault()
                  setActiveIndex((cur) => {
                    const len = filteredSkills.length
                    const idx = cur < 0 || cur >= len ? 0 : cur
                    return e.key === 'ArrowDown' ? (idx + 1) % len : (idx - 1 + len) % len
                  })
                  return
                }
                if (e.key === 'Enter' || e.key === 'Tab') {
                  if (e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return
                  if (filteredSkills.length === 0) return
                  e.preventDefault()
                  const target = filteredSkills[activeIndex] ?? filteredSkills[0]
                  if (target) selectSkill(target)
                  return
                }
                if (e.key === 'Escape') {
                  e.preventDefault()
                  e.stopPropagation()
                  setMenu(null)
                  promptRef.current?.focus()
                }
              }}
              placeholder={batch ? '每条 prompt 一行…' : '描述要交给 agent 完成的任务…'}
              autoFocus
              aria-autocomplete="list"
              aria-expanded={menu !== null}
              aria-controls={menu ? 'skill-pop' : undefined}
              aria-activedescendant={
                menu && filteredSkills[activeIndex] ? `skill-opt-${activeIndex}` : undefined
              }
            />
            {menu && (
              <div
                className="skill-pop"
                id="skill-pop"
                role="listbox"
                aria-label="可用 skills"
                ref={skillPopRef}
                onMouseDown={(e) => e.preventDefault()}
              >
                {filteredSkills.length === 0 ? (
                  <div className="skill-empty">{emptySkillText}</div>
                ) : (
                  filteredSkills.map((skill, i) => (
                    <button
                      key={`${skill.scope}:${skill.name}`}
                      ref={i === activeIndex ? activeItemRef : undefined}
                      type="button"
                      role="option"
                      id={`skill-opt-${i}`}
                      aria-selected={i === activeIndex}
                      className={`skill-item${i === activeIndex ? ' active' : ''}`}
                      onMouseDown={(e) => e.preventDefault()}
                      onMouseEnter={() => setActiveIndex(i)}
                      onClick={() => selectSkill(skill)}
                    >
                      <span className="skill-name">{skill.name}</span>
                      <span className="skill-desc">{skill.description}</span>
                      <span className="skill-scope">{skill.scope === 'project' ? '项目' : '用户'}</span>
                    </button>
                  ))
                )}
              </div>
            )}
          </div>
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
