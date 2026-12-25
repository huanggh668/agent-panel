import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { homedir } from 'node:os'
import path from 'node:path'
import { AGENT_KINDS, AGENT_META, AGENT_PACKAGES, isAgentKind } from '../../shared/defaults'
import type { AgentKind, VersionInfo } from '../../shared/types'
import { baseEnvObject } from '../sessions/launchTypes'
import { buildSpawnSpec } from '../sessions/sessionManager'

export interface RunStreamOptions {
  timeoutMs?: number
  signal?: AbortSignal
}

export interface VersionDeps {
  exec(cmd: string, args: string[], timeoutMs: number): Promise<{ stdout: string; stderr: string }>
  runStream(
    cmd: string,
    args: string[],
    onChunk: (chunk: string) => void,
    opts?: RunStreamOptions
  ): Promise<{ code: number; output: string }>
  now?: () => number
}

export const AGENTS: AgentKind[] = [...AGENT_KINDS]

const STREAM_TIMEOUT_MS = 10 * 60_000
const MAX_STREAM_OUTPUT = 256 * 1024
const MAX_EXEC_OUTPUT = 256 * 1024
const MAX_ERROR_DETAIL = 1024
const MAX_UPGRADE_ERROR = 2000

function isAgent(value: unknown): value is AgentKind {
  return isAgentKind(value)
}

function packageNameOf(agent: AgentKind): string {
  return isAgent(agent) ? AGENT_PACKAGES[agent] : ''
}

function makeSpawnSpec(cmd: string, args: string[]): ChildProcess {
  const env = baseEnvObject(process.env)
  const spec = buildSpawnSpec(
    cmd,
    args,
    { cwd: process.cwd(), env, cols: 80, rows: 24 },
    process.env,
    process.platform
  )
  return spawn(spec.file, spec.args, { env: spec.ptyOpts.env, windowsHide: true })
}

function killProcessTree(child: ChildProcess): void {
  const pid = child.pid
  if (!pid) {
    try {
      child.kill()
    } catch {
      // 进程可能已经退出
    }
    return
  }
  if (process.platform === 'win32') {
    const systemRoot = process.env.SystemRoot || 'C:\\Windows'
    const taskkill = path.join(systemRoot, 'System32', 'taskkill.exe')
    try {
      execFile(taskkill, ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => {
        try {
          child.kill()
        } catch {
          // 进程可能已经退出
        }
      })
    } catch {
      try {
        child.kill()
      } catch {
        // 进程可能已经退出
      }
    }
    return
  }
  try {
    child.kill('SIGTERM')
  } catch {
    // 进程可能已经退出
  }
  const timer = setTimeout(() => {
    try {
      child.kill('SIGKILL')
    } catch {
      // 进程可能已经退出
    }
  }, 2000)
  timer.unref?.()
}

function spawnErrorMessage(e: NodeJS.ErrnoException): string {
  if (e.code === 'ENOENT') return '未检测到命令，请确认已安装并在 PATH 中'
  return e.message || '命令执行失败'
}

function summarizeExecFailure(stdout: string, stderr: string): string {
  const raw = [stderr.trim(), stdout.trim()].filter(Boolean).join('\n')
  return raw.length > MAX_ERROR_DETAIL ? raw.slice(-MAX_ERROR_DETAIL) : raw
}

function toErrorMessage(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e)
  if (msg.includes('检查超时')) return '检查超时'
  if (msg.includes('未检测到命令')) return '未检测到命令，请确认已安装并在 PATH 中'
  return msg
}

export function defaultVersionDeps(): VersionDeps {
  return {
    exec: (cmd, args, timeoutMs) =>
      new Promise((resolve, reject) => {
        let child: ChildProcess
        try {
          child = makeSpawnSpec(cmd, args)
        } catch (e) {
          reject(e)
          return
        }
        child.stdout?.setEncoding('utf8')
        child.stderr?.setEncoding('utf8')
        let stdout = ''
        let stderr = ''
        let settled = false
        let timer: NodeJS.Timeout | undefined

        const cleanup = () => {
          if (timer) {
            clearTimeout(timer)
            timer = undefined
          }
        }
        const fail = (err: Error) => {
          if (settled) return
          settled = true
          cleanup()
          reject(err)
        }
        const finish = () => {
          if (settled) return
          settled = true
          cleanup()
          resolve({ stdout, stderr })
        }

        if (timeoutMs > 0 && Number.isFinite(timeoutMs)) {
          timer = setTimeout(() => {
            if (settled) return
            killProcessTree(child)
            fail(new Error('检查超时'))
          }, timeoutMs)
        }

        const onData = (target: 'stdout' | 'stderr') => (d: Buffer | string) => {
          if (settled) return
          const s = typeof d === 'string' ? d : d.toString('utf8')
          if (target === 'stdout') stdout = (stdout + s).slice(-MAX_EXEC_OUTPUT)
          else stderr = (stderr + s).slice(-MAX_EXEC_OUTPUT)
        }
        child.stdout?.on('data', onData('stdout'))
        child.stderr?.on('data', onData('stderr'))
        child.on('error', (e: NodeJS.ErrnoException) => {
          if (settled) return
          fail(new Error(spawnErrorMessage(e)))
        })
        child.on('close', (code, signal) => {
          if (settled) return
          if (code === 0) {
            finish()
            return
          }
          const detail = summarizeExecFailure(stdout, stderr)
          const status = code ?? (signal ? `信号 ${signal}` : 1)
          fail(new Error(detail ? `命令失败（退出码 ${status}）：${detail}` : `命令失败（退出码 ${status}）`))
        })
      }),

    runStream: (cmd, args, onChunk, opts) =>
      new Promise((resolve) => {
        const timeoutMs = opts?.timeoutMs ?? STREAM_TIMEOUT_MS
        const signal = opts?.signal
        if (signal?.aborted) {
          resolve({ code: 125, output: '升级已取消' })
          return
        }
        let child: ChildProcess
        try {
          child = makeSpawnSpec(cmd, args)
        } catch (e) {
          resolve({ code: 1, output: e instanceof Error ? e.message : String(e) })
          return
        }
        child.stdout?.setEncoding('utf8')
        child.stderr?.setEncoding('utf8')

        let output = ''
        let settled = false
        let timer: NodeJS.Timeout | undefined

        const cleanup = () => {
          if (timer) {
            clearTimeout(timer)
            timer = undefined
          }
          signal?.removeEventListener('abort', onAbort)
        }
        const finish = (result: { code: number; output: string }) => {
          if (settled) return
          settled = true
          cleanup()
          resolve(result)
        }
        const onAbort = () => {
          if (settled) return
          killProcessTree(child)
          finish({ code: 125, output: `${output}\n升级已取消` })
        }

        if (timeoutMs > 0 && Number.isFinite(timeoutMs)) {
          timer = setTimeout(() => {
            if (settled) return
            killProcessTree(child)
            finish({ code: 124, output: `${output}\n升级超时，已终止进程` })
          }, timeoutMs)
        }
        signal?.addEventListener('abort', onAbort, { once: true })

        const push = (d: Buffer | string) => {
          if (settled) return
          const s = typeof d === 'string' ? d : d.toString('utf8')
          output = (output + s).slice(-MAX_STREAM_OUTPUT)
          try {
            onChunk(s)
          } catch {
            // 上游回调异常不应中断子进程生命周期或导致 Promise 永不 settle
          }
        }
        child.stdout?.on('data', push)
        child.stderr?.on('data', push)
        child.on('error', (e: NodeJS.ErrnoException) => {
          if (settled) return
          const msg = spawnErrorMessage(e)
          finish({ code: 1, output: `${output}${output ? '\n' : ''}${msg}` })
        })
        child.on('close', (code) => {
          if (settled) return
          finish({ code: code ?? 1, output })
        })
      })
  }
}

const LOCAL_VERSION_LINE_RE =
  /^\s*(?:[A-Za-z][A-Za-z0-9 -]*\s+)?v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)\s*$/
const LOOSE_VERSION_RE = /(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)/

function matchVersionLine(text: string): string | null {
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(LOCAL_VERSION_LINE_RE)
    if (m) return m[1]
  }
  return null
}

export function parseLocalVersion(stdout: string, stderr = ''): string | null {
  return (
    matchVersionLine(stdout) ??
    matchVersionLine(stderr) ??
    stdout.match(LOOSE_VERSION_RE)?.[1] ??
    stderr.match(LOOSE_VERSION_RE)?.[1] ??
    null
  )
}

function stripQuotes(value: string): string {
  const t = value.trim()
  if (t.length >= 2 && ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'")))) {
    return t.slice(1, -1).trim()
  }
  return t
}

function parseNpmVersion(stdout: string): string | null {
  let found: string | null = null
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = stripQuotes(rawLine)
    for (const rawToken of line.split(/\s+/)) {
      const token = stripQuotes(rawToken)
      const m = token.match(/^v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)$/)
      if (m) found = m[1]
    }
  }
  return found
}

interface ParsedSemver {
  core: number[]
  pre: string[]
}

function parseSemver(version: string): ParsedSemver {
  const clean = version
    .trim()
    .replace(/^[=v]+/i, '')
    .trim()
  const withoutBuild = clean.split('+')[0] ?? ''
  const dash = withoutBuild.indexOf('-')
  const coreStr = dash >= 0 ? withoutBuild.slice(0, dash) : withoutBuild
  const preStr = dash >= 0 ? withoutBuild.slice(dash + 1) : ''
  return {
    core: coreStr.split('.').map((x) => parseInt(x, 10) || 0),
    pre: preStr ? preStr.split('.').filter((x) => x.length > 0) : []
  }
}

export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a)
  const pb = parseSemver(b)
  const coreLen = Math.max(pa.core.length, pb.core.length, 3)
  for (let i = 0; i < coreLen; i++) {
    const d = (pa.core[i] ?? 0) - (pb.core[i] ?? 0)
    if (d !== 0) return d > 0 ? 1 : -1
  }
  if (pa.pre.length === 0 && pb.pre.length === 0) return 0
  if (pa.pre.length === 0) return 1
  if (pb.pre.length === 0) return -1
  const preLen = Math.max(pa.pre.length, pb.pre.length)
  for (let i = 0; i < preLen; i++) {
    const x = pa.pre[i]
    const y = pb.pre[i]
    if (x === undefined) return -1
    if (y === undefined) return 1
    if (x === y) continue
    const xn = /^\d+$/.test(x)
    const yn = /^\d+$/.test(y)
    if (xn && yn) {
      const diff = parseInt(x, 10) - parseInt(y, 10)
      if (diff !== 0) return diff > 0 ? 1 : -1
    } else if (xn) {
      return -1
    } else if (yn) {
      return 1
    } else {
      return x < y ? -1 : 1
    }
  }
  return 0
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function redactLine(line: string): string {
  let out = line
  const home = homedir()
  if (home) {
    for (const variant of new Set([home, home.replace(/\\/g, '/')])) {
      if (variant) out = out.replace(new RegExp(escapeRegExp(variant), 'gi'), '~')
    }
  }
  // 兜底脱敏其他用户的目录，避免日志残留用户名。
  out = out.replace(/\b[A-Za-z]:\\Users\\[^\\\s"'`]+/gi, '~')
  out = out.replace(/\b[A-Za-z]:\/Users\/[^/\s"'`]+/gi, '~')
  out = out.replace(/(^|[\s("'`])(\/(?:home|Users)\/[^/\s"'`]+)/g, '$1~')
  // 脱敏 URL 中的凭据：//user:pass@host → //host
  out = out.replace(/(\/\/)[^/\s:@]+:[^/\s@]*@/g, '$1')
  return out
}

export function formatUpgradeError(output: string, code: number): string {
  const cleaned = output
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.trimEnd())
    .filter((line) => line.trim().length > 0)
    .filter((line) => !/^\s*npm (?:error|ERR!)\s+at\b/i.test(line))
    .filter((line) => !line.toLowerCase().includes('a complete log of this run'))
    .map(redactLine)

  const codeLines = cleaned.filter((line) => /npm (?:error|ERR!) code\b/i.test(line))
  const tailLines = cleaned.slice(-5)
  const picked: string[] = []
  for (const line of [...codeLines, ...tailLines]) {
    if (!picked.includes(line)) picked.push(line)
  }
  const text = picked.join('\n').trim()
  if (!text) return `npm 退出码 ${code}`
  return text.length > MAX_UPGRADE_ERROR ? text.slice(0, MAX_UPGRADE_ERROR) : text
}

function emptyInfo(agent: AgentKind): VersionInfo {
  return {
    agent,
    packageName: packageNameOf(agent),
    localVersion: null,
    latestVersion: null,
    updateAvailable: false,
    error: null,
    checkedAt: 0
  }
}

export class VersionManager {
  private cache: Partial<Record<AgentKind, VersionInfo>> = {}
  private upgrading = new Set<AgentKind>()
  private activeUpgrades = new Map<AgentKind, AbortController>()
  private epoch: Record<AgentKind, number> = { claude: 0, codex: 0, opencode: 0, pi: 0 }
  private checkSeq: Record<AgentKind, number> = { claude: 0, codex: 0, opencode: 0, pi: 0 }

  constructor(private deps: VersionDeps = defaultVersionDeps()) {}

  private now(): number {
    return this.deps.now ? this.deps.now() : Date.now()
  }

  getCached(): VersionInfo[] {
    return AGENTS.map((a) => ({ ...(this.cache[a] ?? emptyInfo(a)) }))
  }

  async getLocal(agent: AgentKind): Promise<string | null> {
    if (!isAgent(agent)) return null
    try {
      const r = await this.deps.exec(AGENT_META[agent].command, ['--version'], 10_000)
      return parseLocalVersion(r.stdout, r.stderr)
    } catch {
      return null
    }
  }

  async check(agent: AgentKind): Promise<VersionInfo> {
    if (!isAgent(agent)) {
      const info = emptyInfo(agent)
      info.error = '未知组件'
      return info
    }
    const pkg = AGENT_PACKAGES[agent]
    const myEpoch = this.epoch[agent]
    const mySeq = ++this.checkSeq[agent]

    const [local, view] = await Promise.all([
      this.getLocal(agent),
      (async (): Promise<{ latest: string | null; error: string | null }> => {
        try {
          const r = await this.deps.exec('npm', ['view', pkg, 'version'], 10_000)
          const latest = parseNpmVersion(r.stdout)
          if (latest) return { latest, error: null }
          return { latest: null, error: '无法解析 npm 版本输出' }
        } catch (e) {
          return { latest: null, error: toErrorMessage(e) }
        }
      })()
    ])

    const info: VersionInfo = {
      agent,
      packageName: pkg,
      localVersion: local,
      latestVersion: view.latest,
      updateAvailable: !!local && !!view.latest && compareSemver(view.latest, local) > 0,
      error: view.error,
      checkedAt: this.now()
    }
    if (this.epoch[agent] === myEpoch && this.checkSeq[agent] === mySeq) {
      this.cache[agent] = info
    }
    return info
  }

  async checkAll(): Promise<VersionInfo[]> {
    return Promise.all(AGENTS.map((a) => this.check(a)))
  }

  async upgrade(agent: AgentKind, onChunk: (chunk: string) => void): Promise<{ ok: boolean; error?: string }> {
    if (!isAgent(agent)) return { ok: false, error: '未知组件' }
    if (this.upgrading.has(agent)) return { ok: false, error: '该组件正在升级中' }

    const pkg = AGENT_PACKAGES[agent]
    this.upgrading.add(agent)
    this.epoch[agent]++
    const controller = new AbortController()
    this.activeUpgrades.set(agent, controller)
    const safeOnChunk = (chunk: string) => {
      try {
        onChunk(chunk)
      } catch {
        // 回调异常不影响升级流程
      }
    }

    try {
      const r = await this.deps.runStream('npm', ['i', '-g', `${pkg}@latest`], safeOnChunk, {
        signal: controller.signal
      })
      if (r.code !== 0) {
        return { ok: false, error: formatUpgradeError(r.output, r.code) }
      }
      const prev = this.cache[agent]
      const local = await this.getLocal(agent)
      if (!local) return { ok: false, error: '升级命令已执行，但无法读取新版本号' }
      this.epoch[agent]++
      this.checkSeq[agent]++
      const latest = prev?.latestVersion ?? local
      this.cache[agent] = {
        agent,
        packageName: pkg,
        localVersion: local,
        latestVersion: latest,
        updateAvailable: compareSemver(latest, local) > 0,
        error: null,
        checkedAt: this.now()
      }
      return { ok: true }
    } catch (e) {
      return { ok: false, error: toErrorMessage(e) }
    } finally {
      this.activeUpgrades.delete(agent)
      this.upgrading.delete(agent)
    }
  }

  cancel(agent: AgentKind): void {
    this.activeUpgrades.get(agent)?.abort()
  }

  dispose(): void {
    for (const controller of this.activeUpgrades.values()) controller.abort()
  }
}
