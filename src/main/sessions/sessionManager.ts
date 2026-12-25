import { execFile } from 'node:child_process'
import { readFileSync, statSync } from 'node:fs'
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
  /**
   * 仅在会话仍是当前活动会话时触发：自然退出，或被 kill(taskId) 后进程退出。
   * 被 killAll 清除、或被同 taskId 的 start 取代后，旧 pty 的晚到回调会被忽略；
   * 每个会话最多触发一次。
   */
  onExit(taskId: string, exitCode: number | null): void
}

export interface SpawnSpec {
  file: string
  args: string[]
  ptyOpts: { name: string; cols: number; rows: number; cwd: string; env: Record<string, string> }
}

interface SpawnOpts {
  cwd: string
  env: Record<string, string>
  cols: number
  rows: number
}

// 仅记录 defaultPtySpawner 直接创建出来的真实 PTY；单测/外部注入的假 PTY 不在其中，
// 从而保证 killPty 只对真实进程执行 taskkill，不会误杀无关进程。
const realPtys = new WeakSet<PtyLike>()

function filterEnv(env: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(env ?? {})) {
    // node-pty 会把 undefined 转成字符串 "undefined"，这里只保留真正的字符串值。
    if (typeof v === 'string') out[k] = v
  }
  return out
}

function makeSpawnSpec(file: string, args: string[], opts: SpawnOpts): SpawnSpec {
  return {
    file,
    args,
    ptyOpts: {
      name: 'xterm-256color',
      cols: opts.cols,
      rows: opts.rows,
      cwd: opts.cwd,
      env: filterEnv(opts.env)
    }
  }
}

function getEnvCI(env: Record<string, string | undefined>, name: string): string | undefined {
  const lower = name.toLowerCase()
  for (const [k, v] of Object.entries(env)) {
    if (k.toLowerCase() === lower && typeof v === 'string') return v
  }
  return undefined
}

function stripQuotes(value: string): string {
  const trimmed = value.trim()
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1)
  }
  return trimmed
}

function isFile(p: string): boolean {
  try {
    return statSync(p).isFile()
  } catch {
    return false
  }
}

function parsePathDirs(env: Record<string, string | undefined>): string[] {
  const raw = getEnvCI(env, 'PATH')
  if (!raw) return []
  return raw
    .split(';')
    .map((dir) => stripQuotes(dir))
    .filter((dir) => dir.length > 0)
    .map((dir) => path.resolve(dir))
}

function parsePathExts(env: Record<string, string | undefined>): string[] {
  const raw = getEnvCI(env, 'PATHEXT') ?? '.COM;.EXE;.BAT;.CMD'
  const fromEnv = raw
    .split(';')
    .map((ext) => ext.trim().toLowerCase())
    .filter((ext) => ext.startsWith('.') && ext.length > 1)
  // 显式优先 .exe（直接 spawn），其次 .cmd（解析 shim），其余按 PATHEXT 顺序。
  const ordered: string[] = []
  for (const ext of ['.exe', '.cmd', ...fromEnv]) {
    if (!ordered.includes(ext)) ordered.push(ext)
  }
  return ordered
}

function findOnPath(file: string, env: Record<string, string | undefined>): string | undefined {
  const dirs = parsePathDirs(env)
  const exts = parsePathExts(env)
  const hasExt = path.extname(file) !== ''
  for (const dir of dirs) {
    if (hasExt) {
      const candidate = path.join(dir, file)
      if (isFile(candidate)) return candidate
      continue
    }
    for (const ext of exts) {
      const candidate = path.join(dir, `${file}${ext}`)
      if (isFile(candidate)) return candidate
    }
  }
  return undefined
}

function resolveCmdExe(env: Record<string, string | undefined>): string {
  const comSpec = getEnvCI(env, 'ComSpec')
  if (comSpec !== undefined) {
    const candidate = stripQuotes(comSpec)
    if (path.isAbsolute(candidate) && path.basename(candidate).toLowerCase() === 'cmd.exe') {
      return candidate
    }
  }
  const systemRoot = stripQuotes(getEnvCI(env, 'SystemRoot') ?? '') || 'C:\\Windows'
  return path.join(systemRoot, 'System32', 'cmd.exe')
}

// npm 的 .cmd shim 用 %dp0% / %~dp0% 引用自身目录下的入口文件。
const SHIM_REF_RE = /"(?:%dp0%|%~dp0%|%dp0|%~dp0)[\\/]+([^"]+)"/gi

/**
 * 解析 npm 风格 .cmd/.bat shim：优先返回真实 .exe 入口；否则返回 node + js 入口。
 * 无法识别时返回 null，由调用方回退到 cmd.exe 方案。
 */
function resolveShim(
  shimPath: string,
  args: string[],
  opts: SpawnOpts,
  env: Record<string, string | undefined>
): SpawnSpec | null {
  let text: string
  try {
    text = readFileSync(shimPath, 'utf8')
  } catch {
    return null
  }

  const baseDir = path.dirname(shimPath)
  const refs: string[] = []
  for (const match of text.matchAll(SHIM_REF_RE)) {
    const rel = match[1].trim()
    if (!rel) continue
    const abs = path.resolve(baseDir, rel)
    if (!refs.includes(abs)) refs.push(abs)
  }
  if (refs.length === 0) return null

  const isNodeExe = (p: string): boolean => path.basename(p).toLowerCase() === 'node.exe'
  const existingExes = refs.filter((p) => p.toLowerCase().endsWith('.exe') && isFile(p))

  // node.exe 通常是解释器而不是目标入口，先排除；优先 node_modules 下的原生 .exe。
  const preferredExe =
    existingExes.find((p) => p.toLowerCase().includes('node_modules') && !isNodeExe(p)) ??
    existingExes.find((p) => !isNodeExe(p))
  if (preferredExe) return makeSpawnSpec(preferredExe, args, opts)

  const jsEntry = refs.find((p) => /\.(?:js|cjs|mjs)$/i.test(p) && isFile(p))
  if (jsEntry) {
    const shimNode = refs.find((p) => isNodeExe(p) && isFile(p))
    const pathNode = parsePathDirs(env)
      .map((dir) => path.join(dir, 'node.exe'))
      .find((p) => isFile(p))
    const nodeExe = shimNode ?? pathNode ?? 'node'
    return makeSpawnSpec(nodeExe, [jsEntry, ...args], opts)
  }

  // 仅剩 node.exe 等解释器引用且无 JS 入口时，按第一个可用 .exe 处理。
  const fallbackExe = existingExes[0]
  if (fallbackExe) return makeSpawnSpec(fallbackExe, args, opts)
  return null
}

/**
 * 无法解析 shim（非 npm 标准 shim / 找不到入口）时的兜底方案：
 * 仍用完整路径 cmd.exe 执行旧逻辑，由 cmd 二次解析（存在注入/长度限制风险，仅作最后手段）。
 */
function makeCmdFallback(
  file: string,
  args: string[],
  opts: SpawnOpts,
  env: Record<string, string | undefined>
): SpawnSpec {
  return makeSpawnSpec(resolveCmdExe(env), ['/d', '/c', file, ...args], opts)
}

/**
 * 解析真实入口并生成直接 spawn 的参数，避免 Windows 下经 cmd.exe 二次解析用户参数。
 * 导出仅用于单测与内部使用。
 */
export function buildSpawnSpec(
  file: string,
  args: string[],
  opts: SpawnOpts,
  env: Record<string, string | undefined> = process.env,
  platform: NodeJS.Platform = process.platform
): SpawnSpec {
  if (platform !== 'win32') return makeSpawnSpec(file, args, opts)

  const hasSeparator = file.includes('\\') || file.includes('/')
  if (hasSeparator) {
    const target = path.isAbsolute(file) ? file : path.resolve(opts.cwd, file)
    const ext = path.extname(target).toLowerCase()
    if (ext === '.cmd' || ext === '.bat') {
      return resolveShim(target, args, opts, env) ?? makeCmdFallback(file, args, opts, env)
    }
    return makeSpawnSpec(target, args, opts)
  }

  const found = findOnPath(file, env)
  if (found) {
    const ext = path.extname(found).toLowerCase()
    if (ext === '.cmd' || ext === '.bat') {
      return resolveShim(found, args, opts, env) ?? makeCmdFallback(file, args, opts, env)
    }
    return makeSpawnSpec(found, args, opts)
  }

  return makeCmdFallback(file, args, opts, env)
}

export function defaultPtySpawner(): PtySpawner {
  return (file, args, opts) => {
    // Lazy require so unit tests never load the native node-pty addon.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const pty = require('node-pty') as typeof import('node-pty')
    const spec = buildSpawnSpec(file, args, opts, process.env, process.platform)
    const spawned = pty.spawn(spec.file, spec.args, spec.ptyOpts)
    realPtys.add(spawned)
    return spawned
  }
}

interface Live {
  pty: PtyLike
  killing: boolean
}

export class SessionManager {
  private live = new Map<string, Live>()

  constructor(private spawnPty: PtySpawner, private cb: SessionCallbacks) {}

  start(taskId: string, spec: LaunchSpec, cwd: string): number {
    const old = this.live.get(taskId)
    if (old) {
      // 先从 live 移除，保证旧 pty 晚到的 onData/onExit 因同一性不匹配被忽略。
      this.live.delete(taskId)
      this.killPty(old)
    }
    const pty = this.spawnPty(spec.command, spec.args, { cwd, env: spec.env, cols: 120, rows: 30 })
    this.live.set(taskId, { pty, killing: false })
    pty.onData((data) => {
      if (this.live.get(taskId)?.pty === pty) this.cb.onData(taskId, data)
    })
    pty.onExit(({ exitCode }) => {
      if (this.live.get(taskId)?.pty !== pty) return
      this.live.delete(taskId)
      this.cb.onExit(taskId, exitCode ?? null)
    })
    return pty.pid
  }

  isAlive(taskId: string): boolean {
    return this.live.has(taskId)
  }

  write(taskId: string, data: string): void {
    const l = this.live.get(taskId)
    if (!l) return
    try {
      l.pty.write(data)
    } catch {
      /* ignore write after exit */
    }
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
    const target = this.live.get(taskId)
    if (!target) return
    try {
      target.pty.write('\x03')
    } catch {
      /* ignore */
    }
    const timer = setTimeout(() => {
      const cur = this.live.get(taskId)
      if (!cur || cur.pty !== target.pty) return
      this.killPty(cur)
    }, 1500)
    timer.unref?.()
  }

  kill(taskId: string): void {
    const l = this.live.get(taskId)
    if (l) this.killPty(l)
  }

  killAll(): void {
    const all = [...this.live.values()]
    // 先清空 live，即使 kill 同步触发 onExit 也因同一性不匹配被忽略（关机语义）。
    this.live.clear()
    for (const l of all) this.killPty(l)
  }

  private killPty(l: Live): void {
    if (l.killing) return
    l.killing = true

    const pid = l.pty.pid
    if (process.platform === 'win32' && Number.isInteger(pid) && pid > 0 && realPtys.has(l.pty)) {
      const systemRoot = process.env.SystemRoot || 'C:\\Windows'
      const taskkillPath = path.join(systemRoot, 'System32', 'taskkill.exe')
      try {
        execFile(taskkillPath, ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => {
          /* best effort：进程可能已退出或无权限，忽略错误 */
        })
      } catch {
        /* best effort */
      }
    }

    try {
      l.pty.kill()
    } catch {
      /* ignore */
    }
  }
}
