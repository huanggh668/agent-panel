import type { TaskStatus, TaskView } from '../../shared/types'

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
  queued: { label: '排队中', color: '#8b949e' },
  running: { label: '运行中', color: '#3fb950' },
  waiting_permission: { label: '待确认', color: '#d29922' },
  idle: { label: '已完成', color: '#58a6ff' },
  closed: { label: '已结束', color: '#8b949e' },
  interrupted: { label: '已中断', color: '#f85149' },
  failed: { label: '失败', color: '#f85149' },
  cancelled: { label: '已取消', color: '#8b949e' }
}

export function taskElapsed(view: TaskView, now: number): number {
  const t = view.task
  if (!t.startedAt) return 0
  return Math.max(0, (t.endedAt ?? now) - t.startedAt)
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
