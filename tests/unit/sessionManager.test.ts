import { afterEach, describe, expect, it, vi } from 'vitest'
import { SessionManager, type PtyLike, type PtySpawner } from '../../src/main/sessions/sessionManager'

function makeSpawner() {
  const calls: { file: string; args: string[]; opts: any; pty: any }[] = []
  const spawner: PtySpawner = (file, args, opts) => {
    let dataCb: (d: string) => void = () => {}
    let exitCb: (e: { exitCode: number | null }) => void = () => {}
    const pty = {
      pid: 4242,
      writes: [] as string[],
      killed: false,
      onData: (cb: (d: string) => void) => (dataCb = cb),
      onExit: (cb: (e: { exitCode: number | null }) => void) => (exitCb = cb),
      write: (d: string) => pty.writes.push(d),
      resize: vi.fn(),
      kill: () => { pty.killed = true },
      emitData: (d: string) => dataCb(d),
      emitExit: (code: number | null) => exitCb({ exitCode: code })
    }
    calls.push({ file, args, opts, pty })
    return pty as PtyLike & typeof pty
  }
  return { spawner, calls }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('SessionManager', () => {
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
  })

  it('interrupt sends Ctrl+C then kills after delay', () => {
    vi.useFakeTimers()
    const { spawner, calls } = makeSpawner()
    const sm = new SessionManager(spawner, { onData: () => {}, onExit: () => {} })
    sm.start('t1', { command: 'claude', args: [], env: {}, codexHome: null }, 'C:\\demo')
    sm.interrupt('t1')
    expect(calls[0].pty.writes).toEqual(['\x03'])
    expect(calls[0].pty.killed).toBe(false)
    vi.advanceTimersByTime(1600)
    expect(calls[0].pty.killed).toBe(true)
  })

  it('killAll kills all live sessions', () => {
    const { spawner, calls } = makeSpawner()
    const sm = new SessionManager(spawner, { onData: () => {}, onExit: () => {} })
    sm.start('t1', { command: 'claude', args: [], env: {}, codexHome: null }, 'C:\\demo')
    sm.killAll()
    expect(calls[0].pty.killed).toBe(true)
    expect(sm.isAlive('t1')).toBe(false)
  })
})
