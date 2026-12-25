import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi, type Mock } from 'vitest'
import {
  SessionManager,
  buildSpawnSpec,
  type PtyLike,
  type PtySpawner
} from '../../src/main/sessions/sessionManager'

const tmpDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'agent-panel-sm-'))
  tmpDirs.push(dir)
  return dir
}

function touchFile(filePath: string, content = ''): string {
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, content, 'utf8')
  return filePath
}

function winEnv(overrides: Record<string, string | undefined>): Record<string, string | undefined> {
  return {
    SystemRoot: 'C:\\Windows',
    ComSpec: 'C:\\Windows\\System32\\cmd.exe',
    ...overrides
  }
}

const baseOpts = { cwd: 'C:\\demo', env: { A: '1' }, cols: 120, rows: 30 }

interface FakePty extends PtyLike {
  writes: string[]
  killed: boolean
  killCount: number
  throwOnWrite: boolean
  throwOnResize: boolean
  resize: Mock<(cols: number, rows: number) => void>
  emitData(data: string): void
  emitExit(exitCode: number | null): void
}

interface SpawnCall {
  file: string
  args: string[]
  opts: { cwd: string; env: Record<string, string>; cols: number; rows: number }
  pty: FakePty
}

function makeSpawner() {
  const calls: SpawnCall[] = []
  let nextPid = 4242
  const spawner: PtySpawner = (file, args, opts) => {
    let dataCb: (d: string) => void = () => {}
    let exitCb: (e: { exitCode: number | null }) => void = () => {}
    const pty: FakePty = {
      pid: nextPid++,
      writes: [] as string[],
      killed: false,
      killCount: 0,
      throwOnWrite: false,
      throwOnResize: false,
      onData: (cb: (d: string) => void) => {
        dataCb = cb
      },
      onExit: (cb: (e: { exitCode: number | null }) => void) => {
        exitCb = cb
      },
      write: (d: string) => {
        if (pty.throwOnWrite) throw new Error('write failed')
        pty.writes.push(d)
      },
      resize: vi.fn((_cols: number, _rows: number) => {
        if (pty.throwOnResize) throw new Error('resize failed')
      }),
      kill: () => {
        pty.killed = true
        pty.killCount += 1
      },
      emitData: (d: string) => dataCb(d),
      emitExit: (code: number | null) => exitCb({ exitCode: code })
    }
    calls.push({ file, args, opts, pty })
    return pty
  }
  return { spawner, calls }
}

afterEach(() => {
  vi.useRealTimers()
  for (const dir of tmpDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('buildSpawnSpec', () => {
  it('passes through directly on non-Windows and filters non-string env values', () => {
    const args = ['a', 'b']
    const spec = buildSpawnSpec(
      'claude',
      args,
      {
        cwd: '/demo',
        env: { A: '1', B: undefined as unknown as string, C: 2 as unknown as string },
        cols: 100,
        rows: 40
      },
      {},
      'linux'
    )
    expect(spec.file).toBe('claude')
    expect(spec.args).toEqual(['a', 'b'])
    expect(spec.ptyOpts).toEqual({ name: 'xterm-256color', cols: 100, rows: 40, cwd: '/demo', env: { A: '1' } })
  })

  it('prefers .exe over .cmd on Windows and resolves PATH case-insensitively', () => {
    const dir = makeTempDir()
    const exePath = touchFile(path.join(dir, 'claude.exe'))
    touchFile(path.join(dir, 'claude.cmd'), '@ECHO off\r\n"%dp0%\\node_modules\\pkg\\claude.exe" %*\r\n')
    const env = winEnv({ Path: `;"${dir}";;`, PATHEXT: '.EXE;.CMD' })

    const spec = buildSpawnSpec('claude', ['hi'], baseOpts, env, 'win32')
    expect(spec.file).toBe(exePath)
    expect(spec.args).toEqual(['hi'])
    expect(spec.ptyOpts).toEqual({
      name: 'xterm-256color',
      cols: 120,
      rows: 30,
      cwd: 'C:\\demo',
      env: { A: '1' }
    })
  })

  it('resolves a claude-style npm .cmd shim to its native .exe entry', () => {
    const dir = makeTempDir()
    const exePath = touchFile(path.join(dir, 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe'))
    touchFile(
      path.join(dir, 'claude.cmd'),
      '@ECHO off\r\n"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe"   %*\r\n'
    )
    const env = winEnv({ PATH: dir, PATHEXT: '.COM;.EXE;.BAT;.CMD' })

    const spec = buildSpawnSpec('claude', ['--flag', 'value'], baseOpts, env, 'win32')
    expect(spec.file).toBe(exePath)
    expect(spec.args).toEqual(['--flag', 'value'])
  })

  it('resolves a codex-style npm .cmd shim to node plus the js entry', () => {
    const dir = makeTempDir()
    const nodeExe = touchFile(path.join(dir, 'node.exe'))
    const jsEntry = touchFile(path.join(dir, 'node_modules', '@openai', 'codex', 'bin', 'codex.js'))
    touchFile(
      path.join(dir, 'codex.cmd'),
      [
        '@ECHO off',
        'IF EXIST "%dp0%\\node.exe" ( SET "_prog=%dp0%\\node.exe" ) ELSE ( SET "_prog=node" )',
        '"%_prog%"  "%~dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*'
      ].join('\r\n')
    )
    const env = winEnv({ PATH: dir })

    const spec = buildSpawnSpec('codex', ['exec', 'hello'], baseOpts, env, 'win32')
    expect(spec.file).toBe(nodeExe)
    expect(spec.args).toEqual([jsEntry, 'exec', 'hello'])
  })

  it('resolves node from PATH or bare node for js shims without a shim-local node.exe', () => {
    const shimDir = makeTempDir()
    const nodeDir = makeTempDir()
    const jsEntry = touchFile(path.join(shimDir, 'app.js'))
    touchFile(path.join(shimDir, 'app.cmd'), '@ECHO off\r\n"%~dp0%\\app.js" %*\r\n')
    const pathNode = touchFile(path.join(nodeDir, 'node.exe'))

    const withPathNode = buildSpawnSpec('app', ['x'], baseOpts, winEnv({ PATH: `${shimDir};${nodeDir}` }), 'win32')
    expect(withPathNode.file).toBe(pathNode)
    expect(withPathNode.args).toEqual([jsEntry, 'x'])

    const withoutNode = buildSpawnSpec('app', ['y'], baseOpts, winEnv({ PATH: shimDir }), 'win32')
    expect(withoutNode.file).toBe('node')
    expect(withoutNode.args).toEqual([jsEntry, 'y'])
  })

  it('preserves multiline prompts and shell metacharacters verbatim', () => {
    const dir = makeTempDir()
    const exePath = touchFile(path.join(dir, 'node_modules', 'pkg', 'cli.exe'))
    touchFile(path.join(dir, 'cli.cmd'), '@ECHO off\r\n"%dp0%\\node_modules\\pkg\\cli.exe" %*\r\n')
    const args = ['-p', 'line1\nline2 & echo pwned', '%USERNAME% "quoted" | more', '100%']

    const spec = buildSpawnSpec('cli', args, baseOpts, winEnv({ PATH: dir }), 'win32')
    expect(spec.file).toBe(exePath)
    expect(spec.args).toEqual(args)
  })

  it('handles direct paths on Windows for both .exe and .cmd shims', () => {
    const dir = makeTempDir()
    const exePath = touchFile(path.join(dir, 'tool.exe'))
    const specExe = buildSpawnSpec(exePath, ['--x'], baseOpts, winEnv({}), 'win32')
    expect(specExe.file).toBe(exePath)
    expect(specExe.args).toEqual(['--x'])

    const realExe = touchFile(path.join(dir, 'node_modules', 'pkg', 'cli.exe'))
    const shim = touchFile(path.join(dir, 'cli.cmd'), '@ECHO off\r\n"%dp0%\\node_modules\\pkg\\cli.exe" %*\r\n')
    const specShim = buildSpawnSpec(shim, ['--y'], baseOpts, winEnv({}), 'win32')
    expect(specShim.file).toBe(realExe)
    expect(specShim.args).toEqual(['--y'])
  })

  it('falls back to full-path cmd.exe for an unresolvable .cmd shim', () => {
    const dir = makeTempDir()
    touchFile(path.join(dir, 'broken.cmd'), '@ECHO off\r\necho not a standard npm shim\r\n')
    const args = ['a&b', 'multi\nline']
    const env = winEnv({ ComSpec: '"C:\\Windows\\System32\\cmd.exe"', PATH: dir })

    const spec = buildSpawnSpec('broken', args, baseOpts, env, 'win32')
    expect(spec.file).toBe('C:\\Windows\\System32\\cmd.exe')
    expect(spec.args).toEqual(['/d', '/c', 'broken', ...args])
  })

  it('validates ComSpec and falls back to System32 cmd.exe when invalid', () => {
    const dir = makeTempDir()
    touchFile(path.join(dir, 'broken.cmd'), '@ECHO off\r\n')

    for (const [ComSpec, SystemRoot] of [
      ['cmd.exe', 'C:\\WinTest'],
      ['C:\\Windows\\System32\\powershell.exe', 'C:\\WinTest']
    ]) {
      const spec = buildSpawnSpec('broken', ['x'], baseOpts, { PATH: dir, ComSpec, SystemRoot }, 'win32')
      expect(spec.file).toBe(path.join('C:\\WinTest', 'System32', 'cmd.exe'))
      expect(spec.args).toEqual(['/d', '/c', 'broken', 'x'])
    }

    const noSystemRoot = buildSpawnSpec('missing', ['y'], baseOpts, { PATH: dir, ComSpec: 'cmd.exe' }, 'win32')
    expect(noSystemRoot.file).toBe(path.join('C:\\Windows', 'System32', 'cmd.exe'))
    expect(noSystemRoot.args).toEqual(['/d', '/c', 'missing', 'y'])
  })
})

describe('SessionManager', () => {
  const launchSpec = { command: 'claude', args: [], env: {}, codexHome: null }

  it('starts a pty, forwards data/exit, write and resize', () => {
    const { spawner, calls } = makeSpawner()
    const data: string[] = []
    const exits: [string, number | null][] = []
    const sm = new SessionManager(spawner, { onData: (id, d) => data.push(`${id}:${d}`), onExit: (id, c) => exits.push([id, c]) })
    const pid = sm.start('t1', { command: 'claude', args: ['hi'], env: { A: '1' }, codexHome: null }, 'C:\\demo')
    expect(pid).toBe(4242)
    expect(calls[0].file).toBe('claude')
    expect(calls[0].args).toEqual(['hi'])
    expect(calls[0].opts.cwd).toBe('C:\\demo')
    expect(calls[0].opts.env.A).toBe('1')
    expect(calls[0].opts.cols).toBe(120)
    expect(calls[0].opts.rows).toBe(30)
    expect(sm.isAlive('t1')).toBe(true)

    calls[0].pty.emitData('hello')
    expect(data).toEqual(['t1:hello'])
    sm.write('t1', 'abc')
    expect(calls[0].pty.writes).toEqual(['abc'])
    sm.resize('t1', 120, 40)
    expect(calls[0].pty.resize).toHaveBeenCalledWith(120, 40)

    calls[0].pty.emitExit(0)
    expect(exits).toEqual([['t1', 0]])
    expect(sm.isAlive('t1')).toBe(false)
    // 同一 pty 重复退出不再触发 onExit
    calls[0].pty.emitExit(0)
    expect(exits).toEqual([['t1', 0]])
  })

  it('interrupt sends Ctrl+C then kills after delay', () => {
    vi.useFakeTimers()
    const { spawner, calls } = makeSpawner()
    const sm = new SessionManager(spawner, { onData: () => {}, onExit: () => {} })
    sm.start('t1', launchSpec, 'C:\\demo')
    sm.interrupt('t1')
    expect(calls[0].pty.writes).toEqual(['\x03'])
    expect(calls[0].pty.killed).toBe(false)
    vi.advanceTimersByTime(1600)
    expect(calls[0].pty.killed).toBe(true)
    expect(calls[0].pty.killCount).toBe(1)
  })

  it('killAll kills all live sessions and ignores late exits', () => {
    const { spawner, calls } = makeSpawner()
    const exits: [string, number | null][] = []
    const sm = new SessionManager(spawner, { onData: () => {}, onExit: (id, c) => exits.push([id, c]) })
    sm.start('t1', launchSpec, 'C:\\demo')
    sm.start('t2', launchSpec, 'C:\\demo')
    sm.killAll()
    expect(calls[0].pty.killed).toBe(true)
    expect(calls[1].pty.killed).toBe(true)
    expect(sm.isAlive('t1')).toBe(false)
    expect(sm.isAlive('t2')).toBe(false)

    calls[0].pty.emitExit(0)
    calls[1].pty.emitExit(0)
    expect(exits).toEqual([])
  })

  it('keeps a killed task live until exit, ignores duplicate exits, and passes null exitCode through', () => {
    const { spawner, calls } = makeSpawner()
    const exits: [string, number | null][] = []
    const sm = new SessionManager(spawner, { onData: () => {}, onExit: (id, c) => exits.push([id, c]) })
    sm.start('t1', launchSpec, 'C:\\demo')
    sm.kill('t1')
    expect(calls[0].pty.killed).toBe(true)
    expect(calls[0].pty.killCount).toBe(1)
    expect(sm.isAlive('t1')).toBe(true)
    // 重复 kill 不重复执行
    sm.kill('t1')
    expect(calls[0].pty.killCount).toBe(1)
    expect(exits).toEqual([])

    calls[0].pty.emitExit(null)
    expect(exits).toEqual([['t1', null]])
    expect(sm.isAlive('t1')).toBe(false)
    calls[0].pty.emitExit(1)
    expect(exits).toEqual([['t1', null]])
  })

  it('restarting the same taskId kills the old pty and ignores its late callbacks', () => {
    const { spawner, calls } = makeSpawner()
    const data: string[] = []
    const exits: [string, number | null][] = []
    const sm = new SessionManager(spawner, {
      onData: (id, d) => data.push(`${id}:${d}`),
      onExit: (id, c) => exits.push([id, c])
    })
    const pid1 = sm.start('t1', launchSpec, 'C:\\demo')
    const pid2 = sm.start('t1', launchSpec, 'C:\\demo')
    expect(calls).toHaveLength(2)
    expect(pid1).not.toBe(pid2)
    expect(calls[0].pty.killed).toBe(true)
    expect(calls[0].pty.killCount).toBe(1)
    expect(sm.isAlive('t1')).toBe(true)

    calls[0].pty.emitData('old')
    calls[0].pty.emitExit(0)
    expect(data).toEqual([])
    expect(exits).toEqual([])
    expect(sm.isAlive('t1')).toBe(true)

    calls[1].pty.emitData('new')
    expect(data).toEqual(['t1:new'])
    calls[1].pty.emitExit(3)
    expect(exits).toEqual([['t1', 3]])
    expect(sm.isAlive('t1')).toBe(false)
  })

  it('interrupt timer does not kill a session restarted under the same taskId', () => {
    vi.useFakeTimers()
    const { spawner, calls } = makeSpawner()
    const sm = new SessionManager(spawner, { onData: () => {}, onExit: () => {} })
    sm.start('t1', launchSpec, 'C:\\demo')
    sm.interrupt('t1')
    calls[0].pty.emitExit(0)
    sm.start('t1', launchSpec, 'C:\\demo')
    expect(calls).toHaveLength(2)

    vi.advanceTimersByTime(1600)
    expect(calls[0].pty.killCount).toBe(0)
    expect(calls[1].pty.killed).toBe(false)
    expect(calls[1].pty.killCount).toBe(0)
    expect(sm.isAlive('t1')).toBe(true)
  })

  it('two consecutive interrupts only kill once', () => {
    vi.useFakeTimers()
    const { spawner, calls } = makeSpawner()
    const sm = new SessionManager(spawner, { onData: () => {}, onExit: () => {} })
    sm.start('t1', launchSpec, 'C:\\demo')
    sm.interrupt('t1')
    sm.interrupt('t1')
    expect(calls[0].pty.writes).toEqual(['\x03', '\x03'])
    vi.advanceTimersByTime(1600)
    expect(calls[0].pty.killed).toBe(true)
    expect(calls[0].pty.killCount).toBe(1)
  })

  it('write/resize/kill/interrupt on an unknown taskId are safe no-ops', () => {
    const { spawner, calls } = makeSpawner()
    const sm = new SessionManager(spawner, { onData: () => {}, onExit: () => {} })
    expect(() => {
      sm.write('missing', 'x')
      sm.resize('missing', 80, 24)
      sm.kill('missing')
      sm.interrupt('missing')
    }).not.toThrow()
    expect(calls).toHaveLength(0)
    expect(sm.isAlive('missing')).toBe(false)
  })

  it('swallows write and resize errors', () => {
    const { spawner, calls } = makeSpawner()
    const sm = new SessionManager(spawner, { onData: () => {}, onExit: () => {} })
    sm.start('t1', launchSpec, 'C:\\demo')
    calls[0].pty.throwOnWrite = true
    calls[0].pty.throwOnResize = true
    expect(() => sm.write('t1', 'abc')).not.toThrow()
    expect(() => sm.resize('t1', 100, 40)).not.toThrow()
    expect(calls[0].pty.resize).toHaveBeenCalledWith(100, 40)
  })
})
