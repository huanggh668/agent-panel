import { app, Menu, nativeImage, Tray, type NativeImage } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import type { AppContext } from './appContext'

// 1x1 透明 PNG：icon 文件缺失时的兜底，避免 Windows 上 createEmpty() 传给 new Tray 抛错
const FALLBACK_TRAY_PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='

function fallbackIcon(): NativeImage {
  try {
    const img = nativeImage.createFromBuffer(Buffer.from(FALLBACK_TRAY_PNG_B64, 'base64'))
    if (!img.isEmpty()) return img
  } catch {
    // ignore
  }
  return nativeImage.createEmpty()
}

export function createTray(ctx: AppContext, showWindow: () => void, quitApp: () => void): Tray {
  const base = app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), 'resources')
  const iconPath = path.join(base, 'tray.png')
  const icon = fs.existsSync(iconPath) ? nativeImage.createFromPath(iconPath) : nativeImage.createEmpty()
  const tray = new Tray(icon.isEmpty() ? fallbackIcon() : icon)
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: '显示面板', click: showWindow },
      {
        label: '新建任务',
        click: () => {
          showWindow()
          ctx.emit({ type: 'new-task' })
        }
      },
      { type: 'separator' },
      { label: '退出', click: quitApp }
    ])
  )
  tray.on('click', showWindow)
  return tray
}
