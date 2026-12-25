import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parseSkillFrontmatter, resolvePiAgentDir, scanSkillsForAgent } from '../../src/main/skills/skillScanner'
import type { AgentKind } from '../../src/shared/types'

const tempDirs: string[] = []

function makeTemp(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function writeFile(file: string, content: string | Buffer): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content)
}

function writeSkill(skillsRoot: string, name: string, content: string): void {
  writeFile(path.join(skillsRoot, name, 'SKILL.md'), content)
}

function skillMd(name: string, description = ''): string {
  return `---\nname: ${name}\ndescription: "${description}"\n---\n# body\n`
}

function makeHome(): string {
  return makeTemp('agent-panel-skills-home-')
}

function makeWorkdir(): string {
  return makeTemp('agent-panel-skills-work-')
}

function scan(
  agent: AgentKind,
  homeDir: string,
  workdir: string,
  env: NodeJS.ProcessEnv = {}
): ReturnType<typeof scanSkillsForAgent> {
  return scanSkillsForAgent({ agent, workdir, homeDir, env })
}

afterEach(() => {
  for (const d of tempDirs.splice(0)) {
    fs.rmSync(d, { recursive: true, force: true })
  }
})

describe('parseSkillFrontmatter', () => {
  it('handles BOM, CRLF, double-quoted values with colon and escaped quotes', () => {
    const text =
      '\uFEFF---\r\nname: my-skill\r\ndescription: "Use when: alpha \\"quoted\\" beta"\r\n---\r\n# body\r\n'
    expect(parseSkillFrontmatter(text)).toEqual({
      name: 'my-skill',
      description: 'Use when: alpha "quoted" beta'
    })
  })

  it('handles single-quoted values and plain values containing colons', () => {
    expect(parseSkillFrontmatter("---\nname: 'a-skill'\ndescription: 'It''s fine: ok'\n---\n")).toEqual({
      name: 'a-skill',
      description: "It's fine: ok"
    })
    expect(parseSkillFrontmatter('---\nname: b\ndescription: Use when: x works\n---\n')).toEqual({
      name: 'b',
      description: 'Use when: x works'
    })
  })

  it('parses folded and literal block scalars with and without chomp indicator', () => {
    expect(
      parseSkillFrontmatter('---\nname: s\ndescription: >-\n  line one\n  line two\n---\n')
    ).toEqual({ name: 's', description: 'line one line two' })
    expect(parseSkillFrontmatter('---\nname: s\ndescription: >\n  a\n  b\n---\n')).toEqual({
      name: 's',
      description: 'a b'
    })
    expect(
      parseSkillFrontmatter('---\nname: s\ndescription: |\n  line one\n  line two\n---\n')
    ).toEqual({ name: 's', description: 'line one line two' })
    expect(
      parseSkillFrontmatter('---\nname: s\ndescription: |-\n  first\n\n  second\n---\n')
    ).toEqual({ name: 's', description: 'first second' })
  })

  it('joins indented continuation lines for plain scalars', () => {
    expect(
      parseSkillFrontmatter('---\ndescription: first part\n  second part\nname: continued\n---\n')
    ).toEqual({ name: 'continued', description: 'first part second part' })
  })

  it('returns nulls for missing frontmatter or missing closing delimiter', () => {
    expect(parseSkillFrontmatter('# just markdown\nname: x\n')).toEqual({ name: null, description: null })
    expect(parseSkillFrontmatter('---\nname: x\ndescription: hi\n')).toEqual({ name: null, description: null })
    expect(parseSkillFrontmatter('\n---\nname: x\n---\n')).toEqual({ name: null, description: null })
  })

  it('returns null for a missing key', () => {
    expect(parseSkillFrontmatter('---\ndescription: hi\n---\n')).toEqual({ name: null, description: 'hi' })
    expect(parseSkillFrontmatter('---\nname: only-name\n---\n')).toEqual({
      name: 'only-name',
      description: null
    })
  })

  it('requires column-0 delimiters and does not close on indented --- inside block scalars', () => {
    expect(
      parseSkillFrontmatter('---\nname: x\ndescription: |\n  line one\n  ---\n  line two\n---\n')
    ).toEqual({ name: 'x', description: 'line one --- line two' })
    expect(parseSkillFrontmatter('  ---\nname: x\n---\n')).toEqual({ name: null, description: null })
    expect(parseSkillFrontmatter('---  \nname: x\ndescription: hi\n---\t\n')).toEqual({
      name: 'x',
      description: 'hi'
    })
  })

  it('strips inline comments from unquoted scalars but preserves hashes in quotes and URLs', () => {
    expect(parseSkillFrontmatter('---\nname: my-skill # note\ndescription: Deploy helper # internal\n---\n')).toEqual({
      name: 'my-skill',
      description: 'Deploy helper'
    })
    expect(parseSkillFrontmatter('---\nname: a\ndescription: "a # b"\n---\n')).toEqual({
      name: 'a',
      description: 'a # b'
    })
    expect(parseSkillFrontmatter("---\nname: b\ndescription: 'c # d'\n---\n")).toEqual({
      name: 'b',
      description: 'c # d'
    })
    expect(parseSkillFrontmatter('---\nname: c\ndescription: https://x/#y\n---\n')).toEqual({
      name: 'c',
      description: 'https://x/#y'
    })
    expect(
      parseSkillFrontmatter('---\nname: d # name comment\ndescription: first line\n  second line # cont comment\n---\n')
    ).toEqual({ name: 'd', description: 'first line second line' })
    expect(parseSkillFrontmatter('---\nname: e #note\ndescription: x#y\n---\n')).toEqual({
      name: 'e',
      description: 'x#y'
    })
  })

  it('allows trailing comments after block headers and quoted scalars', () => {
    expect(
      parseSkillFrontmatter('---\nname: a\ndescription: | # comment\n  line # keep\n---\n')
    ).toEqual({ name: 'a', description: 'line # keep' })
    expect(
      parseSkillFrontmatter('---\nname: a\ndescription: >- # note\n  one\n  two\n---\n')
    ).toEqual({ name: 'a', description: 'one two' })
    expect(
      parseSkillFrontmatter('---\nname: "my-skill" # note\ndescription: \'Deploy helper\' # internal\n---\n')
    ).toEqual({ name: 'my-skill', description: 'Deploy helper' })
    expect(
      parseSkillFrontmatter('---\nname: "a \\"b\\"" # c\ndescription: "multi # keep"   # tail\n---\n')
    ).toEqual({ name: 'a "b"', description: 'multi # keep' })
    expect(
      parseSkillFrontmatter("---\nname: 'it''s' # c\ndescription: 'x # y' # tail\n---\n")
    ).toEqual({ name: "it's", description: 'x # y' })
  })

  it('decodes YAML double-quoted escapes and keeps unknown escapes verbatim', () => {
    const fm = (description: string): string =>
      `---\nname: esc\ndescription: ${description}\n---\n`
    expect(parseSkillFrontmatter(fm('"C:\\\\Users\\\\me"'))).toEqual({
      name: 'esc',
      description: 'C:\\Users\\me'
    })
    // 制表符转义解析后由 description 空白折叠为单空格
    expect(parseSkillFrontmatter(fm('"a\\tb"'))).toEqual({ name: 'esc', description: 'a b' })
    expect(parseSkillFrontmatter(fm('"a\\u0041b"'))).toEqual({ name: 'esc', description: 'aAb' })
    expect(parseSkillFrontmatter(fm('"\\x41"'))).toEqual({ name: 'esc', description: 'A' })
    // 未知转义原样保留，不崩溃
    expect(parseSkillFrontmatter(fm('"a\\qb"'))).toEqual({ name: 'esc', description: 'a\\qb' })
    // 非法十六进制转义不崩溃，保持原样
    expect(parseSkillFrontmatter(fm('"a\\u12b"'))).toEqual({ name: 'esc', description: 'a\\u12b' })
  })
})

describe('scanSkillsForAgent', () => {
  it('claude collects user and project skills with scope, project overrides user', () => {
    const home = makeHome()
    const workdir = makeWorkdir()
    writeSkill(path.join(home, '.claude', 'skills'), 'a', skillMd('a', 'user a'))
    writeSkill(path.join(home, '.claude', 'skills'), 'dup', skillMd('dup', 'user dup'))
    writeSkill(path.join(workdir, '.claude', 'skills'), 'b', skillMd('b', 'project b'))
    writeSkill(path.join(workdir, '.claude', 'skills'), 'dup', skillMd('dup', 'project dup'))

    expect(scan('claude', home, workdir)).toEqual([
      { name: 'a', description: 'user a', scope: 'user' },
      { name: 'b', description: 'project b', scope: 'project' },
      { name: 'dup', description: 'project dup', scope: 'project' }
    ])
  })

  it('codex scans .codex user dir and .agents/.codex project dirs but not .claude', () => {
    const home = makeHome()
    const workdir = makeWorkdir()
    writeSkill(path.join(home, '.codex', 'skills'), 'codex-user', skillMd('codex-user', 'u'))
    writeSkill(path.join(home, '.agents', 'skills'), 'agents-user', skillMd('agents-user', 'au'))
    writeSkill(path.join(home, '.claude', 'skills'), 'claude-only', skillMd('claude-only', 'x'))
    writeSkill(path.join(workdir, '.agents', 'skills'), 'agents-proj', skillMd('agents-proj', 'p1'))
    writeSkill(path.join(workdir, '.codex', 'skills'), 'codex-proj', skillMd('codex-proj', 'p2'))

    expect(scan('codex', home, workdir)).toEqual([
      { name: 'agents-proj', description: 'p1', scope: 'project' },
      { name: 'agents-user', description: 'au', scope: 'user' },
      { name: 'codex-proj', description: 'p2', scope: 'project' },
      { name: 'codex-user', description: 'u', scope: 'user' }
    ])
  })

  it('opencode scans user dirs, project dir, and root-level markdown files skipping README', () => {
    const home = makeHome()
    const workdir = makeWorkdir()
    writeSkill(path.join(home, '.config', 'opencode', 'skills'), 'u-config', skillMd('u-config', 'uc'))
    writeSkill(path.join(home, '.claude', 'skills'), 'u-claude', skillMd('u-claude', 'ucl'))
    writeSkill(path.join(home, '.agents', 'skills'), 'u-agents', skillMd('u-agents', 'ua'))
    const projRoot = path.join(workdir, '.opencode', 'skills')
    writeSkill(projRoot, 'p-dir', skillMd('p-dir', 'pd'))
    writeSkill(path.join(workdir, '.claude', 'skills'), 'p-claude', skillMd('p-claude', 'pcl'))
    writeSkill(path.join(workdir, '.agents', 'skills'), 'p-agents', skillMd('p-agents', 'pag'))
    writeFile(path.join(projRoot, 'root-skill.md'), skillMd('root-skill', 'from root md'))
    writeFile(path.join(projRoot, 'plain.md'), 'no frontmatter here\n')
    writeFile(path.join(projRoot, 'README.md'), skillMd('readme-skill', 'should skip'))
    writeFile(path.join(projRoot, 'readme.md'), skillMd('readme-lower', 'should skip too'))
    writeFile(path.join(projRoot, '.hidden.md'), skillMd('hidden-md', 'should skip hidden'))

    expect(scan('opencode', home, workdir)).toEqual([
      { name: 'p-agents', description: 'pag', scope: 'project' },
      { name: 'p-claude', description: 'pcl', scope: 'project' },
      { name: 'p-dir', description: 'pd', scope: 'project' },
      { name: 'plain', description: '', scope: 'project' },
      { name: 'root-skill', description: 'from root md', scope: 'project' },
      { name: 'u-agents', description: 'ua', scope: 'user' },
      { name: 'u-claude', description: 'ucl', scope: 'user' },
      { name: 'u-config', description: 'uc', scope: 'user' }
    ])
  })

  it('pi scans .omp user dir, project dirs, and root-level markdown plus SKILL.md dirs', () => {
    const home = makeHome()
    const workdir = makeWorkdir()
    writeSkill(path.join(home, '.omp', 'agent', 'skills'), 'u-omp', skillMd('u-omp', 'uo'))
    writeSkill(path.join(home, '.claude', 'skills'), 'u-claude', skillMd('u-claude', 'uc'))
    writeSkill(path.join(home, '.agent', 'skills'), 'u-agent', skillMd('u-agent', 'ua1'))
    writeSkill(path.join(home, '.agents', 'skills'), 'u-agents', skillMd('u-agents', 'ua'))
    writeSkill(
      path.join(home, '.config', 'opencode', 'skills'),
      'u-opencode-config',
      skillMd('u-opencode-config', 'uoc')
    )
    // omp 的 enableCodexUser 默认关闭：pi 不应列出 ~/.codex/skills
    writeSkill(path.join(home, '.codex', 'skills'), 'u-codex-skip', skillMd('u-codex-skip', 'skip'))
    const projOmp = path.join(workdir, '.omp', 'skills')
    writeSkill(projOmp, 'p-omp', skillMd('p-omp', 'po'))
    writeFile(path.join(projOmp, 'note.md'), skillMd('note-md', 'nm'))
    writeSkill(path.join(workdir, '.agent', 'skills'), 'p-agent', skillMd('p-agent', 'pa1'))
    writeSkill(path.join(workdir, '.codex', 'skills'), 'p-codex', skillMd('p-codex', 'pc'))
    writeSkill(path.join(workdir, '.opencode', 'skills'), 'p-opencode', skillMd('p-opencode', 'po2'))
    writeSkill(path.join(workdir, '.github', 'skills'), 'p-github', skillMd('p-github', 'pgh'))
    writeSkill(path.join(workdir, '.claude', 'skills'), 'p-claude', skillMd('p-claude', 'pcl'))
    writeSkill(path.join(workdir, '.agents', 'skills'), 'p-agents', skillMd('p-agents', 'pag'))

    expect(scan('pi', home, workdir)).toEqual([
      { name: 'note-md', description: 'nm', scope: 'project' },
      { name: 'p-agent', description: 'pa1', scope: 'project' },
      { name: 'p-agents', description: 'pag', scope: 'project' },
      { name: 'p-claude', description: 'pcl', scope: 'project' },
      { name: 'p-codex', description: 'pc', scope: 'project' },
      { name: 'p-github', description: 'pgh', scope: 'project' },
      { name: 'p-omp', description: 'po', scope: 'project' },
      { name: 'p-opencode', description: 'po2', scope: 'project' },
      { name: 'u-agent', description: 'ua1', scope: 'user' },
      { name: 'u-agents', description: 'ua', scope: 'user' },
      { name: 'u-claude', description: 'uc', scope: 'user' },
      { name: 'u-omp', description: 'uo', scope: 'user' },
      { name: 'u-opencode-config', description: 'uoc', scope: 'user' }
    ])
  })

  it('resolvePiAgentDir and pi scanning follow PI_CODING_AGENT_DIR consistently', () => {
    const home = makeHome()
    const workdir = makeWorkdir()
    const envAgentDir = makeTemp('agent-panel-skills-pi-env-')
    writeSkill(path.join(envAgentDir, 'skills'), 'env-agent-skill', skillMd('env-agent-skill', 'env'))
    writeSkill(path.join(home, '.omp', 'agent', 'skills'), 'home-agent-skill', skillMd('home-agent-skill', 'home'))
    writeSkill(path.join(home, '.agents', 'skills'), 'global-agents-skill', skillMd('global-agents-skill', 'g'))

    expect(resolvePiAgentDir(home, {})).toBe(path.join(home, '.omp', 'agent'))
    expect(resolvePiAgentDir(home, { PI_CODING_AGENT_DIR: '  ' })).toBe(path.join(home, '.omp', 'agent'))
    expect(resolvePiAgentDir(home, { PI_CODING_AGENT_DIR: envAgentDir })).toBe(envAgentDir)

    expect(scan('pi', home, workdir, { PI_CODING_AGENT_DIR: envAgentDir })).toEqual([
      { name: 'env-agent-skill', description: 'env', scope: 'user' },
      { name: 'global-agents-skill', description: 'g', scope: 'user' }
    ])
    expect(scan('pi', home, workdir)).toEqual([
      { name: 'global-agents-skill', description: 'g', scope: 'user' },
      { name: 'home-agent-skill', description: 'home', scope: 'user' }
    ])
  })

  it('falls back to directory name without frontmatter and skips invalid names', () => {
    const home = makeHome()
    const workdir = makeWorkdir()
    const root = path.join(workdir, '.claude', 'skills')
    writeFile(path.join(root, 'good-dir', 'SKILL.md'), '# no frontmatter\n')
    writeFile(path.join(root, 'has space', 'SKILL.md'), skillMd('has space', 'bad'))
    writeFile(path.join(root, '-dash-start', 'SKILL.md'), skillMd('-dash-start', 'bad'))
    writeFile(path.join(root, 'a'.repeat(65), 'SKILL.md'), skillMd('a'.repeat(65), 'bad'))
    writeFile(path.join(root, 'valid-dir', 'SKILL.md'), skillMd('bad/slash', 'bad'))
    writeFile(path.join(root, 'padded', 'SKILL.md'), '---\nname: "  padded-name  "\n---\n')

    expect(scan('claude', home, workdir)).toEqual([
      { name: 'good-dir', description: '', scope: 'project' },
      { name: 'padded-name', description: '', scope: 'project' }
    ])
  })

  it('folds whitespace in descriptions and truncates to 240 chars with ellipsis', () => {
    const home = makeHome()
    const workdir = makeWorkdir()
    const root = path.join(workdir, '.claude', 'skills')
    writeFile(
      path.join(root, 'folded', 'SKILL.md'),
      '---\nname: folded\ndescription: >-\n  hello    world\n\n  again\tnow\n---\n'
    )
    const long = 'x'.repeat(300)
    writeSkill(root, 'long', skillMd('long', long))
    const exact = 'y'.repeat(240)
    writeSkill(root, 'exact', skillMd('exact', exact))

    const result = scan('claude', home, workdir)
    const byName = new Map(result.map((s) => [s.name, s]))
    expect(byName.get('folded')?.description).toBe('hello world again now')
    const longDesc = byName.get('long')?.description ?? ''
    expect(longDesc.length).toBe(240)
    expect(longDesc.endsWith('…')).toBe(true)
    expect(longDesc).toBe(`${'x'.repeat(239)}…`)
    expect(byName.get('exact')?.description).toBe(exact)
  })

  it('ignores node_modules, hidden subdirectories, and nested skill directories', () => {
    const home = makeHome()
    const workdir = makeWorkdir()
    const root = path.join(workdir, '.claude', 'skills')
    writeSkill(root, 'keep', skillMd('keep', 'ok'))
    writeFile(path.join(root, 'node_modules', 'pkg', 'SKILL.md'), skillMd('pkg', 'bad'))
    writeFile(path.join(root, '.hidden', 'x', 'SKILL.md'), skillMd('hidden-skill', 'bad'))
    writeFile(path.join(root, 'outer', 'inner', 'SKILL.md'), skillMd('inner', 'bad'))
    writeFile(path.join(root, 'outer', 'README.md'), '# no skill here\n')

    expect(scan('claude', home, workdir)).toEqual([{ name: 'keep', description: 'ok', scope: 'project' }])
  })

  it('scans ancestor layers up to the nearest git root, nearest layer wins', () => {
    const home = makeHome()
    const repo = makeTemp('agent-panel-skills-repo-')
    fs.mkdirSync(path.join(repo, '.git'))
    const workdir = path.join(repo, 'sub', 'dir')
    fs.mkdirSync(workdir, { recursive: true })
    writeSkill(path.join(repo, '.claude', 'skills'), 'root-skill', skillMd('root-skill', 'root'))
    writeSkill(path.join(repo, '.claude', 'skills'), 'dup', skillMd('dup', 'from root'))
    writeSkill(path.join(repo, 'sub', '.claude', 'skills'), 'sub-skill', skillMd('sub-skill', 'sub'))
    writeSkill(path.join(repo, 'sub', '.claude', 'skills'), 'dup', skillMd('dup', 'from sub'))
    writeSkill(path.join(workdir, '.claude', 'skills'), 'dir-skill', skillMd('dir-skill', 'dir'))

    expect(scan('claude', home, workdir)).toEqual([
      { name: 'dir-skill', description: 'dir', scope: 'project' },
      { name: 'dup', description: 'from sub', scope: 'project' },
      { name: 'root-skill', description: 'root', scope: 'project' },
      { name: 'sub-skill', description: 'sub', scope: 'project' }
    ])
  })

  it('accepts a .git file as a git root marker', () => {
    const home = makeHome()
    const repo = makeTemp('agent-panel-skills-repo-file-')
    writeFile(path.join(repo, '.git'), 'gitdir: ../somewhere\n')
    const workdir = path.join(repo, 'nested')
    fs.mkdirSync(workdir, { recursive: true })
    writeSkill(path.join(repo, '.claude', 'skills'), 'root-skill', skillMd('root-skill', 'root'))

    expect(scan('claude', home, workdir)).toEqual([
      { name: 'root-skill', description: 'root', scope: 'project' }
    ])
  })

  it('does not scan parent directories when no git root exists', () => {
    const home = makeHome()
    const base = makeTemp('agent-panel-skills-nogit-')
    writeSkill(path.join(base, '.claude', 'skills'), 'parent-skill', skillMd('parent-skill', 'bad'))
    const workdir = path.join(base, 'child')
    fs.mkdirSync(workdir, { recursive: true })
    writeSkill(path.join(workdir, '.claude', 'skills'), 'own-skill', skillMd('own-skill', 'ok'))

    expect(scan('claude', home, workdir)).toEqual([
      { name: 'own-skill', description: 'ok', scope: 'project' }
    ])
  })

  it('returns only user skills for empty or nonexistent workdir', () => {
    const home = makeHome()
    writeSkill(path.join(home, '.claude', 'skills'), 'user-only', skillMd('user-only', 'u'))
    const missing = path.join(makeTemp('agent-panel-skills-missing-'), 'does-not-exist')

    expect(scan('claude', home, '')).toEqual([{ name: 'user-only', description: 'u', scope: 'user' }])
    expect(scan('claude', home, '   ')).toEqual([{ name: 'user-only', description: 'u', scope: 'user' }])
    expect(scan('claude', home, missing)).toEqual([{ name: 'user-only', description: 'u', scope: 'user' }])
  })

  it('caps results at 200', () => {
    const home = makeHome()
    const workdir = makeWorkdir()
    const root = path.join(workdir, '.claude', 'skills')
    for (let i = 0; i < 205; i++) {
      const name = `skill-${String(i).padStart(3, '0')}`
      writeFile(path.join(root, name, 'SKILL.md'), `---\nname: ${name}\n---\n`)
    }

    const result = scan('claude', home, workdir)
    expect(result).toHaveLength(200)
    expect(new Set(result.map((s) => s.name)).size).toBe(200)
  })

  it('sorts results case-insensitively by name', () => {
    const home = makeHome()
    const workdir = makeWorkdir()
    const root = path.join(workdir, '.claude', 'skills')
    for (const name of ['Gamma', 'beta2', 'alpha', 'Beta']) {
      writeSkill(root, name, skillMd(name, ''))
    }

    expect(scan('claude', home, workdir).map((s) => s.name)).toEqual(['alpha', 'Beta', 'beta2', 'Gamma'])
  })

  it('prefers subdirectory SKILL.md over root-level markdown with the same name', () => {
    const home = makeHome()
    const workdir = makeWorkdir()
    const root = path.join(workdir, '.opencode', 'skills')
    writeSkill(root, 'foo', skillMd('foo', 'from dir'))
    writeFile(path.join(root, 'foo.md'), skillMd('foo', 'from md'))

    expect(scan('opencode', home, workdir)).toEqual([
      { name: 'foo', description: 'from dir', scope: 'project' }
    ])
  })

  it('reads at most 64 KiB of each SKILL.md', () => {
    const home = makeHome()
    const workdir = makeWorkdir()
    const root = path.join(workdir, '.claude', 'skills')
    const huge = `---\nname: big-skill\ndescription: ${'a'.repeat(70_000)}\n---\n`
    fs.mkdirSync(path.join(root, 'big-dir'), { recursive: true })
    fs.writeFileSync(path.join(root, 'big-dir', 'SKILL.md'), huge)

    // 截断后没有闭合 ---，frontmatter 解析失败，回退到目录名与空描述
    expect(scan('claude', home, workdir)).toEqual([
      { name: 'big-dir', description: '', scope: 'project' }
    ])
  })

  it('ignores unreadable or missing directories without throwing', () => {
    const home = makeHome()
    const workdir = makeWorkdir()
    writeSkill(path.join(home, '.claude', 'skills'), 'ok', skillMd('ok', 'fine'))

    expect(scan('opencode', home, workdir)).toEqual([{ name: 'ok', description: 'fine', scope: 'user' }])
  })

  it('treats directories equal to the user skills dir as user scope even when workdir is homeDir', () => {
    const home = makeHome()
    fs.mkdirSync(path.join(home, '.git'))
    writeSkill(path.join(home, '.claude', 'skills'), 'home-skill', skillMd('home-skill', 'h'))

    expect(scan('claude', home, home)).toEqual([
      { name: 'home-skill', description: 'h', scope: 'user' }
    ])
  })

  it('follows symlinked/junction skill directories and root-level markdown links', () => {
    const home = makeHome()
    const workdir = makeWorkdir()
    const target = path.join(makeTemp('agent-panel-skills-link-'), 'linked-skill')
    writeFile(path.join(target, 'SKILL.md'), skillMd('linked-skill', 'from link'))
    const root = path.join(workdir, '.claude', 'skills')
    fs.mkdirSync(root, { recursive: true })
    const link = path.join(root, 'linked')
    try {
      fs.symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir')
    } catch {
      // 当前环境不支持创建链接时跳过该断言
      return
    }
    expect(scan('claude', home, workdir)).toEqual([
      { name: 'linked-skill', description: 'from link', scope: 'project' }
    ])
  })
})
