import { beforeEach, describe, expect, it, vi } from 'vitest'
import { IPC } from '../../src/shared/ipc'
import type { AppContext } from '../../src/main/appContext'
import type {
  AdoptDropPayload,
  AdoptDropResult,
  AdoptExternalInput,
  AdoptExternalResult,
  Task
} from '../../src/shared/types'

const { handlers } = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>()
}))

vi.mock('electron', () => ({
  app: {
    getVersion: () => '0.0.0-test',
    getPath: () => '',
    setLoginItemSettings: () => {}
  },
  dialog: {
    showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
    showMessageBox: async () => ({ response: 0 })
  },
  ipcMain: {
    handle: (channel: string, fn: (...args: unknown[]) => unknown) => {
      handlers.set(channel, fn)
    },
    on: (channel: string, fn: (...args: unknown[]) => unknown) => {
      handlers.set(channel, fn)
    }
  },
  shell: {
    showItemInFolder: () => {},
    openPath: async () => '',
    openExternal: async () => true
  }
}))

import { registerIpc } from '../../src/main/ipc'

function setup() {
  const deleteProvider = vi.fn((id: string) => ({ ok: true, id }))
  const taskService = { deleteProvider } as unknown as AppContext['taskService']
  const ctx = { db: {}, taskService, versions: {} } as unknown as AppContext
  registerIpc(ctx)
  const handler = handlers.get(IPC.providersDelete)
  expect(handler).toBeTypeOf('function')
  return { deleteProvider, delete: (id: unknown) => handler!({}, id) }
}

describe('IPC providersDelete', () => {
  beforeEach(() => {
    handlers.clear()
  })

  it('accepts imported long provider ids longer than 64 chars up to 128', () => {
    const { deleteProvider, delete: del } = setup()
    const longId = `provider-${'a'.repeat(96)}`
    expect(longId.length).toBeGreaterThan(64)
    expect(longId.length).toBeLessThanOrEqual(128)
    expect(del(longId)).toEqual({ ok: true, id: longId })
    expect(deleteProvider).toHaveBeenCalledWith(longId)

    const maxId = 'b'.repeat(128)
    expect(del(`  ${maxId}  `)).toEqual({ ok: true, id: maxId })
    expect(deleteProvider).toHaveBeenLastCalledWith(maxId)
    expect(deleteProvider).toHaveBeenCalledTimes(2)
  })

  it('rejects empty, overlong, control-char and non-string ids', () => {
    const { deleteProvider, delete: del } = setup()
    for (const bad of [
      '',
      '   ',
      'c'.repeat(129),
      `${'d'.repeat(35)}\n${'d'.repeat(35)}`,
      'bad\u0000id',
      42,
      null,
      undefined
    ]) {
      expect(del(bad)).toEqual({ ok: false, error: '参数无效' })
    }
    expect(deleteProvider).not.toHaveBeenCalled()
  })
})

function setupAdopt() {
  const listExternalSessions = vi.fn(() => ({ sessions: [], now: 1, idleThresholdMs: 60_000 }))
  const inspectAdoptDrop = vi.fn((_payload: AdoptDropPayload): AdoptDropResult => ({
    sessions: [],
    messages: []
  }))
  const adoptExternalSession = vi.fn((_input: AdoptExternalInput): AdoptExternalResult => ({
    ok: true,
    task: { id: 't1' } as Task
  }))
  const taskService = {
    listExternalSessions,
    inspectAdoptDrop,
    adoptExternalSession
  } as unknown as AppContext['taskService']
  const ctx = { db: {}, taskService, versions: {} } as unknown as AppContext
  registerIpc(ctx)
  return {
    listExternalSessions,
    inspectAdoptDrop,
    adoptExternalSession,
    list: () => handlers.get(IPC.adoptList)!({}),
    inspect: (raw: unknown) => handlers.get(IPC.adoptInspectDrop)!({}, raw),
    adopt: (raw: unknown) => handlers.get(IPC.adoptCreate)!({}, raw)
  }
}

describe('IPC external session adoption', () => {
  beforeEach(() => {
    handlers.clear()
  })

  it('lists external sessions and sanitizes drop payloads', () => {
    const s = setupAdopt()
    expect(s.list()).toEqual({ sessions: [], now: 1, idleThresholdMs: 60_000 })
    expect(s.listExternalSessions).toHaveBeenCalledTimes(1)

    expect(s.inspect(null)).toEqual({ sessions: [], messages: ['参数无效'] })
    expect(s.inspect({ paths: 'not-array', text: 42 })).toBeDefined()
    expect(s.inspectAdoptDrop).toHaveBeenLastCalledWith({ paths: [], text: undefined })

    const longText = 'x'.repeat(5000)
    const manyPaths = Array.from({ length: 25 }, (_, i) => `C:\\p${i}.jsonl`)
    s.inspect({ paths: [123, '', '   ', 'a'.repeat(2000), 'ok', ...manyPaths], text: longText })
    const arg = s.inspectAdoptDrop.mock.calls.at(-1)![0]
    expect(arg.paths).toContain('ok')
    expect(arg.paths.length).toBeLessThanOrEqual(20)
    expect(arg.paths).not.toContain('')
    expect(arg.paths).not.toContain('   ')
    expect(arg.paths.some((p: string) => p.length > 1024)).toBe(false)
    expect(arg.text).toHaveLength(4096)
  })

  it('validates adopt inputs and forwards trimmed values', () => {
    const s = setupAdopt()
    expect(s.adopt(null)).toEqual({ ok: false, error: '参数无效' })
    expect(s.adopt({ agent: 'opencode', sessionId: 'sid', filePath: 'C:\\x.jsonl' })).toEqual({
      ok: false,
      error: '参数无效'
    })
    expect(s.adopt({ agent: 'claude', sessionId: '../bad', filePath: 'C:\\x.jsonl' })).toEqual({
      ok: false,
      error: '参数无效'
    })
    expect(s.adopt({ agent: 'claude', sessionId: 'sid', filePath: '  ' })).toEqual({
      ok: false,
      error: '参数无效'
    })
    expect(s.adopt({ agent: 'claude', sessionId: 'sid', filePath: 'C:\\x.jsonl', title: 't'.repeat(201) })).toEqual({
      ok: false,
      error: '参数无效'
    })
    expect(s.adopt({ agent: 'claude', sessionId: 'sid', filePath: 'C:\\x.jsonl', model: 'm'.repeat(201) })).toEqual({
      ok: false,
      error: '参数无效'
    })
    expect(s.adopt({ agent: 'claude', sessionId: 'sid', filePath: 'C:\\x.jsonl', model: 'bad\nmodel' })).toEqual({
      ok: false,
      error: '参数无效'
    })
    expect(s.adopt({ agent: 'claude', sessionId: 'sid', filePath: 'C:\\x.jsonl', providerId: '' })).toEqual({
      ok: false,
      error: '参数无效'
    })
    expect(s.adoptExternalSession).not.toHaveBeenCalled()

    expect(
      s.adopt({
        agent: 'pi',
        sessionId: 'sid-1',
        filePath: '  C:\\sessions\\a.jsonl  ',
        providerId: null,
        model: null,
        title: '标题'
      })
    ).toEqual({ ok: true, task: { id: 't1' } })
    expect(s.adoptExternalSession).toHaveBeenCalledWith({
      agent: 'pi',
      sessionId: 'sid-1',
      filePath: 'C:\\sessions\\a.jsonl',
      providerId: null,
      model: null,
      title: '标题'
    })

    const longId = `p-${'a'.repeat(100)}`
    s.adopt({ agent: 'claude', sessionId: 'sid-2', filePath: 'C:\\s.jsonl', providerId: ` ${longId} ` })
    expect(s.adoptExternalSession).toHaveBeenLastCalledWith({
      agent: 'claude',
      sessionId: 'sid-2',
      filePath: 'C:\\s.jsonl',
      providerId: longId
    })
  })

  it('turns service exceptions into adopt errors', () => {
    const s = setupAdopt()
    s.adoptExternalSession.mockImplementationOnce(() => {
      throw new Error('boom')
    })
    expect(s.adopt({ agent: 'claude', sessionId: 'sid', filePath: 'C:\\s.jsonl', providerId: 'c1' })).toEqual({
      ok: false,
      error: 'boom'
    })
    s.inspectAdoptDrop.mockImplementationOnce(() => {
      throw new Error('inspect boom')
    })
    expect(s.inspect({ paths: [] })).toEqual({ sessions: [], messages: ['inspect boom'] })
  })
})

describe('IPC tasksPopout', () => {
  beforeEach(() => {
    handlers.clear()
  })

  it('opens popout only for safe task ids', () => {
    const openPopout = vi.fn()
    const ctx = {
      db: {},
      taskService: {},
      versions: {},
      paths: { appData: '', dbFile: '', hookReporterPath: '', homeDir: '' },
      hookServer: { url: '' },
      openPopout
    } as unknown as AppContext
    registerIpc(ctx)
    const handler = handlers.get(IPC.tasksPopout)!
    handler({}, 'task-1')
    handler({}, '../bad')
    handler({}, 123)
    expect(openPopout).toHaveBeenCalledTimes(1)
    expect(openPopout).toHaveBeenCalledWith('task-1')
  })

  it('validates skills detail arguments and returns empty catalog for bad workdir', () => {
    const ctx = {
      db: {},
      taskService: {},
      versions: {},
      paths: { appData: '', dbFile: '', hookReporterPath: '', homeDir: 'C:\\no-such-home' },
      hookServer: { url: '' },
      openPopout: vi.fn()
    } as unknown as AppContext
    registerIpc(ctx)
    const catalog = handlers.get(IPC.skillsCatalog)!
    expect(catalog({}, 'bad\u0000dir')).toEqual([])
    const detail = handlers.get(IPC.skillsDetail)!
    expect(detail({}, 'C:\\nothing', '')).toEqual({ ok: false, error: '技能名称无效' })
    expect(detail({}, 'C:\\nothing', 'x')).toMatchObject({ ok: false })
    const list = handlers.get(IPC.specFilesList)!
    expect(list({}, 42)).toEqual([])
    const save = handlers.get(IPC.specFilesSave)!
    expect(save({}, 'C:\\ws', 'C:\\ws\\other.md', 123)).toEqual({ ok: false, error: '不允许访问的规范文件' })
  })
})
