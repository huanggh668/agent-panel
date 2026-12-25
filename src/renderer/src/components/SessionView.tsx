import { useEffect, useRef, useState } from 'react'
import type { TaskStatus, TaskView } from '../../../shared/types'
import { STATUS_META, fmtCost, fmtDuration, fmtTokens, taskElapsed } from '../utils'
import { TerminalPane } from './TerminalPane'

const NON_RESUMABLE_STATUSES: TaskStatus[] = ['running', 'waiting_permission', 'queued']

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
  const [copied, setCopied] = useState(false)
  const [resuming, setResuming] = useState(false)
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
  const canResume = !!task.cliSessionId && !NON_RESUMABLE_STATUSES.includes(task.status)
  const elapsed = task.startedAt !== null ? fmtDuration(taskElapsed(view, now)) : '—'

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
    } catch {
      // 重命名失败由任务刷新还原
      setTitle(task.title)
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
    try {
      const r = await window.panel.resumeTask(task.id, resumePrompt.trim() || undefined)
      if (r) {
        setResumePrompt('')
        onOpen(r.id)
      }
    } catch {
      // 恢复失败时忽略，界面由任务事件刷新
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
    void navigator.clipboard
      .writeText(summary)
      .then(() => {
        setCopied(true)
        if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current)
        copyTimerRef.current = window.setTimeout(() => {
          copyTimerRef.current = null
          setCopied(false)
        }, 1500)
      })
      .catch(() => {
        // 剪贴板不可用时忽略
      })
  }

  return (
    <div className="session">
      <div className="session-head">
        <button className="btn" onClick={onBack}>
          ← 宫格
        </button>
        <span className="dot" style={{ background: meta.color }} />
        {editing ? (
          <input
            className="input"
            autoFocus
            maxLength={60}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onBlur={() => void commitRename()}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return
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
          <b onDoubleClick={startEditing} title="双击重命名">
            {task.title}
          </b>
        )}
        <span className={`badge badge-${task.agent}`}>{task.agent}</span>
        <span style={{ color: meta.color }}>{meta.label}</span>
        {active && (
          <button
            className="btn danger"
            onClick={() => {
              if (window.confirm('确定中断该会话？')) {
                void window.panel.interruptTask(task.id).catch(() => {
                  // 中断失败时忽略
                })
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
            <span style={{ color: meta.color }}>{meta.label}</span>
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
          {task.errorMessage && (
            <div className="kv">
              <span>错误</span>
              <span style={{ color: '#f85149' }}>{task.errorMessage}</span>
            </div>
          )}

          <div className="section-title">Prompt</div>
          <div className="pre">{task.prompt || '（仅恢复会话，无新消息）'}</div>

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

          <div className="section-title">操作</div>
          {canResume && (
            <div className="field">
              <input
                className="input"
                placeholder="恢复时附加的新消息（可选）"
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
              onClick={() => {
                void window.panel.archiveTask(task.id, !task.archived).catch(() => {
                  // 归档失败时忽略
                })
              }}
            >
              {task.archived ? '取消归档' : '归档'}
            </button>
            <button
              className="btn"
              onClick={() => {
                void window.panel.openLog(task.id).catch(() => {
                  // 打开日志失败时忽略
                })
              }}
            >
              打开日志
            </button>
            <button className="btn" onClick={copySummary}>
              {copied ? '已复制' : '复制摘要'}
            </button>
            <button
              className="btn danger"
              onClick={() => {
                if (window.confirm('确定删除该任务及其日志？此操作不可撤销。')) {
                  void window.panel
                    .deleteTask(task.id)
                    .then(() => onBack())
                    .catch(() => {
                      // 删除失败时留在当前视图
                    })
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
