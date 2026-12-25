import { AGENT_META } from '../../shared/defaults'
import type { AgentKind, SkillInfo } from '../../shared/types'

export interface SkillTrigger {
  start: number
  end: number
  trigger: '/' | '$'
  query: string
}

const QUERY_RE = /^[A-Za-z0-9._:-]*$/

/** 仅将 NaN/非 number 归 0；±Infinity 按上下界夹紧到 [0, length]。 */
function clampPosition(value: number, length: number): number {
  if (typeof value !== 'number' || Number.isNaN(value)) return 0
  return Math.max(0, Math.min(length, Math.trunc(value)))
}

export function skillTriggerChar(agent: AgentKind): '/' | '$' {
  return agent === 'codex' ? '$' : '/'
}

export function detectSkillTrigger(text: string, caret: number, agent: AgentKind): SkillTrigger | null {
  if (typeof text !== 'string') return null
  const pos = clampPosition(caret, text.length)
  const lineStart = text.lastIndexOf('\n', pos - 1) + 1
  const nextNewline = text.indexOf('\n', pos)
  const lineEnd = nextNewline === -1 ? text.length : nextNewline

  // 光标所在位置向左右扩展到当前行的空白边界，得到完整 token（支持光标在 token 中间/开头）
  let tokenStart = pos
  while (tokenStart > lineStart && !/\s/.test(text[tokenStart - 1])) tokenStart--
  let tokenEnd = pos
  while (tokenEnd < lineEnd && !/\s/.test(text[tokenEnd])) tokenEnd++
  if (tokenEnd <= tokenStart) return null

  const token = text.slice(tokenStart, tokenEnd)
  const trigger = skillTriggerChar(agent)
  if (token[0] !== trigger) return null
  if (!QUERY_RE.test(token.slice(1))) return null
  // query 仅取触发符之后到光标的片段（用于过滤），替换范围 end 为完整 token 末尾
  const queryEnd = Math.max(tokenStart + 1, pos)
  const query = text.slice(tokenStart + 1, queryEnd)
  return { start: tokenStart, end: tokenEnd, trigger, query }
}

export function filterSkills(skills: SkillInfo[], query: string, agent: AgentKind): SkillInfo[] {
  let q = (query ?? '').trim()
  if (agent === 'pi' && q.toLowerCase().startsWith('skill:')) {
    q = q.slice('skill:'.length).trim()
  }
  q = q.toLowerCase()
  if (q === '') return [...skills]

  const prefix: SkillInfo[] = []
  const contains: SkillInfo[] = []
  for (const skill of skills) {
    const name = skill.name.toLowerCase()
    if (name.startsWith(q)) prefix.push(skill)
    else if (name.includes(q)) contains.push(skill)
  }
  return [...prefix, ...contains]
}

export function applySkillInsertion(
  text: string,
  start: number,
  end: number,
  agent: AgentKind,
  name: string
): { text: string; caret: number } {
  const source = typeof text === 'string' ? text : ''
  let s = clampPosition(start, source.length)
  let e = clampPosition(end, source.length)
  if (s > e) {
    const tmp = s
    s = e
    e = tmp
  }
  const inserted = `${AGENT_META[agent].skillPrefix}${name} `
  const next = `${source.slice(0, s)}${inserted}${source.slice(e)}`
  return { text: next, caret: s + inserted.length }
}
