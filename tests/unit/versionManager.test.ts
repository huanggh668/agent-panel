import { homedir } from 'node:os'
import { describe, expect, it } from 'vitest'
import {
  AGENTS,
  compareSemver,
  formatUpgradeError,
  parseLocalVersion,
  VersionManager,
  type RunStreamOptions,
  type VersionDeps
} from '../../src/main/version/versionManager'

const PKG_TO_AGENT: Record<string, string> = {
  '@anthropic-ai/claude-code': 'claude',
  '@openai/codex': 'codex',
  'opencode-ai': 'opencode',
  '@oh-my-pi/pi-coding-agent': 'pi'
}
const CMD_TO_AGENT: Record<string, string> = {
  claude: 'claude',
  codex: 'codex',
  opencode: 'opencode',
  omp: 'pi'
}

describe('version parsing', () => {
  it('parses claude and codex version strings', () => {
    expect(parseLocalVersion('2.1.358 (Claude Code)')).toBe('2.1.358')
    expect(parseLocalVersion('codex-cli 0.179.0')).toBe('0.179.0')
    expect(parseLocalVersion('omp/19.4.9')).toBe('19.4.9')
    expect(parseLocalVersion('no version here')).toBeNull()
  })

  it('parses version line after warnings, from stderr, and with leading v', () => {
    expect(parseLocalVersion('npm warn deprecated something\nClaude Code 2.1.358\n')).toBe('2.1.358')
    expect(parseLocalVersion('warning: ignore me\ncodex-cli 0.179.0\n')).toBe('0.179.0')
    expect(parseLocalVersion('some warning\n', '2.1.0 (Claude Code)\n')).toBe('2.1.0')
    expect(parseLocalVersion('', 'v2.1.0\n')).toBe('2.1.0')
    expect(parseLocalVersion('v2.1.0')).toBe('2.1.0')
  })

  it('compares semver including pre-release and build metadata', () => {
    expect(compareSemver('2.1.10', '2.1.9')).toBe(1)
    expect(compareSemver('2.1.9', '2.1.10')).toBe(-1)
    expect(compareSemver('1.0.0', '1.0.0')).toBe(0)
    expect(compareSemver('1.0.0-beta', '1.0.0')).toBe(-1)
    expect(compareSemver('1.0.0', '1.0.0-beta')).toBe(1)
    expect(compareSemver('v2.2.0', '2.1.9')).toBe(1)
    expect(compareSemver('=1.0.0', '1.0.0')).toBe(0)
    expect(compareSemver(' 1.0.0 ', '1.0.0')).toBe(0)
    expect(compareSemver('1.0.0-alpha', '1.0.0-beta')).toBe(-1)
    expect(compareSemver('1.0.0-beta.2', '1.0.0-beta.10')).toBe(-1)
    expect(compareSemver('1.0.0-alpha', '1.0.0-alpha.1')).toBe(-1)
    expect(compareSemver('1.0.0-1', '1.0.0-alpha')).toBe(-1)
    expect(compareSemver('1.0.0+build-1', '1.0.0')).toBe(0)
    expect(compareSemver('1.0.0-rc.1+build', '1.0.0-rc.1')).toBe(0)
  })
})

describe('upgrade error formatting', () => {
  it('redacts home directory and URL credentials, removes stack/log noise, and truncates', () => {
    const home = homedir()
    const raw = [
      `npm error path ${home}\\AppData\\Roaming\\npm\\node_modules`,
      'npm error https://alice:secret@registry.example.com/pkg',
      `npm error A complete log of this run can be found in: ${home}\\AppData\\Local\\npm-cache\\_logs\\x.log`,
      'npm error at /some/stack.js:1:2',
      'x'.repeat(3000)
    ].join('\r\n')
    const text = formatUpgradeError(raw, 1)
    expect(text).not.toContain(home)
    expect(text).toContain('~')
    expect(text).not.toContain('alice')
    expect(text).not.toContain('secret')
    expect(text).toContain('registry.example.com/pkg')
    expect(text).not.toContain('A complete log')
    expect(text).not.toContain('npm error at')
    expect(text.length).toBeLessThanOrEqual(2000)
    expect(formatUpgradeError('', 3)).toBe('npm 退出码 3')
  })
})

type AgentKey = 'claude' | 'codex' | 'opencode' | 'pi'

interface FakeState {
  local: Record<string, string>
  latest: Record<string, string>
}

interface FakeOptions {
  local: Record<string, string>
  latest: Record<string, string>
  failUpgrade?: boolean
  upgradeOutput?: string
  viewError?: Error
  postUpgradeLocal?: Partial<Record<AgentKey, string>>
  runStream?: (
    args: string[],
    onChunk: (chunk: string) => void,
    opts: RunStreamOptions | undefined,
    state: FakeState
  ) => Promise<{ code: number; output: string }>
}

function agentFromUpgradeArgs(args: string[]): AgentKey | null {
  for (const [pkg, agent] of Object.entries(PKG_TO_AGENT)) {
    if (args.includes(`${pkg}@latest`)) return agent as AgentKey
  }
  return null
}

function fakeDeps(initial: FakeOptions) {
  const state: FakeState = { local: { ...initial.local }, latest: { ...initial.latest } }
  const chunks: string[] = []
  const execCalls: { cmd: string; args: string[] }[] = []
  const streamCalls: { cmd: string; args: string[]; opts: RunStreamOptions | undefined }[] = []

  const deps: VersionDeps = {
    exec: async (cmd, args) => {
      execCalls.push({ cmd, args: [...args] })
      if (args[0] === '--version') return { stdout: state.local[CMD_TO_AGENT[cmd] ?? cmd] ?? '', stderr: '' }
      if (args[0] === 'view') {
        if (initial.viewError) throw initial.viewError
        const pkg = args[1]
        const agent = PKG_TO_AGENT[pkg]
        if (!agent) throw new Error('unexpected package')
        if (!state.latest[agent]) throw new Error('network down')
        return { stdout: state.latest[agent] + '\n', stderr: '' }
      }
      throw new Error('unexpected')
    },
    runStream: async (cmd, args, onChunk, opts) => {
      streamCalls.push({ cmd, args: [...args], opts })
      if (initial.runStream) return initial.runStream(args, onChunk, opts, state)
      const agent = agentFromUpgradeArgs(args)
      if (!agent) throw new Error('unexpected')
      if (initial.failUpgrade) {
        const out = initial.upgradeOutput ?? 'npm ERR! code EACCES\nnpm ERR! permission denied\n'
        onChunk(out)
        chunks.push(out)
        return { code: 1, output: out }
      }
      const next = initial.postUpgradeLocal?.[agent] ?? state.latest[agent]
      if (next !== undefined) state.local[agent] = next
      onChunk('added 1 package\n')
      chunks.push('added 1 package\n')
      return { code: 0, output: 'added 1 package\n' }
    },
    now: () => 999
  }
  return { deps, state, chunks, execCalls, streamCalls }
}

describe('VersionManager', () => {
  it('checks local and latest and flags update', async () => {
    const { deps } = fakeDeps({
      local: {
        claude: '2.1.358 (Claude Code)',
        codex: 'codex-cli 0.179.0',
        opencode: '0.1.0',
        pi: 'omp/19.4.9'
      },
      latest: { claude: '2.2.0', codex: '0.179.0', opencode: '0.2.0', pi: '19.4.9' }
    })
    const vm = new VersionManager(deps)
    const list = await vm.checkAll()
    expect(list).toHaveLength(4)
    expect(list.map((v) => v.agent).sort()).toEqual(['claude', 'codex', 'opencode', 'pi'])
    expect(list.find((v) => v.agent === 'claude')).toMatchObject({
      localVersion: '2.1.358',
      latestVersion: '2.2.0',
      updateAvailable: true,
      error: null,
      checkedAt: 999
    })
    expect(list.find((v) => v.agent === 'codex')).toMatchObject({ updateAvailable: false })
    expect(list.find((v) => v.agent === 'opencode')).toMatchObject({
      localVersion: '0.1.0', latestVersion: '0.2.0', updateAvailable: true, packageName: 'opencode-ai'
    })
    expect(list.find((v) => v.agent === 'pi')).toMatchObject({
      localVersion: '19.4.9',
      latestVersion: '19.4.9',
      updateAvailable: false,
      packageName: '@oh-my-pi/pi-coding-agent'
    })
    expect(vm.getCached()).toHaveLength(4)
  })

  it('exposes four agents and invokes the right local command per agent', async () => {
    expect(AGENTS).toEqual(['claude', 'codex', 'opencode', 'pi'])
    const { deps, execCalls } = fakeDeps({
      local: { pi: 'omp/19.4.9', opencode: '1.2.3' },
      latest: {}
    })
    const vm = new VersionManager(deps)
    expect(await vm.getLocal('pi')).toBe('19.4.9')
    expect(execCalls[0]).toEqual({ cmd: 'omp', args: ['--version'] })
    expect(await vm.getLocal('opencode')).toBe('1.2.3')
    expect(execCalls[1]).toEqual({ cmd: 'opencode', args: ['--version'] })
  })

  it('upgrades pi using its npm package', async () => {
    const { deps, streamCalls, state } = fakeDeps({
      local: { pi: 'omp/19.4.9' },
      latest: { pi: '19.5.0' }
    })
    const vm = new VersionManager(deps)
    const r = await vm.upgrade('pi', () => {})
    expect(r).toEqual({ ok: true })
    expect(streamCalls[0].args).toEqual(['i', '-g', '@oh-my-pi/pi-coding-agent@latest'])
    expect(state.local.pi).toBe('19.5.0')
    expect(vm.getCached().find((v) => v.agent === 'pi')).toMatchObject({
      localVersion: '19.5.0', latestVersion: '19.5.0', updateAvailable: false
    })
  })

  it('upgrades opencode using its npm package', async () => {
    const { deps, streamCalls } = fakeDeps({
      local: { opencode: '0.1.0' },
      latest: { opencode: '0.2.0' }
    })
    const r = await new VersionManager(deps).upgrade('opencode', () => {})
    expect(r).toEqual({ ok: true })
    expect(streamCalls[0].args).toEqual(['i', '-g', 'opencode-ai@latest'])
  })

  it('parses quoted npm view version output', async () => {
    const { deps } = fakeDeps({
      local: { claude: '2.1.358', codex: '0.179.0' },
      latest: { claude: '"2.2.0"', codex: 'v0.180.0' }
    })
    const info = await new VersionManager(deps).check('claude')
    expect(info.latestVersion).toBe('2.2.0')
    expect(info.updateAvailable).toBe(true)
    const codex = await new VersionManager(deps).check('codex')
    expect(codex.latestVersion).toBe('0.180.0')
  })

  it('reports npm failure without throwing', async () => {
    const { deps } = fakeDeps({ local: { claude: '2.1.358', codex: '0.179.0' }, latest: {} })
    const info = await new VersionManager(deps).check('claude')
    expect(info.latestVersion).toBeNull()
    expect(info.updateAvailable).toBe(false)
    expect(info.error).toContain('network down')
  })

  it('passes through timeout and missing-command error messages', async () => {
    const base = fakeDeps({ local: { claude: '2.1.358', codex: '0.179.0' }, latest: { claude: '2.2.0', codex: '0.179.0' } })
    const timeoutDeps: VersionDeps = {
      ...base.deps,
      exec: async (cmd, args) => {
        if (args[0] === '--version') return { stdout: '2.1.358', stderr: '' }
        throw new Error('检查超时')
      }
    }
    const timeoutInfo = await new VersionManager(timeoutDeps).check('claude')
    expect(timeoutInfo.error).toBe('检查超时')
    expect(timeoutInfo.latestVersion).toBeNull()
    expect(timeoutInfo.updateAvailable).toBe(false)

    const missingDeps: VersionDeps = {
      ...base.deps,
      exec: async (_cmd, args) => {
        if (args[0] === '--version') return { stdout: '2.1.358', stderr: '' }
        throw new Error('未检测到命令，请确认已安装并在 PATH 中')
      }
    }
    const missingInfo = await new VersionManager(missingDeps).check('claude')
    expect(missingInfo.error).toBe('未检测到命令，请确认已安装并在 PATH 中')
  })

  it('getCached returns defensive copies', async () => {
    const { deps } = fakeDeps({
      local: { claude: '2.1.358', codex: '0.179.0' },
      latest: { claude: '2.2.0', codex: '0.179.0' }
    })
    const vm = new VersionManager(deps)
    await vm.checkAll()
    const first = vm.getCached()
    const claude = first.find((v) => v.agent === 'claude')!
    claude.localVersion = '9.9.9'
    claude.error = 'tampered'
    first.pop()
    const again = vm.getCached()
    expect(again).toHaveLength(4)
    expect(again.find((v) => v.agent === 'claude')).toMatchObject({ localVersion: '2.1.358', error: null })
  })

  it('rejects unknown agents without spawning anything', async () => {
    const { deps, execCalls, streamCalls } = fakeDeps({ local: {}, latest: {} })
    const vm = new VersionManager(deps)
    const bad = 'claude & whoami' as unknown as AgentKey
    expect(await vm.getLocal(bad)).toBeNull()
    const info = await vm.check(bad)
    expect(info.error).toContain('未知组件')
    expect(info.packageName).toBe('')
    const r = await vm.upgrade(bad, () => {})
    expect(r.ok).toBe(false)
    expect(r.error).toContain('未知组件')
    expect(execCalls).toHaveLength(0)
    expect(streamCalls).toHaveLength(0)
  })

  it('upgrades and refreshes local version', async () => {
    const { deps, chunks, streamCalls } = fakeDeps({
      local: { claude: '2.1.358', codex: '0.179.0' },
      latest: { claude: '2.2.0', codex: '0.179.0' }
    })
    const vm = new VersionManager(deps)
    const before = await vm.check('claude')
    expect(before).toMatchObject({ localVersion: '2.1.358', latestVersion: '2.2.0', updateAvailable: true })

    const seen: string[] = []
    const r = await vm.upgrade('claude', (c) => seen.push(c))
    expect(r).toEqual({ ok: true })
    expect(seen).toEqual(['added 1 package\n'])
    expect(chunks).toEqual(['added 1 package\n'])
    expect(streamCalls).toHaveLength(1)
    expect(streamCalls[0].cmd).toBe('npm')
    expect(streamCalls[0].args).toEqual(['i', '-g', '@anthropic-ai/claude-code@latest'])
    expect(streamCalls[0].opts?.signal).toBeInstanceOf(AbortSignal)
    expect(vm.getCached().find((v) => v.agent === 'claude')).toMatchObject({
      localVersion: '2.2.0',
      latestVersion: '2.2.0',
      updateAvailable: false,
      error: null
    })
  })

  it('upgrades codex using its own package spec', async () => {
    const { deps, state, streamCalls } = fakeDeps({
      local: { claude: '2.1.358', codex: '0.179.0' },
      latest: { claude: '2.2.0', codex: '0.180.0' }
    })
    const vm = new VersionManager(deps)
    const r = await vm.upgrade('codex', () => {})
    expect(r).toEqual({ ok: true })
    expect(streamCalls[0].args).toEqual(['i', '-g', '@openai/codex@latest'])
    expect(state.local.codex).toBe('0.180.0')
    expect(vm.getCached().find((v) => v.agent === 'codex')).toMatchObject({
      localVersion: '0.180.0',
      latestVersion: '0.180.0',
      updateAvailable: false,
      error: null
    })
  })

  it('returns npm error tail on upgrade failure', async () => {
    const { deps } = fakeDeps({
      local: { claude: '2.1.358', codex: '0.179.0' },
      latest: { claude: '2.2.0', codex: '0.179.0' },
      failUpgrade: true
    })
    const r = await new VersionManager(deps).upgrade('claude', () => {})
    expect(r.ok).toBe(false)
    expect(r.error).toContain('EACCES')
  })

  it('formats multiline npm failure output', async () => {
    const home = homedir()
    const raw = [
      'npm error code E404',
      'npm error 404 Not Found - GET https://registry.npmjs.org/@anthropic-ai%2fclaude-code - Not found',
      'npm error 404',
      'npm error A complete log of this run can be found in: C:\\Users\\someone\\AppData\\Local\\npm-cache\\_logs\\debug.log',
      'npm error at /usr/lib/node_modules/npm/lib/reify.js:123:45',
      'npm error     at async reify (/usr/lib/node_modules/npm/lib/arborist.js:45:7)',
      `npm error path ${home}\\AppData\\Roaming\\npm\\node_modules`,
      'npm error https://alice:secret@registry.example.com/pkg',
      'npm error noise one'
    ].join('\r\n')
    const { deps } = fakeDeps({
      local: { claude: '2.1.358', codex: '0.179.0' },
      latest: { claude: '2.2.0', codex: '0.179.0' },
      failUpgrade: true,
      upgradeOutput: raw
    })
    const r = await new VersionManager(deps).upgrade('claude', () => {})
    expect(r.ok).toBe(false)
    expect(r.error).toContain('E404')
    expect(r.error).not.toContain('A complete log')
    expect(r.error).not.toContain('someone')
    expect(r.error).not.toContain('npm error at')
    expect(r.error).not.toContain('at async reify')
    expect(r.error).not.toContain(home)
    expect(r.error).not.toContain('alice')
    expect(r.error).not.toContain('secret')
  })

  it('rejects a second concurrent upgrade of the same agent, then allows retry', async () => {
    let releaseFirst: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    let runCount = 0
    const { deps, streamCalls } = fakeDeps({
      local: { claude: '2.1.358', codex: '0.179.0' },
      latest: { claude: '2.2.0', codex: '0.179.0' },
      runStream: async (_args, onChunk, _opts, state) => {
        runCount++
        if (runCount === 1) await gate
        state.local.claude = '2.2.0'
        onChunk('added 1 package\n')
        return { code: 0, output: 'added 1 package\n' }
      }
    })
    const vm = new VersionManager(deps)
    const first = vm.upgrade('claude', () => {})
    const second = await vm.upgrade('claude', () => {})
    expect(second).toEqual({ ok: false, error: '该组件正在升级中' })
    expect(streamCalls).toHaveLength(1)

    releaseFirst()
    expect(await first).toEqual({ ok: true })
    const third = await vm.upgrade('claude', () => {})
    expect(third).toEqual({ ok: true })
    expect(streamCalls).toHaveLength(2)
  })

  it('does not let a stale in-flight check overwrite the post-upgrade cache', async () => {
    let releaseUpgrade: () => void = () => {}
    const upgradeGate = new Promise<void>((resolve) => {
      releaseUpgrade = resolve
    })
    const base = fakeDeps({
      local: { claude: '2.1.358', codex: '0.179.0' },
      latest: { claude: '2.2.0', codex: '0.179.0' },
      runStream: async (_args, onChunk, _opts, state) => {
        await upgradeGate
        state.local.claude = '2.2.0'
        onChunk('added 1 package\n')
        return { code: 0, output: 'added 1 package\n' }
      }
    })

    let releaseView: () => void = () => {}
    const viewGate = new Promise<void>((resolve) => {
      releaseView = resolve
    })
    let viewEntered: () => void = () => {}
    const viewStarted = new Promise<void>((resolve) => {
      viewEntered = resolve
    })
    const deps: VersionDeps = {
      ...base.deps,
      exec: async (cmd, args, timeoutMs) => {
        if (args[0] === 'view') {
          viewEntered()
          await viewGate
        }
        return base.deps.exec(cmd, args, timeoutMs)
      }
    }

    const vm = new VersionManager(deps)
    const upgradePromise = vm.upgrade('claude', () => {})
    await Promise.resolve()
    const checkPromise = vm.check('claude')
    await viewStarted

    releaseUpgrade()
    expect(await upgradePromise).toEqual({ ok: true })
    expect(vm.getCached().find((v) => v.agent === 'claude')).toMatchObject({
      localVersion: '2.2.0',
      updateAvailable: false
    })

    releaseView()
    const stale = await checkPromise
    expect(stale.localVersion).toBe('2.1.358')
    expect(stale.updateAvailable).toBe(true)
    expect(vm.getCached().find((v) => v.agent === 'claude')).toMatchObject({
      localVersion: '2.2.0',
      latestVersion: '2.2.0',
      updateAvailable: false,
      error: null
    })
  })

  it('keeps upgrade success when npm view fails', async () => {
    const { deps, execCalls } = fakeDeps({
      local: { claude: '2.1.358', codex: '0.179.0' },
      latest: { claude: '2.2.0', codex: '0.179.0' },
      viewError: new Error('network down')
    })
    const vm = new VersionManager(deps)
    const initial = await vm.check('claude')
    expect(initial.error).toContain('network down')

    const r = await vm.upgrade('claude', () => {})
    expect(r).toEqual({ ok: true })
    expect(vm.getCached().find((v) => v.agent === 'claude')).toMatchObject({
      localVersion: '2.2.0',
      latestVersion: '2.2.0',
      updateAvailable: false,
      error: null
    })
    // 升级阶段只读取本地版本，不再依赖 npm view
    expect(execCalls.filter((c) => c.args[0] === 'view')).toHaveLength(1)
  })

  it('reports error when the new local version cannot be read', async () => {
    const { deps } = fakeDeps({
      local: { claude: '2.1.358', codex: '0.179.0' },
      latest: { claude: '2.2.0', codex: '0.179.0' },
      postUpgradeLocal: { claude: '' }
    })
    const r = await new VersionManager(deps).upgrade('claude', () => {})
    expect(r.ok).toBe(false)
    expect(r.error).toContain('无法读取新版本号')
  })

  it('cancels an in-flight upgrade via abort signal', async () => {
    const base = fakeDeps({
      local: { claude: '2.1.358', codex: '0.179.0' },
      latest: { claude: '2.2.0', codex: '0.179.0' },
      runStream: (_args, onChunk, opts) =>
        new Promise((resolve) => {
          const done = () => {
            onChunk('取消')
            resolve({ code: 125, output: '部分输出\n升级已取消' })
          }
          if (opts?.signal?.aborted) done()
          else opts?.signal?.addEventListener('abort', done, { once: true })
        })
    })
    const vm = new VersionManager(base.deps)
    const p = vm.upgrade('claude', () => {})
    await Promise.resolve()
    vm.cancel('claude')
    const r = await p
    expect(r.ok).toBe(false)
    expect(r.error).toContain('取消')
    expect(base.streamCalls[0].opts?.signal).toBeInstanceOf(AbortSignal)
  })

  it('dispose aborts all in-flight upgrades', async () => {
    const signals: AbortSignal[] = []
    const base = fakeDeps({
      local: { claude: '2.1.358', codex: '0.179.0' },
      latest: { claude: '2.2.0', codex: '0.179.0' },
      runStream: (_args, _onChunk, opts) =>
        new Promise((resolve) => {
          const signal = opts?.signal
          if (signal) signals.push(signal)
          const done = () => resolve({ code: 125, output: '升级已取消' })
          if (signal?.aborted) done()
          else signal?.addEventListener('abort', done, { once: true })
        })
    })
    const vm = new VersionManager(base.deps)
    const p1 = vm.upgrade('claude', () => {})
    const p2 = vm.upgrade('codex', () => {})
    await Promise.resolve()
    vm.dispose()
    const [r1, r2] = await Promise.all([p1, p2])
    expect(r1.ok).toBe(false)
    expect(r1.error).toContain('取消')
    expect(r2.ok).toBe(false)
    expect(r2.error).toContain('取消')
    expect(signals).toHaveLength(2)
    expect(signals.every((s) => s.aborted)).toBe(true)
  })
})
