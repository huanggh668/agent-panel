import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import {
  EXTERNAL_IDLE_THRESHOLD_MS,
  discoverExternalSessions,
  inspectAdoptDrop,
  parseExternalSessionFile,
  stageAdoptedSessionFile
} from '../../src/main/sessions/externalSessions'

const NOW = 2_000_000_000_000
const IDLE_MTIME = new Date(NOW - 120_000)
const ACTIVE_MTIME = new Date(NOW - 10_000)
const WORKDIR = 'C:\\Projects\\demo'

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

function tmpHome(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ext-sess-'))
  dirs.push(d)
  return d
}

function writeFile(file: string, lines: unknown[], mtime = IDLE_MTIME): string {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
  fs.utimesSync(file, mtime, mtime)
  return file
}

const CLAUDE_ID = '11111111-1111-4111-8111-111111111111'
const CODEX_ID = '22222222-2222-4222-8222-222222222222'
const PI_ID = '33333333-3333-4333-8333-333333333333'

function makeClaude(home: string, opts: { id?: string; workdir?: string; mtime?: Date; title?: string } = {}): string {
  const id = opts.id ?? CLAUDE_ID
  const workdir = opts.workdir ?? WORKDIR
  const dir = path.join(home, '.claude', 'projects', workdir.replace(/[^a-zA-Z0-9]/g, '-'))
  const file = path.join(dir, `${id}.jsonl`)
  return writeFile(
    file,
    [
      {
        type: 'summary',
        summary: opts.title ?? '修复登录 bug',
        leafUuid: id
      },
      {
        type: 'user',
        cwd: workdir,
        sessionId: id,
        message: { role: 'user', content: '帮我修复登录 bug' }
      },
      {
        type: 'assistant',
        cwd: workdir,
        sessionId: id,
        message: { id: 'm1', model: 'claude-x', content: [{ type: 'text', text: '好的' }] }
      }
    ],
    opts.mtime
  )
}

function makeCodex(home: string, opts: { id?: string; workdir?: string; mtime?: Date; title?: string } = {}): string {
  const id = opts.id ?? CODEX_ID
  const workdir = opts.workdir ?? WORKDIR
  const file = path.join(
    home,
    '.codex',
    'sessions',
    '2026',
    '12',
    '27',
    `rollout-2026-12-27T10-00-00-${id}.jsonl`
  )
  return writeFile(
    file,
    [
      {
        timestamp: '2026-12-27T10:00:00.000Z',
        type: 'session_meta',
        payload: {
          id,
          timestamp: '2026-12-27T10:00:00.000Z',
          cwd: workdir,
          cli_version: '0.179.0',
          model_provider: 'openai'
        }
      },
      {
        timestamp: '2026-12-27T10:00:01.000Z',
        type: 'event_msg',
        payload: { type: 'user_message', message: opts.title ?? '重构支付模块' }
      },
      {
        timestamp: '2026-12-27T10:00:02.000Z',
        type: 'turn_context',
        payload: { model: 'gpt-5-codex' }
      }
    ],
    opts.mtime
  )
}

function makePi(home: string, opts: { id?: string; workdir?: string; mtime?: Date; title?: string } = {}): string {
  const id = opts.id ?? PI_ID
  const workdir = opts.workdir ?? WORKDIR
  const file = path.join(
    home,
    '.omp',
    'agent',
    'sessions',
    workdir.replace(/[^a-zA-Z0-9]/g, '-'),
    `2026-12-27T10-00-00_${id}.jsonl`
  )
  return writeFile(
    file,
    [
      { type: 'session', id, cwd: workdir, timestamp: '2026-12-27T10:00:00.000Z' },
      {
        type: 'message',
        id: 'u1',
        timestamp: '2026-12-27T10:00:01.000Z',
        message: { role: 'user', content: opts.title ?? '写一个脚本' }
      },
      {
        type: 'message',
        id: 'a1',
        timestamp: '2026-12-27T10:00:02.000Z',
        message: { role: 'assistant', model: 'pi-demo/m1', content: [] }
      }
    ],
    opts.mtime
  )
}

describe('externalSessions discovery', () => {
  it('discovers Claude / Codex / Pi sessions from standard roots with metadata', () => {
    const home = tmpHome()
    const claudeFile = makeClaude(home)
    const codexFile = makeCodex(home)
    const piFile = makePi(home)

    const sessions = discoverExternalSessions({ homeDir: home, now: NOW })
    expect(sessions).toHaveLength(3)
    const claude = sessions.find((s) => s.agent === 'claude')!
    expect(claude).toMatchObject({
      sessionId: CLAUDE_ID,
      filePath: path.resolve(claudeFile),
      workdir: WORKDIR,
      title: '修复登录 bug',
      model: 'claude-x',
      active: false,
      existingTaskId: null
    })
    const codex = sessions.find((s) => s.agent === 'codex')!
    expect(codex).toMatchObject({
      sessionId: CODEX_ID,
      filePath: path.resolve(codexFile),
      workdir: WORKDIR,
      title: '重构支付模块',
      model: 'gpt-5-codex',
      active: false
    })
    const pi = sessions.find((s) => s.agent === 'pi')!
    expect(pi).toMatchObject({
      sessionId: PI_ID,
      filePath: path.resolve(piFile),
      workdir: WORKDIR,
      title: '写一个脚本',
      model: 'pi-demo/m1',
      active: false
    })
  })

  it('uses user message when no summary and marks recently written sessions active', () => {
    const home = tmpHome()
    const id = '44444444-4444-4444-8444-444444444444'
    const file = path.join(
      home,
      '.claude',
      'projects',
      WORKDIR.replace(/[^a-zA-Z0-9]/g, '-'),
      `${id}.jsonl`
    )
    writeFile(
      file,
      [
        { type: 'user', cwd: WORKDIR, message: { role: 'user', content: [{ type: 'text', text: '第一条消息' }] } }
      ],
      ACTIVE_MTIME
    )
    const [info] = discoverExternalSessions({ homeDir: home, now: NOW })
    expect(info.title).toBe('第一条消息')
    expect(info.active).toBe(true)
    expect(NOW - info.updatedAt).toBeLessThan(EXTERNAL_IDLE_THRESHOLD_MS)
  })

  it('ignores Claude subagent jsonl and malformed files', () => {
    const home = tmpHome()
    makeClaude(home)
    const sub = path.join(
      home,
      '.claude',
      'projects',
      WORKDIR.replace(/[^a-zA-Z0-9]/g, '-'),
      CLAUDE_ID,
      'subagents',
      'agent-1.jsonl'
    )
    writeFile(sub, [{ type: 'user', cwd: WORKDIR, message: { role: 'user', content: 'sub' } }])
    const bad = path.join(home, '.claude', 'projects', 'bad-project', 'not-json.jsonl')
    writeFile(bad, [{ foo: 'bar' }])
    const sessions = discoverExternalSessions({ homeDir: home, now: NOW })
    expect(sessions.map((s) => s.sessionId)).toEqual([CLAUDE_ID])
  })

  it('respects PI_CODING_AGENT_DIR override and per-agent limit', () => {
    const home = tmpHome()
    const custom = path.join(home, 'custom-omp')
    const customFile = writeFile(
      path.join(custom, 'sessions', 'C--Projects-demo', `2026-12-27T10-00-00_${PI_ID}.jsonl`),
      [
        { type: 'session', id: PI_ID, cwd: WORKDIR },
        { type: 'message', message: { role: 'user', content: 'custom pi' } }
      ]
    )
    makePi(home)
    const sessions = discoverExternalSessions({
      homeDir: home,
      env: { PI_CODING_AGENT_DIR: custom },
      now: NOW
    })
    expect(sessions).toHaveLength(1)
    expect(sessions[0].filePath).toBe(path.resolve(customFile))
    expect(sessions[0].title).toBe('custom pi')

    for (let i = 0; i < 3; i++) {
      makeClaude(home, {
        id: `55555555-5555-4555-8555-55555555555${i}`,
        mtime: new Date(NOW - 120_000 - i * 1000)
      })
    }
    const limited = discoverExternalSessions({ homeDir: home, env: {}, now: NOW, limitPerAgent: 2 })
    // custom Pi (1) + at most 2 Claude sessions
    expect(limited).toHaveLength(3)
    expect(limited.filter((s) => s.agent === 'claude')).toHaveLength(2)
  })
})

describe('externalSessions drop inspection', () => {
  it('accepts a session file path', () => {
    const home = tmpHome()
    const file = makeCodex(home)
    const res = inspectAdoptDrop({ homeDir: home, now: NOW }, { paths: [file], text: '' })
    expect(res.messages).toEqual([])
    expect(res.sessions).toHaveLength(1)
    expect(res.sessions[0].sessionId).toBe(CODEX_ID)
  })

  it('matches sessions by dropped project directory workdir even beyond per-agent recent limit', () => {
    const home = tmpHome()
    const projectDir = path.join(home, 'project-demo')
    fs.mkdirSync(projectDir, { recursive: true })
    makeClaude(home, { workdir: projectDir, mtime: new Date(NOW - 120_000) })
    makeClaude(home, {
      workdir: projectDir,
      id: '77777777-7777-4777-8777-777777777777',
      mtime: new Date(NOW - 90_000)
    })
    makeCodex(home, { workdir: projectDir })
    // 制造超过 limitPerAgent 的其它项目会话，确保按目录筛选不受全局“最近 N 条”截断
    for (let i = 0; i < 3; i++) {
      makeClaude(home, {
        id: `88888888-8888-4888-8888-88888888888${i}`,
        workdir: 'D:\\Other\\noise',
        mtime: new Date(NOW - 70_000 + i * 1000)
      })
    }
    const otherDir = path.join(home, 'other')
    fs.mkdirSync(otherDir, { recursive: true })
    makePi(home, { workdir: otherDir, id: '66666666-6666-4666-8666-666666666666' })
    const res = inspectAdoptDrop({ homeDir: home, now: NOW, limitPerAgent: 1 }, { paths: [projectDir] })
    expect(res.sessions.map((s) => s.agent).sort()).toEqual(['claude', 'claude', 'codex'])
  })

  it('ignores relative-word text and reports empty directories inside session roots', () => {
    const home = tmpHome()
    makeClaude(home)
    // 仓库根目录存在 src/，相对词文本不应被当作路径打开错误弹窗
    expect(inspectAdoptDrop({ homeDir: home, now: NOW }, { paths: [], text: 'src' })).toEqual({
      sessions: [],
      messages: []
    })
    const emptySub = path.join(
      home,
      '.claude',
      'projects',
      WORKDIR.replace(/[^a-zA-Z0-9]/g, '-'),
      CLAUDE_ID,
      'subagents'
    )
    fs.mkdirSync(emptySub, { recursive: true })
    expect(inspectAdoptDrop({ homeDir: home, now: NOW }, { paths: [emptySub] })).toEqual({
      sessions: [],
      messages: ['该目录下未找到可识别的会话文件']
    })
  })

  it('skips Codex environment/AGENTS noise when deriving session title', () => {
    const home = tmpHome()
    const id = '99999999-9999-4999-8999-999999999999'
    const file = path.join(home, '.codex', 'sessions', '2026', '12', '27', `rollout-x-${id}.jsonl`)
    writeFile(file, [
      { type: 'session_meta', payload: { id, cwd: WORKDIR } },
      {
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text: '<environment_context>cwd=/x</environment_context>' }]
        }
      },
      {
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text: '# AGENTS.md instructions for repo' }]
        }
      },
      {
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text: '真正的用户请求' }]
        }
      }
    ])
    const [info] = discoverExternalSessions({ homeDir: home, now: NOW })
    expect(info.title).toBe('真正的用户请求')
  })

  it('keeps HTML/XML user prompts as title rather than treating "<" as noise', () => {
    const home = tmpHome()
    const id = 'aaaaaaaa-9999-4999-8999-999999999999'
    const file = path.join(home, '.codex', 'sessions', '2026', '12', '27', `rollout-html-${id}.jsonl`)
    writeFile(file, [
      { type: 'session_meta', payload: { id, cwd: WORKDIR } },
      {
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text: '<div class="app">请修复这个组件</div>' }]
        }
      }
    ])
    const [info] = discoverExternalSessions({ homeDir: home, now: NOW })
    expect(info.title).toBe('<div class="app">请修复这个组件</div>')
  })

  it('parses Pi sessions whose first line is a title entry before the session header', () => {
    const home = tmpHome()
    const workdir = path.join(home, 'project-demo')
    fs.mkdirSync(workdir, { recursive: true })
    const id = 'cdcdcdcd-cdcd-4dcd-8dcd-cdcdcdcdcdcd'
    const file = path.join(
      home,
      '.omp',
      'agent',
      'sessions',
      workdir.replace(/[^a-zA-Z0-9]/g, '-'),
      `2026-12-27T10-00-00_${id}.jsonl`
    )
    writeFile(file, [
      { type: 'title', title: '自动标题', timestamp: '2026-12-27T10:00:00.000Z' },
      { type: 'session', id, cwd: workdir, timestamp: '2026-12-27T10:00:00.000Z' },
      { type: 'message', id: 'u1', message: { role: 'user', content: 'Pi 真实首行' } }
    ])
    const sessions = discoverExternalSessions({ homeDir: home, now: NOW })
    expect(sessions).toHaveLength(1)
    expect(sessions[0]).toMatchObject({ agent: 'pi', sessionId: id, workdir, title: 'Pi 真实首行' })
    // 按工作目录筛选时 quickCwd 也必须跳过 title 行找到 session 头
    const dropped = inspectAdoptDrop({ homeDir: home, now: NOW }, { paths: [workdir] })
    expect(dropped.sessions.map((s) => s.sessionId)).toEqual([id])
  })

  it('finds Codex sessions when session_meta first line is larger than 8KB', () => {
    const home = tmpHome()
    const workdir = path.join(home, 'big-meta-project')
    fs.mkdirSync(workdir, { recursive: true })
    const id = 'efefefef-efef-4efe-8efe-efefefefefef'
    const file = path.join(home, '.codex', 'sessions', '2026', '12', '27', `rollout-big-${id}.jsonl`)
    writeFile(file, [
      {
        type: 'session_meta',
        payload: { id, cwd: workdir, base_instructions: 'x'.repeat(20_000) }
      },
      { type: 'event_msg', payload: { type: 'user_message', message: '大首行会话' } }
    ])
    const list = discoverExternalSessions({ homeDir: home, now: NOW })
    expect(list.map((s) => s.sessionId)).toEqual([id])
    const dropped = inspectAdoptDrop({ homeDir: home, now: NOW }, { paths: [workdir] })
    expect(dropped.sessions.map((s) => s.sessionId)).toEqual([id])
  })

  it('lists sessions under a dropped session root directory', () => {
    const home = tmpHome()
    makePi(home)
    const root = path.join(home, '.omp', 'agent', 'sessions')
    const res = inspectAdoptDrop({ homeDir: home, now: NOW }, { paths: [root] })
    expect(res.sessions.map((s) => s.sessionId)).toEqual([PI_ID])
  })

  it('resolves text containing a path, file URL or session ID', () => {
    const home = tmpHome()
    const claudeFile = makeClaude(home)
    const codexFile = makeCodex(home)
    const piFile = makePi(home)
    const byPath = inspectAdoptDrop({ homeDir: home, now: NOW }, { paths: [], text: claudeFile })
    expect(byPath.sessions.map((s) => s.sessionId)).toEqual([CLAUDE_ID])

    const byUrl = inspectAdoptDrop(
      { homeDir: home, now: NOW },
      { paths: [], text: `"${pathToFileURL(codexFile).toString()}"` }
    )
    expect(byUrl.sessions.map((s) => s.sessionId)).toEqual([CODEX_ID])

    const byId = inspectAdoptDrop({ homeDir: home, now: NOW }, { paths: [], text: `接管 ${PI_ID} 谢谢` })
    expect(byId.sessions.map((s) => s.sessionId)).toEqual([PI_ID])

    // arbitrary text without matching session id is ignored silently
    const arbitrary = inspectAdoptDrop({ homeDir: home, now: NOW }, { paths: [], text: 'hello world' })
    expect(arbitrary).toEqual({ sessions: [], messages: [] })
  })

  it('reports unsupported files, OpenCode paths and Claude subagent files', () => {
    const home = tmpHome()
    const outside = writeFile(path.join(home, 'random.jsonl'), [{ a: 1 }])
    expect(inspectAdoptDrop({ homeDir: home, now: NOW }, { paths: [outside] }).messages).toEqual([
      '仅支持标准会话目录中的 Claude / Codex / Pi 会话文件'
    ])

    const opencodeFile = writeFile(path.join(home, '.config', 'opencode', 'session.json'), [{ a: 1 }])
    expect(inspectAdoptDrop({ homeDir: home, now: NOW }, { paths: [opencodeFile] }).messages).toEqual([
      'OpenCode 外部会话本阶段暂不支持接管'
    ])

    const sub = writeFile(
      path.join(
        home,
        '.claude',
        'projects',
        WORKDIR.replace(/[^a-zA-Z0-9]/g, '-'),
        CLAUDE_ID,
        'subagents',
        'agent-1.jsonl'
      ),
      [{ type: 'user', cwd: WORKDIR, message: { role: 'user', content: 'sub' } }]
    )
    expect(inspectAdoptDrop({ homeDir: home, now: NOW }, { paths: [sub] }).sessions).toEqual([])
    expect(inspectAdoptDrop({ homeDir: home, now: NOW }, { paths: [sub] }).messages).toEqual([
      '仅支持标准会话目录中的 Claude / Codex / Pi 会话文件'
    ])
  })

  it('parseExternalSessionFile rejects paths outside roots and invalid sessions', () => {
    const home = tmpHome()
    const file = makeClaude(home)
    expect(parseExternalSessionFile('claude', file, { homeDir: home, now: NOW })?.sessionId).toBe(CLAUDE_ID)
    expect(parseExternalSessionFile('codex', file, { homeDir: home, now: NOW })).toBeNull()
    expect(parseExternalSessionFile('claude', path.join(home, 'x.jsonl'), { homeDir: home, now: NOW })).toBeNull()
  })
})

describe('stageAdoptedSessionFile', () => {
  it('copies Codex and Pi session files preserving relative path under target sessions', () => {
    const home = tmpHome()
    const codexFile = makeCodex(home)
    const targetCodex = path.join(home, 'appData', 'codex-homes', 'task-1')
    expect(
      stageAdoptedSessionFile({ agent: 'codex', filePath: codexFile, homeDir: home, targetHome: targetCodex })
    ).toEqual({ ok: true })
    const copiedCodex = path.join(
      targetCodex,
      'sessions',
      '2026',
      '12',
      '27',
      `rollout-2026-12-27T10-00-00-${CODEX_ID}.jsonl`
    )
    expect(fs.readFileSync(copiedCodex, 'utf8')).toBe(fs.readFileSync(codexFile, 'utf8'))

    const piFile = makePi(home)
    const targetPi = path.join(home, 'appData', 'omp-homes', 'task-2')
    expect(
      stageAdoptedSessionFile({ agent: 'pi', filePath: piFile, homeDir: home, targetHome: targetPi })
    ).toEqual({ ok: true })
    const copiedPi = path.join(
      targetPi,
      'sessions',
      WORKDIR.replace(/[^a-zA-Z0-9]/g, '-'),
      `2026-12-27T10-00-00_${PI_ID}.jsonl`
    )
    expect(fs.existsSync(copiedPi)).toBe(true)
  })

  it('rejects files outside the standard root', () => {
    const home = tmpHome()
    const outside = writeFile(path.join(home, 'evil.jsonl'), [{ type: 'session', id: PI_ID, cwd: WORKDIR }])
    const r = stageAdoptedSessionFile({
      agent: 'pi',
      filePath: outside,
      homeDir: home,
      targetHome: path.join(home, 'target')
    })
    expect(r.ok).toBe(false)
  })
})
