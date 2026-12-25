import { createContext, useContext } from 'react'
import { getTheme, THEME_CSS_VARS, type ThemeId, type ThemePalette } from '../../shared/themes'

/** 当前主题调色板，供 TerminalPane / TopBar 等读取。 */
export const ThemeContext = createContext<ThemePalette>(getTheme('dark'))

export function useThemePalette(): ThemePalette {
  return useContext(ThemeContext)
}

/** 将主题写入 :root 的 CSS 变量，并同步 data-theme 与 color-scheme。 */
export function applyTheme(id: ThemeId): void {
  const palette = getTheme(id)
  const root = document.documentElement
  root.dataset.theme = palette.id
  for (const name of THEME_CSS_VARS) {
    root.style.setProperty(name, palette.colors[name])
  }
  root.style.colorScheme = palette.kind
}
