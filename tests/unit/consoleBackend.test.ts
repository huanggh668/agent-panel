import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { openDb } from '../../src/main/db/db'
import { loadAppSettings, mergeSettings, saveAppSettings } from '../../src/main/db/settingsRepo'
import { addUsageDelta, dayKey, getDailyRange } from '../../src/main/db/usageRepo'
import { addEvent, createTask, deleteTask, listRecentEvents } from '../../src/main/db/taskRepo'
import { sanitizeSettings } from '../../src/main/validation'
import { readSkillDetail, scanSkillCatalog } from '../../src/main/skills/skillScanner'
import { listSpecFiles, readSpecFile, saveSpecFile } from '../../src/main/config/specFiles'
import {
  MCP_DISABLED_KEY,
  deleteMcpServer,
  listMcpServers,
  saveMcpServer,
  toggleMcpServer
} from '../../src/main/config/mcpConfig'
import { getSetting } from '../../src/main/db/settingsRepo'
import { DEFAULT_SETTINGS, PROVIDER_SECRET_MASK } from '../../src/shared/defaults'

const temps: string[] = []
function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  temps.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of temps.splice(0)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true })
    } catch {
      // ignore
    }
  }
})

function write(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content, 'utf8')
}

describe('workspaces settings', () => {
  it('sanitizes, trims, dedupes and caps workspaces', () => {
    const prev = { ...DEFAULT_SETTINGS }
    const input = {
      workspaces: [
        '  /repo/a  ',
        '/repo/a',
        '',
        '   ',
        'bad\u0000dir',
        'x'.repeat(1025),
        42,
        ...Array.from({ length: 30 }, (_, i) => `/repo/w${i}`)
      ]
    }
    const out = sanitizeSettings(input, prev)
    expect(out.workspaces).toHaveLength(20)
    expect(out.workspaces[0]).toBe('/repo/a')
    expect(out.workspaces).not.toContain('/repo/a ')
    expect(out.workspaces.every((w) => !w.includes('\u0000'))).toBe(true)
    expect(new Set(out.workspaces).size).toBe(out.workspaces.length)

    const kept = sanitizeSettings({}, { ...prev, workspaces: ['/keep'] })
    expect(kept.workspaces).toEqual(['/keep'])
  })

  it('merges stored workspaces and defaults to empty', () => {
    expect(mergeSettings(undefined).workspaces).toEqual([])
    expect(mergeSettings({ workspaces: ['a', 1 as unknown as string] }).workspaces).toEqual(['a'])
  })

  it('persists workspaces through settings save', () => {
    const db = openDb(':memory:')
    const s = { ...loadAppSettings(db), workspaces: ['/w1', '/w2'] }
    saveAppSettings(db, s)
    expect(loadAppSettings(db).workspaces).toEqual(['/w1', '/w2'])
    db.close()
  })
})

describe('usage range & recent events', () => {
  it('returns 30 local days oldest to newest with zero fill', () => {
    const db = openDb(':memory:')
    const now = new Date(2026, 11, 29, 12, 0, 0).getTime()
    const twoDaysAgo = new Date(2026, 11, 27, 9, 0, 0).getTime()
    const task = createTask(
      db,
      { title: 't', prompt: 'p', workdir: '/w', agent: 'claude', providerId: null, providerName: null, model: null },
      { queueOrder: 1 }
    )
    addUsageDelta(db, task.id, { input: 10, output: 5, cacheRead: 3, cacheWrite: 2 }, twoDaysAgo)
    const range = getDailyRange(db, 30, now)
    expect(range).toHaveLength(30)
    expect(range[0].day).toBe(dayKey(new Date(2026, 10, 30).getTime()))
    expect(range[29].day).toBe('2026-12-29')
    const hit = range.find((r) => r.day === '2026-12-27')!
    expect(hit.totalTokens).toBe(20)
    expect(hit.inputTokens).toBe(10)
    expect(range.find((r) => r.day === '2026-12-29')!.totalTokens).toBe(0)
    expect(getDailyRange(db, 1, now).map((r) => r.day)).toEqual(['2026-12-29'])
    expect(getDailyRange(db, 999, now)).toHaveLength(366)
    db.close()
  })

  it('lists recent events joined with task title and agent, newest first', () => {
    const db = openDb(':memory:')
    const t1 = createTask(db, { title: 'first', prompt: 'p', workdir: '/w', agent: 'claude', providerId: null, providerName: null, model: null }, { queueOrder: 1 })
    const t2 = createTask(db, { title: 'second', prompt: 'p', workdir: '/w', agent: 'codex', providerId: null, providerName: null, model: null }, { queueOrder: 2 })
    addEvent(db, { taskId: t1.id, ts: 100, kind: 'tool_use', summary: 'old' })
    addEvent(db, { taskId: t2.id, ts: 200, kind: 'turn_end', summary: 'new' })
    addEvent(db, { taskId: t1.id, ts: 200, kind: 'error', summary: 'newer' })
    const all = listRecentEvents(db, 10)
    expect(all.map((e) => e.summary)).toEqual(['newer', 'new', 'old'])
    expect(all[1]).toMatchObject({ taskTitle: 'second', agent: 'codex' })
    expect(listRecentEvents(db, 1)).toHaveLength(1)
    deleteTask(db, t2.id)
    expect(listRecentEvents(db, 10).map((e) => e.taskTitle)).toEqual(['first', 'first'])
    db.close()
  })
})

describe('skill catalog', () => {
  it('merges same-name skills across agents and reads detail', () => {
    const home = tempDir('ap-home-')
    const workdir = tempDir('ap-work-')
    write(
      path.join(home, '.claude', 'skills', 'shared', 'SKILL.md'),
      '---\nname: shared\ndescription: shared skill\n---\nclaude body\n'
    )
    write(
      path.join(home, '.agents', 'skills', 'shared', 'SKILL.md'),
      '---\nname: shared\ndescription: shared codex skill\n---\ncodex body\n'
    )
    write(
      path.join(workdir, '.claude', 'skills', 'proj-skill', 'SKILL.md'),
      '---\nname: proj-skill\ndescription: project skill\n---\nproject body\n'
    )
    const catalog = scanSkillCatalog({ workdir, homeDir: home, env: {} })
    const shared = catalog.find((c) => c.name === 'shared')!
    expect(shared).toBeTruthy()
    expect(shared.agents).toEqual(expect.arrayContaining(['claude', 'codex']))
    expect(shared.sources.length).toBeGreaterThanOrEqual(2)
    expect(shared.sources.every((s) => s.filePath.endsWith('SKILL.md'))).toBe(true)
    const proj = catalog.find((c) => c.name === 'proj-skill')!
    expect(proj.scope).toBe('project')
    expect(proj.description).toBe('project skill')

    const detail = readSkillDetail({ workdir, homeDir: home, env: {}, name: 'proj-skill' })
    expect(detail.ok).toBe(true)
    expect(detail.content).toContain('project body')
    expect(detail.sources?.[0].filePath).toBe(path.join(workdir, '.claude', 'skills', 'proj-skill', 'SKILL.md'))
    expect(readSkillDetail({ workdir, homeDir: home, env: {}, name: 'missing' }).ok).toBe(false)
    expect(readSkillDetail({ workdir, homeDir: home, env: {}, name: '' }).ok).toBe(false)
  })
})

describe('spec files', () => {
  it('lists global, workspace and two-level project entries and reads allowed files', () => {
    const home = tempDir('ap-home-')
    const workspace = tempDir('ap-work-')
    write(path.join(home, '.claude', 'CLAUDE.md'), 'global claude')
    write(path.join(workspace, 'AGENTS.md'), 'root agents')
    write(path.join(workspace, 'pkg', 'CLAUDE.md'), 'pkg claude')
    write(path.join(workspace, 'pkg', 'sub', 'AGENTS.md'), 'sub agents')
    write(path.join(workspace, 'pkg', 'sub', 'deep', 'CLAUDE.md'), 'too deep')
    write(path.join(workspace, 'node_modules', 'x', 'CLAUDE.md'), 'skip')
    write(path.join(workspace, '.hidden', 'CLAUDE.md'), 'skip')
    const list = listSpecFiles({ workspace, homeDir: home })
    const paths = list.map((f) => f.path)
    expect(paths).toContain(path.join(home, '.claude', 'CLAUDE.md'))
    expect(paths).toContain(path.join(home, '.codex', 'AGENTS.md'))
    expect(list.find((f) => f.path === path.join(home, '.codex', 'AGENTS.md'))!.exists).toBe(false)
    expect(list.find((f) => f.path === path.join(home, '.claude', 'CLAUDE.md'))!.exists).toBe(true)
    expect(paths).toContain(path.join(workspace, 'CLAUDE.md'))
    expect(paths).toContain(path.join(workspace, 'pkg', 'CLAUDE.md'))
    expect(paths).toContain(path.join(workspace, 'pkg', 'sub', 'AGENTS.md'))
    expect(paths).not.toContain(path.join(workspace, 'pkg', 'sub', 'deep', 'CLAUDE.md'))
    expect(paths).not.toContain(path.join(workspace, 'node_modules', 'x', 'CLAUDE.md'))
    expect(paths).not.toContain(path.join(workspace, '.hidden', 'CLAUDE.md'))

    const r = readSpecFile({ workspace, homeDir: home }, path.join(workspace, 'pkg', 'CLAUDE.md'))
    expect(r).toEqual({ ok: true, content: 'pkg claude' })
    expect(readSpecFile({ workspace, homeDir: home }, path.join(workspace, 'CLAUDE.md'))).toEqual({ ok: true, content: '' })
    const outside = path.join(workspace, '..', 'evil.md')
    expect(readSpecFile({ workspace, homeDir: home }, outside).ok).toBe(false)
    expect(readSpecFile({ workspace, homeDir: home }, path.join(home, '.claude', 'settings.json')).ok).toBe(false)
  })

  it('saves workspace atomically and backups global files', () => {
    const home = tempDir('ap-home-')
    const workspace = tempDir('ap-work-')
    const backupRoot = tempDir('ap-bak-')
    write(path.join(home, '.claude', 'CLAUDE.md'), 'old global')
    const res = saveSpecFile(
      { workspace, homeDir: home, backupRoot, now: 1234 },
      path.join(home, '.claude', 'CLAUDE.md'),
      '\uFEFFnew global'
    )
    expect(res.ok).toBe(true)
    expect(res.backupPath).toBeTruthy()
    expect(fs.readFileSync(path.join(home, '.claude', 'CLAUDE.md'), 'utf8')).toBe('new global')
    const backed = fs.readdirSync(res.backupPath!)
    expect(backed.length).toBe(1)
    expect(fs.readFileSync(path.join(res.backupPath!, backed[0]), 'utf8')).toBe('old global')

    const wsRes = saveSpecFile(
      { workspace, homeDir: home, backupRoot, now: 1234 },
      path.join(workspace, 'CLAUDE.md'),
      'ws content'
    )
    expect(wsRes.ok).toBe(true)
    expect(fs.readFileSync(path.join(workspace, 'CLAUDE.md'), 'utf8')).toBe('ws content')
    expect(saveSpecFile({ workspace, homeDir: home, backupRoot }, path.join(workspace, '..', 'x', 'CLAUDE.md'), 'x').ok).toBe(false)
    expect(saveSpecFile({ workspace, homeDir: home, backupRoot }, path.join(workspace, 'CLAUDE.md'), 'x'.repeat(256 * 1024 + 1)).ok).toBe(false)
  })
})

describe('mcp config', () => {
  function setup() {
    const home = tempDir('ap-home-')
    const db = openDb(':memory:')
    return { home, db }
  }

  it('lists enabled and disabled servers without leaking env values', () => {
    const { home, db } = setup()
    write(
      path.join(home, '.claude.json'),
      JSON.stringify({
        theme: 'dark',
        mcpServers: {
          fs: {
            type: 'stdio',
            command: 'npx',
            args: ['-y', 'mcp-fs'],
            env: { TOKEN: 'sk-secret-value' },
            cwd: '/tmp'
          },
          web: { type: 'http', url: 'https://example.com/mcp', headers: { Authorization: 'Bearer abc' } }
        }
      })
    )
    const res = listMcpServers({ db, homeDir: home })
    expect(res.ok).toBe(true)
    expect(res.servers.map((s) => s.name)).toEqual(['fs', 'web'])
    expect(res.servers[0]).toMatchObject({
      enabled: true,
      type: 'stdio',
      command: 'npx',
      args: ['-y', 'mcp-fs'],
      cwd: '/tmp',
      envKeys: ['TOKEN'],
      source: '~/.claude.json'
    })
    expect(res.servers[1]).toMatchObject({ type: 'http', envKeys: ['Authorization'], url: 'https://example.com/mcp' })
    expect(JSON.stringify(res)).not.toContain('sk-secret-value')
    expect(JSON.stringify(res)).not.toContain('Bearer abc')
    db.close()
  })

  it('saves stdio/http with backup, preserves env via mask, and rejects invalid inputs', () => {
    const { home, db } = setup()
    const file = path.join(home, '.claude.json')
    write(file, JSON.stringify({ other: { keep: true }, mcpServers: { keep: { command: 'keep' } } }))
    const added = saveMcpServer(
      { db, homeDir: home },
      {
        name: 'new-srv',
        type: 'stdio',
        command: 'node',
        args: ['server.js'],
        cwd: '/work',
        envText: 'API_KEY=secret1\nMODE=dev'
      }
    )
    expect(added.ok).toBe(true)
    expect(fs.existsSync(`${file}.bak`)).toBe(true)
    let root = JSON.parse(fs.readFileSync(file, 'utf8'))
    expect(root.other).toEqual({ keep: true })
    expect(root.mcpServers.keep).toEqual({ command: 'keep' })
    expect(root.mcpServers['new-srv'].env).toEqual({ API_KEY: 'secret1', MODE: 'dev' })

    const edited = saveMcpServer(
      { db, homeDir: home },
      {
        originalName: 'new-srv',
        name: 'new-srv',
        type: 'stdio',
        command: 'node',
        args: ['server.js', '--verbose'],
        cwd: '',
        envText: `API_KEY=${PROVIDER_SECRET_MASK}\nMODE=`
      }
    )
    expect(edited.ok).toBe(true)
    root = JSON.parse(fs.readFileSync(file, 'utf8'))
    expect(root.mcpServers['new-srv'].env).toEqual({ API_KEY: 'secret1', MODE: 'dev' })
    expect(root.mcpServers['new-srv'].args).toEqual(['server.js', '--verbose'])
    expect(root.mcpServers['new-srv'].cwd).toBeUndefined()

    const http = saveMcpServer(
      { db, homeDir: home },
      { name: 'remote', type: 'sse', url: 'https://example.com/sse', envText: 'X-Key=abc' }
    )
    expect(http.ok).toBe(true)
    root = JSON.parse(fs.readFileSync(file, 'utf8'))
    expect(root.mcpServers.remote.headers).toEqual({ 'X-Key': 'abc' })

    expect(saveMcpServer({ db, homeDir: home }, { name: 'bad name', type: 'stdio', command: 'x' }).ok).toBe(false)
    expect(saveMcpServer({ db, homeDir: home }, { name: 's1', type: 'stdio' }).ok).toBe(false)
    expect(saveMcpServer({ db, homeDir: home }, { name: 's2', type: 'http', url: 'ftp://x' }).ok).toBe(false)
    expect(saveMcpServer({ db, homeDir: home }, { name: 'remote', type: 'http', url: 'https://x' }).ok).toBe(false)
    expect(saveMcpServer({ db, homeDir: home }, { name: 's3', type: 'stdio', command: 'x', envText: 'BADLINE' }).ok).toBe(false)
    db.close()
  })

  it('toggles servers into DB stash and back, and deletes both enabled and disabled', () => {
    const { home, db } = setup()
    const file = path.join(home, '.claude.json')
    write(
      file,
      JSON.stringify({
        mcpServers: {
          a: { type: 'stdio', command: 'a', env: { K: 'V' } },
          b: { type: 'stdio', command: 'b' }
        }
      })
    )
    const off = toggleMcpServer({ db, homeDir: home }, 'a', false)
    expect(off.ok).toBe(true)
    let root = JSON.parse(fs.readFileSync(file, 'utf8'))
    expect(root.mcpServers.a).toBeUndefined()
    expect(root.mcpServers.b).toBeTruthy()
    expect(Object.keys(getSetting<Record<string, unknown>>(db, MCP_DISABLED_KEY, {}))).toEqual(['a'])
    const listed = listMcpServers({ db, homeDir: home }).servers
    expect(listed.find((s) => s.name === 'a')).toMatchObject({ enabled: false, envKeys: ['K'] })
    expect(listed.find((s) => s.name === 'b')).toMatchObject({ enabled: true })

    const on = toggleMcpServer({ db, homeDir: home }, 'a', true)
    expect(on.ok).toBe(true)
    root = JSON.parse(fs.readFileSync(file, 'utf8'))
    expect(root.mcpServers.a.env).toEqual({ K: 'V' })
    expect(getSetting<Record<string, unknown>>(db, MCP_DISABLED_KEY, {})).toEqual({})

    toggleMcpServer({ db, homeDir: home }, 'b', false)
    // 编辑停用中的服务应保持停用，不写回 ~/.claude.json
    const editOff = saveMcpServer(
      { db, homeDir: home },
      { originalName: 'b', name: 'b', type: 'stdio', command: 'b2', args: ['x'] }
    )
    expect(editOff.ok).toBe(true)
    root = JSON.parse(fs.readFileSync(file, 'utf8'))
    expect(root.mcpServers.b).toBeUndefined()
    const stash = getSetting<Record<string, { command?: string }>>(db, MCP_DISABLED_KEY, {})
    expect(stash.b?.command).toBe('b2')
    expect(listMcpServers({ db, homeDir: home }).servers.find((s) => s.name === 'b')).toMatchObject({
      enabled: false,
      command: 'b2'
    })
    expect(deleteMcpServer({ db, homeDir: home }, 'a').ok).toBe(true)
    expect(deleteMcpServer({ db, homeDir: home }, 'b').ok).toBe(true)
    root = JSON.parse(fs.readFileSync(file, 'utf8'))
    expect(root.mcpServers).toEqual({})
    expect(getSetting<Record<string, unknown>>(db, MCP_DISABLED_KEY, {})).toEqual({})
    expect(deleteMcpServer({ db, homeDir: home }, 'a').ok).toBe(false)
    expect(toggleMcpServer({ db, homeDir: home }, 'missing', true).ok).toBe(false)
    db.close()
  })

  it('refuses to overwrite malformed ~/.claude.json', () => {
    const { home, db } = setup()
    const file = path.join(home, '.claude.json')
    write(file, '{not json')
    expect(listMcpServers({ db, homeDir: home }).ok).toBe(false)
    const res = saveMcpServer({ db, homeDir: home }, { name: 'x', type: 'stdio', command: 'x' })
    expect(res.ok).toBe(false)
    expect(fs.readFileSync(file, 'utf8')).toBe('{not json')
    expect(fs.existsSync(`${file}.bak`)).toBe(false)
    db.close()
  })
})
