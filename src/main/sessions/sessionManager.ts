import { execFile } from 'node:child_process'
import path from 'node:path'
import type { LaunchSpec } from './launchTypes'

export interface PtyLike {
  pid: number
  onData(cb: (data: string) => void): void
  onExit(cb: (e: { exitCode: number | null }) => void): void
  write(data: string): void
  resize(cols: number, rows: number): void
  kill(): void
}

export type PtySpawner = (
  file: string,
  args: string[],
  opts: { cwd: string; env: Record<string, string>; cols: number; rows: number }
) => PtyLike

export interface SessionCallbacks {
  onData(taskId: string, data: string): void
  onExit(taskId: string, exitCode: number | null): void
}

// 仅对 defaultPtySpawner 真实创建出来的 PTY 执行 taskkill，避免单测里的假 PTY 误杀真实进程。
const realPtys = new WeakSet<PtyLike>()

export function defaultPtySpawner(): PtySpawner {
  return (file, args, opts) => {
    // Lazy require so unit tests never load the native node-pty addon.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const pty = require('node-pty') as typeof import('node-pty')
    if (process.platform === 'win32') {
      // 实测：Windows 下 node-pty 不能直接 spawn 'claude'/'codex'（.cmd shim 报 error code 2），
      // 必须通过完整路径的 cmd.exe 解析；ComSpec 通常已是完整路径，这里再给 System32 兜底。
      const shell =
        process.env.ComSpec || path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe')
      const spawned = pty.spawn(shell, ['/d', '/c', file, ...args], {
        name: 'xterm-256color',
        cols: opts.cols,
        rows: opts.rows,
        cwd: opts.cwd,
        env: opts.env
      })
      realPtys.add(spawned)
      return spawned
    }
    const spawned = pty.spawn(file, args, {
      name: 'xterm-256color',
      cols: opts.cols,
      rows: opts.rows,
      cwd: opts.cwd,
      env: opts.env
    })
    realPtys.add(spawned)
    return spawned
  }
}

interface Live {
  pty: PtyLike
  pid: number
}

export class SessionManager {
  private live = new Map<string, Live>()

  constructor(private spawnPty: PtySpawner, private cb: SessionCallbacks) {}

  start(taskId: string, spec: LaunchSpec, cwd: string): number {
    const pty = this.spawnPty(spec.command, spec.args, { cwd, env: spec.env, cols: 120, rows: 30 })
    this.live.set(taskId, { pty, pid: pty.pid })
    pty.onData((data) => this.cb.onData(taskId, data))
    pty.onExit(({ exitCode }) => {
      if (this.live.get(taskId)?.pty === pty) this.live.delete(taskId)
      this.cb.onExit(taskId, exitCode ?? null)
    })
    return pty.pid
  }

  isAlive(taskId: string): boolean {
    return this.live.has(taskId)
  }

  write(taskId: string, data: string): void {
    this.live.get(taskId)?.pty.write(data)
  }

  resize(taskId: string, cols: number, rows: number): void {
    const l = this.live.get(taskId)
    if (!l) return
    try {
      l.pty.resize(cols, rows)
    } catch {
      /* ignore resize after exit */
    }
  }

  interrupt(taskId: string): void {
    const l = this.live.get(taskId)
    if (!l) return
    try {
      l.pty.write('\x03')
    } catch {
      /* ignore */
    }
    const timer = setTimeout(() => {
      const cur = this.live.get(taskId)
      if (!cur) return
      this.killPty(cur)
    }, 1500)
    timer.unref?.()
  }

  kill(taskId: string): void {
    const l = this.live.get(taskId)
    if (l) this.killPty(l)
  }

  killAll(): void {
    for (const l of [...this.live.values()]) this.killPty(l)
    this.live.clear()
  }

  private killPty(l: Live): void {
    try {
      l.pty.kill()
    } catch {
      /* ignore */
    }
    if (process.platform === 'win32' && l.pid && realPtys.has(l.pty)) {
      execFile('taskkill', ['/PID', String(l.pid), '/T', '/F'], () => {
        /* best effort */
      })
    }
  }
}
