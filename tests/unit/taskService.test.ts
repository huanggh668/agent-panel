import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { TaskService } from '../../src/main/queue/taskService'
import type { PtyLike, PtySpawner } from '../../src/main/sessions/sessionManager'
import { openDb } from '../../src/main/db/db'
import { createTask, getTask, updateTask } from '../../src/main/db/taskRepo'
import { listAlerts } from '../../src/main/db/alertRepo'
import { DEFAULT_SETTINGS } from '../../src/shared/defaults'
import type { Alert } from '../../src/shared/types'
import type { PanelEvent } from '../../src/shared/ipc'

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

interface SpawnRec {
  file: string
  args: string[]
  opts: any
  writes: string[]
  killed: boolean
  emitExit: (c: number | null) => void
  emitData: (d: string) => void
}

function makeSvc() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tasksvc-'))
  dirs.push(dir)
  const db = openDb(':memory:')
  const spawned: SpawnRec[] = []
  const spawner: PtySpawner = (file, args, opts) => {
    let dataCb: (d: string) => void = () => {}
    let exitCb: (e: { exitCode: number | null }) => void = () => {}
    const rec: SpawnRec = {
      file,
      args,
      opts,
      writes: [],
      killed: false,
      emitExit: (c) => exitCb({ exitCode: c }),
      emitData: (d) => dataCb(d)
    }
    spawned.push(rec)
    const pty: PtyLike = {
      pid: 1000 + spawned.length,
      onData: (cb) => {
        dataCb = cb
      },
      onExit: (cb) => {
        exitCb = cb
      },
      write: (d) => {
        rec.writes.push(d)
      },
      resize: () => {},
      kill: () => {
        rec.killed = true
      }
    }
    return pty
  }
  const toasts: Alert[] = []
  const events: PanelEvent[] = []
  const svc = new TaskService({
    db,
    appData: dir,
    hookReporterPath: 'C:\\app\\hook-reporter.cjs',
    pricingFallbackPath: path.join(dir, 'none-pricing.json'),
    ccSwitchDir: path.join(dir, 'no-ccswitch'),
    hookUrl: 'http://127.0.0.1:1/hook',
    hookToken: 'tok',
    notifier: {
      toast: (a) => {
        toasts.push(a)
      },
      trayUpdate: () => {},
      sound: () => {},
      webhook: async () => ({ ok: true })
    },
    emit: (e) => {
      events.push(e)
    },
    spawnPty: spawner,
    now: () => 50_000
  })
  return { svc, db, dir, spawned, toasts, events }
}

const input = (prompt: string, extra: Record<string, unknown> = {}) => ({
  prompt,
  workdir: 'C:\\Projects\\demo',
  agent: 'claude' as const,
  providerId: 'c1',
  ...extra
})

describe('TaskService', () => {
  it('creates tasks, starts up to maxConcurrent, and schedules the rest on exit', () => {
    const { svc, db, spawned } = makeSvc()
    const tasks = svc.createTasks([input('a'), input('b'), input('c'), input('d')])
    expect(tasks).toHaveLength(4)
    expect(spawned).toHaveLength(3)
    expect(spawned[0].file).toBe('claude')
    expect(spawned[0].args.at(-1)).toBe('a')
    expect(getTask(db, tasks[0].id)?.status).toBe('running')
    expect(getTask(db, tasks[3].id)?.status).toBe('queued')

    spawned[0].emitExit(0)
    expect(getTask(db, tasks[0].id)?.status).toBe('closed')
    expect(spawned).toHaveLength(4)
    expect(spawned[3].args.at(-1)).toBe('d')
    expect(getTask(db, tasks[3].id)?.status).toBe('running')
  })

  it('respects maxConcurrent setting', () => {
    const { svc, spawned } = makeSvc()
    svc.saveSettings({ ...DEFAULT_SETTINGS, maxConcurrent: 1 })
    svc.createTasks([input('a'), input('b')])
    expect(spawned).toHaveLength(1)
  })

  it('interrupt marks cancelled without interrupted alert', () => {
    const { svc, db, spawned, toasts } = makeSvc()
    const [t] = svc.createTasks([input('a')])
    svc.interruptTask(t.id)
    expect(spawned[0].writes).toEqual(['\x03'])
    spawned[0].emitExit(1)
    expect(getTask(db, t.id)?.status).toBe('cancelled')
    expect(toasts.filter((a) => a.type === 'interrupted')).toHaveLength(0)
  })

  it('unexpected exit and failure raise strong alerts', () => {
    const { svc, db, spawned, toasts } = makeSvc()
    const [t1, t2] = svc.createTasks([input('a'), input('b')])
    spawned[0].emitExit(null)
    expect(getTask(db, t1.id)?.status).toBe('interrupted')
    expect(toasts.at(-1)?.type).toBe('interrupted')
    expect(toasts.at(-1)?.level).toBe('strong')
    spawned[1].emitExit(2)
    expect(getTask(db, t2.id)?.status).toBe('failed')
    expect(toasts.at(-1)?.type).toBe('failed')
  })

  it('resume creates a linked task and passes resume args', () => {
    const { svc, db, spawned } = makeSvc()
    const [t] = svc.createTasks([input('a')])
    spawned[0].emitExit(0)
    updateTask(db, t.id, { cliSessionId: 'sid-1' })
    const r = svc.resumeTask(t.id, '继续')
    expect(r).not.toBeNull()
    expect(r!.resumeOf).toBe(t.id)
    expect(r!.cliSessionId).toBe('sid-1')
    expect(spawned).toHaveLength(2)
    expect(spawned[1].args).toContain('--resume')
    expect(spawned[1].args).toContain('sid-1')
    expect(spawned[1].args.at(-1)).toBe('继续')
  })

  it('recovers stale running tasks on startup', () => {
    const { svc, db } = makeSvc()
    const t = createTask(
      db,
      { title: 'x', prompt: 'x', workdir: 'C:\\demo', agent: 'claude', providerId: null, providerName: null, model: null },
      { queueOrder: 1 }
    )
    updateTask(db, t.id, { status: 'running', startedAt: 100 })
    svc.recoverOnStartup()
    expect(getTask(db, t.id)?.status).toBe('interrupted')
  })

  it('shutdown marks live tasks interrupted without alerts', () => {
    const { svc, db, spawned, toasts } = makeSvc()
    const [t] = svc.createTasks([input('a')])
    svc.shutdown()
    expect(getTask(db, t.id)?.status).toBe('interrupted')
    expect(spawned[0].killed).toBe(true)
    spawned[0].emitExit(0)
    expect(listAlerts(db)).toHaveLength(0)
    expect(toasts).toHaveLength(0)
  })

  it('cancels queued tasks and reorders queue', () => {
    const { svc, db } = makeSvc()
    svc.saveSettings({ ...DEFAULT_SETTINGS, maxConcurrent: 1 })
    const [a, b, c] = svc.createTasks([input('a'), input('b'), input('c')])
    svc.reorderQueue([c.id, b.id])
    expect(getTask(db, c.id)!.queueOrder).toBeLessThan(getTask(db, b.id)!.queueOrder)
    svc.cancelQueued(b.id)
    expect(getTask(db, b.id)?.status).toBe('cancelled')
    expect(getTask(db, a.id)?.status).toBe('running')
  })
})
