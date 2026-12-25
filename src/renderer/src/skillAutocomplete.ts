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
  const line = text.slice(lineStart, pos)

  let tokenStart = line.length
  while (tokenStart > 0 && !/\s/.test(line[tokenStart - 1])) tokenStart--
  const token = line.slice(tokenStart)
  if (token.length === 0) return null

  const trigger = skillTriggerChar(agent)
  if (token[0] !== trigger) return null
  const query = token.slice(1)
  if (!QUERY_RE.test(query)) return null
  return { start: lineStart + tokenStart, end: pos, trigger, query }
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
