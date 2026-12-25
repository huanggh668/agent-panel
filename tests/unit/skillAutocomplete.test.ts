import { describe, expect, it } from 'vitest'
import {
  applySkillInsertion,
  detectSkillTrigger,
  filterSkills,
  skillTriggerChar
} from '../../src/renderer/src/skillAutocomplete'
import type { SkillInfo } from '../../src/shared/types'

describe('skillTriggerChar', () => {
  it('returns $ only for codex and / for the rest', () => {
    expect(skillTriggerChar('claude')).toBe('/')
    expect(skillTriggerChar('codex')).toBe('$')
    expect(skillTriggerChar('opencode')).toBe('/')
    expect(skillTriggerChar('pi')).toBe('/')
  })
})

describe('detectSkillTrigger', () => {
  it('detects a slash trigger at line start and after whitespace', () => {
    expect(detectSkillTrigger('/', 1, 'claude')).toEqual({ start: 0, end: 1, trigger: '/', query: '' })
    expect(detectSkillTrigger('hello /', 7, 'claude')).toEqual({
      start: 6,
      end: 7,
      trigger: '/',
      query: ''
    })
    expect(detectSkillTrigger('hello /br', 9, 'claude')).toEqual({
      start: 6,
      end: 9,
      trigger: '/',
      query: 'br'
    })
  })

  it('detects triggers on the current line after a newline', () => {
    const text = 'first line\n/second'
    expect(detectSkillTrigger(text, text.length, 'claude')).toEqual({
      start: 11,
      end: text.length,
      trigger: '/',
      query: 'second'
    })
  })

  it('uses the caret position when it is in the middle of the text', () => {
    const text = 'hello /foo world'
    expect(detectSkillTrigger(text, 10, 'claude')).toEqual({
      start: 6,
      end: 10,
      trigger: '/',
      query: 'foo'
    })
    expect(detectSkillTrigger(text, text.length, 'claude')).toBeNull()
  })

  it('clamps out-of-range carets', () => {
    expect(detectSkillTrigger('/foo', 99, 'claude')).toEqual({
      start: 0,
      end: 4,
      trigger: '/',
      query: 'foo'
    })
    expect(detectSkillTrigger('/foo', -3, 'claude')).toBeNull()
    expect(detectSkillTrigger('x /foo', -3, 'claude')).toBeNull()
  })

  it('clamps infinity to bounds and treats NaN or non-number as 0', () => {
    expect(detectSkillTrigger('/foo', Number.POSITIVE_INFINITY, 'claude')).toEqual({
      start: 0,
      end: 4,
      trigger: '/',
      query: 'foo'
    })
    expect(detectSkillTrigger('/foo', Number.NEGATIVE_INFINITY, 'claude')).toBeNull()
    expect(detectSkillTrigger('/foo', Number.NaN, 'claude')).toBeNull()
    expect(detectSkillTrigger('/foo', undefined as unknown as number, 'claude')).toBeNull()
    expect(detectSkillTrigger('x /foo', Number.NaN, 'claude')).toBeNull()
    expect(detectSkillTrigger('', Number.NaN, 'claude')).toBeNull()
  })

  it('expands to the full token when the caret is inside it', () => {
    expect(detectSkillTrigger('/my-skill', 3, 'claude')).toEqual({
      start: 0,
      end: 9,
      trigger: '/',
      query: 'my'
    })
    expect(detectSkillTrigger('/my-skill', 4, 'claude')).toEqual({
      start: 0,
      end: 9,
      trigger: '/',
      query: 'my-'
    })
    expect(detectSkillTrigger('/my-skill', 9, 'claude')).toEqual({
      start: 0,
      end: 9,
      trigger: '/',
      query: 'my-skill'
    })
    expect(detectSkillTrigger('run /my-skill now', 7, 'claude')).toEqual({
      start: 4,
      end: 13,
      trigger: '/',
      query: 'my'
    })
    // 词中部的 / 不触发；但 /abc 本身作为完整 token 仍可触发
    expect(detectSkillTrigger('/abc/def', 4, 'claude')).toEqual({
      start: 0,
      end: 4,
      trigger: '/',
      query: 'abc'
    })
    expect(detectSkillTrigger('/abc/def', 6, 'claude')).toBeNull()
    expect(detectSkillTrigger('/abc/def', 8, 'claude')).toBeNull()
  })

  it('handles the caret at token start or between two tokens', () => {
    // 光标在触发符之前（尚未输入 /）不触发；紧跟在 / 之后触发空 query
    expect(detectSkillTrigger('/my-skill', 0, 'claude')).toBeNull()
    expect(detectSkillTrigger('/my-skill', 1, 'claude')).toEqual({
      start: 0,
      end: 9,
      trigger: '/',
      query: ''
    })
    expect(detectSkillTrigger('run /my-skill', 4, 'claude')).toBeNull()
    expect(detectSkillTrigger('run /my-skill', 5, 'claude')).toEqual({
      start: 4,
      end: 13,
      trigger: '/',
      query: ''
    })
    const text = 'foo /alpha /beta'
    expect(detectSkillTrigger(text, 10, 'claude')).toEqual({
      start: 4,
      end: 10,
      trigger: '/',
      query: 'alpha'
    })
    expect(detectSkillTrigger(text, 11, 'claude')).toBeNull()
    expect(detectSkillTrigger(text, 12, 'claude')).toEqual({
      start: 11,
      end: 16,
      trigger: '/',
      query: ''
    })
  })

  it('stops right expansion at punctuation like Chinese commas', () => {
    const text = '请用 /code-review，重点看安全性'
    const start = text.indexOf('/code-review')
    const end = start + '/code-review'.length
    expect(detectSkillTrigger(text, end, 'claude')).toEqual({
      start,
      end,
      trigger: '/',
      query: 'code-review'
    })
    expect(detectSkillTrigger(text, end + 1, 'claude')).toBeNull()

    const ascii = '/code-review, next'
    expect(detectSkillTrigger(ascii, '/code-review'.length, 'claude')).toEqual({
      start: 0,
      end: '/code-review'.length,
      trigger: '/',
      query: 'code-review'
    })
    const period = '/code-review。后续'
    expect(detectSkillTrigger(period, '/code-review'.length, 'claude')).toEqual({
      start: 0,
      end: '/code-review'.length,
      trigger: '/',
      query: 'code-review'
    })
  })

  it('handles multi-line text and line ends', () => {
    const text = 'a\n/my-skill\nb'
    expect(detectSkillTrigger(text, 6, 'claude')).toEqual({
      start: 2,
      end: 11,
      trigger: '/',
      query: 'my-'
    })
    expect(detectSkillTrigger(text, 11, 'claude')).toEqual({
      start: 2,
      end: 11,
      trigger: '/',
      query: 'my-skill'
    })
    expect(detectSkillTrigger('a\n/my-skill', 11, 'claude')).toEqual({
      start: 2,
      end: 11,
      trigger: '/',
      query: 'my-skill'
    })
  })

  it('does not trigger inside words, URLs, or after whitespace', () => {
    expect(detectSkillTrigger('a/b', 2, 'claude')).toBeNull()
    expect(detectSkillTrigger('a/b', 3, 'claude')).toBeNull()
    expect(detectSkillTrigger('http://x', 8, 'claude')).toBeNull()
    expect(detectSkillTrigger('https://example.com/path', 24, 'claude')).toBeNull()
    expect(detectSkillTrigger('(/foo', 5, 'claude')).toBeNull()
    expect(detectSkillTrigger('/foo ', 5, 'claude')).toBeNull()
    expect(detectSkillTrigger('/foo bar', 8, 'claude')).toBeNull()
  })

  it('rejects characters outside the allowed query alphabet', () => {
    expect(detectSkillTrigger('/foo/bar', 8, 'claude')).toBeNull()
    expect(detectSkillTrigger('/你好', 3, 'claude')).toBeNull()
    expect(detectSkillTrigger('/a,b', 4, 'claude')).toBeNull()
    expect(detectSkillTrigger('/foo:bar.baz_1-2', 16, 'claude')).toEqual({
      start: 0,
      end: 16,
      trigger: '/',
      query: 'foo:bar.baz_1-2'
    })
  })

  it('codex only accepts $ and ignores /', () => {
    expect(detectSkillTrigger('$', 1, 'codex')).toEqual({ start: 0, end: 1, trigger: '$', query: '' })
    expect(detectSkillTrigger('run $my-skill', 13, 'codex')).toEqual({
      start: 4,
      end: 13,
      trigger: '$',
      query: 'my-skill'
    })
    expect(detectSkillTrigger('/br', 3, 'codex')).toBeNull()
    expect(detectSkillTrigger('$foo/bar', 8, 'codex')).toBeNull()
    expect(detectSkillTrigger('$foo', 4, 'claude')).toBeNull()
    expect(detectSkillTrigger('$HOME', 5, 'claude')).toBeNull()
    expect(detectSkillTrigger('$HOME', 5, 'codex')).toEqual({
      start: 0,
      end: 5,
      trigger: '$',
      query: 'HOME'
    })
    expect(detectSkillTrigger('echo $HOME', 10, 'codex')).toEqual({
      start: 5,
      end: 10,
      trigger: '$',
      query: 'HOME'
    })
    expect(detectSkillTrigger('a$HOME', 6, 'codex')).toBeNull()
  })

  it('pi keeps the /skill: prefix in the raw query', () => {
    expect(detectSkillTrigger('/skill:br', 9, 'pi')).toEqual({
      start: 0,
      end: 9,
      trigger: '/',
      query: 'skill:br'
    })
    expect(detectSkillTrigger('hi /skill:', 10, 'pi')).toEqual({
      start: 3,
      end: 10,
      trigger: '/',
      query: 'skill:'
    })
  })
})

const sample: SkillInfo[] = [
  { name: 'code-review', description: 'review code', scope: 'user' },
  { name: 'review-pr', description: 'review a pr', scope: 'project' },
  { name: 'deploy', description: 'ship it', scope: 'user' }
]

describe('filterSkills', () => {
  it('returns a copy of all skills for an empty or blank query', () => {
    const all = filterSkills(sample, '', 'claude')
    expect(all).toEqual(sample)
    expect(all).not.toBe(sample)
    expect(filterSkills(sample, '   ', 'claude')).toEqual(sample)
  })

  it('orders prefix matches before contains matches, preserving input order', () => {
    const skills: SkillInfo[] = [
      { name: 'a-rev', description: '', scope: 'user' },
      { name: 'rev-x', description: '', scope: 'user' },
      { name: 'b-rev', description: '', scope: 'user' },
      { name: 'rev-y', description: '', scope: 'user' }
    ]
    expect(filterSkills(skills, 'rev', 'claude').map((s) => s.name)).toEqual([
      'rev-x',
      'rev-y',
      'a-rev',
      'b-rev'
    ])
  })

  it('matches case-insensitively and ignores description', () => {
    expect(filterSkills(sample, 'REV', 'claude').map((s) => s.name)).toEqual([
      'review-pr',
      'code-review'
    ])
    expect(filterSkills(sample, 'ship', 'claude')).toEqual([])
    expect(filterSkills(sample, 'zzz', 'claude')).toEqual([])
  })

  it('strips the skill: prefix for pi only', () => {
    expect(filterSkills(sample, 'skill:rev', 'pi').map((s) => s.name)).toEqual([
      'review-pr',
      'code-review'
    ])
    expect(filterSkills(sample, '  SKILL: rev ', 'pi').map((s) => s.name)).toEqual([
      'review-pr',
      'code-review'
    ])
    expect(filterSkills(sample, 'skill:', 'pi')).toEqual(sample)
    expect(filterSkills(sample, 'skill:rev', 'claude')).toEqual([])
  })

  it('does not mutate the input array', () => {
    const before = sample.map((s) => s.name)
    filterSkills(sample, 'rev', 'claude')
    filterSkills(sample, '', 'claude')
    expect(sample.map((s) => s.name)).toEqual(before)
  })
})

describe('applySkillInsertion', () => {
  it('inserts using each agent skill prefix and trailing space', () => {
    expect(applySkillInsertion('', 0, 0, 'claude', 'deploy')).toEqual({ text: '/deploy ', caret: 8 })
    expect(applySkillInsertion('', 0, 0, 'codex', 'deploy')).toEqual({ text: '$deploy ', caret: 8 })
    expect(applySkillInsertion('', 0, 0, 'opencode', 'deploy')).toEqual({ text: '/deploy ', caret: 8 })
    expect(applySkillInsertion('', 0, 0, 'pi', 'deploy')).toEqual({
      text: '/skill:deploy ',
      caret: 14
    })
  })

  it('replaces the trigger range while preserving surrounding text', () => {
    expect(applySkillInsertion('prefix /de', 7, 10, 'claude', 'deploy')).toEqual({
      text: 'prefix /deploy ',
      caret: 15
    })
    expect(applySkillInsertion('run $co', 4, 7, 'codex', 'codex-skill')).toEqual({
      text: 'run $codex-skill ',
      caret: 17
    })
    expect(applySkillInsertion('hi /skill:de', 3, 12, 'pi', 'deploy')).toEqual({
      text: 'hi /skill:deploy ',
      caret: 17
    })
    expect(applySkillInsertion('/foo and more', 0, 4, 'opencode', 'foo')).toEqual({
      text: '/foo  and more',
      caret: 5
    })
  })

  it('clamps out-of-range and inverted ranges', () => {
    expect(applySkillInsertion('abc', -5, 99, 'claude', 'x')).toEqual({ text: '/x ', caret: 3 })
    expect(applySkillInsertion('abcd', 3, 1, 'claude', 'x')).toEqual({ text: 'a/x d', caret: 4 })
    expect(applySkillInsertion('abc', 1, 99, 'claude', 'x')).toEqual({ text: 'a/x ', caret: 4 })
    expect(applySkillInsertion('abc', Number.NaN, 2, 'claude', 'x')).toEqual({
      text: '/x c',
      caret: 3
    })
    expect(applySkillInsertion('abc', 1, Number.NaN, 'claude', 'x')).toEqual({
      text: '/x bc',
      caret: 3
    })
  })

  it('clamps infinity to bounds and treats NaN or non-number as 0', () => {
    expect(applySkillInsertion('abc', 0, Number.POSITIVE_INFINITY, 'claude', 'x')).toEqual({
      text: '/x ',
      caret: 3
    })
    expect(applySkillInsertion('abc', Number.NEGATIVE_INFINITY, 1, 'claude', 'x')).toEqual({
      text: '/x bc',
      caret: 3
    })
    expect(applySkillInsertion('abc', Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, 'claude', 'x')).toEqual({
      text: 'abc/x ',
      caret: 6
    })
    expect(applySkillInsertion('abc', undefined as unknown as number, 2, 'claude', 'x')).toEqual({
      text: '/x c',
      caret: 3
    })
    expect(applySkillInsertion('abc', Number.NaN, Number.NaN, 'claude', 'x')).toEqual({
      text: '/x abc',
      caret: 3
    })
  })
})
