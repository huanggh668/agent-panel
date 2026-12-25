import { describe, expect, it } from 'vitest'
import { compareSemver, parseLocalVersion, VersionManager, type VersionDeps } from '../../src/main/version/versionManager'

describe('version parsing', () => {
  it('parses claude and codex version strings', () => {
    expect(parseLocalVersion('2.1.358 (Claude Code)')).toBe('2.1.358')
    expect(parseLocalVersion('codex-cli 0.179.0')).toBe('0.179.0')
    expect(parseLocalVersion('no version here')).toBeNull()
  })

  it('compares semver', () => {
    expect(compareSemver('2.1.10', '2.1.9')).toBe(1)
    expect(compareSemver('2.1.9', '2.1.10')).toBe(-1)
    expect(compareSemver('1.0.0', '1.0.0')).toBe(0)
    expect(compareSemver('1.0.0-beta', '1.0.0')).toBe(-1)
    expect(compareSemver('1.0.0', '1.0.0-beta')).toBe(1)
  })
})

function fakeDeps(state: { local: Record<string, string>; latest: Record<string, string>; failUpgrade?: boolean }) {
  const chunks: string[] = []
  const deps: VersionDeps = {
    exec: async (cmd, args) => {
      if (args[0] === '--version') return { stdout: state.local[cmd] ?? '', stderr: '' }
      if (args[0] === 'view') {
        const pkg = args[1]
        const agent = pkg === '@anthropic-ai/claude-code' ? 'claude' : 'codex'
        if (!state.latest[agent]) throw new Error('network down')
        return { stdout: state.latest[agent] + '\n', stderr: '' }
      }
      throw new Error('unexpected')
    },
    runStream: async (_cmd, _args, onChunk) => {
      if (state.failUpgrade) {
        const out = 'npm ERR! code EACCES\nnpm ERR! permission denied\n'
        onChunk(out)
        chunks.push(out)
        return { code: 1, output: out }
      }
      state.local.claude = state.latest.claude
      onChunk('added 1 package\n')
      chunks.push('added 1 package\n')
      return { code: 0, output: 'added 1 package\n' }
    },
    now: () => 999
  }
  return { deps, chunks }
}

describe('VersionManager', () => {
  it('checks local and latest and flags update', async () => {
    const { deps } = fakeDeps({ local: { claude: '2.1.358 (Claude Code)', codex: 'codex-cli 0.179.0' }, latest: { claude: '2.2.0', codex: '0.179.0' } })
    const vm = new VersionManager(deps)
    const list = await vm.checkAll()
    expect(list.find((v) => v.agent === 'claude')).toMatchObject({ localVersion: '2.1.358', latestVersion: '2.2.0', updateAvailable: true, error: null, checkedAt: 999 })
    expect(list.find((v) => v.agent === 'codex')).toMatchObject({ updateAvailable: false })
    expect(vm.getCached()).toHaveLength(2)
  })

  it('reports npm failure without throwing', async () => {
    const { deps } = fakeDeps({ local: { claude: '2.1.358', codex: '0.179.0' }, latest: {} })
    const info = await new VersionManager(deps).check('claude')
    expect(info.latestVersion).toBeNull()
    expect(info.updateAvailable).toBe(false)
    expect(info.error).toContain('network down')
  })

  it('upgrades and refreshes local version', async () => {
    const { deps, chunks } = fakeDeps({ local: { claude: '2.1.358', codex: '0.179.0' }, latest: { claude: '2.2.0', codex: '0.179.0' } })
    const vm = new VersionManager(deps)
    const seen: string[] = []
    const r = await vm.upgrade('claude', (c) => seen.push(c))
    expect(r.ok).toBe(true)
    expect(seen).toEqual(['added 1 package\n'])
    expect(vm.getCached().find((v) => v.agent === 'claude')?.localVersion).toBe('2.2.0')
  })

  it('returns npm error tail on upgrade failure', async () => {
    const { deps } = fakeDeps({ local: { claude: '2.1.358', codex: '0.179.0' }, latest: { claude: '2.2.0', codex: '0.179.0' }, failUpgrade: true })
    const r = await new VersionManager(deps).upgrade('claude', () => {})
    expect(r.ok).toBe(false)
    expect(r.error).toContain('EACCES')
  })
})
