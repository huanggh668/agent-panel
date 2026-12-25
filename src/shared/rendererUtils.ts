import type { Task, TaskStatus, TaskView } from './types'

export function fmtDuration(ms: number): string {
  if (!Number.isFinite(ms)) return '—'
  const s = Math.max(0, Math.floor(ms / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m`
  return `${Math.floor(m / 60)}h${m % 60}m`
}

export function fmtTokens(n: number): string {
  if (!Number.isFinite(n)) return '—'
  if (n >= 999_500) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`
  return String(n)
}

export function fmtCost(costUsd: number | null, unknown: boolean): string {
  if (unknown || costUsd === null) return '费用未知'
  if (!Number.isFinite(costUsd)) return '—'
  if (costUsd > 0 && costUsd < 0.01) return `$${costUsd.toFixed(4)}`
  return `$${costUsd.toFixed(2)}`
}

export const STATUS_META: Record<TaskStatus, { label: string; color: string }> = {
  queued: { label: '排队中', color: 'var(--text-dim)' },
  running: { label: '运行中', color: 'var(--success)' },
  waiting_permission: { label: '待确认', color: 'var(--warning)' },
  idle: { label: '已完成', color: 'var(--accent)' },
  closed: { label: '已结束', color: 'var(--text-dim)' },
  interrupted: { label: '已中断', color: 'var(--danger)' },
  failed: { label: '失败', color: 'var(--danger)' },
  cancelled: { label: '已取消', color: 'var(--text-dim)' }
}

export function taskElapsed(view: TaskView, now: number): number {
  const t = view.task
  if (!t.startedAt) return 0
  return Math.max(0, (t.endedAt ?? now) - t.startedAt)
}

/** 占位或运行中的任务不可恢复（继续会话）。 */
export const NON_RESUMABLE_STATUSES: TaskStatus[] = ['running', 'waiting_permission', 'queued']

export function canResumeTask(task: Pick<Task, 'cliSessionId' | 'status'>): boolean {
  return !!task.cliSessionId && !NON_RESUMABLE_STATUSES.includes(task.status)
}

export function isImeComposing(e: { isComposing?: boolean; keyCode?: number }): boolean {
  return !!e.isComposing || e.keyCode === 229
}

export function elapsedLabel(view: TaskView, now: number): string {
  return view.task.startedAt == null ? '—' : fmtDuration(taskElapsed(view, now))
}

/**
 * 解析数值输入框的字符串并在 [min, max] 内夹紧取整。
 * 空白、非法或非有限数值返回 null（由调用方提示用户），不静默替换成边界值。
 */
export function parseClampedInt(raw: string, min: number, max: number): number | null {
  const trimmed = raw.trim()
  if (trimmed === '') return null
  const n = Number(trimmed)
  if (!Number.isFinite(n)) return null
  return Math.min(max, Math.max(min, Math.round(n)))
}

const MAX_WEBHOOK_URL_LENGTH = 2048
const WEBHOOK_URL_RE = /^https?:\/\//i
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/

/**
 * 校验 Webhook URL，与主进程 validation.ts 的 WEBHOOK_URL_RE 及长度限制对齐。
 * 拒绝仅写 `http:example.com` 这类主进程会静默丢弃的形式，并拒绝控制字符/空白。
 */
export function isValidWebhookUrl(url: string): boolean {
  if (typeof url !== 'string') return false
  if (CONTROL_CHAR_RE.test(url)) return false
  const trimmed = url.trim()
  if (trimmed === '' || trimmed.length > MAX_WEBHOOK_URL_LENGTH) return false
  if (!WEBHOOK_URL_RE.test(trimmed)) return false
  if (/\s/.test(trimmed)) return false
  try {
    const parsed = new URL(trimmed)
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.hostname.length > 0
  } catch {
    return false
  }
}

/** 去掉 Electron IPC 包装前缀，提取可直接展示给用户的错误消息。 */
export function formatIpcError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err)
  const msg = raw
    .replace(/^Error invoking remote method '[^']*':\s*(?:Error:\s*)?/, '')
    .replace(/^Error:\s*/, '')
    .trim()
  return msg || '操作失败'
}

/**
 * 将用户乐观排序与当前可见的队列 id 集合合并：
 * 保留 order 中仍存在的项（维持现有顺序），再把新增项按 currentIds 顺序追加到末尾；重复 id 去重。
 */
export function reconcileQueueOrder(order: string[], currentIds: string[]): string[] {
  const currentSet = new Set(currentIds)
  const seen = new Set<string>()
  const result: string[] = []
  for (const id of order) {
    if (currentSet.has(id) && !seen.has(id)) {
      seen.add(id)
      result.push(id)
    }
  }
  for (const id of currentIds) {
    if (!seen.has(id)) {
      seen.add(id)
      result.push(id)
    }
  }
  return result
}

export function totalTokens(
  usage: { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number } | null
): number {
  if (!usage) return 0
  return usage.inputTokens + usage.outputTokens + usage.cacheReadTokens + usage.cacheWriteTokens
}

interface BeepAudioContext {
  currentTime: number
  destination: object
  resume(): Promise<void>
  createOscillator(): {
    frequency: { value: number }
    type: string
    connect(dest: unknown): void
    start(when: number): void
    stop(when: number): void
  }
  createGain(): {
    gain: {
      setValueAtTime(value: number, time: number): void
      exponentialRampToValueAtTime(value: number, time: number): void
    }
    connect(dest: unknown): void
  }
}

type BeepAudioContextCtor = new () => BeepAudioContext

let audioCtx: BeepAudioContext | null = null
let audioCtxFailed = false

function getAudioContext(): BeepAudioContext | null {
  if (audioCtx) return audioCtx
  if (audioCtxFailed) return null
  try {
    const g = globalThis as unknown as {
      AudioContext?: BeepAudioContextCtor
      webkitAudioContext?: BeepAudioContextCtor
      window?: { AudioContext?: BeepAudioContextCtor; webkitAudioContext?: BeepAudioContextCtor }
    }
    const Ctor = g.window?.AudioContext ?? g.window?.webkitAudioContext ?? g.AudioContext ?? g.webkitAudioContext
    if (!Ctor) {
      audioCtxFailed = true
      return null
    }
    const ctx = new Ctor()
    audioCtx = ctx
    void ctx.resume().catch(() => {})
    return ctx
  } catch {
    // 浏览器未允许音频时忽略，并避免重复创建失败
    audioCtxFailed = true
    return null
  }
}

export function playBeep(kind: 'strong' | 'normal'): void {
  const ctx = getAudioContext()
  if (!ctx) return
  try {
    const beep = (freq: number, start: number, dur: number): void => {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.frequency.value = freq
      osc.type = 'sine'
      gain.gain.setValueAtTime(0.08, ctx.currentTime + start)
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + start + dur)
      osc.connect(gain)
      gain.connect(ctx.destination)
      osc.start(ctx.currentTime + start)
      osc.stop(ctx.currentTime + start + dur)
    }
    if (kind === 'strong') {
      beep(880, 0, 0.15)
      beep(880, 0.2, 0.15)
    } else {
      beep(660, 0, 0.12)
    }
  } catch {
    // 单次播放异常不影响后续提示音
  }
}
