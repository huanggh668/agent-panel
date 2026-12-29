import { useEffect, useRef, useState } from 'react'
import type { TaskView } from '../../../shared/types'
import {
  STATUS_META,
  canResumeTask,
  elapsedLabel,
  fmtCost,
  fmtTokens,
  formatIpcError,
  isImeComposing
} from '../utils'
import { TerminalPane } from './TerminalPane'

// 与主进程 validation.ts 的 MAX_PROMPT_LENGTH 保持一致
const MAX_PROMPT_LENGTH = 20_000

export function SessionView({
  view,
  now,
  onBack,
  onOpen
}: {
  view: TaskView
  now: number
  onBack: () => void
  onOpen: (taskId: string) => void
}): JSX.Element {
  const { task, progress, usage } = view
  const meta = STATUS_META[task.status]
  const [editing, setEditing] = useState(false)
  const [title, setTitle] = useState(task.title)
  const [resumePrompt, setResumePrompt] = useState('')
  const [copied, setCopied] = useState<'idle' | 'copied' | 'failed'>('idle')
  const [resuming, setResuming] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  // 标记当前编辑已提交/取消，防止 Enter 与 blur 重复提交
  const renameDoneRef = useRef(false)
  const copyTimerRef = useRef<number | null>(null)

  useEffect(
    () => () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current)
    },
    []
  )

  const active = task.status === 'running' || task.status === 'waiting_permission'
  const canResume = canResumeTask(task)
  const elapsed = elapsedLabel(view, now)

  const startEditing = (): void => {
    renameDoneRef.current = false
    setTitle(task.title)
    setEditing(true)
  }

  const commitRename = async (): Promise<void> => {
    if (renameDoneRef.current) return
    renameDoneRef.current = true
    const next = title.trim()
    setEditing(false)
    if (!next || next === task.title.trim()) {
      setTitle(task.title)
      return
    }
    try {
      await window.panel.renameTask(task.id, next)
      setActionError(null)
    } catch (e) {
      // 重命名失败时还原标题并提示
      setTitle(task.title)
      setActionError(formatIpcError(e))
    }
  }

  const cancelRename = (): void => {
    renameDoneRef.current = true
    setTitle(task.title)
    setEditing(false)
  }

  const resume = async (): Promise<void> => {
    if (resuming || !canResume) return
    setResuming(true)
    setActionError(null)
    try {
      const r = await window.panel.resumeTask(task.id, resumePrompt.trim() || undefined)
      if (r) {
        setResumePrompt('')
        onOpen(r.id)
      } else {
        setActionError('任务状态已变化，无法恢复')
      }
    } catch (e) {
      setActionError(formatIpcError(e))
    } finally {
      setResuming(false)
    }
  }

  const summary = [
    `[${meta.label}] ${task.title}`,
    `${task.agent} · ${task.providerName ?? '-'} / ${task.model ?? '-'}`,
    `目录 ${task.workdir}`,
    `耗时 ${elapsed}`,
    usage ? `token ${usage.inputTokens}/${usage.outputTokens} 费用 ${fmtCost(usage.costUsd, usage.costUnknown)}` : '',
    task.errorMessage ? `错误：${task.errorMessage}` : ''
  ]
    .filter(Boolean)
    .join('\n')

  const copySummary = (): void => {
    const showResult = (state: 'copied' | 'failed'): void => {
      setCopied(state)
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current)
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null
        setCopied('idle')
      }, 1500)
    }
    if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') {
      showResult('failed')
      return
    }
    void navigator.clipboard
      .writeText(summary)
      .then(() => showResult('copied'))
      .catch(() => showResult('failed'))
  }

  const runAction = (action: () => Promise<void>, onSuccess?: () => void): void => {
    setActionError(null)
    void action()
      .then(() => {
        onSuccess?.()
      })
      .catch((e) => {
        setActionError(formatIpcError(e))
      })
  }

  return (
    <div className="session">
      <div className="session-head">
        <button className="btn" onClick={onBack}>
          ← 返回
        </button>
        {editing ? (
          <input
            className="input"
            style={{ flex: 1, minWidth: 0 }}
            autoFocus
            maxLength={60}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onBlur={() => void commitRename()}
            onKeyDown={(e) => {
              if (isImeComposing({ isComposing: e.nativeEvent.isComposing, keyCode: e.keyCode })) return
              if (e.key === 'Enter') {
                e.preventDefault()
                void commitRename()
              } else if (e.key === 'Escape') {
                e.preventDefault()
                cancelRename()
              }
            }}
          />
        ) : (
          <b className="session-title" onDoubleClick={startEditing} title="双击重命名">
            {task.title}
          </b>
        )}
        <span className={`badge badge-${task.agent}`}>{task.agent}</span>
        <span className="status-pill">
          <span className="status-dot" style={{ background: meta.color }} />
          {meta.label}
        </span>
        <button
          className="btn"
          title="在独立窗口中打开该会话"
          onClick={() => {
            void window.panel.popoutTask(task.id).catch((e) => setActionError(formatIpcError(e)))
          }}
        >
          独立窗口
        </button>
        {active && (
          <button
            className="btn danger"
            onClick={() => {
              if (window.confirm('确定中断该会话？')) {
                runAction(() => window.panel.interruptTask(task.id))
              }
            }}
          >
            中断
          </button>
        )}
      </div>
      {task.status === 'waiting_permission' && (
        <div className="banner banner-wait">⚠ 正在等待权限确认——请到下方终端中处理（在终端内输入 y / Esc 等）</div>
      )}
      {task.status === 'idle' && (
        <div className="banner banner-idle">已完成本轮任务，终端仍在线，可直接在终端中继续输入。</div>
      )}
      <div className="session-body">
        <div className="session-term">
          <TerminalPane taskId={task.id} interactive />
        </div>
        <div className="drawer">
          <div className="section-title">任务信息</div>
          <div className="kv">
            <span>状态</span>
            <span className="status-pill">
              <span className="status-dot" style={{ background: meta.color }} />
              {meta.label}
            </span>
          </div>
          <div className="kv">
            <span>开始时间</span>
            <span>{task.startedAt ? new Date(task.startedAt).toLocaleString() : '—'}</span>
          </div>
          <div className="kv">
            <span>耗时</span>
            <span>{elapsed}</span>
          </div>
          <div className="kv">
            <span>工作目录</span>
            <span>{task.workdir}</span>
          </div>
          <div className="kv">
            <span>Provider</span>
            <span>{task.providerName ?? '—'}</span>
          </div>
          <div className="kv">
            <span>模型</span>
            <span>{task.model ?? '默认'}</span>
          </div>
          {task.resumeOf && (
            <div className="kv">
              <span>恢复自</span>
              <span>{task.resumeOf}</span>
            </div>
          )}
          {task.adoptedFrom && (
            <div className="kv">
              <span>接管自</span>
              <span>{task.adoptedFrom}</span>
            </div>
          )}
          {task.errorMessage && (
            <div className="kv">
              <span>错误</span>
              <span style={{ color: 'var(--danger-text)' }}>{task.errorMessage}</span>
            </div>
          )}

          <div className="section-title">Prompt</div>
          <div className="pre">
            {task.prompt || (task.adoptedFrom ? '（接管外部会话，无新消息）' : '（仅恢复会话，无新消息）')}
          </div>

          <div className="section-title">进度</div>
          <div className="kv">
            <span>当前动作</span>
            <span>{progress?.currentAction ?? '—'}</span>
          </div>
          <div className="kv">
            <span>工具调用</span>
            <span>{progress?.toolCallCount ?? 0} 次</span>
          </div>
          {progress && progress.todos.length > 0 && (
            <div>
              {progress.todos.map((t, i) => (
                <div key={i} className="todo">
                  {t.status === 'completed' ? '☑' : t.status === 'in_progress' ? '◐' : '☐'} {t.content}
                </div>
              ))}
            </div>
          )}

          <div className="section-title">用量</div>
          <div className="kv">
            <span>输入</span>
            <span>{fmtTokens(usage?.inputTokens ?? 0)}</span>
          </div>
          <div className="kv">
            <span>输出</span>
            <span>{fmtTokens(usage?.outputTokens ?? 0)}</span>
          </div>
          <div className="kv">
            <span>缓存读</span>
            <span>{fmtTokens(usage?.cacheReadTokens ?? 0)}</span>
          </div>
          <div className="kv">
            <span>缓存写</span>
            <span>{fmtTokens(usage?.cacheWriteTokens ?? 0)}</span>
          </div>
          <div className="kv">
            <span>预估费用</span>
            <span>{fmtCost(usage?.costUsd ?? null, usage?.costUnknown ?? true)}</span>
          </div>

          {actionError && <div className="form-error">{actionError}</div>}
          <div className="section-title">操作</div>
          {canResume && (
            <div className="field">
              <input
                className="input"
                placeholder="恢复时附加的新消息（可选）"
                maxLength={MAX_PROMPT_LENGTH}
                value={resumePrompt}
                onChange={(e) => setResumePrompt(e.target.value)}
              />
              <button className="btn" disabled={resuming} onClick={() => void resume()}>
                {resuming ? '恢复中…' : '恢复会话'}
              </button>
            </div>
          )}
          <div className="row" style={{ flexWrap: 'wrap' }}>
            <button
              className="btn"
              onClick={() => runAction(() => window.panel.archiveTask(task.id, !task.archived))}
            >
              {task.archived ? '取消归档' : '归档'}
            </button>
            <button className="btn" onClick={() => runAction(() => window.panel.openLog(task.id))}>
              打开日志
            </button>
            <button className="btn" onClick={copySummary}>
              {copied === 'copied' ? '已复制' : copied === 'failed' ? '复制失败' : '复制摘要'}
            </button>
            <button
              className="btn danger"
              onClick={() => {
                if (window.confirm('确定删除该任务及其日志？此操作不可撤销。')) {
                  runAction(() => window.panel.deleteTask(task.id), onBack)
                }
              }}
            >
              删除
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
