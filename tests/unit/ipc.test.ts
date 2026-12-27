import { beforeEach, describe, expect, it, vi } from 'vitest'
import { IPC } from '../../src/shared/ipc'
import type { AppContext } from '../../src/main/appContext'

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
