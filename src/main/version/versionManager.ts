import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { AGENT_PACKAGES } from '../../shared/defaults'
import type { AgentKind, VersionInfo } from '../../shared/types'

const pExecFile = promisify(execFile)

export interface VersionDeps {
  exec(cmd: string, args: string[], timeoutMs: number): Promise<{ stdout: string; stderr: string }>
  runStream(cmd: string, args: string[], onChunk: (chunk: string) => void): Promise<{ code: number; output: string }>
  now?: () => number
}

export function defaultVersionDeps(): VersionDeps {
  return {
    exec: async (cmd, args, timeoutMs) => {
      const r = await pExecFile(cmd, args, { timeout: timeoutMs, shell: true, windowsHide: true, maxBuffer: 4 * 1024 * 1024 })
      return { stdout: String(r.stdout), stderr: String(r.stderr) }
    },
    runStream: (cmd, args, onChunk) =>
      new Promise((resolve) => {
        const child = spawn(cmd, args, { shell: true, windowsHide: true })
        let output = ''
        const push = (d: Buffer) => {
          const s = d.toString('utf8')
          output += s
          onChunk(s)
        }
        child.stdout?.on('data', push)
        child.stderr?.on('data', push)
        child.on('error', (e) => resolve({ code: 1, output: output + e.message }))
        child.on('close', (code) => resolve({ code: code ?? 1, output }))
      })
  }
}

export function parseLocalVersion(stdout: string): string | null {
  const m = stdout.match(/(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)/)
  return m ? m[1] : null
}

export function compareSemver(a: string, b: string): number {
  const core = (v: string) =>
    v
      .split('-')[0]
      .split('+')[0]
      .split('.')
      .map((x) => parseInt(x, 10) || 0)
  const pa = core(a)
  const pb = core(b)
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (d !== 0) return d > 0 ? 1 : -1
  }
  const aPre = a.includes('-')
  const bPre = b.includes('-')
  if (aPre && !bPre) return -1
  if (!aPre && bPre) return 1
  return 0
}

export const AGENTS: AgentKind[] = ['claude', 'codex']

function emptyInfo(agent: AgentKind): VersionInfo {
  return {
    agent,
    packageName: AGENT_PACKAGES[agent],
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

  constructor(private deps: VersionDeps = defaultVersionDeps()) {}

  private now(): number {
    return this.deps.now ? this.deps.now() : Date.now()
  }

  getCached(): VersionInfo[] {
    return AGENTS.map((a) => this.cache[a] ?? emptyInfo(a))
  }

  async getLocal(agent: AgentKind): Promise<string | null> {
    try {
      const r = await this.deps.exec(agent, ['--version'], 10_000)
      return parseLocalVersion(`${r.stdout}\n${r.stderr}`)
    } catch {
      return null
    }
  }

  async check(agent: AgentKind): Promise<VersionInfo> {
    const local = await this.getLocal(agent)
    let latest: string | null = null
    let error: string | null = null
    try {
      const r = await this.deps.exec('npm', ['view', AGENT_PACKAGES[agent], 'version'], 10_000)
      const v = r.stdout.trim().split(/\s+/).pop() ?? ''
      if (/^\d+\.\d+\.\d+/.test(v)) latest = v
      else error = '无法解析 npm 版本输出'
    } catch (e) {
      error = e instanceof Error ? e.message : String(e)
    }
    const info: VersionInfo = {
      agent,
      packageName: AGENT_PACKAGES[agent],
      localVersion: local,
      latestVersion: latest,
      updateAvailable: !!local && !!latest && compareSemver(latest, local) > 0,
      error,
      checkedAt: this.now()
    }
    this.cache[agent] = info
    return info
  }

  async checkAll(): Promise<VersionInfo[]> {
    return Promise.all(AGENTS.map((a) => this.check(a)))
  }

  async upgrade(agent: AgentKind, onChunk: (chunk: string) => void): Promise<{ ok: boolean; error?: string }> {
    if (this.upgrading.has(agent)) return { ok: false, error: '该组件正在升级中' }
    this.upgrading.add(agent)
    try {
      const r = await this.deps.runStream('npm', ['i', '-g', `${AGENT_PACKAGES[agent]}@latest`], onChunk)
      if (r.code !== 0) {
        return {
          ok: false,
          error: r.output
            .trim()
            .split('\n')
            .slice(-5)
            .join('\n') || `npm 退出码 ${r.code}`
        }
      }
      const fresh = await this.check(agent)
      if (!fresh.localVersion) return { ok: false, error: '升级命令已执行，但无法读取新版本号' }
      return { ok: true }
    } finally {
      this.upgrading.delete(agent)
    }
  }
}
