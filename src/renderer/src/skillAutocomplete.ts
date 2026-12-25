import { AGENT_META } from '../../shared/defaults'
import type { AgentKind, SkillInfo } from '../../shared/types'

export interface SkillTrigger {
  start: number
  end: number
  trigger: '/' | '$'
  query: string
}

const QUERY_CHAR_RE = /^[A-Za-z0-9._:-]$/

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
  const trigger = skillTriggerChar(agent)

  // 向左只吸收合法 query 字符，紧邻其前必须是触发符，且触发符位于行首或前面是空白
  let runStart = pos
  while (runStart > 0 && QUERY_CHAR_RE.test(text[runStart - 1])) runStart--
  const triggerIndex = runStart - 1
  if (triggerIndex < 0) return null
  if (text[triggerIndex] !== trigger) return null
  if (triggerIndex > 0 && !/\s/.test(text[triggerIndex - 1])) return null

  // 向右只吸收合法 query 字符，遇到中文逗号/句号/# 等立即停止
  let tokenEnd = pos
  while (tokenEnd < text.length && QUERY_CHAR_RE.test(text[tokenEnd])) tokenEnd++

  const query = text.slice(triggerIndex + 1, pos)
  return { start: triggerIndex, end: tokenEnd, trigger, query }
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
