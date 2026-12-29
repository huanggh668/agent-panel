import type { BrowserWindow } from 'electron'
import type { DB } from './db/db'
import type { TaskService } from './queue/taskService'
import type { VersionManager } from './version/versionManager'
import type { HookServer } from './monitor/hookServer'
import type { PanelEvent } from '../shared/ipc'
import type { AppInfo } from '../shared/types'

export interface AppContext {
  db: DB
  taskService: TaskService
  versions: VersionManager
  paths: AppInfo['paths']
  hookServer: HookServer
  emit(event: PanelEvent): void
  getWindow(): BrowserWindow | null
  openPopout(taskId: string): void
  updateTray(): void
}
