import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  getTheme,
  isThemeId,
  normalizeTheme,
  THEME_CSS_VARS,
  THEME_IDS,
  THEMES,
  type TerminalTheme,
  type ThemePalette
} from '../../src/shared/themes'

const HEX_RE = /^#[0-9a-f]{6}$/i
const RGBA_RE = /^rgba?\(\s*\d+\s*,\s*\d+\s*,\s*\d+(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\)$/
const GRADIENT_RE = /(?:repeating-)?(?:linear|radial)-gradient\(/

// 纯色 token（必须是 6 位 hex，便于做对比度校验）
const SOLID_VARS = [
  '--bg',
  '--bg-topbar',
  '--bg-sidebar',
  '--bg-panel',
  '--bg-panel-2',
  '--bg-elevated',
  '--bg-hover',
  '--bg-input',
  '--bg-term',
  '--border',
  '--border-strong',
  '--text',
  '--text-bright',
  '--text-dim',
  '--accent',
  '--accent-2',
  '--accent-hover',
  '--focus',
  '--primary',
  '--primary-border',
  '--primary-text',
  '--danger',
  '--danger-text',
  '--danger-border',
  '--on-danger',
  '--warning',
  '--warning-text',
  '--success',
  '--info',
  '--banner-wait-bg',
  '--banner-wait-fg',
  '--banner-wait-border',
  '--banner-idle-bg',
  '--banner-idle-fg',
  '--banner-idle-border',
  '--alert-unread-bg',
  '--claude-fg',
  '--claude-bg',
  '--codex-fg',
  '--codex-bg',
  '--opencode-fg',
  '--opencode-bg',
  '--pi-fg',
  '--pi-bg',
  '--scrollbar',
  '--scrollbar-hover',
  '--track-bg'
] as const

const RGBA_VARS = [
  '--accent-soft',
  '--glow',
  '--overlay-bg',
  '--tile-wait-glow',
  '--tile-err-glow'
] as const

const GRADIENT_VARS = ['--app-bg', '--tile-accent', '--tile-sheen', '--term-sheen'] as const
const SHADOW_VARS = ['--shadow-card', '--shadow-pop'] as const

const TERMINAL_HEX_KEYS: Array<Exclude<keyof TerminalTheme, 'selectionBackground'>> = [
  'background',
  'foreground',
  'cursor',
  'black',
  'red',
  'green',
  'yellow',
  'blue',
  'magenta',
  'cyan',
  'white',
  'brightBlack',
  'brightRed',
  'brightGreen',
  'brightYellow',
  'brightBlue',
  'brightMagenta',
  'brightCyan',
  'brightWhite'
]

function luminance(hex: string): number {
  const m = /^#([0-9a-f]{6})$/i.exec(hex)
  if (!m) throw new Error(`不是合法的 6 位 hex 颜色：${hex}`)
  const n = parseInt(m[1], 16)
  const channels = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const c = v / 255
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
  })
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2]
}

function contrast(a: string, b: string): number {
  const la = luminance(a)
  const lb = luminance(b)
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}

function color(palette: ThemePalette, name: string): string {
  const value = palette.colors[name as keyof typeof palette.colors]
  if (typeof value !== 'string') throw new Error(`${palette.id} 缺少 ${name}`)
  return value
}

describe('THEME_IDS / THEMES', () => {
  it('定义齐全且唯一的 7 套主题 ID', () => {
    expect(THEME_IDS).toEqual(['dark', 'cyberpunk', 'aurora', 'sunset', 'matrix', 'midnight', 'light'])
    expect(new Set(THEME_IDS).size).toBe(THEME_IDS.length)
    expect(THEMES).toHaveLength(THEME_IDS.length)
    expect(THEMES.map((t) => t.id)).toEqual(THEME_IDS)
    expect(new Set(THEMES.map((t) => t.name)).size).toBe(THEMES.length)
  })

  it('每套主题都有名称、描述与合法的 kind', () => {
    for (const t of THEMES) {
      expect(t.name.trim().length).toBeGreaterThan(0)
      expect(t.description.trim().length).toBeGreaterThan(0)
      expect(t.kind === 'dark' || t.kind === 'light').toBe(true)
      expect(t.kind).toBe(t.id === 'light' ? 'light' : 'dark')
    }
  })
})

describe('THEME_CSS_VARS 覆盖与取值合法性', () => {
  it('所有主题的 colors 精确覆盖全部 CSS 变量', () => {
    const expected = [...THEME_CSS_VARS].sort()
    for (const t of THEMES) {
      expect(Object.keys(t.colors).sort()).toEqual(expected)
      for (const name of THEME_CSS_VARS) {
        const value = t.colors[name]
        expect(typeof value, `${t.id} ${name}`).toBe('string')
        expect(value.trim().length, `${t.id} ${name}`).toBeGreaterThan(0)
        expect(value.toLowerCase(), `${t.id} ${name}`).not.toMatch(/todo|tbd|placeholder|unset|inherit|initial|none/)
        expect(value, `${t.id} ${name}`).not.toContain(';')
      }
    }
  })

  it('纯色变量为合法 hex，半透明变量为 rgba，渐变/阴影格式正确', () => {
    for (const t of THEMES) {
      for (const name of SOLID_VARS) {
        expect(color(t, name), `${t.id} ${name}`).toMatch(HEX_RE)
      }
      for (const name of RGBA_VARS) {
        expect(color(t, name).replace(/\s+/g, ' '), `${t.id} ${name}`).toMatch(RGBA_RE)
      }
      for (const name of GRADIENT_VARS) {
        expect(color(t, name), `${t.id} ${name}`).toMatch(GRADIENT_RE)
      }
      for (const name of SHADOW_VARS) {
        expect(color(t, name), `${t.id} ${name}`).toMatch(/\d+px/)
      }
    }
  })

  it('纯色变量清单与主题变量清单互补，无遗漏', () => {
    const classified = [
      ...SOLID_VARS,
      ...RGBA_VARS,
      ...GRADIENT_VARS,
      ...SHADOW_VARS
    ].sort()
    expect(classified).toEqual([...THEME_CSS_VARS].sort())
  })
})

describe('terminal 调色板', () => {
  it('字段齐全且取值合法', () => {
    for (const t of THEMES) {
      for (const key of TERMINAL_HEX_KEYS) {
        expect(t.terminal[key], `${t.id} terminal.${key}`).toMatch(HEX_RE)
      }
      expect(t.terminal.selectionBackground, `${t.id} terminal.selectionBackground`).toMatch(RGBA_RE)
    }
  })

  it('终端容器底色与 terminal.background 一致', () => {
    for (const t of THEMES) {
      expect(color(t, '--bg-term'), t.id).toBe(t.terminal.background)
    }
  })

  it('终端底色与主题明暗一致，正文可读', () => {
    for (const t of THEMES) {
      const bgLum = luminance(t.terminal.background)
      if (t.kind === 'dark') expect(bgLum, t.id).toBeLessThan(0.05)
      else expect(bgLum, t.id).toBeGreaterThan(0.7)
      expect(
        contrast(t.terminal.foreground, t.terminal.background),
        `${t.id} terminal 前景/背景对比度`
      ).toBeGreaterThanOrEqual(4.5)
    }
  })
})

describe('可读性（对比度）', () => {
  it('正文/高亮/次要文字与面板背景对比度合理', () => {
    for (const t of THEMES) {
      const panel = color(t, '--bg-panel')
      expect(contrast(color(t, '--text'), panel), `${t.id} text/panel`).toBeGreaterThanOrEqual(4.5)
      expect(contrast(color(t, '--text'), color(t, '--bg')), `${t.id} text/bg`).toBeGreaterThanOrEqual(4.5)
      expect(contrast(color(t, '--text-bright'), panel), `${t.id} text-bright/panel`).toBeGreaterThanOrEqual(7)
      expect(contrast(color(t, '--text-dim'), panel), `${t.id} text-dim/panel`).toBeGreaterThanOrEqual(3)
      expect(contrast(color(t, '--accent'), panel), `${t.id} accent/panel`).toBeGreaterThanOrEqual(3)
      expect(contrast(color(t, '--primary-text'), color(t, '--primary')), `${t.id} primary`).toBeGreaterThanOrEqual(4.5)
      expect(contrast(color(t, '--on-danger'), color(t, '--danger')), `${t.id} on-danger`).toBeGreaterThanOrEqual(3)
    }
  })

  it('告警横幅文字与底色对比度合理', () => {
    for (const t of THEMES) {
      expect(
        contrast(color(t, '--banner-wait-fg'), color(t, '--banner-wait-bg')),
        `${t.id} wait banner`
      ).toBeGreaterThanOrEqual(3)
      expect(
        contrast(color(t, '--banner-idle-fg'), color(t, '--banner-idle-bg')),
        `${t.id} idle banner`
      ).toBeGreaterThanOrEqual(3)
    }
  })
})

describe('getTheme / normalizeTheme / isThemeId', () => {
  it('isThemeId 仅接受 7 个主题 ID', () => {
    for (const id of THEME_IDS) expect(isThemeId(id)).toBe(true)
    for (const bad of ['', 'DARK', 'Light', 'blue', ' cyberpunk', null, undefined, 1, {}, []]) {
      expect(isThemeId(bad)).toBe(false)
    }
  })

  it('normalizeTheme 对非法/缺失值回退 dark', () => {
    for (const id of THEME_IDS) expect(normalizeTheme(id)).toBe(id)
    for (const bad of [undefined, null, '', 'blue', 'DARK', 42, {}, []]) {
      expect(normalizeTheme(bad)).toBe('dark')
    }
  })

  it('getTheme 返回对应主题，未知值回退 dark', () => {
    for (const id of THEME_IDS) {
      const t = getTheme(id)
      expect(t.id).toBe(id)
      expect(t).toBe(THEMES.find((x) => x.id === id))
    }
    const dark = getTheme('dark')
    expect(getTheme(null)).toBe(dark)
    expect(getTheme(undefined)).toBe(dark)
    expect(getTheme('')).toBe(dark)
    expect(getTheme('nope')).toBe(dark)
    expect(getTheme('__proto__')).toBe(dark)
    expect(getTheme('constructor')).toBe(dark)
  })
})

describe('styles.css 默认变量与 dark 主题一致', () => {
  it(':root 中声明的变量与 themes.ts 的 dark 调色板完全一致', () => {
    const cssPath = path.resolve(process.cwd(), 'src/renderer/src/styles.css')
    const css = fs.readFileSync(cssPath, 'utf8')
    const rootMatch = /:root\s*\{([\s\S]*?)\}/.exec(css)
    expect(rootMatch).not.toBeNull()
    const rootBlock = rootMatch ? rootMatch[1] : ''
    const declared = new Map<string, string>()
    const lineRe = /^\s*(--[a-z0-9-]+)\s*:\s*(.+?);\s*$/gm
    let m: RegExpExecArray | null
    while ((m = lineRe.exec(rootBlock)) !== null) {
      declared.set(m[1], m[2].trim())
    }
    const dark = getTheme('dark')
    expect([...declared.keys()].sort()).toEqual([...THEME_CSS_VARS].sort())
    for (const name of THEME_CSS_VARS) {
      expect(declared.get(name), name).toBe(dark.colors[name])
    }
  })
})
