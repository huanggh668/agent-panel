# Agent Panel 实现计划

> **面向 AI 代理的工作者：** 必需子技能：使用 superpowers:subagent-driven-development（推荐）或 superpowers:executing-plans 逐任务实现此计划。步骤使用复选框（`- [ ]`）语法来跟踪进度。

> **2026-12-27 修订说明：** 本计划中“cc-switch 读取 / 设为默认写回 / 定价读取”部分已由 `docs/superpowers/plans/2026-12-27-native-model-config.md` 取代：移除 cc-switch 运行期集成，Provider 与模型价格迁入面板数据库 `providers` / `model_prices`，新增原生模型配置界面与四 Agent 全局默认写入；首次启动仅做一次只读导入。下文保留原始历史计划内容以供追溯。

**目标：** 构建一个 Windows Electron 桌面面板，用内嵌真实终端管理 Claude Code / Codex 会话，支持任务队列、进度与 token 监控、四渠道告警、cc-switch 配置集成与 CLI 版本升级。

**架构：** Electron 单进程 + 模块化。主进程包含 `SessionManager`（node-pty）、`TaskQueue`（调度）、`Monitor`（钩子接收 + 日志增量解析）、`Notifier`（告警）、`ConfigSync`（原 cc-switch 集成，2026-12-27 起改为原生模型配置：Provider 存储、全局默认写入与一次性导入）、`VersionManager` 与 SQLite 存储，模块间通过明确接口通信；渲染进程为 React + xterm.js，经类型化 IPC 接收状态与终端数据流。规格见 `docs/superpowers/specs/2026-12-25-agent-panel-design.md`。

**技术栈：** Electron、TypeScript、electron-vite、React、@xterm/xterm、node-pty、better-sqlite3、Vitest、electron-builder。

**约定：**
- 所有测试命令都在仓库根目录 `C:\Projects\agent-panel` 执行。
- 测试文件位于 `tests/unit/`，fixture 位于 `tests/fixtures/`，假 agent 位于 `tests/fake-agent.mjs`。
- 每个任务结束时用 `git add <本任务文件>` 精确暂存并提交，不要 `git add -A`。
- 提交信息用中文，结尾附 `Co-Authored-By: Claude Code <noreply@anthropic.com>`。
- 规格 §14 的验证项在任务 2 完成；若实测结果与假设不同，按规格中写明的降级路径调整后续任务并在 `docs/superpowers/verification-notes.md` 记录。

**任务总览：**

| # | 任务 | 产出 |
|---|---|---|
| 1 | 项目脚手架 | 可构建、可跑测试的 Electron + React + TS 工程 |
| 2 | 实现前验证探针 | CLI 参数 / 日志结构 / cc-switch 写盘笔记 |
| 3 | 共享类型与默认配置 | `src/shared/*` |
| 4 | SQLite 存储层 | `src/main/db/*` |
| 5 | 队列调度与状态机 | `src/main/queue/scheduler.ts`、`src/main/monitor/stateMachine.ts` |
| 6 | cc-switch 读取与定价 | `src/main/config/ccSwitch.ts`、`pricing.ts` |
| 7 | 会话启动配置生成 | `claudeLaunch.ts`、`codexLaunch.ts`、`hooksSettings.ts` |
| 8 | 钩子上报与接收服务 | `resources/hook-reporter.cjs`、`hookServer.ts` |
| 9 | 日志定位、追踪与解析 | `transcriptLocator.ts`、`logTailer.ts`、`claudeParser.ts`、`codexParser.ts` |
| 10 | PTY 会话管理 | `sessions/sessionManager.ts` |
| 11 | 监控聚合服务 | `monitor/monitorService.ts` |
| 12 | 告警服务与 Webhook | `alerts/*` |
| 13 | 任务编排服务 | `queue/taskService.ts` |
| 14 | 版本管理 | `version/versionManager.ts` |
| 15 | cc-switch 设为默认写回 | `config/ccSwitchWriter.ts` |
| 16 | Electron 外壳、IPC、托盘 | `src/main/index.ts`、`ipc.ts`、`preload/index.ts` |
| 17 | 渲染层基础与终端组件 | `App.tsx`、`TopBar.tsx`、`Sidebar.tsx`、`TerminalPane.tsx` |
| 18 | 宫格、会话视图、新建任务、队列 | `TileGrid.tsx`、`SessionView.tsx`、`NewTaskDialog.tsx`、`QueueDrawer.tsx` |
| 19 | 设置页与告警中心 | `SettingsDialog.tsx`、`AlertCenter.tsx` |
| 20 | 端到端测试与真机验收文档 | `tests/integration/*`、`docs/superpowers/smoke-checklist.md` |
| 21 | 打包与收尾 | electron-builder 配置、图标、提示音、README |

---

## 任务 1：项目脚手架

**文件：**
- 创建：`package.json`、`.gitignore`、`electron.vite.config.ts`、`vitest.config.ts`、`tsconfig.json`、`tsconfig.node.json`、`tsconfig.web.json`
- 创建：`src/main/index.ts`、`src/preload/index.ts`、`src/renderer/index.html`、`src/renderer/src/main.tsx`、`src/renderer/src/App.tsx`

- [ ] **步骤 1：创建 package.json 与配置文件**

`package.json`：

```json
{
  "name": "agent-panel",
  "version": "0.1.0",
  "description": "Windows 桌面端 Claude Code / Codex 会话管理面板",
  "main": "./out/main/index.js",
  "private": true,
  "scripts": {
    "dev": "electron-vite dev",
    "build": "electron-vite build",
    "start": "electron-vite preview",
    "test": "vitest run",
    "test:watch": "vitest",
    "typecheck:node": "tsc --noEmit -p tsconfig.node.json",
    "typecheck:web": "tsc --noEmit -p tsconfig.web.json",
    "typecheck": "npm run typecheck:node && npm run typecheck:web",
    "package": "npm run build && electron-builder"
  }
}
```

`.gitignore`：

```
node_modules/
out/
dist/
release/
*.log
.DS_Store
```

`electron.vite.config.ts`：

```ts
import { resolve } from 'node:path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    build: { rollupOptions: { input: resolve(__dirname, 'src/main/index.ts') } }
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: { rollupOptions: { input: resolve(__dirname, 'src/preload/index.ts') } }
  },
  renderer: {
    root: 'src/renderer',
    build: { rollupOptions: { input: resolve(__dirname, 'src/renderer/index.html') } },
    plugins: [react()]
  }
})
```

`vitest.config.ts`：

```ts
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    testTimeout: 15000
  }
})
```

`tsconfig.json`：

```json
{
  "files": [],
  "references": [{ "path": "./tsconfig.node.json" }, { "path": "./tsconfig.web.json" }]
}
```

`tsconfig.node.json`：

```json
{
  "compilerOptions": {
    "composite": true,
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "strict": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "resolveJsonModule": true,
    "types": ["node"],
    "noEmit": true
  },
  "include": ["src/main/**/*", "src/preload/**/*", "src/shared/**/*", "tests/**/*", "electron.vite.config.ts", "vitest.config.ts"]
}
```

`tsconfig.web.json`：

```json
{
  "compilerOptions": {
    "composite": true,
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "jsx": "react-jsx",
    "strict": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "lib": ["ES2022", "DOM", "DOM.Iterable"],
    "types": ["vite/client"],
    "noEmit": true
  },
  "include": ["src/renderer/**/*", "src/shared/**/*", "src/preload/index.d.ts"]
}
```

- [ ] **步骤 2：创建最小可运行入口**

`src/main/index.ts`：

```ts
import { app, BrowserWindow } from 'electron'
import { join } from 'node:path'

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1280,
    minHeight: 800,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  })
  if (process.env.ELECTRON_RENDERER_URL) {
    void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

app.whenReady().then(createWindow)
app.on('window-all-closed', () => app.quit())
```

`src/preload/index.ts`：

```ts
import { contextBridge } from 'electron'

contextBridge.exposeInMainWorld('panel', { ping: () => 'pong' })
```

`src/preload/index.d.ts`：

```ts
export interface PanelApi {
  ping(): string
}
declare global {
  interface Window {
    panel: PanelApi
  }
}
```

`src/renderer/index.html`：

```html
<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Agent Panel</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="./src/main.tsx"></script>
  </body>
</html>
```

`src/renderer/src/main.tsx`：

```tsx
import { createRoot } from 'react-dom/client'
import App from './App'

createRoot(document.getElementById('root')!).render(<App />)
```

`src/renderer/src/App.tsx`：

```tsx
export default function App(): JSX.Element {
  return <div style={{ padding: 24, color: '#c9d1d9', background: '#0d1117', height: '100vh' }}>Agent Panel</div>
}
```

- [ ] **步骤 3：安装依赖**

运行：

```bash
npm i react@18 react-dom@18 @xterm/xterm @xterm/addon-fit node-pty better-sqlite3
npm i -D electron electron-vite vite @vitejs/plugin-react typescript vitest @types/node @types/react@18 @types/react-dom@18 @types/better-sqlite3 electron-builder
```

> 固定 React 18 是为了使用全局 `JSX.Element` 类型注解（React 19 的类型定义移除了全局 `JSX` 命名空间）。

预期：安装成功；若 `node-pty` / `better-sqlite3` 在 Electron 下加载失败，记录到任务 2 的验证笔记（在任务 21 用 electron-builder 的 `npmRebuild: true` / `electron-rebuild` 处理）。

- [ ] **步骤 4：验证构建与类型检查**

运行：`npm run typecheck && npm run build`
预期：两条命令均以退出码 0 结束，生成 `out/main/index.js`、`out/preload/index.js`、`out/renderer/index.html`。

- [ ] **步骤 5：Commit**

```bash
git add package.json package-lock.json .gitignore electron.vite.config.ts vitest.config.ts tsconfig.json tsconfig.node.json tsconfig.web.json src/main/index.ts src/preload/index.ts src/preload/index.d.ts src/renderer/index.html src/renderer/src/main.tsx src/renderer/src/App.tsx
git commit -m "chore: 初始化 Electron + React + TypeScript 工程骨架

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

## 任务 2：实现前验证探针

规格 §14 要求先确认外部工具行为。本任务产出 `scripts/probe.mjs` 与 `docs/superpowers/verification-notes.md`，供后续任务据此微调解析字段/参数。

**文件：**
- 创建：`scripts/probe.mjs`、`docs/superpowers/verification-notes.md`

- [ ] **步骤 1：编写探针脚本**

`scripts/probe.mjs`（只读、不打印任何密钥值）：

```js
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'

const home = os.homedir()
const run = (cmd, args) => {
  try {
    return execFileSync(cmd, args, { encoding: 'utf8', shell: true, timeout: 20000 }).trim()
  } catch (e) {
    return `<error: ${String(e.message).slice(0, 200)}>`
  }
}

const out = []
out.push('## CLI 版本与帮助参数')
for (const [cmd, verArgs] of [['claude', ['--version']], ['codex', ['--version']]]) {
  out.push(`### ${cmd}`)
  out.push('version: ' + run(cmd, verArgs))
  const help = run(cmd, ['--help'])
  for (const flag of ['--settings', '--resume', '--model', '-m', 'resume', 'notify']) {
    out.push(`help contains "${flag}": ${help.includes(flag)}`)
  }
}

out.push('\n## 日志结构样本（仅字段名）')
function summarizeJsonl(file, limit = 40) {
  const kinds = new Map()
  const lines = fs.readFileSync(file, 'utf8').split('\n').slice(0, 400)
  for (const l of lines) {
    if (!l.trim()) continue
    try {
      const o = JSON.parse(l)
      const payloadType = o.payload && typeof o.payload === 'object' ? o.payload.type : undefined
      const key = `${o.type}${payloadType ? '/' + payloadType : ''}`
      if (!kinds.has(key)) kinds.set(key, { count: 0, keys: Object.keys(o), payloadKeys: o.payload ? Object.keys(o.payload) : [] })
      kinds.get(key).count++
    } catch {}
  }
  return [...kinds.entries()].slice(0, limit).map(([k, v]) => `${k} x${v.count} keys=${v.keys.join(',')} payloadKeys=${v.payloadKeys.join(',')}`)
}
const newest = (files) => files.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0]
const walk = (dir, acc = []) => {
  if (!fs.existsSync(dir)) return acc
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, acc)
    else if (e.name.endsWith('.jsonl')) acc.push(p)
  }
  return acc
}
const claudeFiles = walk(path.join(home, '.claude', 'projects'))
const codexFiles = walk(path.join(home, '.codex', 'sessions'))
out.push('claude project files: ' + claudeFiles.length)
if (claudeFiles.length) out.push(...summarizeJsonl(newest(claudeFiles)))
out.push('codex session files: ' + codexFiles.length)
if (codexFiles.length) out.push(...summarizeJsonl(newest(codexFiles)))

out.push('\n## cc-switch 数据（脱敏，仅结构）')
try {
  const db = new Database(path.join(home, '.cc-switch', 'cc-switch.db'), { readonly: true })
  for (const app of ['claude', 'codex']) {
    const row = db.prepare('SELECT name, settings_config, cost_multiplier, is_current FROM providers WHERE app_type=? LIMIT 1').get(app)
    if (!row) continue
    const cfg = JSON.parse(row.settings_config)
    const shape = {}
    for (const [k, v] of Object.entries(cfg)) {
      shape[k] = typeof v === 'object' && v ? `{${Object.keys(v).slice(0, 12).join(',')}}` : `<${typeof v} len=${String(v).length}>`
    }
    out.push(`${app}: name=${row.name} cost_multiplier=${row.cost_multiplier} is_current=${row.is_current} shape=${JSON.stringify(shape)}`)
  }
  db.close()
} catch (e) {
  out.push('cc-switch read error: ' + e.message)
}

const pricingFile = path.join(home, '.cc-switch', 'model-pricing.json')
if (fs.existsSync(pricingFile)) {
  const p = JSON.parse(fs.readFileSync(pricingFile, 'utf8'))
  out.push('model-pricing top keys: ' + Object.keys(p).join(',') + '; models[0] keys: ' + (p.models?.[0] ? Object.keys(p.models[0]).join(',') : 'n/a'))
}

const target = process.argv[2] ?? path.resolve('docs/superpowers/verification-notes.md')
fs.writeFileSync(target, '# 实现前验证笔记\n\n' + out.join('\n') + '\n')
console.log('written', target)
```

- [ ] **步骤 2：运行探针并人工补充结论**

运行：`node scripts/probe.mjs doc/../docs/superpowers/verification-notes.md`（或直接 `node scripts/probe.mjs`）。
然后在笔记末尾补充以下人工验证结论（每项一行“支持 / 不支持 / 备注”）：

1. `claude --settings <file>` 是否能加载自定义 hooks；若否，启用 `claudeHooksMode = 'global'`（任务 7 的 `ensureGlobalClaudeHooks`）。
2. `claude --model <m>`、`codex -m <m>`、`claude --resume <id>`、`codex resume <id>`、`claude "<prompt>"`、`codex "<prompt>"` 的帮助与实测结果。
3. 手动在 cc-switch 切换一次前后，对比 `~/.claude/settings.json`、`~/.codex/config.toml`、`~/.cc-switch/settings.json`、`cc-switch.db` 的差异（不要记录密钥值），供任务 15 复刻。
4. 真实 Claude / Codex 日志里 tool_use、使用量、Todo、回合结束条目的字段（与任务 9 的 fixture 对照）。
5. Codex `notify` 回调实参形状（单个 JSON 作为最后一个 argv）。
6. 在 Electron 里加载 `node-pty`、`better-sqlite3` 是否成功。

- [ ] **步骤 3：Commit**

```bash
git add scripts/probe.mjs docs/superpowers/verification-notes.md
git commit -m "chore: 增加实现前格式验证探针与笔记

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

## 任务 3：共享类型、默认值与 IPC 常量

**文件：**
- 创建：`src/shared/types.ts`、`src/shared/defaults.ts`、`src/shared/ipc.ts`
- 测试：`tests/unit/defaults.test.ts`

- [ ] **步骤 1：编写失败的测试**

`tests/unit/defaults.test.ts`：

```ts
import { describe, expect, it } from 'vitest'
import { AGENT_PACKAGES, DEFAULT_ALERT_RULES, DEFAULT_SETTINGS } from '../../src/shared/defaults'

describe('defaults', () => {
  it('maps agents to npm package names', () => {
    expect(AGENT_PACKAGES.claude).toBe('@anthropic-ai/claude-code')
    expect(AGENT_PACKAGES.codex).toBe('@openai/codex')
  })

  it('defaults concurrency to 3 and strong alerts to all channels', () => {
    expect(DEFAULT_SETTINGS.maxConcurrent).toBe(3)
    for (const t of ['interrupted', 'waiting_timeout', 'failed'] as const) {
      expect(DEFAULT_ALERT_RULES.channels[t]).toEqual({ toast: true, tray: true, sound: true, webhook: true })
    }
  })

  it('defaults normal alerts to toast + tray only', () => {
    expect(DEFAULT_ALERT_RULES.channels.completed).toEqual({ toast: true, tray: true, sound: false, webhook: false })
    expect(DEFAULT_ALERT_RULES.channels.stuck).toEqual({ toast: true, tray: true, sound: false, webhook: false })
    expect(DEFAULT_ALERT_RULES.waitingPermissionMinutes).toBe(2)
    expect(DEFAULT_ALERT_RULES.stuckMinutes).toBe(5)
    expect(DEFAULT_ALERT_RULES.dedupeMinutes).toBe(10)
  })
})
```

- [ ] **步骤 2：运行测试验证失败**

运行：`npx vitest run tests/unit/defaults.test.ts`
预期：FAIL，报错找不到 `../../src/shared/defaults`。

- [ ] **步骤 3：实现共享模块**

`src/shared/types.ts`：

```ts
export type AgentKind = 'claude' | 'codex'

export type TaskStatus =
  | 'queued'
  | 'running'
  | 'waiting_permission'
  | 'idle'
  | 'closed'
  | 'interrupted'
  | 'failed'
  | 'cancelled'

export interface Task {
  id: string
  title: string
  prompt: string
  workdir: string
  agent: AgentKind
  providerId: string | null
  providerName: string | null
  model: string | null
  status: TaskStatus
  queueOrder: number
  queuedAt: number
  startedAt: number | null
  endedAt: number | null
  exitCode: number | null
  cliSessionId: string | null
  codexHome: string | null
  resumeOf: string | null
  notes: string
  archived: boolean
  errorMessage: string | null
}

export type TaskEventKind = 'tool_use' | 'todo_update' | 'turn_end' | 'waiting' | 'error'

export interface TaskEvent {
  id?: number
  taskId: string
  ts: number
  kind: TaskEventKind
  summary: string
}

export interface TodoItem {
  content: string
  status: 'pending' | 'in_progress' | 'completed'
}

export interface TaskProgress {
  taskId: string
  currentAction: string | null
  toolCallCount: number
  todos: TodoItem[]
  updatedAt: number
}

export interface Usage {
  taskId: string
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  model: string | null
  costUsd: number | null
  costUnknown: boolean
  updatedAt: number
}

export interface UsageDelta {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  model?: string | null
}

export type AlertType = 'interrupted' | 'waiting_timeout' | 'failed' | 'stuck' | 'completed'
export type AlertLevel = 'strong' | 'normal'
export type AlertChannel = 'toast' | 'tray' | 'sound' | 'webhook'
export type DeliveryMap = Partial<Record<AlertChannel, { ok: boolean; error?: string }>>

export interface AlertRuleConfig {
  waitingPermissionMinutes: number
  stuckMinutes: number
  dedupeMinutes: number
  channels: Record<AlertType, Record<AlertChannel, boolean>>
}

export interface WebhookConfig {
  type: 'dingtalk' | 'feishu' | 'wecom' | null
  url: string
  secret: string
}

export interface Alert {
  id: number
  taskId: string
  type: AlertType
  level: AlertLevel
  message: string
  ts: number
  read: boolean
  deliveries: DeliveryMap
}

export interface AppSettings {
  maxConcurrent: number
  closeToTray: boolean
  launchOnStartup: boolean
  soundEnabled: boolean
  theme: 'dark' | 'light'
  claudeHooksMode: 'flag' | 'global'
  recentWorkdirs: string[]
  alertRules: AlertRuleConfig
  webhook: WebhookConfig
}

export interface ProviderInfo {
  id: string
  appType: AgentKind
  name: string
  settingsConfig: Record<string, unknown>
  category: string | null
  websiteUrl: string | null
  notes: string | null
  costMultiplier: number
  isCurrent: boolean
  endpoints: string[]
  models: string[]
}

export interface ProviderSnapshot {
  fetchedAt: number
  fromCache: boolean
  providers: ProviderInfo[]
  defaults: Record<AgentKind, string | null>
}

export interface VersionInfo {
  agent: AgentKind
  packageName: string
  localVersion: string | null
  latestVersion: string | null
  updateAvailable: boolean
  error: string | null
  checkedAt: number
}

export interface NewTaskInput {
  title?: string
  prompt: string
  workdir: string
  agent: AgentKind
  providerId: string
  model?: string
  runNow?: boolean
}

export interface TerminalDataMessage {
  taskId: string
  data: string
}

export interface TerminalExitMessage {
  taskId: string
  exitCode: number | null
}

export interface TaskView {
  task: Task
  progress: TaskProgress | null
  usage: Usage | null
}

export interface DailyTotals {
  day: string
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  totalTokens: number
  costUsd: number
}

export interface AppInfo {
  paths: {
    appData: string
    dbFile: string
    hookReporterPath: string
    pricingFallbackPath: string
    ccSwitchDir: string
    homeDir: string
  }
  hookUrl: string
  hooksMode: 'flag' | 'global'
  registry: string
}
```

`src/shared/defaults.ts`：

```ts
import type { AgentKind, AlertChannel, AlertRuleConfig, AlertType, AppSettings, WebhookConfig } from './types'

export const AGENT_PACKAGES: Record<AgentKind, string> = {
  claude: '@anthropic-ai/claude-code',
  codex: '@openai/codex'
}

const strongAll: Record<AlertChannel, boolean> = { toast: true, tray: true, sound: true, webhook: true }
const normalLite: Record<AlertChannel, boolean> = { toast: true, tray: true, sound: false, webhook: false }

const channels: Record<AlertType, Record<AlertChannel, boolean>> = {
  interrupted: { ...strongAll },
  waiting_timeout: { ...strongAll },
  failed: { ...strongAll },
  stuck: { ...normalLite },
  completed: { ...normalLite }
}

export const DEFAULT_ALERT_RULES: AlertRuleConfig = {
  waitingPermissionMinutes: 2,
  stuckMinutes: 5,
  dedupeMinutes: 10,
  channels
}

export const DEFAULT_WEBHOOK: WebhookConfig = { type: null, url: '', secret: '' }

export const DEFAULT_SETTINGS: AppSettings = {
  maxConcurrent: 3,
  closeToTray: true,
  launchOnStartup: false,
  soundEnabled: true,
  theme: 'dark',
  claudeHooksMode: 'flag',
  recentWorkdirs: [],
  alertRules: DEFAULT_ALERT_RULES,
  webhook: DEFAULT_WEBHOOK
}

export const SETTINGS_KEY_APP = 'app'
export const SETTINGS_KEY_CCSWITCH = 'ccswitch_snapshot'

export const ALERT_STRONG_TYPES: AlertType[] = ['interrupted', 'waiting_timeout', 'failed']
```

`src/shared/ipc.ts`：

```ts
export const IPC = {
  tasksList: 'tasks:list',
  tasksCreate: 'tasks:create',
  tasksInterrupt: 'tasks:interrupt',
  tasksCancelQueued: 'tasks:cancel-queued',
  tasksResume: 'tasks:resume',
  tasksRename: 'tasks:rename',
  tasksArchive: 'tasks:archive',
  tasksDelete: 'tasks:delete',
  tasksReorderQueue: 'tasks:reorder-queue',
  tasksHistory: 'tasks:history',
  tasksOpenLog: 'tasks:open-log',
  dailyTotals: 'usage:daily',
  terminalWrite: 'terminal:write',
  terminalResize: 'terminal:resize',
  providersGet: 'providers:get',
  providersRefresh: 'providers:refresh',
  providersSetDefault: 'providers:set-default',
  settingsGet: 'settings:get',
  settingsSave: 'settings:save',
  alertsList: 'alerts:list',
  alertsMarkRead: 'alerts:mark-read',
  alertsMarkAllRead: 'alerts:mark-all-read',
  webhookTest: 'webhook:test',
  versionsGet: 'versions:get',
  versionsCheck: 'versions:check',
  versionsUpgrade: 'versions:upgrade',
  appInfo: 'app:info',
  pickDirectory: 'app:pick-directory',
  revealPath: 'app:reveal-path'
} as const

export type PanelEvent =
  | { type: 'tasks-changed' }
  | { type: 'progress'; progress: import('./types').TaskProgress }
  | { type: 'usage'; taskId: string }
  | { type: 'terminal-data'; taskId: string; data: string }
  | { type: 'terminal-exit'; taskId: string; exitCode: number | null }
  | { type: 'alerts-changed' }
  | { type: 'versions-changed'; versions: import('./types').VersionInfo[] }
  | { type: 'settings-changed'; settings: import('./types').AppSettings }
  | { type: 'providers-changed'; snapshot: import('./types').ProviderSnapshot }
  | { type: 'open-task'; taskId: string }
  | { type: 'new-task' }
  | { type: 'play-sound'; sound: 'strong' | 'normal' }
  | { type: 'upgrade-output'; agent: import('./types').AgentKind; chunk: string }
  | { type: 'upgrade-done'; agent: import('./types').AgentKind; ok: boolean; error?: string }
```

- [ ] **步骤 4：运行测试与类型检查**

运行：`npx vitest run tests/unit/defaults.test.ts && npm run typecheck`
预期：测试全部 PASS，类型检查 0 错误。

- [ ] **步骤 5：Commit**

```bash
git add src/shared/types.ts src/shared/defaults.ts src/shared/ipc.ts tests/unit/defaults.test.ts
git commit -m "feat: 定义共享类型、默认配置与 IPC 常量

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

## 任务 4：SQLite 存储层

**文件：**
- 创建：`src/main/db/db.ts`、`src/main/db/taskRepo.ts`、`src/main/db/usageRepo.ts`、`src/main/db/alertRepo.ts`、`src/main/db/settingsRepo.ts`
- 测试：`tests/unit/db.test.ts`

- [ ] **步骤 1：编写失败的测试**

`tests/unit/db.test.ts`：

```ts
import { describe, expect, it } from 'vitest'
import { openDb } from '../../src/main/db/db'
import { addEvent, createTask, deleteTask, getTask, listEvents, listTasks, nextQueueOrder, updateTask } from '../../src/main/db/taskRepo'
import { addUsageDelta, dayKey, getDailyTotals, getUsage, setUsageCost } from '../../src/main/db/usageRepo'
import { insertAlert, listAlerts, markAlertRead, setAlertDelivery, unreadAlertCount } from '../../src/main/db/alertRepo'
import { loadAppSettings, saveAppSettings } from '../../src/main/db/settingsRepo'
import { DEFAULT_SETTINGS } from '../../src/shared/defaults'

function newDb() {
  return openDb(':memory:')
}

const base = {
  title: '修复登录超时',
  prompt: '修复登录超时',
  workdir: 'C:\\Projects\\demo',
  agent: 'claude' as const,
  providerId: 'p1',
  providerName: 'deepseek',
  model: 'deepseek-v4-flash'
}

describe('taskRepo', () => {
  it('creates, updates, lists and deletes tasks', () => {
    const db = newDb()
    expect(nextQueueOrder(db)).toBe(1)
    const t = createTask(db, base, { queueOrder: 1, now: 1000 })
    expect(t.status).toBe('queued')
    expect(t.queuedAt).toBe(1000)
    expect(getTask(db, t.id)?.title).toBe('修复登录超时')

    const updated = updateTask(db, t.id, { status: 'running', startedAt: 2000 })
    expect(updated?.status).toBe('running')
    expect(updated?.startedAt).toBe(2000)
    expect(nextQueueOrder(db)).toBe(2)

    expect(listTasks(db)).toHaveLength(1)
    deleteTask(db, t.id)
    expect(getTask(db, t.id)).toBeNull()
  })

  it('keeps at most 200 events per task', () => {
    const db = newDb()
    const t = createTask(db, base, { queueOrder: 1 })
    for (let i = 0; i < 205; i++) addEvent(db, { taskId: t.id, ts: i, kind: 'tool_use', summary: `e${i}` })
    const events = listEvents(db, t.id)
    expect(events).toHaveLength(200)
    expect(events[0].summary).toBe('e204')
    expect(events[199].summary).toBe('e5')
  })
})

describe('usageRepo', () => {
  it('accumulates deltas into task usage and daily totals', () => {
    const db = newDb()
    const now = new Date(2026, 11, 25, 10, 0, 0).getTime()
    addUsageDelta(db, 't1', { input: 100, output: 20, cacheRead: 5, cacheWrite: 2, model: 'm' }, now)
    addUsageDelta(db, 't1', { input: 50, output: 10, cacheRead: 0, cacheWrite: 0 }, now)
    const u = getUsage(db, 't1')!
    expect(u.inputTokens).toBe(150)
    expect(u.outputTokens).toBe(30)
    expect(u.cacheReadTokens).toBe(5)
    expect(u.model).toBe('m')
    setUsageCost(db, 't1', 0.5, false)
    addUsageDelta(db, 't1', { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, now)
    expect(getUsage(db, 't1')?.costUsd).toBe(0.5)
    const daily = getDailyTotals(db, dayKey(now))
    expect(daily.totalTokens).toBe(150 + 30 + 5 + 2 + 1 + 1)
  })
})

describe('alertRepo', () => {
  it('inserts, reads, marks and tracks deliveries', () => {
    const db = newDb()
    const a = insertAlert(db, { taskId: 't1', type: 'failed', level: 'strong', message: '失败了', ts: 100 })
    expect(a.read).toBe(false)
    expect(unreadAlertCount(db)).toBe(1)
    setAlertDelivery(db, a.id, { toast: { ok: true } })
    markAlertRead(db, a.id)
    expect(unreadAlertCount(db)).toBe(0)
    expect(listAlerts(db)[0].deliveries.toast?.ok).toBe(true)
  })
})

describe('settingsRepo', () => {
  it('merges partial stored settings over defaults', () => {
    const db = newDb()
    expect(loadAppSettings(db)).toEqual(DEFAULT_SETTINGS)
    saveAppSettings(db, { ...DEFAULT_SETTINGS, maxConcurrent: 5 })
    expect(loadAppSettings(db).maxConcurrent).toBe(5)
    db.prepare('INSERT OR REPLACE INTO settings(key, value) VALUES (?, ?)').run('app', JSON.stringify({ maxConcurrent: 7 }))
    const s = loadAppSettings(db)
    expect(s.maxConcurrent).toBe(7)
    expect(s.alertRules.waitingPermissionMinutes).toBe(2)
    expect(s.webhook).toEqual(DEFAULT_SETTINGS.webhook)
  })
})
```

- [ ] **步骤 2：运行测试验证失败**

运行：`npx vitest run tests/unit/db.test.ts`
预期：FAIL，模块不存在。

- [ ] **步骤 3：实现存储层**

`src/main/db/db.ts`：

```ts
import Database from 'better-sqlite3'

export type DB = Database.Database

const SCHEMA = `
CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  prompt TEXT NOT NULL,
  workdir TEXT NOT NULL,
  agent TEXT NOT NULL,
  provider_id TEXT,
  provider_name TEXT,
  model TEXT,
  status TEXT NOT NULL,
  queue_order INTEGER NOT NULL,
  queued_at INTEGER NOT NULL,
  started_at INTEGER,
  ended_at INTEGER,
  exit_code INTEGER,
  cli_session_id TEXT,
  codex_home TEXT,
  resume_of TEXT,
  notes TEXT NOT NULL DEFAULT '',
  archived INTEGER NOT NULL DEFAULT 0,
  error_message TEXT
);
CREATE TABLE IF NOT EXISTS usage (
  task_id TEXT PRIMARY KEY,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cache_read_tokens INTEGER NOT NULL DEFAULT 0,
  cache_write_tokens INTEGER NOT NULL DEFAULT 0,
  model TEXT,
  cost_usd REAL,
  cost_unknown INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS usage_daily (
  day TEXT PRIMARY KEY,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cache_read_tokens INTEGER NOT NULL DEFAULT 0,
  cache_write_tokens INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL,
  ts INTEGER NOT NULL,
  kind TEXT NOT NULL,
  summary TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_task ON events(task_id, id);
CREATE TABLE IF NOT EXISTS alerts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL,
  type TEXT NOT NULL,
  level TEXT NOT NULL,
  message TEXT NOT NULL,
  ts INTEGER NOT NULL,
  read INTEGER NOT NULL DEFAULT 0,
  deliveries TEXT NOT NULL DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`

export function openDb(file: string): DB {
  const db = new Database(file)
  db.pragma('journal_mode = WAL')
  db.pragma('busy_timeout = 3000')
  db.exec(SCHEMA)
  return db
}
```

`src/main/db/taskRepo.ts`：

```ts
import { randomUUID } from 'node:crypto'
import type { DB } from './db'
import type { AgentKind, Task, TaskEvent, TaskStatus } from '../../shared/types'

export interface CreateTaskFields {
  title: string
  prompt: string
  workdir: string
  agent: AgentKind
  providerId: string | null
  providerName: string | null
  model: string | null
  resumeOf?: string | null
  cliSessionId?: string | null
  codexHome?: string | null
}

type Row = Record<string, any>

function toTask(r: Row): Task {
  return {
    id: r.id,
    title: r.title,
    prompt: r.prompt,
    workdir: r.workdir,
    agent: r.agent,
    providerId: r.provider_id,
    providerName: r.provider_name,
    model: r.model,
    status: r.status as TaskStatus,
    queueOrder: r.queue_order,
    queuedAt: r.queued_at,
    startedAt: r.started_at,
    endedAt: r.ended_at,
    exitCode: r.exit_code,
    cliSessionId: r.cli_session_id,
    codexHome: r.codex_home,
    resumeOf: r.resume_of,
    notes: r.notes,
    archived: !!r.archived,
    errorMessage: r.error_message
  }
}

const COLUMNS: Record<string, string> = {
  title: 'title', prompt: 'prompt', workdir: 'workdir', agent: 'agent',
  providerId: 'provider_id', providerName: 'provider_name', model: 'model',
  status: 'status', queueOrder: 'queue_order', queuedAt: 'queued_at',
  startedAt: 'started_at', endedAt: 'ended_at', exitCode: 'exit_code',
  cliSessionId: 'cli_session_id', codexHome: 'codex_home', resumeOf: 'resume_of',
  notes: 'notes', archived: 'archived', errorMessage: 'error_message'
}

export function nextQueueOrder(db: DB): number {
  const row = db.prepare('SELECT MAX(queue_order) AS m FROM tasks').get() as { m: number | null }
  return (row.m ?? 0) + 1
}

export function minQueueOrder(db: DB): number {
  const row = db.prepare('SELECT MIN(queue_order) AS m FROM tasks').get() as { m: number | null }
  return (row.m ?? 0) - 1
}

export function createTask(db: DB, f: CreateTaskFields, opts: { queueOrder: number; now?: number }): Task {
  const t: Task = {
    id: randomUUID(),
    title: f.title,
    prompt: f.prompt,
    workdir: f.workdir,
    agent: f.agent,
    providerId: f.providerId,
    providerName: f.providerName,
    model: f.model,
    status: 'queued',
    queueOrder: opts.queueOrder,
    queuedAt: opts.now ?? Date.now(),
    startedAt: null,
    endedAt: null,
    exitCode: null,
    cliSessionId: f.cliSessionId ?? null,
    codexHome: f.codexHome ?? null,
    resumeOf: f.resumeOf ?? null,
    notes: '',
    archived: false,
    errorMessage: null
  }
  db.prepare(
    `INSERT INTO tasks (id,title,prompt,workdir,agent,provider_id,provider_name,model,status,queue_order,queued_at,started_at,ended_at,exit_code,cli_session_id,codex_home,resume_of,notes,archived,error_message)
     VALUES (@id,@title,@prompt,@workdir,@agent,@providerId,@providerName,@model,@status,@queueOrder,@queuedAt,@startedAt,@endedAt,@exitCode,@cliSessionId,@codexHome,@resumeOf,@notes,@archived,@errorMessage)`
  ).run({ ...t, archived: 0 })
  return t
}

export function getTask(db: DB, id: string): Task | null {
  const r = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as Row | undefined
  return r ? toTask(r) : null
}

export function listTasks(db: DB): Task[] {
  return (db.prepare('SELECT * FROM tasks ORDER BY queued_at DESC').all() as Row[]).map(toTask)
}

export function updateTask(db: DB, id: string, patch: Partial<Task>): Task | null {
  const keys = Object.keys(patch).filter((k) => k in COLUMNS)
  if (keys.length === 0) return getTask(db, id)
  const sets = keys.map((k) => `${COLUMNS[k]} = @${k}`).join(', ')
  const params: Row = { id }
  for (const k of keys) {
    const v = (patch as Row)[k]
    params[k] = k === 'archived' ? (v ? 1 : 0) : v
  }
  db.prepare(`UPDATE tasks SET ${sets} WHERE id = @id`).run(params)
  return getTask(db, id)
}

export function deleteTask(db: DB, id: string): void {
  db.prepare('DELETE FROM tasks WHERE id = ?').run(id)
  db.prepare('DELETE FROM events WHERE task_id = ?').run(id)
  db.prepare('DELETE FROM usage WHERE task_id = ?').run(id)
  db.prepare('DELETE FROM alerts WHERE task_id = ?').run(id)
}

export function addEvent(db: DB, e: TaskEvent): void {
  db.prepare('INSERT INTO events (task_id, ts, kind, summary) VALUES (?, ?, ?, ?)').run(e.taskId, e.ts, e.kind, e.summary)
  db.prepare(
    'DELETE FROM events WHERE task_id = ? AND id NOT IN (SELECT id FROM events WHERE task_id = ? ORDER BY id DESC LIMIT 200)'
  ).run(e.taskId, e.taskId)
}

export function listEvents(db: DB, taskId: string, limit = 200): TaskEvent[] {
  const rows = db.prepare('SELECT * FROM events WHERE task_id = ? ORDER BY id DESC LIMIT ?').all(taskId, limit) as Row[]
  return rows.map((r) => ({ id: r.id, taskId: r.task_id, ts: r.ts, kind: r.kind, summary: r.summary }))
}
```

`src/main/db/usageRepo.ts`：

```ts
import type { DB } from './db'
import type { DailyTotals, Usage, UsageDelta } from '../../shared/types'

export function dayKey(ts: number): string {
  const d = new Date(ts)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

export function getUsage(db: DB, taskId: string): Usage | null {
  const r = db.prepare('SELECT * FROM usage WHERE task_id = ?').get(taskId) as Record<string, any> | undefined
  if (!r) return null
  return {
    taskId: r.task_id,
    inputTokens: r.input_tokens,
    outputTokens: r.output_tokens,
    cacheReadTokens: r.cache_read_tokens,
    cacheWriteTokens: r.cache_write_tokens,
    model: r.model,
    costUsd: r.cost_usd,
    costUnknown: !!r.cost_unknown,
    updatedAt: r.updated_at
  }
}

export function addUsageDelta(db: DB, taskId: string, d: UsageDelta, now = Date.now()): Usage {
  const tx = db.transaction(() => {
    db.prepare(
      `INSERT INTO usage (task_id, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, model, updated_at)
       VALUES (@taskId, @input, @output, @cacheRead, @cacheWrite, @model, @now)
       ON CONFLICT(task_id) DO UPDATE SET
         input_tokens = input_tokens + excluded.input_tokens,
         output_tokens = output_tokens + excluded.output_tokens,
         cache_read_tokens = cache_read_tokens + excluded.cache_read_tokens,
         cache_write_tokens = cache_write_tokens + excluded.cache_write_tokens,
         model = COALESCE(excluded.model, usage.model),
         updated_at = excluded.updated_at`
    ).run({ taskId, input: d.input, output: d.output, cacheRead: d.cacheRead, cacheWrite: d.cacheWrite, model: d.model ?? null, now })
    const day = dayKey(now)
    db.prepare(
      `INSERT INTO usage_daily (day, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens)
       VALUES (@day, @input, @output, @cacheRead, @cacheWrite)
       ON CONFLICT(day) DO UPDATE SET
         input_tokens = input_tokens + excluded.input_tokens,
         output_tokens = output_tokens + excluded.output_tokens,
         cache_read_tokens = cache_read_tokens + excluded.cache_read_tokens,
         cache_write_tokens = cache_write_tokens + excluded.cache_write_tokens`
    ).run({ day, input: d.input, output: d.output, cacheRead: d.cacheRead, cacheWrite: d.cacheWrite })
  })
  tx()
  return getUsage(db, taskId)!
}

export function setUsageCost(db: DB, taskId: string, costUsd: number | null, costUnknown: boolean, now = Date.now()): void {
  const tx = db.transaction(() => {
    const prev = db.prepare('SELECT cost_usd FROM usage WHERE task_id = ?').get(taskId) as { cost_usd: number | null } | undefined
    const prevCost = prev?.cost_usd ?? 0
    const nextCost = costUsd ?? 0
    db.prepare('UPDATE usage SET cost_usd = ?, cost_unknown = ? WHERE task_id = ?').run(costUsd, costUnknown ? 1 : 0, taskId)
    const day = dayKey(now)
    db.prepare(
      `INSERT INTO usage_daily (day, cost_usd) VALUES (?, ?)
       ON CONFLICT(day) DO UPDATE SET cost_usd = MAX(0, cost_usd - ? + ?)`
    ).run(day, nextCost, prevCost, nextCost)
  })
  tx()
}

export function getDailyTotals(db: DB, day: string): DailyTotals {
  const r = db.prepare('SELECT * FROM usage_daily WHERE day = ?').get(day) as Record<string, any> | undefined
  if (!r) return { day, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 0, costUsd: 0 }
  return {
    day,
    inputTokens: r.input_tokens,
    outputTokens: r.output_tokens,
    cacheReadTokens: r.cache_read_tokens,
    cacheWriteTokens: r.cache_write_tokens,
    totalTokens: r.input_tokens + r.output_tokens + r.cache_read_tokens + r.cache_write_tokens,
    costUsd: r.cost_usd
  }
}
```

`src/main/db/alertRepo.ts`：

```ts
import type { DB } from './db'
import type { Alert, AlertLevel, AlertType, DeliveryMap } from '../../shared/types'

function toAlert(r: Record<string, any>): Alert {
  return {
    id: r.id,
    taskId: r.task_id,
    type: r.type as AlertType,
    level: r.level as AlertLevel,
    message: r.message,
    ts: r.ts,
    read: !!r.read,
    deliveries: JSON.parse(r.deliveries || '{}') as DeliveryMap
  }
}

export function insertAlert(db: DB, a: { taskId: string; type: AlertType; level: AlertLevel; message: string; ts: number; deliveries?: DeliveryMap }): Alert {
  const info = db
    .prepare('INSERT INTO alerts (task_id, type, level, message, ts, read, deliveries) VALUES (?, ?, ?, ?, ?, 0, ?)')
    .run(a.taskId, a.type, a.level, a.message, a.ts, JSON.stringify(a.deliveries ?? {}))
  return {
    id: Number(info.lastInsertRowid),
    taskId: a.taskId,
    type: a.type,
    level: a.level,
    message: a.message,
    ts: a.ts,
    read: false,
    deliveries: a.deliveries ?? {}
  }
}

export function listAlerts(db: DB, limit = 100): Alert[] {
  return (db.prepare('SELECT * FROM alerts ORDER BY id DESC LIMIT ?').all(limit) as Record<string, any>[]).map(toAlert)
}

export function markAlertRead(db: DB, id: number): void {
  db.prepare('UPDATE alerts SET read = 1 WHERE id = ?').run(id)
}

export function markAllAlertsRead(db: DB): void {
  db.prepare('UPDATE alerts SET read = 1 WHERE read = 0').run()
}

export function unreadAlertCount(db: DB): number {
  return (db.prepare('SELECT COUNT(*) AS c FROM alerts WHERE read = 0').get() as { c: number }).c
}

export function setAlertDelivery(db: DB, id: number, deliveries: DeliveryMap): void {
  db.prepare('UPDATE alerts SET deliveries = ? WHERE id = ?').run(JSON.stringify(deliveries), id)
}
```

`src/main/db/settingsRepo.ts`：

```ts
import type { DB } from './db'
import { DEFAULT_ALERT_RULES, DEFAULT_SETTINGS, DEFAULT_WEBHOOK, SETTINGS_KEY_APP } from '../../shared/defaults'
import type { AppSettings, AlertRuleConfig, WebhookConfig } from '../../shared/types'

export function getSetting<T>(db: DB, key: string, fallback: T): T {
  const r = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined
  if (!r) return fallback
  try {
    return JSON.parse(r.value) as T
  } catch {
    return fallback
  }
}

export function setSetting(db: DB, key: string, value: unknown): void {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value))
}

function mergeAlertRules(p: Partial<AlertRuleConfig> | undefined): AlertRuleConfig {
  const channels = { ...DEFAULT_ALERT_RULES.channels } as AlertRuleConfig['channels']
  if (p?.channels) {
    for (const t of Object.keys(channels) as (keyof typeof channels)[]) {
      channels[t] = { ...channels[t], ...(p.channels[t] ?? {}) }
    }
  }
  return {
    waitingPermissionMinutes: p?.waitingPermissionMinutes ?? DEFAULT_ALERT_RULES.waitingPermissionMinutes,
    stuckMinutes: p?.stuckMinutes ?? DEFAULT_ALERT_RULES.stuckMinutes,
    dedupeMinutes: p?.dedupeMinutes ?? DEFAULT_ALERT_RULES.dedupeMinutes,
    channels
  }
}

export function mergeSettings(stored: Partial<AppSettings> | undefined): AppSettings {
  const webhook: WebhookConfig = { ...DEFAULT_WEBHOOK, ...(stored?.webhook ?? {}) }
  return {
    ...DEFAULT_SETTINGS,
    ...stored,
    recentWorkdirs: stored?.recentWorkdirs ?? DEFAULT_SETTINGS.recentWorkdirs,
    alertRules: mergeAlertRules(stored?.alertRules),
    webhook
  }
}

export function loadAppSettings(db: DB): AppSettings {
  return mergeSettings(getSetting<Partial<AppSettings> | undefined>(db, SETTINGS_KEY_APP, undefined))
}

export function saveAppSettings(db: DB, s: AppSettings): void {
  setSetting(db, SETTINGS_KEY_APP, s)
}
```

- [ ] **步骤 4：运行测试验证通过**

运行：`npx vitest run tests/unit/db.test.ts`
预期：全部 PASS。

- [ ] **步骤 5：Commit**

```bash
git add src/main/db tests/unit/db.test.ts
git commit -m "feat: 实现 SQLite 存储层与仓储

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

## 任务 5：队列调度与任务状态机

**文件：**
- 创建：`src/main/queue/scheduler.ts`、`src/main/monitor/stateMachine.ts`
- 测试：`tests/unit/queue-state.test.ts`

- [ ] **步骤 1：编写失败的测试**

`tests/unit/queue-state.test.ts`：

```ts
import { describe, expect, it } from 'vitest'
import { isActiveStatus, pickNextTasks } from '../../src/main/queue/scheduler'
import { isTerminalStatus, nextStatus } from '../../src/main/monitor/stateMachine'

const t = (id: string, status: any, queueOrder: number) => ({ id, status, queueOrder })

describe('scheduler', () => {
  it('picks queued tasks by queueOrder up to free slots', () => {
    const tasks = [
      t('a', 'running', 1),
      t('b', 'queued', 5),
      t('c', 'queued', 2),
      t('d', 'idle', 3),
      t('e', 'waiting_permission', 4),
      t('f', 'queued', 6)
    ]
    expect(pickNextTasks(tasks, 3)).toEqual(['c'])
    expect(pickNextTasks(tasks, 4)).toEqual(['c', 'b'])
    expect(pickNextTasks(tasks, 2)).toEqual([])
    expect(pickNextTasks(tasks, 5)).toEqual(['c', 'b', 'f'])
  })

  it('does not count idle sessions as active', () => {
    expect(isActiveStatus('idle')).toBe(false)
    expect(isActiveStatus('running')).toBe(true)
    expect(isActiveStatus('waiting_permission')).toBe(true)
  })
})

describe('state machine', () => {
  it('handles the normal turn lifecycle', () => {
    expect(nextStatus('running', { kind: 'permission_request' })).toBe('waiting_permission')
    expect(nextStatus('waiting_permission', { kind: 'permission_resolved' })).toBe('running')
    expect(nextStatus('running', { kind: 'turn_end' })).toBe('idle')
    expect(nextStatus('waiting_permission', { kind: 'turn_end' })).toBe('idle')
    expect(nextStatus('idle', { kind: 'user_prompt' })).toBe('running')
    expect(nextStatus('waiting_permission', { kind: 'user_prompt' })).toBe('running')
  })

  it('handles process exit outcomes', () => {
    expect(nextStatus('running', { kind: 'process_exit', exitCode: 0, userCancelled: false })).toBe('closed')
    expect(nextStatus('running', { kind: 'process_exit', exitCode: 1, userCancelled: false })).toBe('failed')
    expect(nextStatus('running', { kind: 'process_exit', exitCode: null, userCancelled: false })).toBe('interrupted')
    expect(nextStatus('running', { kind: 'process_exit', exitCode: 1, userCancelled: true })).toBe('cancelled')
    expect(nextStatus('idle', { kind: 'process_exit', exitCode: 0, userCancelled: false })).toBe('closed')
  })

  it('ignores transitions out of terminal states', () => {
    for (const s of ['closed', 'failed', 'interrupted', 'cancelled'] as const) {
      expect(isTerminalStatus(s)).toBe(true)
      expect(nextStatus(s, { kind: 'user_prompt' })).toBe(s)
      expect(nextStatus(s, { kind: 'error' })).toBe(s)
      expect(nextStatus(s, { kind: 'turn_end' })).toBe(s)
    }
  })

  it('error marks non-terminal tasks failed', () => {
    expect(nextStatus('running', { kind: 'error' })).toBe('failed')
    expect(nextStatus('queued', { kind: 'error' })).toBe('failed')
  })
})
```

- [ ] **步骤 2：运行测试验证失败**

运行：`npx vitest run tests/unit/queue-state.test.ts`
预期：FAIL，模块不存在。

- [ ] **步骤 3：实现调度器与状态机**

`src/main/queue/scheduler.ts`：

```ts
import type { TaskStatus } from '../../shared/types'

export function isActiveStatus(s: TaskStatus): boolean {
  return s === 'running' || s === 'waiting_permission'
}

export function pickNextTasks(
  tasks: { id: string; status: TaskStatus; queueOrder: number }[],
  maxConcurrent: number
): string[] {
  const active = tasks.filter((t) => isActiveStatus(t.status)).length
  const slots = Math.max(0, maxConcurrent - active)
  if (slots === 0) return []
  return tasks
    .filter((t) => t.status === 'queued')
    .sort((a, b) => a.queueOrder - b.queueOrder)
    .slice(0, slots)
    .map((t) => t.id)
}
```

`src/main/monitor/stateMachine.ts`：

```ts
import type { TaskStatus } from '../../shared/types'

export type EngineEvent =
  | { kind: 'user_prompt' }
  | { kind: 'permission_request' }
  | { kind: 'permission_resolved' }
  | { kind: 'turn_end' }
  | { kind: 'error'; message?: string }
  | { kind: 'process_exit'; exitCode: number | null; userCancelled: boolean }

const TERMINAL: TaskStatus[] = ['closed', 'interrupted', 'failed', 'cancelled']

export function isTerminalStatus(s: TaskStatus): boolean {
  return TERMINAL.includes(s)
}

export function nextStatus(current: TaskStatus, e: EngineEvent): TaskStatus {
  if (isTerminalStatus(current)) return current
  switch (e.kind) {
    case 'user_prompt':
      return current === 'idle' || current === 'waiting_permission' ? 'running' : current
    case 'permission_request':
      return current === 'running' ? 'waiting_permission' : current
    case 'permission_resolved':
      return current === 'waiting_permission' ? 'running' : current
    case 'turn_end':
      return current === 'running' || current === 'waiting_permission' ? 'idle' : current
    case 'error':
      return 'failed'
    case 'process_exit':
      if (e.userCancelled) return 'cancelled'
      if (e.exitCode === 0) return 'closed'
      if (e.exitCode === null) return 'interrupted'
      return 'failed'
  }
}
```

- [ ] **步骤 4：运行测试验证通过**

运行：`npx vitest run tests/unit/queue-state.test.ts`
预期：全部 PASS。

- [ ] **步骤 5：Commit**

```bash
git add src/main/queue/scheduler.ts src/main/monitor/stateMachine.ts tests/unit/queue-state.test.ts
git commit -m "feat: 实现任务调度器与状态机

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

## 任务 6：cc-switch 读取与价格计算

**文件：**
- 创建：`src/main/config/ccSwitch.ts`、`src/main/config/pricing.ts`
- 测试：`tests/unit/config.test.ts`

- [ ] **步骤 1：编写失败的测试**

`tests/unit/config.test.ts`：

```ts
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, describe, expect, it } from 'vitest'
import { extractModels, loadProviderSnapshot, readProviderSnapshot } from '../../src/main/config/ccSwitch'
import { computeCost, parsePricing } from '../../src/main/config/pricing'
import { openDb } from '../../src/main/db/db'
import { SETTINGS_KEY_CCSWITCH } from '../../src/shared/defaults'

const tmpDirs: string[] = []
function makeCcSwitchDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ccswitch-'))
  tmpDirs.push(dir)
  const db = new Database(path.join(dir, 'cc-switch.db'))
  db.exec(`CREATE TABLE providers (id TEXT, app_type TEXT, name TEXT, settings_config TEXT, website_url TEXT, category TEXT, notes TEXT, cost_multiplier TEXT, is_current INTEGER)
           CREATE TABLE provider_endpoints (provider_id TEXT, app_type TEXT, url TEXT)`)
  db.prepare('INSERT INTO providers VALUES (?,?,?,?,?,?,?,?,?)').run(
    'c1', 'claude', 'demo',
    JSON.stringify({ env: { ANTHROPIC_BASE_URL: 'https://ai.example.com', ANTHROPIC_AUTH_TOKEN: 'sk-test', ANTHROPIC_DEFAULT_SONNET_MODEL: 'deepseek-v4-flash[1M]', ANTHROPIC_DEFAULT_SONNET_MODEL_NAME: 'deepseek-v4-flash' } }),
    'https://example.com', 'custom', '备注', '1.5', 1
  )
  db.prepare('INSERT INTO providers VALUES (?,?,?,?,?,?,?,?,?)').run(
    'x1', 'codex', 'demo-codex',
    JSON.stringify({ auth: { OPENAI_API_KEY: 'sk-x' }, config: 'model = "deepseek-flash"\nmodel_provider = "custom"', modelCatalog: { models: [{ model: 'deepseek-flash' }, { model: 'gpt-5' }] } }),
    null, null, null, 1.0, 1
  )
  db.prepare('INSERT INTO providers VALUES (?,?,?,?,?,?,?,?,?)').run('g1', 'gemini', 'ignored', '{}', null, null, null, '1', 1)
  db.prepare('INSERT INTO provider_endpoints VALUES (?,?,?)').run('c1', 'claude', 'https://ai.example.com')
  db.close()
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ currentProviderClaude: 'c1', currentProviderCodex: 'x1' }))
  return dir
}

afterEach(() => {
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

describe('ccSwitch', () => {
  it('reads providers, endpoints, models and defaults', () => {
    const snap = readProviderSnapshot(makeCcSwitchDir(), 123)
    expect(snap.fetchedAt).toBe(123)
    expect(snap.fromCache).toBe(false)
    expect(snap.providers.map((p) => p.id).sort()).toEqual(['c1', 'x1'])
    const c = snap.providers.find((p) => p.id === 'c1')!
    expect(c.isCurrent).toBe(true)
    expect(c.costMultiplier).toBe(1.5)
    expect(c.endpoints).toEqual(['https://ai.example.com'])
    expect(c.models).toEqual(['deepseek-v4-flash[1M]'])
    expect(snap.providers.find((p) => p.id === 'x1')!.models).toEqual(['deepseek-flash', 'gpt-5'])
    expect(snap.defaults).toEqual({ claude: 'c1', codex: 'x1' })
  })

  it('falls back to cached snapshot when db is unavailable', () => {
    const db = openDb(':memory:')
    const dir = makeCcSwitchDir()
    const live = loadProviderSnapshot(db, dir)
    expect(live.fromCache).toBe(false)
    const cached = loadProviderSnapshot(db, path.join(dir, 'missing'))
    expect(cached.fromCache).toBe(true)
    expect(cached.providers).toHaveLength(2)
    expect(cached.providers.map((p) => p.id).sort()).toEqual(['c1', 'x1'])
    expect(SETTINGS_KEY_CCSWITCH).toBe('ccswitch_snapshot')
  })

  it('extracts models from config strings', () => {
    expect(extractModels('codex', { config: 'model = "gpt-5"\n' })).toEqual(['gpt-5'])
  })
})

describe('pricing', () => {
  const prices = parsePricing({
    models: [
      { modelId: 'deepseek-v4-flash', inputCostPerMillion: '1', outputCostPerMillion: '4', cacheReadCostPerMillion: '0.1', cacheCreationCostPerMillion: '1' },
      { modelId: 'claude-fable-5-1', inputCostPerMillion: '10', outputCostPerMillion: '50', cacheReadCostPerMillion: '0.25', cacheCreationCostPerMillion: '12.5' }
    ]
  })

  it('computes cost with multiplier and stripped model suffix', () => {
    const r = computeCost({ input: 1_000_000, output: 500_000, cacheRead: 1_000_000, cacheWrite: 0 }, 'deepseek-v4-flash[1M]', prices, 2)
    expect(r.costUnknown).toBe(false)
    expect(r.costUsd).toBeCloseTo((1 * 1 + 0.5 * 4 + 1 * 0.1) * 2, 5)
  })

  it('marks unknown models', () => {
    expect(computeCost({ input: 10, output: 10, cacheRead: 0, cacheWrite: 0 }, 'nope', prices, 1)).toEqual({ costUsd: null, costUnknown: true })
    expect(computeCost({ input: 10, output: 10, cacheRead: 0, cacheWrite: 0 }, null, prices, 1).costUnknown).toBe(true)
  })
})
```

- [ ] **步骤 2：运行测试验证失败**

运行：`npx vitest run tests/unit/config.test.ts`
预期：FAIL，模块不存在。

- [ ] **步骤 3：实现 cc-switch 读取与定价**

`src/main/config/ccSwitch.ts`：

```ts
import fs from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3'
import type { DB } from '../db/db'
import { getSetting, setSetting } from '../db/settingsRepo'
import { SETTINGS_KEY_CCSWITCH } from '../../shared/defaults'
import type { AgentKind, ProviderInfo, ProviderSnapshot } from '../../shared/types'

export function extractModels(appType: AgentKind, cfg: Record<string, unknown>): string[] {
  const out = new Set<string>()
  if (appType === 'claude') {
    const env = (cfg.env ?? {}) as Record<string, unknown>
    for (const [k, v] of Object.entries(env)) {
      if (typeof v === 'string' && v && k.endsWith('_MODEL') && !k.endsWith('_NAME')) out.add(v)
    }
  } else {
    const catalog = cfg.modelCatalog as { models?: { model?: string }[] } | undefined
    for (const m of catalog?.models ?? []) if (m && typeof m.model === 'string' && m.model) out.add(m.model)
    const config = typeof cfg.config === 'string' ? cfg.config : ''
    const match = config.match(/^\s*model\s*=\s*"([^"]+)"/m)
    if (match) out.add(match[1])
  }
  return [...out]
}

export function readProviderSnapshot(ccSwitchDir: string, now = Date.now()): ProviderSnapshot {
  const dbFile = path.join(ccSwitchDir, 'cc-switch.db')
  if (!fs.existsSync(dbFile)) throw new Error(`cc-switch 数据库不存在: ${dbFile}`)
  const db = new Database(dbFile, { readonly: true, fileMustExist: true })
  try {
    db.pragma('busy_timeout = 1000')
    let settings: Record<string, unknown> = {}
    try {
      settings = JSON.parse(fs.readFileSync(path.join(ccSwitchDir, 'settings.json'), 'utf8'))
    } catch {
      settings = {}
    }
    const defaults: Record<AgentKind, string | null> = {
      claude: typeof settings.currentProviderClaude === 'string' ? settings.currentProviderClaude : null,
      codex: typeof settings.currentProviderCodex === 'string' ? settings.currentProviderCodex : null
    }
    const rows = db.prepare("SELECT * FROM providers WHERE app_type IN ('claude','codex')").all() as Record<string, any>[]
    const eps = db.prepare('SELECT provider_id, url FROM provider_endpoints').all() as { provider_id: string; url: string }[]
    const providers: ProviderInfo[] = rows.map((r) => {
      let cfg: Record<string, unknown> = {}
      try {
        cfg = JSON.parse(r.settings_config || '{}')
      } catch {
        cfg = {}
      }
      const appType = r.app_type as AgentKind
      const isCurrent = defaults[appType] ? defaults[appType] === r.id : !!r.is_current
      const mult = Number(r.cost_multiplier)
      return {
        id: r.id,
        appType,
        name: r.name,
        settingsConfig: cfg,
        category: r.category ?? null,
        websiteUrl: r.website_url ?? null,
        notes: r.notes ?? null,
        costMultiplier: Number.isFinite(mult) && mult > 0 ? mult : 1,
        isCurrent,
        endpoints: eps.filter((e) => e.provider_id === r.id).map((e) => e.url),
        models: extractModels(appType, cfg)
      }
    })
    for (const app of ['claude', 'codex'] as AgentKind[]) {
      if (!defaults[app]) defaults[app] = providers.find((p) => p.appType === app && p.isCurrent)?.id ?? null
    }
    return { fetchedAt: now, fromCache: false, providers, defaults }
  } finally {
    db.close()
  }
}

export function loadProviderSnapshot(db: DB, ccSwitchDir: string, now = Date.now()): ProviderSnapshot {
  try {
    const snap = readProviderSnapshot(ccSwitchDir, now)
    setSetting(db, SETTINGS_KEY_CCSWITCH, snap)
    return snap
  } catch {
    const cached = getSetting<ProviderSnapshot | null>(db, SETTINGS_KEY_CCSWITCH, null)
    if (cached) return { ...cached, fromCache: true }
    return { fetchedAt: 0, fromCache: true, providers: [], defaults: { claude: null, codex: null } }
  }
}
```

`src/main/config/pricing.ts`：

```ts
import fs from 'node:fs'
import path from 'node:path'

export interface ModelPrice {
  inputPerMillion: number
  outputPerMillion: number
  cacheReadPerMillion: number
  cacheCreationPerMillion: number
}

export interface TokenCounts {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
}

export function parsePricing(json: unknown): Map<string, ModelPrice> {
  const map = new Map<string, ModelPrice>()
  const models = (json as { models?: Record<string, unknown>[] })?.models
  if (!Array.isArray(models)) return map
  for (const m of models) {
    const id = typeof m.modelId === 'string' ? m.modelId : null
    if (!id) continue
    const num = (v: unknown) => {
      const n = Number(v)
      return Number.isFinite(n) ? n : 0
    }
    map.set(id, {
      inputPerMillion: num(m.inputCostPerMillion),
      outputPerMillion: num(m.outputCostPerMillion),
      cacheReadPerMillion: num(m.cacheReadCostPerMillion),
      cacheCreationPerMillion: num(m.cacheCreationCostPerMillion)
    })
  }
  return map
}

export function findPrice(prices: Map<string, ModelPrice>, model: string | null): ModelPrice | null {
  if (!model) return null
  if (prices.has(model)) return prices.get(model)!
  const stripped = model.replace(/\[[^\]]*\]$/, '')
  if (prices.has(stripped)) return prices.get(stripped)!
  const lower = model.toLowerCase()
  for (const [k, v] of prices) {
    if (k.toLowerCase() === lower || k.toLowerCase() === stripped.toLowerCase()) return v
  }
  for (const [k, v] of prices) {
    if (lower.startsWith(k.toLowerCase()) || k.toLowerCase().startsWith(stripped.toLowerCase())) return v
  }
  return null
}

export function computeCost(
  t: TokenCounts,
  model: string | null,
  prices: Map<string, ModelPrice>,
  costMultiplier: number
): { costUsd: number | null; costUnknown: boolean } {
  const p = findPrice(prices, model)
  if (!p) return { costUsd: null, costUnknown: true }
  const base =
    (t.input * p.inputPerMillion +
      t.output * p.outputPerMillion +
      t.cacheRead * p.cacheReadPerMillion +
      t.cacheWrite * p.cacheCreationPerMillion) /
    1_000_000
  return { costUsd: base * (costMultiplier > 0 ? costMultiplier : 1), costUnknown: false }
}

export function loadPricing(ccSwitchDir: string, fallbackPath: string): Map<string, ModelPrice> {
  const file = path.join(ccSwitchDir, 'model-pricing.json')
  for (const f of [file, fallbackPath]) {
    try {
      if (fs.existsSync(f)) return parsePricing(JSON.parse(fs.readFileSync(f, 'utf8')))
    } catch {
      // try next
    }
  }
  return new Map()
}
```

- [ ] **步骤 4：运行测试验证通过**

运行：`npx vitest run tests/unit/config.test.ts`
预期：全部 PASS。

- [ ] **步骤 5：Commit**

```bash
git add src/main/config/ccSwitch.ts src/main/config/pricing.ts tests/unit/config.test.ts
git commit -m "feat: 实现 cc-switch 配置读取与费用计算

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

## 任务 7：会话启动配置生成

> **根据 `docs/superpowers/verification-notes.md` §1–§2 的备注：**
> - `--settings <file>` 已在 claude 2.1.358 帮助中确认，非法 JSON 实测会报 hooks 未生效；但 hooks 真实触发需在任务 20 真机确认（可用 `--debug=hooks`）。默认保持 `claudeHooksMode='flag'`。
> - Codex `-m` 放在 `resume` 子命令前后都能过参数解析，但真正作用于 resume 会话尚未实测；若任务 20 发现 `-m` 在子命令前无效，把 `buildCodexLaunch` 中的 resume 形式调整为 `['resume', id, '-m', model, prompt]` 并更新测试。
> - `claude --session-id <uuid>` 可固定会话 ID（便于日志定位，任务 9 的定位器在拿不到 SessionStart 钩子时有帮助）；本任务不强制启用，任务 9 优先按 sessionId 精确路径定位。
> - `codex "<prompt>"`、`claude "<prompt>"` 位置参数已在帮助中确认，真实启动行为待任务 20 确认。

**文件：**
- 创建：`src/main/sessions/launchTypes.ts`、`src/main/sessions/hooksSettings.ts`、`src/main/sessions/claudeLaunch.ts`、`src/main/sessions/codexLaunch.ts`
- 测试：`tests/unit/launch.test.ts`

- [ ] **步骤 1：编写失败的测试**

`tests/unit/launch.test.ts`：

```ts
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { buildClaudeHooksSettings, ensureGlobalClaudeHooks, mergeHooksIntoGlobalSettings } from '../../src/main/sessions/hooksSettings'
import { buildClaudeLaunch } from '../../src/main/sessions/claudeLaunch'
import { buildCodexHome, buildCodexLaunch } from '../../src/main/sessions/codexLaunch'
import type { ProviderInfo } from '../../src/shared/types'

const dirs: string[] = []
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'launch-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

const claudeProvider: ProviderInfo = {
  id: 'c1', appType: 'claude', name: 'demo',
  settingsConfig: { env: { ANTHROPIC_BASE_URL: 'https://ai.example.com', ANTHROPIC_AUTH_TOKEN: 'sk-test' } },
  category: null, websiteUrl: null, notes: null, costMultiplier: 1, isCurrent: true, endpoints: [], models: []
}
const codexProvider: ProviderInfo = {
  id: 'x1', appType: 'codex', name: 'demo-codex',
  settingsConfig: {
    auth: { OPENAI_API_KEY: 'sk-x' },
    config: 'model_provider = "custom"\nmodel = "deepseek-flash"\n[model_providers.custom]\nbase_url = "https://api.example.com/v1"',
    modelCatalog: { models: [{ model: 'deepseek-flash' }] }
  },
  category: null, websiteUrl: null, notes: null, costMultiplier: 1, isCurrent: true, endpoints: [], models: []
}

describe('claude hooks settings', () => {
  it('builds hooks for all six events', () => {
    const s = buildClaudeHooksSettings('C:\\app\\hook-reporter.cjs')
    expect(Object.keys(s.hooks).sort()).toEqual(['Notification', 'PostToolUse', 'SessionEnd', 'SessionStart', 'Stop', 'UserPromptSubmit'])
    const cmd = (s.hooks.Stop as any)[0].hooks[0].command as string
    expect(cmd).toContain('hook-reporter.cjs')
    expect(cmd).toContain('claude')
  })

  it('merges hooks without dropping existing entries and is idempotent', () => {
    const existing = { env: { A: '1' }, hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo custom' }] }] } }
    const once = mergeHooksIntoGlobalSettings(existing, 'C:\\app\\hook-reporter.cjs')
    const twice = mergeHooksIntoGlobalSettings(once, 'C:\\app\\hook-reporter.cjs')
    expect((twice as any).env.A).toBe('1')
    const stop = (twice as any).hooks.Stop as any[]
    expect(stop).toHaveLength(2)
    expect(JSON.stringify(stop)).toContain('echo custom')
    expect(JSON.stringify(twice)).toBe(JSON.stringify(once))
  })

  it('backs up before writing global settings', () => {
    const dir = tmp()
    const file = path.join(dir, 'settings.json')
    fs.writeFileSync(file, JSON.stringify({ env: { A: '1' } }))
    ensureGlobalClaudeHooks(file, 'C:\\app\\hook-reporter.cjs', path.join(dir, 'backup'))
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).hooks.Stop).toBeTruthy()
    expect(fs.readdirSync(path.join(dir, 'backup'))).toHaveLength(1)
  })
})

describe('claudeLaunch', () => {
  it('injects provider env, flags and prompt', () => {
    const spec = buildClaudeLaunch({
      provider: claudeProvider, model: 'deepseek-v4-flash[1M]', prompt: '修复 bug',
      hooksSettingsPath: 'C:\\app\\hooks.json', baseEnv: { PATH: 'C:\\bin' }, panelEnv: { AGENT_PANEL_TASK_ID: 't1' }
    })
    expect(spec.command).toBe('claude')
    expect(spec.args).toEqual(['--settings', 'C:\\app\\hooks.json', '--model', 'deepseek-v4-flash[1M]', '修复 bug'])
    expect(spec.env.ANTHROPIC_BASE_URL).toBe('https://ai.example.com')
    expect(spec.env.ANTHROPIC_AUTH_TOKEN).toBe('sk-test')
    expect(spec.env.AGENT_PANEL_TASK_ID).toBe('t1')
    expect(spec.env.PATH).toBe('C:\\bin')
  })
})

describe('codexLaunch', () => {
  it('generates isolated CODEX_HOME with config, notify, auth and catalog', () => {
    const home = path.join(tmp(), 'codex-home')
    buildCodexHome(home, codexProvider, 'C:\\app\\hook-reporter.cjs')
    const config = fs.readFileSync(path.join(home, 'config.toml'), 'utf8')
    expect(config).toContain('model = "deepseek-flash"')
    expect(config).toContain('notify = ["node", "C:\\\\app\\\\hook-reporter.cjs", "codex"]')
    expect(JSON.parse(fs.readFileSync(path.join(home, 'auth.json'), 'utf8'))).toEqual({ OPENAI_API_KEY: 'sk-x' })
    expect(JSON.parse(fs.readFileSync(path.join(home, 'cc-switch-model-catalog.json'), 'utf8'))).toEqual({ models: [{ model: 'deepseek-flash' }] })
  })

  it('sets CODEX_HOME and model flag', () => {
    const spec = buildCodexLaunch({
      provider: codexProvider, model: 'deepseek-flash', prompt: '写测试', codexHome: 'C:\\homes\\t1',
      baseEnv: {}, panelEnv: { AGENT_PANEL_TASK_ID: 't1' }
    })
    expect(spec.command).toBe('codex')
    expect(spec.args).toEqual(['-m', 'deepseek-flash', '写测试'])
    expect(spec.env.CODEX_HOME).toBe('C:\\homes\\t1')
    expect(spec.env.AGENT_PANEL_TASK_ID).toBe('t1')
    expect(spec.codexHome).toBe('C:\\homes\\t1')
  })
})
```

- [ ] **步骤 2：运行测试验证失败**

运行：`npx vitest run tests/unit/launch.test.ts`
预期：FAIL，模块不存在。

- [ ] **步骤 3：实现启动配置生成**

`src/main/sessions/launchTypes.ts`：

```ts
export interface LaunchSpec {
  command: string
  args: string[]
  env: Record<string, string>
  codexHome: string | null
}

export function baseEnvObject(env: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(env)) if (typeof v === 'string') out[k] = v
  return out
}
```

`src/main/sessions/hooksSettings.ts`：

```ts
import fs from 'node:fs'
import path from 'node:path'

export const CLAUDE_HOOK_EVENTS = ['SessionStart', 'UserPromptSubmit', 'PostToolUse', 'Notification', 'Stop', 'SessionEnd'] as const

export function hookCommand(reporterPath: string): string {
  return `node ${JSON.stringify(reporterPath)} claude`
}

export function buildClaudeHooksSettings(reporterPath: string): { hooks: Record<string, unknown[]> } {
  const cmd = hookCommand(reporterPath)
  const hooks: Record<string, unknown[]> = {}
  for (const ev of CLAUDE_HOOK_EVENTS) hooks[ev] = [{ hooks: [{ type: 'command', command: cmd }] }]
  return { hooks }
}

export function writeClaudeHooksSettings(filePath: string, reporterPath: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, JSON.stringify(buildClaudeHooksSettings(reporterPath), null, 2))
}

export function mergeHooksIntoGlobalSettings(settings: Record<string, unknown>, reporterPath: string): Record<string, unknown> {
  const existing = (settings.hooks ?? {}) as Record<string, unknown[]>
  const ours = buildClaudeHooksSettings(reporterPath).hooks
  const merged: Record<string, unknown[]> = { ...existing }
  for (const [ev, entries] of Object.entries(ours)) {
    const prev = Array.isArray(existing[ev]) ? existing[ev] : []
    const kept = prev.filter((e) => !JSON.stringify(e).includes('hook-reporter.cjs'))
    merged[ev] = [...kept, ...entries]
  }
  return { ...settings, hooks: merged }
}

export function ensureGlobalClaudeHooks(settingsPath: string, reporterPath: string, backupDir: string): void {
  let settings: Record<string, unknown> = {}
  if (fs.existsSync(settingsPath)) {
    const raw = fs.readFileSync(settingsPath, 'utf8')
    if (raw.trim()) settings = JSON.parse(raw)
    fs.mkdirSync(backupDir, { recursive: true })
    fs.copyFileSync(settingsPath, path.join(backupDir, `claude-settings-${Date.now()}.json`))
  }
  fs.mkdirSync(path.dirname(settingsPath), { recursive: true })
  fs.writeFileSync(settingsPath, JSON.stringify(mergeHooksIntoGlobalSettings(settings, reporterPath), null, 2))
}
```

`src/main/sessions/claudeLaunch.ts`：

```ts
import type { ProviderInfo } from '../../shared/types'
import { baseEnvObject, type LaunchSpec } from './launchTypes'

export function buildClaudeLaunch(input: {
  provider: ProviderInfo | null
  model: string | null
  prompt: string
  hooksSettingsPath: string | null
  baseEnv: NodeJS.ProcessEnv
  panelEnv: Record<string, string>
  resumeSessionId?: string | null
}): LaunchSpec {
  const env = baseEnvObject(input.baseEnv)
  const providerEnv = (input.provider?.settingsConfig.env ?? {}) as Record<string, unknown>
  for (const [k, v] of Object.entries(providerEnv)) if (typeof v === 'string') env[k] = v
  Object.assign(env, input.panelEnv)
  const args: string[] = []
  if (input.hooksSettingsPath) args.push('--settings', input.hooksSettingsPath)
  if (input.model) args.push('--model', input.model)
  if (input.resumeSessionId) args.push('--resume', input.resumeSessionId)
  if (input.prompt) args.push(input.prompt)
  return { command: 'claude', args, env, codexHome: null }
}
```

`src/main/sessions/codexLaunch.ts`：

```ts
import fs from 'node:fs'
import path from 'node:path'
import type { ProviderInfo } from '../../shared/types'
import { baseEnvObject, type LaunchSpec } from './launchTypes'

export function buildCodexHome(homeDir: string, provider: ProviderInfo | null, reporterPath: string): void {
  fs.mkdirSync(homeDir, { recursive: true })
  const cfg = provider?.settingsConfig ?? {}
  let config = typeof cfg.config === 'string' ? cfg.config : ''
  config = config.split('\n').filter((l) => !/^\s*notify\s*=/.test(l)).join('\n').trimEnd()
  // TOML 顶层键必须写在任何 [table] 之前，否则会被归入最后一个表
  const topLines: string[] = []
  if (cfg.modelCatalog && !/^\s*model_catalog_json\s*=/m.test(config)) {
    topLines.push('model_catalog_json = "cc-switch-model-catalog.json"')
  }
  topLines.push(`notify = ["node", ${JSON.stringify(reporterPath)}, "codex"]`)
  config = `${topLines.join('\n')}\n${config}`.trimEnd() + '\n'
  if (cfg.modelCatalog) {
    fs.writeFileSync(path.join(homeDir, 'cc-switch-model-catalog.json'), JSON.stringify(cfg.modelCatalog, null, 2))
  }
  const auth = (cfg.auth ?? {}) as Record<string, unknown>
  if (Object.keys(auth).length > 0) fs.writeFileSync(path.join(homeDir, 'auth.json'), JSON.stringify(auth, null, 2))
  fs.writeFileSync(path.join(homeDir, 'config.toml'), config)
}

export function buildCodexLaunch(input: {
  provider: ProviderInfo | null
  model: string | null
  prompt: string
  codexHome: string
  baseEnv: NodeJS.ProcessEnv
  panelEnv: Record<string, string>
  resumeSessionId?: string | null
}): LaunchSpec {
  const env = baseEnvObject(input.baseEnv)
  Object.assign(env, input.panelEnv)
  env.CODEX_HOME = input.codexHome
  const args: string[] = []
  if (input.model) args.push('-m', input.model)
  if (input.resumeSessionId) args.push('resume', input.resumeSessionId)
  if (input.prompt) args.push(input.prompt)
  return { command: 'codex', args, env, codexHome: input.codexHome }
}
```

- [ ] **步骤 4：运行测试验证通过**

运行：`npx vitest run tests/unit/launch.test.ts`
预期：全部 PASS。

- [ ] **步骤 5：Commit**

```bash
git add src/main/sessions/launchTypes.ts src/main/sessions/hooksSettings.ts src/main/sessions/claudeLaunch.ts src/main/sessions/codexLaunch.ts tests/unit/launch.test.ts
git commit -m "feat: 生成会话级启动配置与 Claude 钩子设置

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

## 任务 8：钩子上报脚本与接收服务

**文件：**
- 创建：`resources/hook-reporter.cjs`、`src/main/monitor/hookServer.ts`
- 测试：`tests/unit/hookServer.test.ts`

- [ ] **步骤 1：编写失败的测试**

`tests/unit/hookServer.test.ts`：

```ts
import { execFile } from 'node:child_process'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { HookServer, type HookMessage } from '../../src/main/monitor/hookServer'

const reporter = path.resolve('resources/hook-reporter.cjs')

function runReporter(args: string[], env: Record<string, string>, stdin?: string): Promise<void> {
  return new Promise((resolve) => {
    const child = execFile(process.execPath, [reporter, ...args], { env: { ...process.env, ...env } }, () => resolve())
    if (stdin !== undefined) {
      child.stdin?.end(stdin)
    }
  })
}

describe('HookServer', () => {
  let server: HookServer
  let received: HookMessage[]

  beforeEach(async () => {
    received = []
    server = new HookServer((m) => received.push(m))
    await server.start()
  })
  afterEach(async () => {
    await server.stop()
  })

  it('bind to 127.0.0.1 and rejects bad token', async () => {
    expect(server.url.startsWith('http://127.0.0.1:')).toBe(true)
    const res = await fetch(server.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ taskId: 't1', token: 'wrong', source: 'claude', payload: {} })
    })
    expect(res.status).toBe(401)
    expect(received).toHaveLength(0)
  })

  it('accepts a valid message and invokes callback', async () => {
    const res = await fetch(server.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ taskId: 't1', token: server.token, source: 'claude', payload: { hook_event_name: 'Stop' } })
    })
    expect(res.status).toBe(204)
    expect(received).toEqual([{ taskId: 't1', source: 'claude', payload: { hook_event_name: 'Stop' } }])
  })

  it('reporter posts claude stdin payload', async () => {
    const env = { AGENT_PANEL_TASK_ID: 't9', AGENT_PANEL_HOOK_URL: server.url, AGENT_PANEL_HOOK_TOKEN: server.token }
    await runReporter(['claude'], env, JSON.stringify({ hook_event_name: 'Stop', session_id: 's1' }))
    await new Promise((r) => setTimeout(r, 100))
    expect(received).toHaveLength(1)
    expect(received[0]).toMatchObject({ taskId: 't9', source: 'claude', payload: { hook_event_name: 'Stop', session_id: 's1' } })
  })

  it('reporter posts codex argv payload', async () => {
    const env = { AGENT_PANEL_TASK_ID: 't9', AGENT_PANEL_HOOK_URL: server.url, AGENT_PANEL_HOOK_TOKEN: server.token }
    await runReporter(['codex', JSON.stringify({ type: 'agent-turn-complete', 'thread-id': 'th1' })], env)
    await new Promise((r) => setTimeout(r, 100))
    expect(received).toHaveLength(1)
    expect(received[0]).toMatchObject({ taskId: 't9', source: 'codex', payload: { type: 'agent-turn-complete' } })
  })

  it('reporter exits quietly without env', async () => {
    await runReporter(['claude'], { AGENT_PANEL_TASK_ID: '', AGENT_PANEL_HOOK_URL: '', AGENT_PANEL_HOOK_TOKEN: '' }, '{}')
    expect(received).toHaveLength(0)
  })
})
```

- [ ] **步骤 2：运行测试验证失败**

运行：`npx vitest run tests/unit/hookServer.test.ts`
预期：FAIL，模块与脚本不存在。

- [ ] **步骤 3：实现上报脚本与接收服务**

`resources/hook-reporter.cjs`：

```js
#!/usr/bin/env node
const http = require('node:http')

async function readStdin() {
  const chunks = []
  for await (const c of process.stdin) chunks.push(c)
  return Buffer.concat(chunks).toString('utf8')
}

async function main() {
  const taskId = process.env.AGENT_PANEL_TASK_ID
  const url = process.env.AGENT_PANEL_HOOK_URL
  const token = process.env.AGENT_PANEL_HOOK_TOKEN
  if (!taskId || !url || !token) return
  const source = process.argv[2] === 'codex' ? 'codex' : 'claude'
  let payload = {}
  try {
    if (source === 'codex') {
      // notify 协议未实测：JSON 可能位于 argv 末位并伴随其它参数，倒序找第一个可解析的 JSON
      for (const arg of process.argv.slice(3).reverse()) {
        try {
          payload = JSON.parse(arg)
          break
        } catch {
          // 不是 JSON，继续尝试更早的参数
        }
      }
    } else {
      const raw = await readStdin()
      payload = raw.trim() ? JSON.parse(raw) : {}
    }
  } catch {
    payload = {}
  }
  const body = JSON.stringify({ taskId, token, source, payload })
  const u = new URL(url)
  await new Promise((resolve) => {
    const req = http.request(
      {
        hostname: u.hostname,
        port: u.port,
        path: u.pathname,
        method: 'POST',
        headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) },
        timeout: 1500
      },
      (res) => {
        res.resume()
        res.on('end', resolve)
      }
    )
    req.on('error', resolve)
    req.on('timeout', () => {
      req.destroy()
      resolve()
    })
    req.end(body)
  })
}

main()
  .catch(() => {})
  .finally(() => process.exit(0))
```

`src/main/monitor/hookServer.ts`：

```ts
import http from 'node:http'
import { randomBytes } from 'node:crypto'
import type { AddressInfo } from 'node:net'

export interface HookMessage {
  taskId: string
  source: 'claude' | 'codex'
  payload: Record<string, unknown>
}

const MAX_BODY = 1024 * 1024

export class HookServer {
  readonly token = randomBytes(16).toString('hex')
  private server: http.Server
  private _url = ''

  constructor(private onMessage: (msg: HookMessage) => void) {
    this.server = http.createServer((req, res) => {
      if (req.method !== 'POST' || !req.url?.startsWith('/hook')) {
        res.writeHead(404).end()
        return
      }
      const chunks: Buffer[] = []
      let size = 0
      req.on('data', (c: Buffer) => {
        size += c.length
        if (size > MAX_BODY) {
          req.destroy()
          return
        }
        chunks.push(c)
      })
      req.on('end', () => {
        try {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>
          if (body.token !== this.token) {
            res.writeHead(401).end()
            return
          }
          if (typeof body.taskId !== 'string' || (body.source !== 'claude' && body.source !== 'codex')) {
            res.writeHead(400).end()
            return
          }
          res.writeHead(204).end()
          this.onMessage({
            taskId: body.taskId,
            source: body.source,
            payload: (body.payload && typeof body.payload === 'object' ? body.payload : {}) as Record<string, unknown>
          })
        } catch {
          res.writeHead(400).end()
        }
      })
    })
  }

  get url(): string {
    return this._url
  }

  start(): Promise<string> {
    return new Promise((resolve, reject) => {
      this.server.once('error', reject)
      this.server.listen(0, '127.0.0.1', () => {
        const { port } = this.server.address() as AddressInfo
        this._url = `http://127.0.0.1:${port}/hook`
        resolve(this._url)
      })
    })
  }

  stop(): Promise<void> {
    return new Promise((resolve) => this.server.close(() => resolve()))
  }
}
```

- [ ] **步骤 4：运行测试验证通过**

运行：`npx vitest run tests/unit/hookServer.test.ts`
预期：全部 PASS（如 reporter 子进程未及时上报导致偶发失败，把测试中的 100ms 等待提高到 300ms）。

- [ ] **步骤 5：Commit**

```bash
git add resources/hook-reporter.cjs src/main/monitor/hookServer.ts tests/unit/hookServer.test.ts
git commit -m "feat: 实现钩子上报脚本与本机接收服务

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

## 任务 9：日志定位、增量追踪与解析器

> **根据 `docs/superpowers/verification-notes.md` §4 的修正（本任务代码与测试已同步更新）：**
> - Claude：同一 `message.id` 的 content 拆成多条 assistant 行 → 任务 11 的 `seenUsageIds` 去重必须保留；`assistant_final` 仅在 `stop_reason` 为 `end_turn` / `stop_sequence` 时发出；`summarizeToolUse` 增加 `PowerShell`。
> - Claude 真实日志里 `TodoWrite` 出现 0 次（当前 CLI 工具集中没有）：TodoWrite 解析保留作前向兼容，但任务 18/20 不能假定一定有 Todo 数据。
> - Claude 会话目录下存在 `<sessionId>/subagents/agent-*.jsonl`，回退「最新 jsonl」可能误命中 subagent 文件 → 定位器始终优先 `<sessionId>.jsonl` 精确路径（已有 SessionStart 钩子提供 id 时即可命中），回退扫描仅作兜底。
> - Codex：`response_item/function_call` 与 `item_completed(CommandExecution)` 成对出现 → 只解析 `item_completed`，忽略 `function_call`；`AgentMessage` 仅 `phase==='final_answer'` 或缺失时发 `assistant_final`；新增 `turn_aborted` 事件；`FileChange` 分支保留但真实日志目前无此类型。
> - 单个 Codex 日志可能超过 1GB → LogTailer 必须增量读取，不得整文件读入。

**文件：**
- 创建：`src/main/monitor/parsedEvent.ts`、`src/main/monitor/claudeParser.ts`、`src/main/monitor/codexParser.ts`、`src/main/monitor/logTailer.ts`、`src/main/monitor/transcriptLocator.ts`
- 测试：`tests/unit/parsers.test.ts`

- [ ] **步骤 1：编写失败的测试**

`tests/unit/parsers.test.ts`：

```ts
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parseClaudeLine, summarizeToolUse } from '../../src/main/monitor/claudeParser'
import { parseCodexLine } from '../../src/main/monitor/codexParser'
import { LogTailer } from '../../src/main/monitor/logTailer'
import { claudeTranscriptPath, encodeClaudeProjectDir, locateClaudeTranscript } from '../../src/main/monitor/transcriptLocator'

const dirs: string[] = []
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'parsers-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

const claudeAssistant = (over: Record<string, unknown> = {}) =>
  JSON.stringify({
    type: 'assistant',
    sessionId: 'sess-1',
    timestamp: '2026-12-25T10:00:00.000Z',
    message: {
      id: 'msg-1',
      model: 'deepseek-v4-flash',
      stop_reason: null,
      usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 3, cache_creation_input_tokens: 4 },
      content: [
        { type: 'text', text: '开始' },
        { type: 'tool_use', id: 'tu1', name: 'Edit', input: { file_path: 'C:\\demo\\src\\auth.ts' } }
      ],
      ...over
    }
  })

describe('claudeParser', () => {
  it('extracts usage, model, tool_use and summaries', () => {
    const evts = parseClaudeLine(claudeAssistant())
    const kinds = evts.map((e) => e.kind)
    expect(kinds).toContain('usage')
    expect(kinds).toContain('model')
    expect(kinds).toContain('tool_use')
    const usage = evts.find((e) => e.kind === 'usage') as any
    expect(usage).toMatchObject({ messageId: 'msg-1', input: 100, output: 20, cacheRead: 3, cacheWrite: 4, model: 'deepseek-v4-flash' })
    const tool = evts.find((e) => e.kind === 'tool_use') as any
    expect(tool.summary).toBe('正在编辑 C:\\demo\\src\\auth.ts')
    expect(evts.some((e) => e.kind === 'assistant_final')).toBe(false)
  })

  it('extracts TodoWrite progress and final turn', () => {
    const line = JSON.stringify({
      type: 'assistant',
      timestamp: '2026-12-25T10:00:01.000Z',
      message: {
        id: 'msg-2',
        model: 'm',
        stop_reason: 'end_turn',
        usage: { input_tokens: 1, output_tokens: 1 },
        content: [
          { type: 'tool_use', name: 'TodoWrite', input: { todos: [{ content: '读代码', status: 'completed' }, { content: '改代码', status: 'in_progress' }] } },
          { type: 'text', text: '完成' }
        ]
      }
    })
    const evts = parseClaudeLine(line)
    const todo = evts.find((e) => e.kind === 'todo_update') as any
    expect(todo.todos).toEqual([{ content: '读代码', status: 'completed' }, { content: '改代码', status: 'in_progress' }])
    expect(evts.some((e) => e.kind === 'assistant_final')).toBe(true)
  })

  it('tolerates malformed lines and empty usage', () => {
    expect(parseClaudeLine('not json')).toEqual([])
    expect(parseClaudeLine('{"type":"user","message":{}}')).toEqual([])
    const evts = parseClaudeLine(JSON.stringify({ type: 'assistant', message: { id: 'm3', content: [{ type: 'text', text: 'hi' }] } }))
    expect(evts.some((e) => e.kind === 'usage')).toBe(false)
  })

  it('summarizes common tools', () => {
    expect(summarizeToolUse('Bash', { command: 'npm test' })).toBe('运行 npm test')
    expect(summarizeToolUse('PowerShell', { command: 'Get-ChildItem' })).toBe('运行 Get-ChildItem')
    expect(summarizeToolUse('Read', { file_path: '/a/b.ts' })).toBe('读取 /a/b.ts')
    expect(summarizeToolUse('Write', { file_path: '/a/b.ts' })).toBe('写入 /a/b.ts')
    expect(summarizeToolUse('Grep', { pattern: 'TODO' })).toBe('搜索 TODO')
    expect(summarizeToolUse('UnknownTool', {})).toBe('调用 UnknownTool')
  })

  it('does not treat text-only rows with stop_reason=tool_use as final', () => {
    const line = JSON.stringify({
      type: 'assistant',
      timestamp: '2026-12-25T10:00:02.000Z',
      message: { id: 'msg-3', model: 'm', stop_reason: 'tool_use', usage: { input_tokens: 1, output_tokens: 1 }, content: [{ type: 'text', text: '先看一下代码' }] }
    })
    const evts = parseClaudeLine(line)
    expect(evts.some((e) => e.kind === 'assistant_final')).toBe(false)
  })
})

describe('codexParser', () => {
  it('parses cumulative token usage, task_complete, model and command items', () => {
    const tokenLine = JSON.stringify({
      type: 'event_msg',
      timestamp: '2026-12-25T10:00:00.000Z',
      payload: { type: 'token_count', info: { total_token_usage: { input_tokens: 1000, cached_input_tokens: 200, cache_write_input_tokens: 0, output_tokens: 50, reasoning_output_tokens: 10, total_tokens: 1050 } } }
    })
    expect(parseCodexLine(tokenLine)).toEqual([{ kind: 'usage_total', input: 1000, output: 50, cacheRead: 200, cacheWrite: 0, ts: Date.parse('2026-12-25T10:00:00.000Z') }])
    const done = JSON.stringify({ type: 'event_msg', payload: { type: 'task_complete' } })
    expect(parseCodexLine(done)[0].kind).toBe('turn_end')
    const aborted = JSON.stringify({ type: 'event_msg', payload: { type: 'turn_aborted' } })
    expect(parseCodexLine(aborted)[0].kind).toBe('turn_aborted')
    const ctx = JSON.stringify({ type: 'turn_context', payload: { model: 'deepseek-flash' } })
    expect(parseCodexLine(ctx)).toEqual([{ kind: 'model', model: 'deepseek-flash', ts: expect.any(Number) }])
    const item = JSON.stringify({ type: 'event_msg', payload: { type: 'item_completed', item: { type: 'CommandExecution', command: ['bash', '-lc', 'npm test'] } } })
    expect((parseCodexLine(item)[0] as any).summary).toBe('运行 bash -lc npm test')
    // 实测 exec_command 的 function_call 与 item_completed(CommandExecution) 成对出现，只取 item_completed 避免重复
    const call = JSON.stringify({ type: 'response_item', payload: { type: 'function_call', name: 'exec_command', arguments: JSON.stringify({ cmd: 'npm test' }) } })
    expect(parseCodexLine(call)).toEqual([])
    // AgentMessage 仅在 final_answer 或缺少 phase 时视为最终回复，commentary 忽略
    const finalMsg = JSON.stringify({ type: 'event_msg', payload: { type: 'item_completed', item: { type: 'AgentMessage', phase: 'final_answer', content: 'done' } } })
    expect(parseCodexLine(finalMsg)[0].kind).toBe('assistant_final')
    const commentary = JSON.stringify({ type: 'event_msg', payload: { type: 'item_completed', item: { type: 'AgentMessage', phase: 'commentary', content: 'thinking' } } })
    expect(parseCodexLine(commentary)).toEqual([])
  })
})

describe('LogTailer', () => {
  it('reads appended lines once and resets after truncation', () => {
    const file = path.join(tmp(), 'a.jsonl')
    fs.writeFileSync(file, 'line1\n')
    const lines: string[] = []
    const tailer = new LogTailer(file, (l) => lines.push(l))
    tailer.poll()
    tailer.poll()
    expect(lines).toEqual(['line1'])
    fs.appendFileSync(file, 'line2\npart')
    tailer.poll()
    expect(lines).toEqual(['line1', 'line2'])
    fs.writeFileSync(file, 'new\n')
    tailer.poll()
    expect(lines).toEqual(['line1', 'line2', 'new'])
  })

  it('ignores missing files', () => {
    const tailer = new LogTailer(path.join(tmp(), 'missing.jsonl'), () => {
      throw new Error('should not be called')
    })
    expect(() => tailer.poll()).not.toThrow()
  })
})

describe('transcriptLocator', () => {
  it('encodes workdir and locates claude transcript by session id', () => {
    expect(encodeClaudeProjectDir('C:\\Projects\\demo')).toBe('C--Projects-demo')
    const home = tmp()
    const file = claudeTranscriptPath('C:\\Projects\\demo', 'sess-1', home)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, '')
    expect(locateClaudeTranscript({ workdir: 'C:\\Projects\\demo', sessionId: 'sess-1', startedAt: 0, home })).toBe(file)
    expect(locateClaudeTranscript({ workdir: 'C:\\Projects\\demo', sessionId: null, startedAt: 0, home })).toBe(file)
  })
})
```

- [ ] **步骤 2：运行测试验证失败**

运行：`npx vitest run tests/unit/parsers.test.ts`
预期：FAIL，模块不存在。

- [ ] **步骤 3：实现解析器、追踪与定位**

`src/main/monitor/parsedEvent.ts`：

```ts
import type { TodoItem } from '../../shared/types'

export type ParsedEvent =
  | { kind: 'usage'; messageId: string; model: string | null; input: number; output: number; cacheRead: number; cacheWrite: number; ts: number }
  | { kind: 'usage_total'; input: number; output: number; cacheRead: number; cacheWrite: number; ts: number }
  | { kind: 'tool_use'; tool: string; summary: string; ts: number }
  | { kind: 'todo_update'; todos: TodoItem[]; ts: number }
  | { kind: 'model'; model: string; ts: number }
  | { kind: 'assistant_final'; ts: number }
  | { kind: 'turn_end'; ts: number }
  | { kind: 'turn_aborted'; ts: number }

export function eventTs(o: Record<string, unknown>): number {
  const t = typeof o.timestamp === 'string' ? Date.parse(o.timestamp) : NaN
  return Number.isFinite(t) ? t : Date.now()
}
```

`src/main/monitor/claudeParser.ts`：

```ts
import { eventTs, type ParsedEvent } from './parsedEvent'
import type { TodoItem } from '../../shared/types'

function truncate(s: string, n = 80): string {
  const one = s.replace(/\s+/g, ' ').trim()
  return one.length > n ? one.slice(0, n - 1) + '…' : one
}

export function summarizeToolUse(tool: string, input: Record<string, unknown>): string {
  const fp = typeof input.file_path === 'string' ? input.file_path : typeof input.path === 'string' ? input.path : ''
  switch (tool) {
    case 'Read':
      return `读取 ${fp}`
    case 'Edit':
    case 'MultiEdit':
      return `正在编辑 ${fp}`
    case 'Write':
      return `写入 ${fp}`
    case 'Bash':
    case 'PowerShell':
      return truncate(`运行 ${typeof input.command === 'string' ? input.command : ''}`)
    case 'Grep':
      return truncate(`搜索 ${typeof input.pattern === 'string' ? input.pattern : ''}`)
    case 'Glob':
      return truncate(`查找 ${typeof input.pattern === 'string' ? input.pattern : ''}`)
    case 'WebSearch':
      return truncate(`搜索 ${typeof input.query === 'string' ? input.query : ''}`)
    case 'WebFetch':
      return truncate(`访问 ${typeof input.url === 'string' ? input.url : ''}`)
    case 'TodoWrite':
      return '更新任务清单'
    default:
      return `调用 ${tool}`
  }
}

export function parseClaudeLine(line: string): ParsedEvent[] {
  let o: Record<string, any>
  try {
    o = JSON.parse(line)
  } catch {
    return []
  }
  if (!o || o.type !== 'assistant' || !o.message || typeof o.message !== 'object') return []
  const msg = o.message
  const ts = eventTs(o)
  const events: ParsedEvent[] = []
  const usage = msg.usage
  if (typeof msg.id === 'string' && usage && typeof usage === 'object') {
    events.push({
      kind: 'usage',
      messageId: msg.id,
      model: typeof msg.model === 'string' ? msg.model : null,
      input: Number(usage.input_tokens) || 0,
      output: Number(usage.output_tokens) || 0,
      cacheRead: Number(usage.cache_read_input_tokens) || 0,
      cacheWrite: Number(usage.cache_creation_input_tokens) || 0,
      ts
    })
  }
  if (typeof msg.model === 'string' && msg.model) events.push({ kind: 'model', model: msg.model, ts })
  const content = Array.isArray(msg.content) ? msg.content : []
  let hasText = false
  for (const b of content) {
    if (!b || typeof b !== 'object') continue
    if (b.type === 'text' && typeof b.text === 'string' && b.text.trim()) hasText = true
    if (b.type === 'tool_use') {
      const name = String(b.name ?? 'tool')
      const input = (b.input && typeof b.input === 'object' ? b.input : {}) as Record<string, unknown>
      events.push({ kind: 'tool_use', tool: name, summary: summarizeToolUse(name, input), ts })
      if (name === 'TodoWrite' && Array.isArray(input.todos)) {
        const todos: TodoItem[] = (input.todos as any[])
          .filter((x) => x && typeof x.content === 'string')
          .map((x) => ({
            content: x.content,
            status: x.status === 'completed' ? 'completed' : x.status === 'in_progress' ? 'in_progress' : 'pending'
          }))
        events.push({ kind: 'todo_update', todos, ts })
      }
    }
  }
  // 实测：同一 message.id 的内容拆成多条 assistant 行，text-only 行也可能带 stop_reason='tool_use'，
  // 因此只在 end_turn / stop_sequence 时判定回合收尾（兜底用）
  if (hasText && (msg.stop_reason === 'end_turn' || msg.stop_reason === 'stop_sequence')) events.push({ kind: 'assistant_final', ts })
  return events
}
```

`src/main/monitor/codexParser.ts`：

```ts
import { eventTs, type ParsedEvent } from './parsedEvent'

function truncate(s: string, n = 80): string {
  const one = s.replace(/\s+/g, ' ').trim()
  return one.length > n ? one.slice(0, n - 1) + '…' : one
}

function commandText(v: unknown): string {
  if (Array.isArray(v)) return v.map(String).join(' ')
  return typeof v === 'string' ? v : ''
}

export function parseCodexLine(line: string): ParsedEvent[] {
  let o: Record<string, any>
  try {
    o = JSON.parse(line)
  } catch {
    return []
  }
  const p = o?.payload
  if (!p || typeof p !== 'object') return []
  const ts = eventTs(o)
  if (o.type === 'turn_context' && typeof p.model === 'string') return [{ kind: 'model', model: p.model, ts }]
  if (o.type === 'event_msg') {
    if (p.type === 'thread_settings_applied' && typeof p.thread_settings?.model === 'string') {
      return [{ kind: 'model', model: p.thread_settings.model, ts }]
    }
    if (p.type === 'token_count' && p.info?.total_token_usage) {
      const t = p.info.total_token_usage
      return [
        {
          kind: 'usage_total',
          input: Number(t.input_tokens) || 0,
          output: Number(t.output_tokens) || 0,
          cacheRead: Number(t.cached_input_tokens) || 0,
          cacheWrite: Number(t.cache_write_input_tokens) || 0,
          ts
        }
      ]
    }
    if (p.type === 'task_complete') return [{ kind: 'turn_end', ts }]
    if (p.type === 'turn_aborted') return [{ kind: 'turn_aborted', ts }]
    if (p.type === 'item_completed' && p.item) {
      const item = p.item
      if (item.type === 'CommandExecution') {
        return [{ kind: 'tool_use', tool: 'shell', summary: truncate(`运行 ${commandText(item.command)}`), ts }]
      }
      if (item.type === 'McpToolCall') {
        const name = String(item.tool ?? item.name ?? 'mcp')
        return [{ kind: 'tool_use', tool: 'mcp', summary: truncate(`调用 MCP ${name}`), ts }]
      }
      if (item.type === 'FileChange') return [{ kind: 'tool_use', tool: 'file_change', summary: '修改文件', ts }]
      if (item.type === 'AgentMessage') {
        // 实测 phase 可能为 commentary / final_answer / 缺失：只有 final_answer 或缺失才算最终回复
        if (item.phase === undefined || item.phase === null || item.phase === 'final_answer') return [{ kind: 'assistant_final', ts }]
        return []
      }
    }
  }
  // 实测 response_item/function_call(exec_command) 与 item_completed(CommandExecution) 成对出现，
  // 为避免同一条命令产出两个 tool_use 事件，这里不再解析 function_call。
  return []
}
```

`src/main/monitor/logTailer.ts`：

```ts
import fs from 'node:fs'

export class LogTailer {
  private offset = 0
  private partial = ''

  constructor(private filePath: string, private onLine: (line: string) => void) {}

  reset(): void {
    this.offset = 0
    this.partial = ''
  }

  poll(): void {
    let stat: fs.Stats
    try {
      stat = fs.statSync(this.filePath)
    } catch {
      return
    }
    if (stat.size < this.offset) this.reset()
    if (stat.size === this.offset) return
    const fd = fs.openSync(this.filePath, 'r')
    try {
      const buf = Buffer.alloc(stat.size - this.offset)
      fs.readSync(fd, buf, 0, buf.length, this.offset)
      this.offset = stat.size
      const text = this.partial + buf.toString('utf8')
      const lines = text.split('\n')
      this.partial = lines.pop() ?? ''
      for (const l of lines) if (l.trim()) this.onLine(l)
    } finally {
      fs.closeSync(fd)
    }
  }
}
```

`src/main/monitor/transcriptLocator.ts`：

```ts
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export function encodeClaudeProjectDir(workdir: string): string {
  return workdir.replace(/[^a-zA-Z0-9]/g, '-')
}

export function claudeTranscriptPath(workdir: string, sessionId: string, home = os.homedir()): string {
  return path.join(home, '.claude', 'projects', encodeClaudeProjectDir(workdir), `${sessionId}.jsonl`)
}

function walkJsonl(dir: string, acc: string[] = []): string[] {
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return acc
  }
  for (const e of entries) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walkJsonl(p, acc)
    else if (e.name.endsWith('.jsonl')) acc.push(p)
  }
  return acc
}

export function findNewestJsonl(dir: string, sinceMs: number): string | null {
  let best: string | null = null
  let bestMtime = -1
  for (const f of walkJsonl(dir)) {
    try {
      const st = fs.statSync(f)
      if (st.mtimeMs >= sinceMs && st.mtimeMs > bestMtime) {
        best = f
        bestMtime = st.mtimeMs
      }
    } catch {
      // ignore vanished files
    }
  }
  return best
}

export function locateClaudeTranscript(opts: { workdir: string; sessionId: string | null; startedAt: number; home?: string }): string | null {
  const home = opts.home ?? os.homedir()
  if (opts.sessionId) {
    const p = claudeTranscriptPath(opts.workdir, opts.sessionId, home)
    if (fs.existsSync(p)) return p
  }
  return findNewestJsonl(path.join(home, '.claude', 'projects', encodeClaudeProjectDir(opts.workdir)), opts.startedAt - 5000)
}

export function locateCodexTranscript(opts: { codexHome: string; startedAt: number }): string | null {
  return findNewestJsonl(path.join(opts.codexHome, 'sessions'), opts.startedAt - 5000)
}
```

- [ ] **步骤 4：运行测试验证通过**

运行：`npx vitest run tests/unit/parsers.test.ts`
预期：全部 PASS。

- [ ] **步骤 5：Commit**

```bash
git add src/main/monitor/parsedEvent.ts src/main/monitor/claudeParser.ts src/main/monitor/codexParser.ts src/main/monitor/logTailer.ts src/main/monitor/transcriptLocator.ts tests/unit/parsers.test.ts
git commit -m "feat: 实现日志定位、增量追踪与 Claude/Codex 解析器

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

## 任务 10：PTY 会话管理器

**文件：**
- 创建：`src/main/sessions/sessionManager.ts`
- 测试：`tests/unit/sessionManager.test.ts`

- [ ] **步骤 1：编写失败的测试**

`tests/unit/sessionManager.test.ts`：

```ts
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SessionManager, type PtyLike, type PtySpawner } from '../../src/main/sessions/sessionManager'

function makeSpawner() {
  const calls: { file: string; args: string[]; opts: any; pty: any }[] = []
  const spawner: PtySpawner = (file, args, opts) => {
    let dataCb: (d: string) => void = () => {}
    let exitCb: (e: { exitCode: number | null }) => void = () => {}
    const pty = {
      pid: 4242,
      writes: [] as string[],
      killed: false,
      onData: (cb: (d: string) => void) => (dataCb = cb),
      onExit: (cb: (e: { exitCode: number | null }) => void) => (exitCb = cb),
      write: (d: string) => pty.writes.push(d),
      resize: vi.fn(),
      kill: () => {
        pty.killed = true
      },
      emitData: (d: string) => dataCb(d),
      emitExit: (code: number | null) => exitCb({ exitCode: code })
    }
    calls.push({ file, args, opts, pty })
    return pty as PtyLike & typeof pty
  }
  return { spawner, calls }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('SessionManager', () => {
  it('starts a pty, forwards data/exit, write and resize', () => {
    const { spawner, calls } = makeSpawner()
    const data: string[] = []
    const exits: [string, number | null][] = []
    const sm = new SessionManager(spawner, { onData: (id, d) => data.push(`${id}:${d}`), onExit: (id, c) => exits.push([id, c]) })
    const pid = sm.start('t1', { command: 'claude', args: ['hi'], env: { A: '1' }, codexHome: null }, 'C:\\demo')
    expect(pid).toBe(4242)
    expect(calls[0].file).toBe('claude')
    expect(calls[0].args).toEqual(['hi'])
    expect(calls[0].opts.cwd).toBe('C:\\demo')
    expect(calls[0].opts.env.A).toBe('1')
    expect(sm.isAlive('t1')).toBe(true)

    calls[0].pty.emitData('hello')
    expect(data).toEqual(['t1:hello'])
    sm.write('t1', 'abc')
    expect(calls[0].pty.writes).toEqual(['abc'])
    sm.resize('t1', 120, 40)
    expect(calls[0].pty.resize).toHaveBeenCalledWith(120, 40)

    calls[0].pty.emitExit(0)
    expect(exits).toEqual([['t1', 0]])
    expect(sm.isAlive('t1')).toBe(false)
  })

  it('interrupt sends Ctrl+C then kills after delay', () => {
    vi.useFakeTimers()
    const { spawner, calls } = makeSpawner()
    const sm = new SessionManager(spawner, { onData: () => {}, onExit: () => {} })
    sm.start('t1', { command: 'claude', args: [], env: {}, codexHome: null }, 'C:\\demo')
    sm.interrupt('t1')
    expect(calls[0].pty.writes).toEqual(['\x03'])
    expect(calls[0].pty.killed).toBe(false)
    vi.advanceTimersByTime(1600)
    expect(calls[0].pty.killed).toBe(true)
  })

  it('killAll kills all live sessions', () => {
    const { spawner, calls } = makeSpawner()
    const sm = new SessionManager(spawner, { onData: () => {}, onExit: () => {} })
    sm.start('t1', { command: 'claude', args: [], env: {}, codexHome: null }, 'C:\\demo')
    sm.killAll()
    expect(calls[0].pty.killed).toBe(true)
    expect(sm.isAlive('t1')).toBe(false)
  })
})
```

- [ ] **步骤 2：运行测试验证失败**

运行：`npx vitest run tests/unit/sessionManager.test.ts`
预期：FAIL，模块不存在。

- [ ] **步骤 3：实现会话管理器**

`src/main/sessions/sessionManager.ts`：

```ts
import { execFile } from 'node:child_process'
import path from 'node:path'
import type { LaunchSpec } from './launchTypes'

export interface PtyLike {
  pid: number
  onData(cb: (data: string) => void): void
  onExit(cb: (e: { exitCode: number | null }) => void): void
  write(data: string): void
  resize(cols: number, rows: number): void
  kill(): void
}

export type PtySpawner = (
  file: string,
  args: string[],
  opts: { cwd: string; env: Record<string, string>; cols: number; rows: number }
) => PtyLike

export interface SessionCallbacks {
  onData(taskId: string, data: string): void
  onExit(taskId: string, exitCode: number | null): void
}

export function defaultPtySpawner(): PtySpawner {
  return (file, args, opts) => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const pty = require('node-pty') as typeof import('node-pty')
    if (process.platform === 'win32') {
      // 实测：Windows 下 node-pty 不能直接 spawn 'claude'/'codex'（.cmd shim 报 error code 2），
      // 必须通过完整路径的 cmd.exe 解析；ComSpec 通常已是完整路径，这里再给 System32 兜底。
      const shell = process.env.ComSpec || path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe')
      return pty.spawn(shell, ['/d', '/c', file, ...args], {
        name: 'xterm-256color',
        cols: opts.cols,
        rows: opts.rows,
        cwd: opts.cwd,
        env: opts.env
      })
    }
    return pty.spawn(file, args, { name: 'xterm-256color', cols: opts.cols, rows: opts.rows, cwd: opts.cwd, env: opts.env })
  }
}

interface Live {
  pty: PtyLike
  pid: number
}

export class SessionManager {
  private live = new Map<string, Live>()

  constructor(private spawnPty: PtySpawner, private cb: SessionCallbacks) {}

  start(taskId: string, spec: LaunchSpec, cwd: string): number {
    const pty = this.spawnPty(spec.command, spec.args, { cwd, env: spec.env, cols: 120, rows: 30 })
    this.live.set(taskId, { pty, pid: pty.pid })
    pty.onData((data) => this.cb.onData(taskId, data))
    pty.onExit(({ exitCode }) => {
      this.live.delete(taskId)
      this.cb.onExit(taskId, exitCode ?? null)
    })
    return pty.pid
  }

  isAlive(taskId: string): boolean {
    return this.live.has(taskId)
  }

  write(taskId: string, data: string): void {
    this.live.get(taskId)?.pty.write(data)
  }

  resize(taskId: string, cols: number, rows: number): void {
    const l = this.live.get(taskId)
    if (!l) return
    try {
      l.pty.resize(cols, rows)
    } catch {
      // ignore resize after exit
    }
  }

  interrupt(taskId: string): void {
    const l = this.live.get(taskId)
    if (!l) return
    try {
      l.pty.write('\x03')
    } catch {
      // ignore
    }
    const timer = setTimeout(() => {
      const cur = this.live.get(taskId)
      if (!cur) return
      this.killPty(cur)
    }, 1500)
    timer.unref?.()
  }

  kill(taskId: string): void {
    const l = this.live.get(taskId)
    if (l) this.killPty(l)
  }

  killAll(): void {
    for (const l of [...this.live.values()]) this.killPty(l)
    this.live.clear()
  }

  private killPty(l: Live): void {
    try {
      l.pty.kill()
    } catch {
      // ignore
    }
    if (process.platform === 'win32' && l.pid) {
      execFile('taskkill', ['/PID', String(l.pid), '/T', '/F'], () => {
        // best effort
      })
    }
  }
}
```

> 实现修订（真机验证后）：Windows 下不要用 `cmd.exe /d /c <command> <args...>` 承载用户参数——cmd.exe 会二次解析 `& | " %VAR%`、截断换行，并有约 8191 字符上限。实现应新增导出的 `buildSpawnSpec(file, args, opts, env, platform)`：在 Windows 上按 PATH/PATHEXT 优先直连 `.exe`；对 npm 生成的 `.cmd` 垫片解析 `"%dp0%\node_modules\...\*.exe"`（直接 spawn 该 exe）或 `"%dp0%\node_modules\...\*.js"`（用垫片旁或 PATH 中的 `node.exe` spawn `[jsEntry, ...args]`）；参数数组原样传递。解析失败才回退完整路径 `cmd.exe ['/d','/c', ...]`（ComSpec 需去引号并校验绝对路径且 basename 为 `cmd.exe`）。`defaultPtySpawner` 改用 `buildSpawnSpec`；`ptyOpts.env` 过滤掉非字符串值。会话管理加固：`killPty` 幂等（`killing` 标志），Windows 下先 `execFile` 绝对路径 `taskkill.exe`（`{ windowsHide: true }`）再 `pty.kill()`，且仅对真实 pty 生效；同 taskId 重启先杀旧会话并删表，`onData/onExit` 以 pty 同一性门控；`interrupt` 定时器校验目标 pty 同一性；`write`/`resize` 吞异常。单元测试需覆盖 `buildSpawnSpec`（临时 PATH + 伪垫片）与重入/定时器场景。

- [ ] **步骤 4：运行测试验证通过**

运行：`npx vitest run tests/unit/sessionManager.test.ts`
预期：全部 PASS。

- [ ] **步骤 5：Commit**

```bash
git add src/main/sessions/sessionManager.ts tests/unit/sessionManager.test.ts
git commit -m "feat: 实现基于 PTY 的会话管理器

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

## 任务 11：监控聚合服务

把钩子事件与日志解析结果汇总成状态变化、进度、用量增量，全部经回调交给上层（不直接依赖数据库，便于单测）。

**文件：**
- 创建：`src/main/monitor/monitorService.ts`
- 测试：`tests/unit/monitor.test.ts`

- [ ] **步骤 1：编写失败的测试**

`tests/unit/monitor.test.ts`：

```ts
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { MonitorService } from '../../src/main/monitor/monitorService'
import type { Task, TaskStatus, UsageDelta } from '../../src/shared/types'

const dirs: string[] = []
const tmpFile = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'mon-'))
  dirs.push(d)
  return path.join(d, 'session.jsonl')
}
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

function task(over: Partial<Task> = {}): Task {
  return {
    id: 't1', title: '测试任务', prompt: 'p', workdir: 'C:\\demo', agent: 'claude',
    providerId: 'p', providerName: 'n', model: 'm', status: 'running', queueOrder: 1, queuedAt: 0,
    startedAt: 1000, endedAt: null, exitCode: null, cliSessionId: null, codexHome: null, resumeOf: null,
    notes: '', archived: false, errorMessage: null, ...over
  }
}

function setup(t: Task, file: string) {
  const log = { statuses: [] as [string, TaskStatus][], usage: [] as UsageDelta[], sessionIds: [] as string[], turnEnds: 0, tools: [] as string[], progresses: [] as any[], activities: 0 }
  const svc = new MonitorService(
    {
      onStatus: (id, s) => log.statuses.push([id, s]),
      onProgress: (p) => log.progresses.push(p),
      onUsageDelta: (id, d) => log.usage.push(d),
      onSessionId: (id, sid) => log.sessionIds.push(sid),
      onTurnEnd: () => log.turnEnds++,
      onToolEvent: (id, ts, summary) => log.tools.push(summary),
      onTodoEvent: () => {},
      onActivity: () => log.activities++
    },
    { now: () => 10_000 }
  )
  svc.registerTask(t, () => file)
  return { svc, log }
}

const claudeLine = (id: string, input = 100) =>
  JSON.stringify({
    type: 'assistant',
    timestamp: '2026-12-25T10:00:00.000Z',
    message: { id, model: 'deepseek-v4-flash', stop_reason: null, usage: { input_tokens: input, output_tokens: 10 }, content: [{ type: 'tool_use', name: 'Bash', input: { command: 'npm test' } }] }
  }) + '\n'

describe('MonitorService (claude)', () => {
  it('aggregates usage idempotently, progress, and transitions via hooks', () => {
    const file = tmpFile()
    fs.writeFileSync(file, '')
    const { svc, log } = setup(task(), file)

    svc.handleHook({ taskId: 't1', source: 'claude', payload: { hook_event_name: 'SessionStart', session_id: 'sess-1' } })
    expect(log.sessionIds).toEqual(['sess-1'])

    fs.appendFileSync(file, claudeLine('m1'))
    svc.poll()
    svc.poll()
    svc.handleHook({ taskId: 't1', source: 'claude', payload: { hook_event_name: 'SessionStart', session_id: 'sess-1' } })
    expect(log.usage).toHaveLength(1)
    expect(log.usage[0]).toMatchObject({ input: 100, output: 10, model: 'deepseek-v4-flash' })
    expect(log.tools).toEqual(['运行 npm test'])
    expect(log.progresses.at(-1)).toMatchObject({ currentAction: '运行 npm test', toolCallCount: 1 })

    svc.handleHook({ taskId: 't1', source: 'claude', payload: { hook_event_name: 'Notification', notification_type: 'permission_prompt' } })
    expect(log.statuses.at(-1)).toEqual(['t1', 'waiting_permission'])

    fs.appendFileSync(file, claudeLine('m2', 50))
    svc.poll()
    expect(log.statuses.at(-1)).toEqual(['t1', 'running'])
    expect(log.usage).toHaveLength(2)

    svc.handleHook({ taskId: 't1', source: 'claude', payload: { hook_event_name: 'Stop' } })
    expect(log.statuses.at(-1)).toEqual(['t1', 'idle'])
    expect(log.turnEnds).toBe(1)
    expect(svc.getLastActivityAt('t1')).toBe(10_000)
  })

  it('falls back to assistant_final when Stop hook is absent', () => {
    const file = tmpFile()
    fs.writeFileSync(file, '')
    const { svc, log } = setup(task(), file)
    const finalLine = JSON.stringify({
      type: 'assistant', timestamp: '2026-12-25T10:00:00.000Z',
      message: { id: 'm9', model: 'm', stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 }, content: [{ type: 'text', text: 'done' }] }
    })
    fs.appendFileSync(file, finalLine + '\n')
    svc.poll()
    expect(log.statuses.at(-1)).toEqual(['t1', 'idle'])
    expect(log.turnEnds).toBe(1)
  })

  it('handles codex cumulative usage, model and task_complete', () => {
    const file = tmpFile()
    fs.writeFileSync(file, '')
    const { svc, log } = setup(task({ agent: 'codex' }), file)
    const tok = (i: number, o: number) =>
      JSON.stringify({ type: 'event_msg', timestamp: '2026-12-25T10:00:00.000Z', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: i, output_tokens: o, cached_input_tokens: 5, cache_write_input_tokens: 0 } } } }) + '\n'
    fs.appendFileSync(file, JSON.stringify({ type: 'turn_context', payload: { model: 'deepseek-flash' } }) + '\n')
    fs.appendFileSync(file, tok(1000, 50))
    svc.poll()
    fs.appendFileSync(file, tok(1600, 70))
    svc.poll()
    expect(log.usage).toHaveLength(2)
    expect(log.usage[0]).toMatchObject({ input: 1000, output: 50, cacheRead: 5, model: 'deepseek-flash' })
    expect(log.usage[1]).toMatchObject({ input: 600, output: 20, cacheRead: 0 })

    svc.handleHook({ taskId: 't1', source: 'codex', payload: { type: 'agent-turn-complete', 'thread-id': 'th1' } })
    expect(log.sessionIds).toEqual(['th1'])
    expect(log.statuses.at(-1)).toEqual(['t1', 'idle'])
    expect(log.turnEnds).toBe(1)

    fs.appendFileSync(file, JSON.stringify({ type: 'event_msg', payload: { type: 'task_complete' } }) + '\n')
    svc.poll()
    expect(log.turnEnds).toBe(1)
  })

  it('resume tasks skip historical transcript and codex baseline', () => {
    const claudeFile = tmpFile()
    fs.writeFileSync(claudeFile, claudeLine('old', 999))
    const c = setup(task({ resumeOf: 't0' }), claudeFile)
    c.svc.poll()
    expect(c.log.usage).toEqual([])
    expect(c.log.tools).toEqual([])
    fs.appendFileSync(claudeFile, claudeLine('new', 50))
    c.svc.poll()
    expect(c.log.usage).toHaveLength(1)
    expect(c.log.usage[0]).toMatchObject({ input: 50, output: 10 })

    const codexFile = tmpFile()
    const tok = (i: number, o: number) =>
      JSON.stringify({ type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: i, output_tokens: o, cached_input_tokens: 0, cache_write_input_tokens: 0 } } } }) + '\n'
    fs.writeFileSync(codexFile, tok(1000, 50))
    const x = setup(task({ agent: 'codex', resumeOf: 't0' }), codexFile)
    x.svc.poll()
    fs.appendFileSync(codexFile, tok(1600, 70))
    x.svc.poll()
    expect(x.log.usage).toEqual([]) // 恢复后首个累计用量作为基线，不计入本任务
    fs.appendFileSync(codexFile, tok(1800, 80))
    x.svc.poll()
    expect(x.log.usage).toHaveLength(1)
    expect(x.log.usage[0]).toMatchObject({ input: 200, output: 10 })
  })
})
```

- [ ] **步骤 2：运行测试验证失败**

运行：`npx vitest run tests/unit/monitor.test.ts`
预期：FAIL，模块不存在。

- [ ] **步骤 3：实现监控聚合服务**

`src/main/monitor/monitorService.ts`：

```ts
import { parseClaudeLine } from './claudeParser'
import { parseCodexLine } from './codexParser'
import { LogTailer } from './logTailer'
import type { HookMessage } from './hookServer'
import { nextStatus, type EngineEvent } from './stateMachine'
import type { ParsedEvent } from './parsedEvent'
import type { Task, TaskProgress, TaskStatus, TodoItem, UsageDelta } from '../../shared/types'

export interface MonitorCallbacks {
  onStatus(taskId: string, next: TaskStatus): void
  onProgress(progress: TaskProgress): void
  onUsageDelta(taskId: string, delta: UsageDelta): void
  onSessionId(taskId: string, sessionId: string): void
  onTurnEnd(taskId: string): void
  onToolEvent(taskId: string, ts: number, summary: string): void
  onTodoEvent(taskId: string, ts: number, todos: TodoItem[]): void
  onActivity(taskId: string): void
}

interface Runtime {
  taskId: string
  agent: 'claude' | 'codex'
  locate: () => string | null
  tailer: LogTailer | null
  resume: boolean
  codexBaselinePending: boolean
  status: TaskStatus
  sessionId: string | null
  seenUsageIds: Set<string>
  codexTotals: { input: number; output: number; cacheRead: number; cacheWrite: number }
  model: string | null
  currentAction: string | null
  toolCallCount: number
  todos: TodoItem[]
  lastActivityAt: number
}

export class MonitorService {
  private runtimes = new Map<string, Runtime>()
  private clock: () => number

  constructor(private cb: MonitorCallbacks, opts: { now?: () => number } = {}) {
    this.clock = opts.now ?? (() => Date.now())
  }

  registerTask(task: Task, locate: () => string | null): void {
    this.runtimes.set(task.id, {
      taskId: task.id,
      agent: task.agent,
      locate,
      tailer: null,
      resume: task.resumeOf != null,
      codexBaselinePending: task.resumeOf != null && task.agent === 'codex',
      status: task.status,
      sessionId: task.cliSessionId,
      seenUsageIds: new Set(),
      codexTotals: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      model: task.model,
      currentAction: null,
      toolCallCount: 0,
      todos: [],
      lastActivityAt: this.clock()
    })
  }

  unregisterTask(taskId: string): void {
    this.runtimes.delete(taskId)
  }

  getLastActivityAt(taskId: string): number {
    return this.runtimes.get(taskId)?.lastActivityAt ?? 0
  }

  getProgress(taskId: string): TaskProgress | null {
    const rt = this.runtimes.get(taskId)
    return rt ? this.snapshotProgress(rt) : null
  }

  setStatus(taskId: string, status: TaskStatus): void {
    const rt = this.runtimes.get(taskId)
    if (rt) rt.status = status
  }

  handleHook(msg: HookMessage): void {
    const rt = this.runtimes.get(msg.taskId)
    if (!rt) return
    this.touch(rt)
    if (msg.source === 'claude') {
      const p = msg.payload
      const ev = typeof p.hook_event_name === 'string' ? p.hook_event_name : ''
      if (ev === 'SessionStart' && typeof p.session_id === 'string') this.recordSessionId(rt, p.session_id)
      else if (ev === 'UserPromptSubmit') this.applyEngine(rt, { kind: 'user_prompt' })
      else if (ev === 'Notification' && p.notification_type === 'permission_prompt') this.applyEngine(rt, { kind: 'permission_request' })
      else if (ev === 'Stop') this.applyEngine(rt, { kind: 'turn_end' })
    } else if (msg.payload.type === 'agent-turn-complete') {
      const tid = msg.payload['thread-id']
      if (typeof tid === 'string') this.recordSessionId(rt, tid)
      this.applyEngine(rt, { kind: 'turn_end' })
    }
  }

  poll(): void {
    for (const rt of this.runtimes.values()) {
      if (!rt.tailer) {
        const file = rt.locate()
        if (!file) continue
        // 恢复任务沿用旧会话日志：从当前末尾起读，避免历史内容回放污染用量与回合状态
        rt.tailer = new LogTailer(file, (line) => this.onLine(rt, line), rt.resume ? { startAtEnd: true } : {})
      }
      rt.tailer.poll()
    }
  }

  private onLine(rt: Runtime, line: string): void {
    const events = rt.agent === 'claude' ? parseClaudeLine(line) : parseCodexLine(line)
    for (const e of events) this.applyParsed(rt, e)
  }

  private applyParsed(rt: Runtime, e: ParsedEvent): void {
    this.touch(rt)
    if (rt.status === 'waiting_permission' && rt.agent === 'claude' && (e.kind === 'tool_use' || e.kind === 'usage' || e.kind === 'assistant_final')) {
      this.applyEngine(rt, { kind: 'permission_resolved' })
    }
    switch (e.kind) {
      case 'usage': {
        if (rt.seenUsageIds.has(e.messageId)) return
        rt.seenUsageIds.add(e.messageId)
        if (e.model) rt.model = e.model
        this.cb.onUsageDelta(rt.taskId, {
          input: e.input,
          output: e.output,
          cacheRead: e.cacheRead,
          cacheWrite: e.cacheWrite,
          model: e.model ?? rt.model
        })
        return
      }
      case 'usage_total': {
        if (rt.codexBaselinePending) {
          // resume 后首个累计用量包含历史会话，仅作为基线，不计入本任务
          rt.codexTotals = { input: e.input, output: e.output, cacheRead: e.cacheRead, cacheWrite: e.cacheWrite }
          rt.codexBaselinePending = false
          return
        }
        const next = {
          input: Math.max(rt.codexTotals.input, e.input),
          output: Math.max(rt.codexTotals.output, e.output),
          cacheRead: Math.max(rt.codexTotals.cacheRead, e.cacheRead),
          cacheWrite: Math.max(rt.codexTotals.cacheWrite, e.cacheWrite)
        }
        const delta: UsageDelta = {
          input: next.input - rt.codexTotals.input,
          output: next.output - rt.codexTotals.output,
          cacheRead: next.cacheRead - rt.codexTotals.cacheRead,
          cacheWrite: next.cacheWrite - rt.codexTotals.cacheWrite,
          model: rt.model
        }
        rt.codexTotals = next
        if (delta.input + delta.output + delta.cacheRead + delta.cacheWrite > 0) this.cb.onUsageDelta(rt.taskId, delta)
        return
      }
      case 'model':
        rt.model = e.model
        return
      case 'tool_use':
        rt.toolCallCount++
        rt.currentAction = e.summary
        this.cb.onToolEvent(rt.taskId, e.ts, e.summary)
        this.cb.onProgress(this.snapshotProgress(rt))
        return
      case 'todo_update':
        rt.todos = e.todos
        this.cb.onTodoEvent(rt.taskId, e.ts, e.todos)
        this.cb.onProgress(this.snapshotProgress(rt))
        return
      case 'assistant_final':
        if (rt.agent === 'claude') this.applyEngine(rt, { kind: 'turn_end' })
        return
      case 'turn_end':
        this.applyEngine(rt, { kind: 'turn_end' })
        return
      case 'turn_aborted':
        // 用户中止回合：回到 idle 但不发“任务完成”告警
        this.applyEngine(rt, { kind: 'turn_end' }, { silent: true })
        return
    }
  }

  private applyEngine(rt: Runtime, e: EngineEvent, opts: { silent?: boolean } = {}): void {
    const next = nextStatus(rt.status, e)
    if (next === rt.status) return
    rt.status = next
    this.cb.onStatus(rt.taskId, next)
    if (e.kind === 'turn_end' && !opts.silent) this.cb.onTurnEnd(rt.taskId)
  }

  private recordSessionId(rt: Runtime, sessionId: string): void {
    if (!sessionId || rt.sessionId === sessionId) return
    rt.sessionId = sessionId
    this.cb.onSessionId(rt.taskId, sessionId)
  }

  private touch(rt: Runtime): void {
    rt.lastActivityAt = this.clock()
    this.cb.onActivity(rt.taskId)
  }

  private snapshotProgress(rt: Runtime): TaskProgress {
    return {
      taskId: rt.taskId,
      currentAction: rt.currentAction,
      toolCallCount: rt.toolCallCount,
      todos: rt.todos,
      updatedAt: this.clock()
    }
  }
}
```

> 说明：测试中在 `registerTask` 之后才写入文件并 `poll()`，覆盖了首帧就在文件里的情况；`touch()` 仅在钩子/新日志事件时触发，因此 `getLastActivityAt` 在测试时钟固定为 10000 时等于 10000。
>
> 实现修订（质量审查后）：Claude 权限等待的解除只在 `tool_use`/`usage` 事件时间 `e.ts > permissionRequestedAt` 时发生（排除触发弹窗的同一条 pending 日志），并支持 `PostToolUse` 钩子解除；`assistant_final` 不参与解除（由 `turn_end` 直接转 `idle`）。`UserPromptSubmit` 记录 `lastPromptAt`，早于它的陈旧 `assistant_final`/`turn_end`/`turn_aborted` 被忽略。每行事件只 `touch` 一次，每个事件回调与每个 runtime 的 poll 均 try/catch 隔离；`recordSessionId`/`applyEngine` 先回调成功再改内存状态。Codex `usage_total` 任一字段回退视为计数器重置（新值作为基线并全额计入 delta），token 字段统一做有限非负清洗。恢复任务在 `registerTask` 时记录 `locate()` 文件大小作为基线偏移，`LogTailer.seek(offset)` 从该偏移起读；`startAtEnd` 为 pending 语义（首次成功 poll 到文件时定位到末尾），文件不存在则等待重试。重复注册同 id 同 agent 保留 tailer/去重集合/累计值。`ParsedEvent` 新增 `turn_start`（Codex `task_started` → `user_prompt`，支持多回合）；`snapshotProgress` 返回 todos 浅拷贝且 `updatedAt` 取最近一次进度变更时刻。

- [ ] **步骤 4：运行测试验证通过**

运行：`npx vitest run tests/unit/monitor.test.ts`
预期：全部 PASS。

- [ ] **步骤 5：Commit**

```bash
git add src/main/monitor/monitorService.ts tests/unit/monitor.test.ts
git commit -m "feat: 实现监控聚合服务

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

## 任务 12：告警规则、Webhook 与告警服务

**文件：**
- 创建：`src/main/alerts/alertRules.ts`、`src/main/alerts/webhook.ts`、`src/main/alerts/alertService.ts`
- 测试：`tests/unit/alerts.test.ts`

- [ ] **步骤 1：编写失败的测试**

`tests/unit/alerts.test.ts`：

```ts
import { describe, expect, it } from 'vitest'
import { evaluatePeriodicAlerts } from '../../src/main/alerts/alertRules'
import { buildDingtalkRequest, buildFeishuRequest, buildWecomRequest, sendWebhook } from '../../src/main/alerts/webhook'
import { AlertService, type NotifierHooks } from '../../src/main/alerts/alertService'
import { openDb } from '../../src/main/db/db'
import { listAlerts, unreadAlertCount } from '../../src/main/db/alertRepo'
import { DEFAULT_SETTINGS } from '../../src/shared/defaults'
import type { Alert, AppSettings, Task } from '../../src/shared/types'

const task: Task = {
  id: 't1', title: '修复登录', prompt: 'p', workdir: 'C:\\demo', agent: 'claude', providerId: 'p', providerName: 'n', model: 'm',
  status: 'running', queueOrder: 1, queuedAt: 0, startedAt: 0, endedAt: null, exitCode: null, cliSessionId: null,
  codexHome: null, resumeOf: null, notes: '', archived: false, errorMessage: null
}

describe('alertRules', () => {
  it('fires waiting_timeout after threshold and stuck after silence', () => {
    const rules = DEFAULT_SETTINGS.alertRules
    expect(evaluatePeriodicAlerts({ task, statusSince: 0, lastActivityAt: 9000, now: 10_000, rules })).toEqual([])
    expect(evaluatePeriodicAlerts({ task: { ...task, status: 'waiting_permission' }, statusSince: 0, lastActivityAt: 9000, now: 120_000, rules })).toEqual([
      { type: 'waiting_timeout', message: '「修复登录」等待权限确认已超过 2 分钟' }
    ])
    const stuck = evaluatePeriodicAlerts({ task, statusSince: 0, lastActivityAt: 1000, now: 301_000, rules })
    expect(stuck).toEqual([{ type: 'stuck', message: '「修复登录」已连续 5 分钟无输出，疑似卡住' }])
  })
})

describe('webhook payloads', () => {
  const msg = { title: '[任务失败] 修复登录', body: '退出码 1', level: 'strong' as const }
  it('builds dingtalk request with sign when secret set', () => {
    const r = buildDingtalkRequest({ type: 'dingtalk', url: 'https://oapi.dingtalk.com/robot/send?access_token=abc', secret: 'SEC' }, msg, 1700000000)
    expect(r.url).toContain('timestamp=1700000000&sign=')
    expect(r.body.msgtype).toBe('markdown')
  })
  it('builds feishu and wecom requests', () => {
    const f = buildFeishuRequest({ type: 'feishu', url: 'https://open.feishu.cn/x', secret: 'SEC' }, msg, 1700000000)
    expect(f.body.msg_type).toBe('interactive')
    expect(f.body.sign).toBeTruthy()
    expect(f.body.timestamp).toBe('1700000000')
    const w = buildWecomRequest({ type: 'wecom', url: 'https://qyapi.weixin.qq.com/x', secret: '' }, msg)
    expect(w.body.msgtype).toBe('markdown')
  })
  it('retries 3 times then succeeds', async () => {
    let calls = 0
    const fetchImpl = (async () => {
      calls++
      if (calls < 3) return new Response('err', { status: 500 })
      return new Response(JSON.stringify({ errcode: 0 }), { status: 200 })
    }) as unknown as typeof fetch
    const r = await sendWebhook({ type: 'wecom', url: 'https://qyapi.weixin.qq.com/x', secret: '' }, msg, { fetchImpl, nowSec: 1 })
    expect(r.ok).toBe(true)
    expect(calls).toBe(3)
  })
  it('fails when not configured or error code returned', async () => {
    expect((await sendWebhook({ type: null, url: '', secret: '' }, msg)).ok).toBe(false)
    const fetchImpl = (async () => new Response(JSON.stringify({ errcode: 93000, errmsg: 'bad sign' }), { status: 200 })) as unknown as typeof fetch
    const r = await sendWebhook({ type: 'dingtalk', url: 'https://x', secret: '' }, msg, { fetchImpl, nowSec: 1 })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('93000')
  })
})

describe('AlertService', () => {
  function make(settings: AppSettings = { ...DEFAULT_SETTINGS, webhook: { type: 'wecom', url: 'https://qyapi.weixin.qq.com/x', secret: '' } }) {
    const db = openDb(':memory:')
    const toasts: Alert[] = []
    const sounds: string[] = []
    const webhooks: string[] = []
    let trayl = 0
    const notifier: NotifierHooks = {
      toast: (a) => toasts.push(a),
      trayUpdate: () => trayl++,
      sound: (l) => sounds.push(l),
      webhook: async (_cfg, m) => {
        webhooks.push(m.title)
        return { ok: true }
      }
    }
    let now = 100_000
    const svc = new AlertService({ db, getSettings: () => settings, notifier, now: () => now })
    return { db, svc, toasts, sounds, webhooks, trayl: () => trayl, setNow: (n: number) => (now = n) }
  }

  it('raises strong alerts on all channels and dedupes within window', () => {
    const { svc, toasts, sounds, webhooks, db } = make()
    const a1 = svc.raise(task, 'failed', '任务失败')
    expect(a1).not.toBeNull()
    expect(toasts).toHaveLength(1)
    expect(sounds).toEqual(['strong'])
    expect(webhooks).toHaveLength(1)
    expect(svc.raise(task, 'failed', 'again')).toBeNull()
    expect(toasts).toHaveLength(1)
    expect(unreadAlertCount(db)).toBe(1)
  })

  it('marks completed as normal level with toast/tray only', () => {
    const { svc, toasts, sounds, webhooks } = make()
    const a = svc.raise(task, 'completed', '完成')!
    expect(a.level).toBe('normal')
    expect(toasts).toHaveLength(1)
    expect(sounds).toEqual([])
    expect(webhooks).toEqual([])
  })

  it('respects channel toggles and resets dedupe after resetKey', () => {
    const s: AppSettings = { ...DEFAULT_SETTINGS, alertRules: { ...DEFAULT_SETTINGS.alertRules, channels: { ...DEFAULT_SETTINGS.alertRules.channels, failed: { toast: false, tray: true, sound: false, webhook: false } } } }
    const { svc, toasts, webhooks, db, setNow } = make(s)
    svc.raise(task, 'failed', 'x')
    expect(toasts).toHaveLength(0)
    expect(webhooks).toHaveLength(0)
    svc.resetKey(task.id, 'failed')
    svc.raise(task, 'failed', 'y')
    expect(listAlerts(db)).toHaveLength(2)
    setNow(100_000 + 11 * 60_000)
    expect(svc.raise(task, 'failed', 'z')).not.toBeNull()
  })

  it('evaluates periodic alerts', () => {
    const { svc, toasts } = make()
    svc.evaluatePeriodic([{ ...task, status: 'waiting_permission' }], new Map([[task.id, 0]]), () => 100_000)
    expect(toasts).toHaveLength(1)
    expect(toasts[0].type).toBe('waiting_timeout')
  })
})
```

- [ ] **步骤 2：运行测试验证失败**

运行：`npx vitest run tests/unit/alerts.test.ts`
预期：FAIL，模块不存在。

- [ ] **步骤 3：实现告警规则、Webhook 与告警服务**

`src/main/alerts/alertRules.ts`：

```ts
import type { AlertRuleConfig, AlertType, TaskStatus } from '../../shared/types'

export interface PeriodicAlertCandidate {
  type: AlertType
  message: string
}

export function evaluatePeriodicAlerts(input: {
  task: { id: string; title: string; status: TaskStatus }
  statusSince: number
  lastActivityAt: number
  now: number
  rules: AlertRuleConfig
}): PeriodicAlertCandidate[] {
  const { task, statusSince, lastActivityAt, now, rules } = input
  const out: PeriodicAlertCandidate[] = []
  if (task.status === 'waiting_permission' && now - statusSince >= rules.waitingPermissionMinutes * 60_000) {
    out.push({ type: 'waiting_timeout', message: `「${task.title}」等待权限确认已超过 ${rules.waitingPermissionMinutes} 分钟` })
  }
  if (task.status === 'running' && lastActivityAt > 0 && now - lastActivityAt >= rules.stuckMinutes * 60_000) {
    out.push({ type: 'stuck', message: `「${task.title}」已连续 ${rules.stuckMinutes} 分钟无输出，疑似卡住` })
  }
  return out
}
```

`src/main/alerts/webhook.ts`：

```ts
import { createHmac } from 'node:crypto'
import type { AlertLevel, WebhookConfig } from '../../shared/types'

export interface WebhookMessage {
  title: string
  body: string
  level: AlertLevel
}

export interface WebhookResult {
  ok: boolean
  error?: string
}

function hmacBase64(key: string, data: string): string {
  return createHmac('sha256', key).update(data).digest('base64')
}

export function buildDingtalkRequest(cfg: WebhookConfig, msg: WebhookMessage, nowSec: number): { url: string; body: Record<string, unknown> } {
  let url = cfg.url
  if (cfg.secret) {
    // 钉钉规范：timestamp 为毫秒级，待签串 `${timestampMs}\n${secret}`
    const tsMs = nowSec * 1000
    const sign = encodeURIComponent(hmacBase64(cfg.secret, `${tsMs}\n${cfg.secret}`))
    url += `${url.includes('?') ? '&' : '?'}timestamp=${tsMs}&sign=${sign}`
  }
  return { url, body: { msgtype: 'markdown', markdown: { title: msg.title, text: `### ${msg.title}\n\n${msg.body}` } } }
}

export function buildFeishuRequest(cfg: WebhookConfig, msg: WebhookMessage, nowSec: number): { url: string; body: Record<string, unknown> } {
  const body: Record<string, unknown> = {
    msg_type: 'interactive',
    card: {
      header: { title: { tag: 'plain_text', content: msg.title }, template: msg.level === 'strong' ? 'red' : 'blue' },
      elements: [{ tag: 'markdown', content: msg.body }]
    }
  }
  if (cfg.secret) {
    body.timestamp = String(nowSec)
    body.sign = hmacBase64(`${nowSec}\n${cfg.secret}`, '')
  }
  return { url: cfg.url, body }
}

export function buildWecomRequest(cfg: WebhookConfig, msg: WebhookMessage): { url: string; body: Record<string, unknown> } {
  return { url: cfg.url, body: { msgtype: 'markdown', markdown: { content: `### ${msg.title}\n${msg.body}` } } }
}

export async function sendWebhook(
  cfg: WebhookConfig,
  msg: WebhookMessage,
  deps: { fetchImpl?: typeof fetch; nowSec?: number } = {}
): Promise<WebhookResult> {
  if (!cfg.type || !cfg.url) return { ok: false, error: 'Webhook 未配置' }
  const fetchImpl = deps.fetchImpl ?? fetch
  const nowSec = deps.nowSec ?? Math.floor(Date.now() / 1000)
  const req =
    cfg.type === 'dingtalk'
      ? buildDingtalkRequest(cfg, msg, nowSec)
      : cfg.type === 'feishu'
        ? buildFeishuRequest(cfg, msg, nowSec)
        : buildWecomRequest(cfg, msg)
  let lastErr = ''
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetchImpl(req.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(req.body)
      })
      if (res.ok) {
        const data = (await res.json().catch(() => null)) as Record<string, unknown> | null
        const code = Number(data?.errcode ?? data?.code ?? 0)
        if (code === 0) return { ok: true }
        lastErr = `返回错误 code=${code} msg=${String(data?.errmsg ?? data?.msg ?? '')}`
      } else {
        lastErr = `HTTP ${res.status}`
      }
    } catch (e) {
      lastErr = e instanceof Error ? e.message : String(e)
    }
    if (attempt < 2) await new Promise((r) => setTimeout(r, 500 * 2 ** attempt))
  }
  return { ok: false, error: lastErr || '发送失败' }
}
```

`src/main/alerts/alertService.ts`：

```ts
import type { DB } from '../db/db'
import { insertAlert, setAlertDelivery } from '../db/alertRepo'
import { ALERT_STRONG_TYPES } from '../../shared/defaults'
import type { Alert, AlertLevel, AlertType, AppSettings, DeliveryMap, Task, WebhookConfig } from '../../shared/types'
import { evaluatePeriodicAlerts } from './alertRules'

export interface NotifierHooks {
  toast(alert: Alert, task: Task): void
  trayUpdate(): void
  sound(level: AlertLevel): void
  webhook(cfg: WebhookConfig, msg: { title: string; body: string; level: AlertLevel }): Promise<{ ok: boolean; error?: string }>
}

export const ALERT_TITLES: Record<AlertType, string> = {
  interrupted: '异常中断',
  waiting_timeout: '等待确认超时',
  failed: '任务失败',
  stuck: '疑似卡住',
  completed: '任务完成'
}

export class AlertService {
  private lastSent = new Map<string, number>()
  private clock: () => number

  constructor(private deps: { db: DB; getSettings: () => AppSettings; notifier: NotifierHooks; now?: () => number }) {
    this.clock = deps.now ?? (() => Date.now())
  }

  resetKey(taskId: string, type: AlertType): void {
    this.lastSent.delete(`${taskId}:${type}`)
  }

  resetAll(taskId: string): void {
    for (const k of [...this.lastSent.keys()]) if (k.startsWith(taskId + ':')) this.lastSent.delete(k)
  }

  raise(task: Task, type: AlertType, message: string): Alert | null {
    const now = this.clock()
    const settings = this.deps.getSettings()
    const key = `${task.id}:${type}`
    const last = this.lastSent.get(key)
    if (last !== undefined && now - last < settings.alertRules.dedupeMinutes * 60_000) return null
    this.lastSent.set(key, now)

    const level: AlertLevel = ALERT_STRONG_TYPES.includes(type) ? 'strong' : 'normal'
    const channels = settings.alertRules.channels[type]
    const alert = insertAlert(this.deps.db, { taskId: task.id, type, level, message, ts: now })
    const deliveries: DeliveryMap = {}
    if (channels.toast) {
      this.deps.notifier.toast(alert, task)
      deliveries.toast = { ok: true }
    }
    if (channels.tray) {
      this.deps.notifier.trayUpdate()
      deliveries.tray = { ok: true }
    }
    if (channels.sound && settings.soundEnabled) {
      this.deps.notifier.sound(level)
      deliveries.sound = { ok: true }
    }
    setAlertDelivery(this.deps.db, alert.id, deliveries)
    if (channels.webhook && settings.webhook.type && settings.webhook.url) {
      const cfg = settings.webhook
      const msg = { title: `[${ALERT_TITLES[type]}] ${task.title}`, body: message, level }
      void this.deps.notifier
        .webhook(cfg, msg)
        .then((r) => {
          deliveries.webhook = r
          setAlertDelivery(this.deps.db, alert.id, deliveries)
          this.deps.notifier.trayUpdate()
        })
        .catch((e) => {
          deliveries.webhook = { ok: false, error: e instanceof Error ? e.message : String(e) }
          setAlertDelivery(this.deps.db, alert.id, deliveries)
        })
    }
    alert.deliveries = deliveries
    return alert
  }

  evaluatePeriodic(tasks: Task[], statusSince: Map<string, number>, lastActivityAt: (taskId: string) => number): void {
    const now = this.clock()
    const settings = this.deps.getSettings()
    for (const task of tasks) {
      const candidates = evaluatePeriodicAlerts({
        task,
        statusSince: statusSince.get(task.id) ?? now,
        lastActivityAt: lastActivityAt(task.id),
        now,
        rules: settings.alertRules
      })
      for (const c of candidates) this.raise(task, c.type, c.message)
    }
  }
}
```

> 实现修订（质量审查后）：`sendWebhook` 要求响应体为 JSON 对象且业务码 `errcode ?? code ?? StatusCode` 明确为 0 才判成功（空/非 JSON 响应返回 `响应无法解析`；业务码仅接受数字或纯整数字符串）；**钉钉加签 timestamp 使用毫秒（`nowSec * 1000`）**，飞书保持秒级；错误消息兼容 `errmsg/msg/StatusMessage` 并脱敏（去 URL 查询串）限长；`deps` 支持 `sleep` 与 `requestTimeoutMs`（默认 10s，`AbortSignal.timeout`）；仅网络异常、HTTP 408/429/5xx 重试，4xx 与业务错误码立即失败；非法 `type` 返回 `不支持的 Webhook 类型`。`AlertService.raise` 先 `insertAlert` 成功再写去重键，规则/渠道/webhook 配置缺失按字段回退默认值，异步 webhook 链统一隔离异常并在失败/reject 时也写回 deliveries 与刷新托盘。测试注入 no-op sleep，alerts 用例总耗时 < 1s。

- [ ] **步骤 4：运行测试验证通过**

运行：`npx vitest run tests/unit/alerts.test.ts`
预期：全部 PASS（注入 no-op sleep 后应快速完成）。

- [ ] **步骤 5：Commit**

```bash
git add src/main/alerts tests/unit/alerts.test.ts
git commit -m "feat: 实现告警规则、Webhook 与告警服务

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

## 任务 13：任务编排服务（队列、启动、中断、恢复、收尾）

**文件：**
- 创建：`src/main/queue/taskService.ts`
- 测试：`tests/unit/taskService.test.ts`

- [ ] **步骤 1：编写失败的测试**

`tests/unit/taskService.test.ts`：

```ts
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { TaskService } from '../../src/main/queue/taskService'
import type { PtyLike, PtySpawner } from '../../src/main/sessions/sessionManager'
import { openDb, type DB } from '../../src/main/db/db'
import { createTask, getTask, updateTask } from '../../src/main/db/taskRepo'
import { listAlerts } from '../../src/main/db/alertRepo'
import { DEFAULT_SETTINGS } from '../../src/shared/defaults'
import type { Alert } from '../../src/shared/types'
import type { PanelEvent } from '../../src/shared/ipc'

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

interface SpawnRec {
  file: string
  args: string[]
  opts: any
  writes: string[]
  killed: boolean
  emitExit: (c: number | null) => void
  emitData: (d: string) => void
}

function makeSvc() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tasksvc-'))
  dirs.push(dir)
  const db = openDb(':memory:')
  const spawned: SpawnRec[] = []
  const spawner: PtySpawner = (file, args, opts) => {
    let dataCb: (d: string) => void = () => {}
    let exitCb: (e: { exitCode: number | null }) => void = () => {}
    const rec: SpawnRec = { file, args, opts, writes: [], killed: false, emitExit: (c) => exitCb({ exitCode: c }), emitData: (d) => dataCb(d) }
    spawned.push(rec)
    const pty: PtyLike = {
      pid: 1000 + spawned.length,
      onData: (cb) => (dataCb = cb),
      onExit: (cb) => (exitCb = cb),
      write: (d) => rec.writes.push(d),
      resize: () => {},
      kill: () => {
        rec.killed = true
      }
    }
    return pty
  }
  const toasts: Alert[] = []
  const events: PanelEvent[] = []
  const svc = new TaskService({
    db,
    appData: dir,
    hookReporterPath: 'C:\\app\\hook-reporter.cjs',
    pricingFallbackPath: path.join(dir, 'none-pricing.json'),
    ccSwitchDir: path.join(dir, 'no-ccswitch'),
    hookUrl: 'http://127.0.0.1:1/hook',
    hookToken: 'tok',
    notifier: {
      toast: (a) => toasts.push(a),
      trayUpdate: () => {},
      sound: () => {},
      webhook: async () => ({ ok: true })
    },
    emit: (e) => events.push(e),
    spawnPty: spawner,
    now: () => 50_000
  })
  return { svc, db, dir, spawned, toasts, events }
}

const input = (prompt: string, extra: Record<string, unknown> = {}) => ({
  prompt, workdir: 'C:\\Projects\\demo', agent: 'claude' as const, providerId: 'c1', ...extra
})

describe('TaskService', () => {
  it('creates tasks, starts up to maxConcurrent, and schedules the rest on exit', () => {
    const { svc, db, spawned } = makeSvc()
    const tasks = svc.createTasks([input('a'), input('b'), input('c'), input('d')])
    expect(tasks).toHaveLength(4)
    expect(spawned).toHaveLength(3)
    expect(spawned[0].file).toBe('claude')
    expect(spawned[0].args.at(-1)).toBe('a')
    expect(getTask(db, tasks[0].id)?.status).toBe('running')
    expect(getTask(db, tasks[3].id)?.status).toBe('queued')

    spawned[0].emitExit(0)
    expect(getTask(db, tasks[0].id)?.status).toBe('closed')
    expect(spawned).toHaveLength(4)
    expect(spawned[3].args.at(-1)).toBe('d')
    expect(getTask(db, tasks[3].id)?.status).toBe('running')
  })

  it('respects maxConcurrent setting', () => {
    const { svc, spawned } = makeSvc()
    svc.saveSettings({ ...DEFAULT_SETTINGS, maxConcurrent: 1 })
    svc.createTasks([input('a'), input('b')])
    expect(spawned).toHaveLength(1)
  })

  it('interrupt marks cancelled without interrupted alert', () => {
    const { svc, db, spawned, toasts } = makeSvc()
    const [t] = svc.createTasks([input('a')])
    svc.interruptTask(t.id)
    expect(spawned[0].writes).toEqual(['\x03'])
    spawned[0].emitExit(1)
    expect(getTask(db, t.id)?.status).toBe('cancelled')
    expect(toasts.filter((a) => a.type === 'interrupted')).toHaveLength(0)
  })

  it('unexpected exit and failure raise strong alerts', () => {
    const { svc, db, spawned, toasts } = makeSvc()
    const [t1, t2] = svc.createTasks([input('a'), input('b')])
    spawned[0].emitExit(null)
    expect(getTask(db, t1.id)?.status).toBe('interrupted')
    expect(toasts.at(-1)?.type).toBe('interrupted')
    expect(toasts.at(-1)?.level).toBe('strong')
    spawned[1].emitExit(2)
    expect(getTask(db, t2.id)?.status).toBe('failed')
    expect(toasts.at(-1)?.type).toBe('failed')
  })

  it('resume creates a linked task and passes resume args', () => {
    const { svc, db, spawned } = makeSvc()
    const [t] = svc.createTasks([input('a')])
    spawned[0].emitExit(0)
    updateTask(db, t.id, { cliSessionId: 'sid-1' })
    const r = svc.resumeTask(t.id, '继续')
    expect(r).not.toBeNull()
    expect(r!.resumeOf).toBe(t.id)
    expect(r!.cliSessionId).toBe('sid-1')
    expect(spawned).toHaveLength(2)
    expect(spawned[1].args).toContain('--resume')
    expect(spawned[1].args).toContain('sid-1')
    expect(spawned[1].args.at(-1)).toBe('继续')
  })

  it('recovers stale running tasks on startup', () => {
    const { svc, db } = makeSvc()
    const t = createTask(db, { title: 'x', prompt: 'x', workdir: 'C:\\demo', agent: 'claude', providerId: null, providerName: null, model: null }, { queueOrder: 1 })
    updateTask(db, t.id, { status: 'running', startedAt: 100 })
    svc.recoverOnStartup()
    expect(getTask(db, t.id)?.status).toBe('interrupted')
  })

  it('shutdown marks live tasks interrupted without alerts', () => {
    const { svc, db, spawned, toasts } = makeSvc()
    const [t] = svc.createTasks([input('a')])
    svc.shutdown()
    expect(getTask(db, t.id)?.status).toBe('interrupted')
    expect(spawned[0].killed).toBe(true)
    spawned[0].emitExit(0)
    expect(listAlerts(db)).toHaveLength(0)
    expect(toasts).toHaveLength(0)
  })

  it('cancels queued tasks and reorders queue', () => {
    const { svc, db } = makeSvc()
    svc.saveSettings({ ...DEFAULT_SETTINGS, maxConcurrent: 1 })
    const [a, b, c] = svc.createTasks([input('a'), input('b'), input('c')])
    svc.reorderQueue([c.id, b.id])
    expect(getTask(db, c.id)!.queueOrder).toBeLessThan(getTask(db, b.id)!.queueOrder)
    svc.cancelQueued(b.id)
    expect(getTask(db, b.id)?.status).toBe('cancelled')
    expect(getTask(db, a.id)?.status).toBe('running')
  })
})
```

- [ ] **步骤 2：运行测试验证失败**

运行：`npx vitest run tests/unit/taskService.test.ts`
预期：FAIL，模块不存在。

- [ ] **步骤 3：实现任务编排服务**

`src/main/queue/taskService.ts`：

```ts
import fs from 'node:fs'
import path from 'node:path'
import type { DB } from '../db/db'
import {
  addEvent,
  createTask,
  deleteTask as deleteTaskRow,
  getTask,
  listTasks,
  minQueueOrder,
  nextQueueOrder,
  updateTask
} from '../db/taskRepo'
import { addUsageDelta, getUsage, setUsageCost } from '../db/usageRepo'
import { loadAppSettings, saveAppSettings } from '../db/settingsRepo'
import { pickNextTasks } from './scheduler'
import { nextStatus } from '../monitor/stateMachine'
import { MonitorService } from '../monitor/monitorService'
import { SessionManager, defaultPtySpawner, type PtySpawner } from '../sessions/sessionManager'
import { AlertService, type NotifierHooks } from '../alerts/alertService'
import { buildClaudeLaunch } from '../sessions/claudeLaunch'
import { buildCodexHome, buildCodexLaunch } from '../sessions/codexLaunch'
import { writeClaudeHooksSettings } from '../sessions/hooksSettings'
import type { LaunchSpec } from '../sessions/launchTypes'
import { loadProviderSnapshot, redactSnapshot } from '../config/ccSwitch'
import { computeCost, loadPricing, type ModelPrice } from '../config/pricing'
import { locateClaudeTranscript, locateCodexTranscript } from '../monitor/transcriptLocator'
import type { PanelEvent } from '../../shared/ipc'
import type { AgentKind, AppSettings, NewTaskInput, ProviderSnapshot, Task, TaskStatus, TaskView } from '../../shared/types'

const MAX_LOG_BYTES = 5 * 1024 * 1024
const HISTORY_TAIL_BYTES = 256 * 1024

export interface TaskServiceDeps {
  db: DB
  appData: string
  hookReporterPath: string
  pricingFallbackPath: string
  ccSwitchDir: string
  hookUrl: string
  hookToken: string
  notifier: NotifierHooks
  emit: (event: PanelEvent) => void
  spawnPty?: PtySpawner
  now?: () => number
  commandResolver?: (agent: AgentKind) => string
}

export class TaskService {
  private monitor: MonitorService
  private sessions: SessionManager
  private alerts: AlertService
  private statusSince = new Map<string, number>()
  private cancelRequested = new Set<string>()
  private shuttingDown = false
  private snapshot: ProviderSnapshot
  private pricing: Map<string, ModelPrice>
  private clock: () => number
  private logSizes = new Map<string, number>()

  constructor(private deps: TaskServiceDeps) {
    this.clock = deps.now ?? (() => Date.now())
    this.snapshot = loadProviderSnapshot(deps.db, deps.ccSwitchDir, this.clock())
    this.pricing = loadPricing(deps.ccSwitchDir, deps.pricingFallbackPath)
    this.alerts = new AlertService({
      db: deps.db,
      getSettings: () => loadAppSettings(deps.db),
      notifier: deps.notifier,
      now: this.clock
    })
    this.monitor = new MonitorService(
      {
        onStatus: (taskId, next) => this.handleMonitorStatus(taskId, next),
        onProgress: (progress) => this.deps.emit({ type: 'progress', progress }),
        onUsageDelta: (taskId, delta) => {
          addUsageDelta(this.deps.db, taskId, delta, this.clock())
          this.recomputeCost(taskId)
          this.deps.emit({ type: 'usage', taskId })
        },
        onSessionId: (taskId, sessionId) => {
          updateTask(this.deps.db, taskId, { cliSessionId: sessionId })
          this.emitTasksChanged()
        },
        onTurnEnd: (taskId) => this.handleTurnEnd(taskId),
        onToolEvent: (taskId, ts, summary) => addEvent(this.deps.db, { taskId, ts, kind: 'tool_use', summary }),
        onTodoEvent: (taskId, ts, todos) =>
          addEvent(this.deps.db, {
            taskId,
            ts,
            kind: 'todo_update',
            summary: `任务清单 ${todos.filter((t) => t.status === 'completed').length}/${todos.length}`
          }),
        onActivity: (taskId) => this.alerts.resetKey(taskId, 'stuck')
      },
      { now: this.clock }
    )
    this.sessions = new SessionManager(deps.spawnPty ?? defaultPtySpawner(), {
      onData: (taskId, data) => this.handleTerminalData(taskId, data),
      onExit: (taskId, exitCode) => this.handleProcessExit(taskId, exitCode)
    })
  }

  getSettings(): AppSettings {
    return loadAppSettings(this.deps.db)
  }

  saveSettings(next: AppSettings): AppSettings {
    const prev = loadAppSettings(this.deps.db)
    saveAppSettings(this.deps.db, next)
    this.deps.emit({ type: 'settings-changed', settings: next })
    if (prev.maxConcurrent !== next.maxConcurrent) this.schedule()
    return next
  }

  getSnapshot(): ProviderSnapshot {
    return this.snapshot
  }

  refreshProviders(): ProviderSnapshot {
    this.snapshot = loadProviderSnapshot(this.deps.db, this.deps.ccSwitchDir, this.clock())
    this.pricing = loadPricing(this.deps.ccSwitchDir, this.deps.pricingFallbackPath)
    // 发给渲染层的快照必须脱敏（去掉 settingsConfig 里的凭证）；主进程内部仍保留完整快照
    this.deps.emit({ type: 'providers-changed', snapshot: redactSnapshot(this.snapshot) })
    return redactSnapshot(this.snapshot)
  }

  listTaskViews(): TaskView[] {
    return listTasks(this.deps.db).map((task) => ({
      task,
      progress: this.monitor.getProgress(task.id),
      usage: getUsage(this.deps.db, task.id)
    }))
  }

  createTasks(inputs: NewTaskInput[]): Task[] {
    const created: Task[] = []
    for (const inp of inputs) {
      const prompt = inp.prompt.trim()
      if (!prompt) continue
      const title = (inp.title?.trim() || prompt.split('\n')[0]).slice(0, 30)
      const provider = this.snapshot.providers.find((p) => p.id === inp.providerId && p.appType === inp.agent) ?? null
      const queueOrder = inp.runNow ? minQueueOrder(this.deps.db) : nextQueueOrder(this.deps.db)
      created.push(
        createTask(
          this.deps.db,
          {
            title,
            prompt,
            workdir: inp.workdir,
            agent: inp.agent,
            providerId: inp.providerId || null,
            providerName: provider?.name ?? null,
            model: inp.model?.trim() || null
          },
          { queueOrder, now: this.clock() }
        )
      )
    }
    if (created.length > 0) {
      const settings = this.getSettings()
      const newestFirst = created.map((t) => t.workdir).reverse()
      const workdirs = [...new Set([...newestFirst, ...settings.recentWorkdirs])].slice(0, 8)
      if (JSON.stringify(workdirs) !== JSON.stringify(settings.recentWorkdirs)) {
        this.saveSettings({ ...settings, recentWorkdirs: workdirs })
      }
    }
    this.emitTasksChanged()
    this.schedule()
    return created
  }

  schedule(): void {
    if (this.shuttingDown) return
    const settings = this.getSettings()
    const ids = pickNextTasks(listTasks(this.deps.db).filter((t) => !t.archived), settings.maxConcurrent)
    for (const id of ids) void this.startTask(id)
  }

  interruptTask(taskId: string): void {
    const task = getTask(this.deps.db, taskId)
    if (!task || (task.status !== 'running' && task.status !== 'waiting_permission')) return
    this.cancelRequested.add(taskId)
    this.sessions.interrupt(taskId)
  }

  cancelQueued(taskId: string): void {
    const task = getTask(this.deps.db, taskId)
    if (!task || task.status !== 'queued') return
    updateTask(this.deps.db, taskId, { status: 'cancelled', endedAt: this.clock() })
    this.emitTasksChanged()
  }

  resumeTask(taskId: string, prompt?: string): Task | null {
    const orig = getTask(this.deps.db, taskId)
    if (!orig || !orig.cliSessionId) return null
    if (orig.status === 'queued' || orig.status === 'running' || orig.status === 'waiting_permission') return null
    const newPrompt = (prompt ?? '').trim()
    const t = createTask(
      this.deps.db,
      {
        title: `恢复：${orig.title}`.slice(0, 30),
        prompt: newPrompt,
        workdir: orig.workdir,
        agent: orig.agent,
        providerId: orig.providerId,
        providerName: orig.providerName,
        model: orig.model,
        resumeOf: orig.id,
        cliSessionId: orig.cliSessionId,
        codexHome: orig.codexHome
      },
      { queueOrder: minQueueOrder(this.deps.db), now: this.clock() }
    )
    this.emitTasksChanged()
    this.schedule()
    return t
  }

  renameTask(taskId: string, title: string): void {
    const t = title.trim()
    if (!t) return
    updateTask(this.deps.db, taskId, { title: t.slice(0, 60) })
    this.emitTasksChanged()
  }

  archiveTask(taskId: string, archived = true): void {
    updateTask(this.deps.db, taskId, { archived })
    this.emitTasksChanged()
  }

  reorderQueue(ids: string[]): void {
    ids.forEach((id, idx) => {
      const t = getTask(this.deps.db, id)
      if (t && t.status === 'queued') updateTask(this.deps.db, id, { queueOrder: idx + 1 })
    })
    this.emitTasksChanged()
  }

  deleteTask(taskId: string): void {
    const task = getTask(this.deps.db, taskId)
    if (!task) return
    if (task.status === 'running' || task.status === 'waiting_permission') this.sessions.kill(taskId)
    this.monitor.unregisterTask(taskId)
    this.statusSince.delete(taskId)
    this.cancelRequested.delete(taskId)
    if (task.codexHome) {
      try {
        fs.rmSync(task.codexHome, { recursive: true, force: true })
      } catch {
        // ignore
      }
    }
    try {
      const f = this.logFilePath(taskId)
      if (fs.existsSync(f)) fs.unlinkSync(f)
    } catch {
      // ignore
    }
    deleteTaskRow(this.deps.db, taskId)
    this.emitTasksChanged()
  }

  logFilePath(taskId: string): string {
    return path.join(this.deps.appData, 'logs', `${taskId}.log`)
  }

  getTerminalHistory(taskId: string): string {
    try {
      const f = this.logFilePath(taskId)
      if (!fs.existsSync(f)) return ''
      const size = fs.statSync(f).size
      const start = Math.max(0, size - HISTORY_TAIL_BYTES)
      const fd = fs.openSync(f, 'r')
      try {
        const buf = Buffer.alloc(size - start)
        fs.readSync(fd, buf, 0, buf.length, start)
        return buf.toString('utf8')
      } finally {
        fs.closeSync(fd)
      }
    } catch {
      return ''
    }
  }

  poll(): void {
    this.monitor.poll()
  }

  handleHook(msg: import('../monitor/hookServer').HookMessage): void {
    this.monitor.handleHook(msg)
  }

  writeTerminal(taskId: string, data: string): void {
    this.sessions.write(taskId, data)
  }

  resizeTerminal(taskId: string, cols: number, rows: number): void {
    this.sessions.resize(taskId, cols, rows)
  }

  tickAlerts(): void {
    const active = listTasks(this.deps.db).filter((t) => t.status === 'running' || t.status === 'waiting_permission')
    if (active.length === 0) return
    this.alerts.evaluatePeriodic(active, this.statusSince, (id) => this.monitor.getLastActivityAt(id))
  }

  recoverOnStartup(): void {
    const stale = listTasks(this.deps.db).filter((t) => t.status === 'running' || t.status === 'waiting_permission' || t.status === 'idle')
    for (const t of stale) {
      updateTask(this.deps.db, t.id, { status: 'interrupted', endedAt: this.clock(), errorMessage: '面板上次退出时任务仍在运行' })
      addEvent(this.deps.db, { taskId: t.id, ts: this.clock(), kind: 'error', summary: '面板上次退出，会话中断' })
    }
    if (stale.length) this.emitTasksChanged()
  }

  shutdown(): void {
    this.shuttingDown = true
    const live = listTasks(this.deps.db).filter((t) => t.status === 'running' || t.status === 'waiting_permission' || t.status === 'idle')
    for (const t of live) {
      updateTask(this.deps.db, t.id, { status: 'interrupted', endedAt: this.clock(), errorMessage: '面板退出时会话仍在运行' })
      addEvent(this.deps.db, { taskId: t.id, ts: this.clock(), kind: 'error', summary: '面板退出，会话中断' })
    }
    this.sessions.killAll()
  }

  private async startTask(taskId: string): Promise<void> {
    const task = getTask(this.deps.db, taskId)
    if (!task || task.status !== 'queued') return
    const settings = this.getSettings()
    const provider = this.snapshot.providers.find((p) => p.id === task.providerId && p.appType === task.agent) ?? null
    const panelEnv: Record<string, string> = {
      AGENT_PANEL_TASK_ID: task.id,
      AGENT_PANEL_HOOK_URL: this.deps.hookUrl,
      AGENT_PANEL_HOOK_TOKEN: this.deps.hookToken
    }
    try {
      const resumeSessionId = task.resumeOf ? task.cliSessionId : null
      let spec: LaunchSpec
      let codexHome: string | null = null
      if (task.agent === 'claude') {
        let hooksPath: string | null = null
        if (settings.claudeHooksMode === 'flag') {
          hooksPath = path.join(this.deps.appData, 'claude-hooks', 'settings.json')
          writeClaudeHooksSettings(hooksPath, this.deps.hookReporterPath)
        }
        spec = buildClaudeLaunch({
          provider,
          model: task.model,
          prompt: task.prompt,
          hooksSettingsPath: hooksPath,
          baseEnv: process.env,
          panelEnv,
          resumeSessionId
        })
      } else {
        codexHome = task.codexHome ?? path.join(this.deps.appData, 'codex-homes', task.id)
        buildCodexHome(codexHome, provider, this.deps.hookReporterPath)
        spec = buildCodexLaunch({
          provider,
          model: task.model,
          prompt: task.prompt,
          codexHome,
          baseEnv: process.env,
          panelEnv,
          resumeSessionId
        })
      }
      if (this.deps.commandResolver) spec = { ...spec, command: this.deps.commandResolver(task.agent) }
      const startedAt = this.clock()
      updateTask(this.deps.db, task.id, { status: 'running', startedAt, codexHome })
      const started: Task = { ...task, status: 'running', startedAt, codexHome }
      this.statusSince.set(task.id, startedAt)
      this.monitor.registerTask(started, () => this.locateTranscript(started))
      this.sessions.start(task.id, spec, task.workdir)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      updateTask(this.deps.db, task.id, { status: 'failed', endedAt: this.clock(), errorMessage: msg })
      addEvent(this.deps.db, { taskId: task.id, ts: this.clock(), kind: 'error', summary: `启动失败：${msg}` })
      const failed = getTask(this.deps.db, task.id)
      if (failed) this.alerts.raise(failed, 'failed', `启动失败：${msg}`)
      this.emitTasksChanged()
      this.schedule()
    }
    this.emitTasksChanged()
  }

  private locateTranscript(task: Task): string | null {
    const live = getTask(this.deps.db, task.id) ?? task
    if (task.agent === 'claude') {
      return locateClaudeTranscript({ workdir: task.workdir, sessionId: live.cliSessionId, startedAt: task.startedAt ?? this.clock() })
    }
    return task.codexHome ? locateCodexTranscript({ codexHome: task.codexHome, startedAt: task.startedAt ?? this.clock() }) : null
  }

  private recomputeCost(taskId: string): void {
    const task = getTask(this.deps.db, taskId)
    if (!task) return
    const u = getUsage(this.deps.db, taskId)
    if (!u) return
    const provider = this.snapshot.providers.find((p) => p.id === task.providerId && p.appType === task.agent)
    const r = computeCost(
      { input: u.inputTokens, output: u.outputTokens, cacheRead: u.cacheReadTokens, cacheWrite: u.cacheWriteTokens },
      u.model ?? task.model,
      this.pricing,
      provider?.costMultiplier ?? 1
    )
    setUsageCost(this.deps.db, taskId, r.costUsd, r.costUnknown, this.clock())
  }

  private handleTerminalData(taskId: string, data: string): void {
    try {
      const dir = path.join(this.deps.appData, 'logs')
      fs.mkdirSync(dir, { recursive: true })
      const file = path.join(dir, `${taskId}.log`)
      let size = this.logSizes.get(taskId) ?? (fs.existsSync(file) ? fs.statSync(file).size : 0)
      if (size + data.length > MAX_LOG_BYTES) {
        if (fs.existsSync(file)) {
          const buf = fs.readFileSync(file)
          const tail = buf.subarray(Math.max(0, buf.length - Math.floor(MAX_LOG_BYTES / 2)))
          fs.writeFileSync(file, '\r\n[--- 日志已截断，仅保留后半段 ---]\r\n' + tail.toString('utf8'))
          size = fs.statSync(file).size
        }
      }
      fs.appendFileSync(file, data)
      this.logSizes.set(taskId, size + data.length)
    } catch {
      // 日志写入失败不影响终端
    }
    this.deps.emit({ type: 'terminal-data', taskId, data })
  }

  private handleMonitorStatus(taskId: string, next: TaskStatus): void {
    const task = getTask(this.deps.db, taskId)
    if (!task) return
    updateTask(this.deps.db, taskId, { status: next })
    this.statusSince.set(taskId, this.clock())
    if (next === 'running') {
      this.alerts.resetKey(taskId, 'completed')
      this.alerts.resetKey(taskId, 'waiting_timeout')
    } else if (next === 'waiting_permission') {
      this.alerts.resetKey(taskId, 'waiting_timeout')
    }
    this.emitTasksChanged()
    if (next === 'idle') this.schedule()
  }

  private handleTurnEnd(taskId: string): void {
    const task = getTask(this.deps.db, taskId)
    if (!task) return
    addEvent(this.deps.db, { taskId, ts: this.clock(), kind: 'turn_end', summary: '回合结束' })
    this.alerts.raise(task, 'completed', `${task.title} 已完成本轮任务`)
  }

  private handleProcessExit(taskId: string, exitCode: number | null): void {
    if (this.shuttingDown) return
    const task = getTask(this.deps.db, taskId)
    if (!task) return
    const userCancelled = this.cancelRequested.has(taskId)
    this.cancelRequested.delete(taskId)
    this.monitor.unregisterTask(taskId)
    const next = nextStatus(task.status, { kind: 'process_exit', exitCode, userCancelled })
    const endedAt = this.clock()
    updateTask(this.deps.db, taskId, { status: next, exitCode, endedAt })
    this.statusSince.delete(taskId)
    addEvent(this.deps.db, {
      taskId,
      ts: endedAt,
      kind: next === 'failed' || next === 'interrupted' ? 'error' : 'turn_end',
      summary: `进程退出 code=${exitCode}`
    })
    const updated = getTask(this.deps.db, taskId)
    if (updated) {
      if (next === 'failed') this.alerts.raise(updated, 'failed', `任务失败（退出码 ${exitCode}）：${task.title}`)
      else if (next === 'interrupted') this.alerts.raise(updated, 'interrupted', `会话意外中断：${task.title}`)
    }
    this.deps.emit({ type: 'terminal-exit', taskId, exitCode })
    this.emitTasksChanged()
    this.schedule()
  }

  private emitTasksChanged(): void {
    this.deps.emit({ type: 'tasks-changed' })
  }
}
```

- [ ] **步骤 4：运行测试验证通过**

运行：`npx vitest run tests/unit/taskService.test.ts`
预期：全部 PASS。

> 实现修订（质量审查后）：`deleteTask` 以 `sessions.isAlive` 判活（含 idle），先注销监控/删 DB 行/清内存与去重键再 kill，结束后 `schedule()`；删除共享 `codexHome` 前检查剩余引用并通过 `appData/codex-homes` 路径校验（异常值忽略/拒绝删除）。`schedule()` 过滤 `!(t.archived && t.status === 'queued')`（归档活跃任务仍计并发）并加同步重入保护。`handleTerminalData` 按 UTF-8 字节计 5MB 上限（超限保留旧尾部+新数据尾部并加提示头，任务不存在直接返回）。`startTask` 同步化并整体 try/catch/finally，失败时清理/告警/调度全部 `safeRaise`/`safeEmit` 隔离、失败信息截断 500；`handleMonitorStatus`/`handleTurnEnd` 在 `cancelRequested` 时忽略；`shutdown` 注销全部监控 runtime 并确保 `killAll` 执行。`runNow` 批量按输入顺序分配 queueOrder；`archiveTask(false)` 与 `recoverOnStartup()` 触发调度；`reorderQueue` 全量归一化 queued 顺序；`logFilePath`/`getTerminalHistory` 校验 taskId 与任务存在；`recentWorkdirs` 静默持久化不广播 settings-changed。

- [ ] **步骤 5：运行全部单测并提交**

运行：`npm test`
预期：此前所有测试 + 本任务测试全部 PASS。

```bash
git add src/main/queue/taskService.ts tests/unit/taskService.test.ts
git commit -m "feat: 实现任务编排服务

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

## 任务 14：版本管理

**文件：**
- 创建：`src/main/version/versionManager.ts`
- 测试：`tests/unit/versionManager.test.ts`

- [ ] **步骤 1：编写失败的测试**

`tests/unit/versionManager.test.ts`：

```ts
import { describe, expect, it } from 'vitest'
import { compareSemver, parseLocalVersion, VersionManager, type VersionDeps } from '../../src/main/version/versionManager'

describe('version parsing', () => {
  it('parses claude and codex version strings', () => {
    expect(parseLocalVersion('2.1.358 (Claude Code)')).toBe('2.1.358')
    expect(parseLocalVersion('codex-cli 0.179.0')).toBe('0.179.0')
    expect(parseLocalVersion('no version here')).toBeNull()
  })

  it('compares semver', () => {
    expect(compareSemver('2.1.10', '2.1.9')).toBe(1)
    expect(compareSemver('2.1.9', '2.1.10')).toBe(-1)
    expect(compareSemver('1.0.0', '1.0.0')).toBe(0)
    expect(compareSemver('1.0.0-beta', '1.0.0')).toBe(-1)
    expect(compareSemver('1.0.0', '1.0.0-beta')).toBe(1)
  })
})

function fakeDeps(state: { local: Record<string, string>; latest: Record<string, string>; failUpgrade?: boolean }) {
  const chunks: string[] = []
  const deps: VersionDeps = {
    exec: async (cmd, args) => {
      if (args[0] === '--version') return { stdout: state.local[cmd] ?? '', stderr: '' }
      if (args[0] === 'view') {
        const pkg = args[1]
        const agent = pkg === '@anthropic-ai/claude-code' ? 'claude' : 'codex'
        if (!state.latest[agent]) throw new Error('network down')
        return { stdout: state.latest[agent] + '\n', stderr: '' }
      }
      throw new Error('unexpected')
    },
    runStream: async (_cmd, _args, onChunk) => {
      if (state.failUpgrade) {
        const out = 'npm ERR! code EACCES\nnpm ERR! permission denied\n'
        onChunk(out)
        chunks.push(out)
        return { code: 1, output: out }
      }
      state.local.claude = state.latest.claude
      onChunk('added 1 package\n')
      chunks.push('added 1 package\n')
      return { code: 0, output: 'added 1 package\n' }
    },
    now: () => 999
  }
  return { deps, chunks }
}

describe('VersionManager', () => {
  it('checks local and latest and flags update', async () => {
    const { deps } = fakeDeps({ local: { claude: '2.1.358 (Claude Code)', codex: 'codex-cli 0.179.0' }, latest: { claude: '2.2.0', codex: '0.179.0' } })
    const vm = new VersionManager(deps)
    const list = await vm.checkAll()
    expect(list.find((v) => v.agent === 'claude')).toMatchObject({ localVersion: '2.1.358', latestVersion: '2.2.0', updateAvailable: true, error: null, checkedAt: 999 })
    expect(list.find((v) => v.agent === 'codex')).toMatchObject({ updateAvailable: false })
    expect(vm.getCached()).toHaveLength(2)
  })

  it('reports npm failure without throwing', async () => {
    const { deps } = fakeDeps({ local: { claude: '2.1.358', codex: '0.179.0' }, latest: {} })
    const info = await new VersionManager(deps).check('claude')
    expect(info.latestVersion).toBeNull()
    expect(info.updateAvailable).toBe(false)
    expect(info.error).toContain('network down')
  })

  it('upgrades and refreshes local version', async () => {
    const { deps, chunks } = fakeDeps({ local: { claude: '2.1.358', codex: '0.179.0' }, latest: { claude: '2.2.0', codex: '0.179.0' } })
    const vm = new VersionManager(deps)
    const seen: string[] = []
    const r = await vm.upgrade('claude', (c) => seen.push(c))
    expect(r.ok).toBe(true)
    expect(seen).toEqual(['added 1 package\n'])
    expect(vm.getCached().find((v) => v.agent === 'claude')?.localVersion).toBe('2.2.0')
  })

  it('returns npm error tail on upgrade failure', async () => {
    const { deps } = fakeDeps({ local: { claude: '2.1.358', codex: '0.179.0' }, latest: { claude: '2.2.0', codex: '0.179.0' }, failUpgrade: true })
    const r = await new VersionManager(deps).upgrade('claude', () => {})
    expect(r.ok).toBe(false)
    expect(r.error).toContain('EACCES')
  })
})
```

- [ ] **步骤 2：运行测试验证失败**

运行：`npx vitest run tests/unit/versionManager.test.ts`
预期：FAIL，模块不存在。

- [ ] **步骤 3：实现版本管理**

`src/main/version/versionManager.ts`：

```ts
import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { AGENT_PACKAGES } from '../../shared/defaults'
import type { AgentKind, VersionInfo } from '../../shared/types'

const pExecFile = promisify(execFile)

export interface VersionDeps {
  exec(cmd: string, args: string[], timeoutMs: number): Promise<{ stdout: string; stderr: string }>
  runStream(cmd: string, args: string[], onChunk: (chunk: string) => void): Promise<{ code: number; output: string }>
  now?: () => number
}

export function defaultVersionDeps(): VersionDeps {
  return {
    exec: async (cmd, args, timeoutMs) => {
      const r = await pExecFile(cmd, args, { timeout: timeoutMs, shell: true, windowsHide: true, maxBuffer: 4 * 1024 * 1024 })
      return { stdout: String(r.stdout), stderr: String(r.stderr) }
    },
    runStream: (cmd, args, onChunk) =>
      new Promise((resolve) => {
        const child = spawn(cmd, args, { shell: true, windowsHide: true })
        let output = ''
        const push = (d: Buffer) => {
          const s = d.toString('utf8')
          output += s
          onChunk(s)
        }
        child.stdout?.on('data', push)
        child.stderr?.on('data', push)
        child.on('error', (e) => resolve({ code: 1, output: output + e.message }))
        child.on('close', (code) => resolve({ code: code ?? 1, output }))
      })
  }
}

export function parseLocalVersion(stdout: string): string | null {
  const m = stdout.match(/(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)/)
  return m ? m[1] : null
}

export function compareSemver(a: string, b: string): number {
  const core = (v: string) => v.split('-')[0].split('+')[0].split('.').map((x) => parseInt(x, 10) || 0)
  const pa = core(a)
  const pb = core(b)
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (d !== 0) return d > 0 ? 1 : -1
  }
  const aPre = a.includes('-')
  const bPre = b.includes('-')
  if (aPre && !bPre) return -1
  if (!aPre && bPre) return 1
  return 0
}

export const AGENTS: AgentKind[] = ['claude', 'codex']

function emptyInfo(agent: AgentKind): VersionInfo {
  return { agent, packageName: AGENT_PACKAGES[agent], localVersion: null, latestVersion: null, updateAvailable: false, error: null, checkedAt: 0 }
}

export class VersionManager {
  private cache: Partial<Record<AgentKind, VersionInfo>> = {}
  private upgrading = new Set<AgentKind>()

  constructor(private deps: VersionDeps = defaultVersionDeps()) {}

  private now(): number {
    return this.deps.now ? this.deps.now() : Date.now()
  }

  getCached(): VersionInfo[] {
    return AGENTS.map((a) => this.cache[a] ?? emptyInfo(a))
  }

  async getLocal(agent: AgentKind): Promise<string | null> {
    try {
      const r = await this.deps.exec(agent, ['--version'], 10_000)
      return parseLocalVersion(`${r.stdout}\n${r.stderr}`)
    } catch {
      return null
    }
  }

  async check(agent: AgentKind): Promise<VersionInfo> {
    const local = await this.getLocal(agent)
    let latest: string | null = null
    let error: string | null = null
    try {
      const r = await this.deps.exec('npm', ['view', AGENT_PACKAGES[agent], 'version'], 10_000)
      const v = r.stdout.trim().split(/\s+/).pop() ?? ''
      if (/^\d+\.\d+\.\d+/.test(v)) latest = v
      else error = '无法解析 npm 版本输出'
    } catch (e) {
      error = e instanceof Error ? e.message : String(e)
    }
    const info: VersionInfo = {
      agent,
      packageName: AGENT_PACKAGES[agent],
      localVersion: local,
      latestVersion: latest,
      updateAvailable: !!local && !!latest && compareSemver(latest, local) > 0,
      error,
      checkedAt: this.now()
    }
    this.cache[agent] = info
    return info
  }

  async checkAll(): Promise<VersionInfo[]> {
    return Promise.all(AGENTS.map((a) => this.check(a)))
  }

  async upgrade(agent: AgentKind, onChunk: (chunk: string) => void): Promise<{ ok: boolean; error?: string }> {
    if (this.upgrading.has(agent)) return { ok: false, error: '该组件正在升级中' }
    this.upgrading.add(agent)
    try {
      const r = await this.deps.runStream('npm', ['i', '-g', `${AGENT_PACKAGES[agent]}@latest`], onChunk)
      if (r.code !== 0) {
        return { ok: false, error: r.output.trim().split('\n').slice(-5).join('\n') || `npm 退出码 ${r.code}` }
      }
      const fresh = await this.check(agent)
      if (!fresh.localVersion) return { ok: false, error: '升级命令已执行，但无法读取新版本号' }
      return { ok: true }
    } finally {
      this.upgrading.delete(agent)
    }
  }
}
```

- [ ] **步骤 4：运行测试验证通过**

运行：`npx vitest run tests/unit/versionManager.test.ts`
预期：全部 PASS。

> 实现修订（质量审查后）：`defaultVersionDeps` 不使用 `shell: true`，统一经 `buildSpawnSpec` 直连可执行入口；`exec`/`runStream` 支持超时与 `AbortSignal`，超时/取消时用 `taskkill /PID <pid> /T /F`（Windows）清理进程树；`runStream` 输出仅保留尾部 256KB、`onChunk` 异常隔离、统一 settle 一次。`VersionManager` 对 agent 做运行时白名单校验，新增 `cancel(agent)` / `dispose()`；`check` 与 `npm view` 并行并用 `epoch/checkSeq` 防止旧结果覆盖升级后的缓存；`upgrade` 成功直接读本地版本刷新缓存（不依赖 `npm view`），失败输出过滤堆栈/日志路径、脱敏并限长；`compareSemver`/`parseLocalVersion`/npm 输出解析补强（前导 v、预发布、构建元数据、带引号输出）。测试补齐非法 agent、并发升级/检查、取消与 dispose、错误文案与解析边界。

- [ ] **步骤 5：Commit**

```bash
git add src/main/version/versionManager.ts tests/unit/versionManager.test.ts
git commit -m "feat: 实现 CLI 版本检查与一键升级

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

## 任务 15：cc-switch「设为默认」写回

> **根据 `docs/superpowers/verification-notes.md` §3 的修正（实现前必读）：**
> 1. 真实 live 写回是「合并」而非整文件替换：`~/.claude/settings.json` 含 CLI/用户写入的 `autoMode`、`modelSettings` 等未知顶层键，写回时只能替换 `env`（以及 provider 提供的键），必须保留未知顶层键；写前备份。
> 2. `~/.codex/config.toml` 里有 provider config 不包含的内容：用户段（`[projects.*]`、`[tui]`、`[windows]`、`[mcp_servers.*]`）、`approval_policy` / `sandbox_mode` 等顶层键，以及 `[model_providers.custom]` 里的 `experimental_bearer_token`；且当前没有 `~/.codex/auth.json`。写回时**不能**用 provider config 整文件覆盖，而应合并：以 provider config 为基础更新它声明的顶层键与表，同时保留现有文件中 provider 未声明的顶层键、表与表内未知键（如 `experimental_bearer_token`、`projects.*`、`[mcp_servers.*]`）；若 provider `auth.OPENAI_API_KEY` 存在且现有文件使用 `experimental_bearer_token`，同步更新该值；`modelCatalog` 仍写 `cc-switch-model-catalog.json`；只有在无法判断时再写 `auth.json`。
> 3. `cc-switch.db` 的 `settings` 表存在 `common_config_claude`（JSON）、`common_config_codex`（TOML）；本任务默认**不**注入它们（保持现有文件里已有的内容），除非任务实施时实测一次真实 cc-switch 切换证明 cc-switch 会合并它们——改前先 `git`/文件备份，实测结论追加到 `verification-notes.md`。
> 4. 实现 `mergeCodexConfig(existingToml, providerConfig)` 纯函数并单测：输入现有 config.toml（含 `[projects.'c:\demo']`、`[model_providers.custom]` 内 `experimental_bearer_token`、`[mcp_servers.rea]`）与 provider config，断言结果包含 provider 的 `model`/`[model_providers.custom]` 字段，同时保留用户段、未知顶层键与 `experimental_bearer_token`。测试 fixture 相应更新。
> 5. 备注：provider 主键是 `id + app_type`，更新 `is_current` 时已按 `app_type` 限定，保持不变。

**文件：**
- 创建：`src/main/config/ccSwitchWriter.ts`
- 测试：`tests/unit/ccSwitchWriter.test.ts`

- [ ] **步骤 1：编写失败的测试**

`tests/unit/ccSwitchWriter.test.ts`：

```ts
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, describe, expect, it } from 'vitest'
import { backupFiles, restoreBackups, setDefaultProvider } from '../../src/main/config/ccSwitchWriter'
import { readProviderSnapshot } from '../../src/main/config/ccSwitch'

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ccw-'))
  dirs.push(root)
  const ccDir = path.join(root, 'cc-switch')
  const home = path.join(root, 'home')
  const backupRoot = path.join(root, 'backups')
  fs.mkdirSync(ccDir, { recursive: true })
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true })
  fs.writeFileSync(path.join(home, '.claude', 'settings.json'), JSON.stringify({ env: { OLD: '1' }, autoMode: true }))
  const db = new Database(path.join(ccDir, 'cc-switch.db'))
  db.exec(`CREATE TABLE providers (id TEXT, app_type TEXT, name TEXT, settings_config TEXT, website_url TEXT, category TEXT, notes TEXT, cost_multiplier TEXT, is_current INTEGER)
           CREATE TABLE provider_endpoints (provider_id TEXT, app_type TEXT, url TEXT)`)
  const ins = db.prepare('INSERT INTO providers VALUES (?,?,?,?,?,?,?,?,?)')
  ins.run('c1', 'claude', 'one', JSON.stringify({ env: { ANTHROPIC_BASE_URL: 'https://one', ANTHROPIC_AUTH_TOKEN: 'k1' } }), null, null, null, '1', 1)
  ins.run('c2', 'claude', 'two', JSON.stringify({ env: { ANTHROPIC_BASE_URL: 'https://two', ANTHROPIC_AUTH_TOKEN: 'k2', ANTHROPIC_MODEL: 'm2' } }), null, null, null, '2', 0)
  ins.run('x1', 'codex', 'xone', JSON.stringify({ auth: { OPENAI_API_KEY: 'sk-x' }, config: 'model = "m1"\n', modelCatalog: { models: [] } }), null, null, null, '1', 1)
  ins.run('x2', 'codex', 'xtwo', JSON.stringify({ auth: { OPENAI_API_KEY: 'sk-y' }, config: 'model = "m2"\n', modelCatalog: { models: [{ model: 'm2' }] } }), null, null, null, '1', 0)
  db.close()
  fs.writeFileSync(path.join(ccDir, 'settings.json'), JSON.stringify({ currentProviderClaude: 'c1', currentProviderCodex: 'x1', language: 'zh' }))
  return { root, ccDir, home, backupRoot }
}

describe('ccSwitchWriter', () => {
  it('switches claude default, backs up and verifies', () => {
    const { ccDir, home, backupRoot } = setup()
    const r = setDefaultProvider({ ccSwitchDir: ccDir, agent: 'claude', providerId: 'c2', backupRoot, homeDir: home, now: 1234 })
    expect(r.ok).toBe(true)
    const snap = readProviderSnapshot(ccDir, 1)
    expect(snap.defaults.claude).toBe('c2')
    expect(snap.providers.find((p) => p.id === 'c2')?.isCurrent).toBe(true)
    expect(snap.providers.find((p) => p.id === 'c1')?.isCurrent).toBe(false)
    const claude = JSON.parse(fs.readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8'))
    expect(claude.env.ANTHROPIC_BASE_URL).toBe('https://two')
    expect(claude.env.ANTHROPIC_MODEL).toBe('m2')
    expect(claude.autoMode).toBe(true)
    const ccSettings = JSON.parse(fs.readFileSync(path.join(ccDir, 'settings.json'), 'utf8'))
    expect(ccSettings.currentProviderClaude).toBe('c2')
    expect(ccSettings.language).toBe('zh')
    expect(fs.existsSync(path.join(backupRoot, 'ccswitch-1234', 'claude-settings.json'))).toBe(true)
  })

  it('switches codex default and writes config, auth and catalog', () => {
    const { ccDir, home, backupRoot } = setup()
    const r = setDefaultProvider({ ccSwitchDir: ccDir, agent: 'codex', providerId: 'x2', backupRoot, homeDir: home, now: 5 })
    expect(r.ok).toBe(true)
    expect(fs.readFileSync(path.join(home, '.codex', 'config.toml'), 'utf8')).toContain('model = "m2"')
    expect(JSON.parse(fs.readFileSync(path.join(home, '.codex', 'auth.json'), 'utf8'))).toEqual({ OPENAI_API_KEY: 'sk-y' })
    expect(JSON.parse(fs.readFileSync(path.join(home, '.codex', 'cc-switch-model-catalog.json'), 'utf8'))).toEqual({ models: [{ model: 'm2' }] })
  })

  it('refuses unknown provider and running cc-switch', () => {
    const { ccDir, home, backupRoot } = setup()
    expect(setDefaultProvider({ ccSwitchDir: ccDir, agent: 'claude', providerId: 'nope', backupRoot, homeDir: home }).ok).toBe(false)
    expect(setDefaultProvider({ ccSwitchDir: ccDir, agent: 'claude', providerId: 'c2', backupRoot, homeDir: home, assertNotRunning: () => 'cc-switch 正在运行' }).ok).toBe(false)
  })

  it('backup and restore round-trip', () => {
    const { root } = setup()
    const file = path.join(root, 'a.txt')
    fs.writeFileSync(file, 'orig')
    const backup = backupFiles([{ name: 'a.txt', path: file }], path.join(root, 'bk'), 1)
    fs.writeFileSync(file, 'changed')
    restoreBackups(backup)
    expect(fs.readFileSync(file, 'utf8')).toBe('orig')
  })
})
```

- [ ] **步骤 2：运行测试验证失败**

运行：`npx vitest run tests/unit/ccSwitchWriter.test.ts`
预期：FAIL，模块不存在。

- [ ] **步骤 3：实现写回**

`src/main/config/ccSwitchWriter.ts`：

```ts
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { readProviderSnapshot } from './ccSwitch'
import type { AgentKind } from '../../shared/types'

export interface BackupResult {
  dir: string
  files: { name: string; original: string; existed: boolean }[]
}

export function backupFiles(files: { name: string; path: string }[], backupRoot: string, now: number): BackupResult {
  const dir = path.join(backupRoot, `ccswitch-${now}`)
  fs.mkdirSync(dir, { recursive: true })
  const entries: BackupResult['files'] = []
  for (const f of files) {
    const existed = fs.existsSync(f.path)
    if (existed) fs.copyFileSync(f.path, path.join(dir, f.name))
    entries.push({ name: f.name, original: f.path, existed })
  }
  return { dir, files: entries }
}

export function restoreBackups(backup: BackupResult): void {
  for (const f of backup.files) {
    const copy = path.join(backup.dir, f.name)
    try {
      if (f.existed && fs.existsSync(copy)) fs.copyFileSync(copy, f.original)
      else if (!f.existed && fs.existsSync(f.original)) fs.unlinkSync(f.original)
    } catch {
      // best effort
    }
  }
}

function readJson(file: string, fallback: Record<string, unknown>): Record<string, any> {
  if (!fs.existsSync(file)) return fallback
  const raw = fs.readFileSync(file, 'utf8')
  if (!raw.trim()) return fallback
  return JSON.parse(raw)
}

export interface SetDefaultOptions {
  ccSwitchDir: string
  agent: AgentKind
  providerId: string
  backupRoot: string
  homeDir?: string
  now?: number
  assertNotRunning?: () => string | null
}

export function setDefaultProvider(opts: SetDefaultOptions): { ok: boolean; error?: string; backupDir?: string } {
  const home = opts.homeDir ?? os.homedir()
  const now = opts.now ?? Date.now()
  if (opts.assertNotRunning) {
    const busy = opts.assertNotRunning()
    if (busy) return { ok: false, error: busy }
  }
  let provider
  try {
    const snapshot = readProviderSnapshot(opts.ccSwitchDir, now)
    provider = snapshot.providers.find((p) => p.appType === opts.agent && p.id === opts.providerId)
  } catch (e) {
    return { ok: false, error: `读取 cc-switch 失败：${e instanceof Error ? e.message : String(e)}` }
  }
  if (!provider) return { ok: false, error: '未找到对应的 provider' }

  const ccDb = path.join(opts.ccSwitchDir, 'cc-switch.db')
  const ccSettingsFile = path.join(opts.ccSwitchDir, 'settings.json')
  const claudeSettings = path.join(home, '.claude', 'settings.json')
  const codexConfig = path.join(home, '.codex', 'config.toml')
  const codexAuth = path.join(home, '.codex', 'auth.json')
  const codexCatalog = path.join(home, '.codex', 'cc-switch-model-catalog.json')

  const backup = backupFiles(
    [
      { name: 'cc-switch.db', path: ccDb },
      { name: 'cc-switch-settings.json', path: ccSettingsFile },
      { name: 'claude-settings.json', path: claudeSettings },
      { name: 'codex-config.toml', path: codexConfig },
      { name: 'codex-auth.json', path: codexAuth },
      { name: 'codex-model-catalog.json', path: codexCatalog }
    ],
    opts.backupRoot,
    now
  )
  try {
    const db = new Database(ccDb)
    try {
      db.transaction(() => {
        db.prepare('UPDATE providers SET is_current = CASE WHEN id = ? THEN 1 ELSE 0 END WHERE app_type = ?').run(opts.providerId, opts.agent)
      })()
    } finally {
      db.close()
    }

    const ccSettings = readJson(ccSettingsFile, {})
    ccSettings[opts.agent === 'claude' ? 'currentProviderClaude' : 'currentProviderCodex'] = opts.providerId
    fs.writeFileSync(ccSettingsFile, JSON.stringify(ccSettings, null, 2))

    const cfg = provider.settingsConfig
    if (opts.agent === 'claude') {
      const existing = readJson(claudeSettings, {})
      const env = (cfg.env as Record<string, unknown>) ?? {}
      const next = { ...existing, ...cfg, env: { ...env } }
      fs.mkdirSync(path.dirname(claudeSettings), { recursive: true })
      fs.writeFileSync(claudeSettings, JSON.stringify(next, null, 2))
    } else {
      const toml = typeof cfg.config === 'string' ? cfg.config : ''
      fs.mkdirSync(path.dirname(codexConfig), { recursive: true })
      fs.writeFileSync(codexConfig, toml)
      if (cfg.modelCatalog) fs.writeFileSync(codexCatalog, JSON.stringify(cfg.modelCatalog, null, 2))
      const auth = (cfg.auth ?? {}) as Record<string, unknown>
      if (Object.keys(auth).length > 0) fs.writeFileSync(codexAuth, JSON.stringify(auth, null, 2))
    }

    const check = readProviderSnapshot(opts.ccSwitchDir, now)
    const ok = check.defaults[opts.agent] === opts.providerId && (check.providers.find((p) => p.id === opts.providerId)?.isCurrent ?? false)
    if (!ok) throw new Error('写回校验失败')
    return { ok: true, backupDir: backup.dir }
  } catch (e) {
    restoreBackups(backup)
    return { ok: false, error: `设为默认失败，已恢复原配置：${e instanceof Error ? e.message : String(e)}`, backupDir: backup.dir }
  }
}
```

- [ ] **步骤 4：运行测试验证通过**

运行：`npx vitest run tests/unit/ccSwitchWriter.test.ts`
预期：全部 PASS。

> 注意：规格 §14 第 3 项验证完成后，若实测 cc-switch 写盘内容与本实现（`env` 整体替换、`config.toml` 原样写入）不同，须在此处按实测结果调整并更新测试。`assertNotRunning` 在任务 16 的 IPC 层接入（Windows 下用 `tasklist` 检查 `cc-switch` 进程；实现一个 `isCcSwitchRunning()`：执行 `tasklist /FI "IMAGENAME eq cc-switch.exe" /NH`，输出包含 `cc-switch` 则返回“请先关闭 cc-switch 再操作”）。
>
> 实现修订（质量审查后）：`mergeCodexConfig` 不再手写 TOML 解析，改用 `smol-toml` 的 `parse`/`stringify` 做深度合并（plain object 递归合并，数组/标量替换，保留未知顶层键、用户段与表内未知键；写入前重新 parse 复核合法性；幂等）；bearer 判定基于合并后目标表是否含 `experimental_bearer_token`。非 bearer 路径写 `auth.json` 前先与既有内容合并（保留 `tokens` 等未知键），bearerUpdated 时不写 auth。备份包含 `cc-switch.db` 的 `-wal`/`-shm` sidecar，恢复按 db→wal→shm 覆盖/删除；写库 `{ fileMustExist: true, timeout: 5000 }`；备份目录冲突时递增后缀、POSIX 收紧权限；`restoreBackups` 返回失败列表，失败列表非空时错误文案如实提示“已恢复部分文件”。catalog 存在时统一将顶层 `model_catalog_json` 设为 `cc-switch-model-catalog.json` 并写文件，不存在且指向该托管文件时移除键与旧文件。写后校验额外直查 DB `is_current`。`mergeClaudeSettings` 对非 env 的 plain object 做深度合并，`env` 整体替换。

- [ ] **步骤 5：Commit**

```bash
git add src/main/config/ccSwitchWriter.ts tests/unit/ccSwitchWriter.test.ts
git commit -m "feat: 实现 cc-switch 设为默认写回与备份恢复

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

## 任务 16：Electron 外壳、IPC、托盘与主进程接线

**文件：**
- 创建：`src/main/appContext.ts`、`src/main/ipc.ts`、`src/main/tray.ts`
- 修改：`src/main/index.ts`（整体替换）、`src/preload/index.ts`（整体替换）、`src/preload/index.d.ts`（整体替换）

- [ ] **步骤 1：创建上下文与 IPC 层**

`src/main/appContext.ts`：

```ts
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
  updateTray(): void
}
```

`src/main/ipc.ts`：

```ts
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { app, dialog, ipcMain, shell } from 'electron'
import { IPC } from '../shared/ipc'
import type { AppSettings, NewTaskInput, WebhookConfig } from '../shared/types'
import { listAlerts, markAlertRead, markAllAlertsRead } from './db/alertRepo'
import { getDailyTotals, dayKey } from './db/usageRepo'
import { sendWebhook } from './alerts/webhook'
import { setDefaultProvider } from './config/ccSwitchWriter'
import { redactSnapshot } from './config/ccSwitch'
import type { AppContext } from './appContext'

function isCcSwitchRunning(): boolean {
  try {
    if (process.platform !== 'win32') return false
    const out = execFileSync('tasklist', ['/FI', 'IMAGENAME eq cc-switch.exe', '/NH'], { encoding: 'utf8' })
    return out.toLowerCase().includes('cc-switch')
  } catch {
    return false
  }
}

function getNpmRegistry(): string {
  try {
    return execFileSync('npm', ['config', 'get', 'registry'], { encoding: 'utf8', shell: true, timeout: 5000 }).trim()
  } catch {
    return 'unknown'
  }
}

export function registerIpc(ctx: AppContext): void {
  const { db, taskService, versions } = ctx

  ipcMain.handle(IPC.tasksList, () => taskService.listTaskViews())
  ipcMain.handle(IPC.tasksCreate, (_e, inputs: NewTaskInput[]) => taskService.createTasks(inputs))
  ipcMain.handle(IPC.tasksInterrupt, (_e, id: string) => taskService.interruptTask(id))
  ipcMain.handle(IPC.tasksCancelQueued, (_e, id: string) => taskService.cancelQueued(id))
  ipcMain.handle(IPC.tasksResume, (_e, id: string, prompt?: string) => taskService.resumeTask(id, prompt))
  ipcMain.handle(IPC.tasksRename, (_e, id: string, title: string) => taskService.renameTask(id, title))
  ipcMain.handle(IPC.tasksArchive, (_e, id: string, archived: boolean) => taskService.archiveTask(id, archived))
  ipcMain.handle(IPC.tasksDelete, (_e, id: string) => taskService.deleteTask(id))
  ipcMain.handle(IPC.tasksReorderQueue, (_e, ids: string[]) => taskService.reorderQueue(ids))
  ipcMain.handle(IPC.tasksHistory, (_e, id: string) => taskService.getTerminalHistory(id))
  ipcMain.handle(IPC.tasksOpenLog, (_e, id: string) => {
    shell.showItemInFolder(taskService.logFilePath(id))
  })
  ipcMain.on(IPC.terminalWrite, (_e, id: string, data: string) => taskService.writeTerminal(id, data))
  ipcMain.on(IPC.terminalResize, (_e, id: string, cols: number, rows: number) => taskService.resizeTerminal(id, cols, rows))
  ipcMain.handle(IPC.dailyTotals, () => getDailyTotals(db, dayKey(Date.now())))

  ipcMain.handle(IPC.providersGet, () => redactSnapshot(taskService.getSnapshot()))
  ipcMain.handle(IPC.providersRefresh, () => taskService.refreshProviders())
  ipcMain.handle(IPC.providersSetDefault, (_e, agent: 'claude' | 'codex', providerId: string) => {
    const r = setDefaultProvider({
      ccSwitchDir: ctx.paths.ccSwitchDir,
      agent,
      providerId,
      backupRoot: path.join(ctx.paths.appData, 'backups'),
      homeDir: ctx.paths.homeDir,
      assertNotRunning: () => (isCcSwitchRunning() ? '请先关闭 cc-switch 再操作' : null)
    })
    if (r.ok) taskService.refreshProviders()
    return r
  })

  ipcMain.handle(IPC.settingsGet, () => taskService.getSettings())
  ipcMain.handle(IPC.settingsSave, (_e, s: AppSettings) => {
    const saved = taskService.saveSettings(s)
    app.setLoginItemSettings({ openAtLogin: saved.launchOnStartup })
    return saved
  })

  ipcMain.handle(IPC.alertsList, () => listAlerts(db, 200))
  ipcMain.handle(IPC.alertsMarkRead, (_e, id: number) => {
    markAlertRead(db, id)
    ctx.updateTray()
    ctx.emit({ type: 'alerts-changed' })
  })
  ipcMain.handle(IPC.alertsMarkAllRead, () => {
    markAllAlertsRead(db)
    ctx.updateTray()
    ctx.emit({ type: 'alerts-changed' })
  })
  ipcMain.handle(IPC.webhookTest, async (_e, cfg: WebhookConfig) =>
    sendWebhook(cfg, { title: '[测试] Agent Panel Webhook 测试', body: '这是一条来自 Agent Panel 的测试消息。', level: 'normal' })
  )

  ipcMain.handle(IPC.versionsGet, () => versions.getCached())
  ipcMain.handle(IPC.versionsCheck, async () => {
    const list = await versions.checkAll()
    ctx.emit({ type: 'versions-changed', versions: list })
    return list
  })
  ipcMain.handle(IPC.versionsUpgrade, async (_e, agent: 'claude' | 'codex') => {
    const r = await versions.upgrade(agent, (chunk) => ctx.emit({ type: 'upgrade-output', agent, chunk }))
    ctx.emit({ type: 'upgrade-done', agent, ok: r.ok, error: r.error })
    const list = await versions.checkAll()
    ctx.emit({ type: 'versions-changed', versions: list })
    return r
  })

  ipcMain.handle(IPC.appInfo, () => ({
    paths: ctx.paths,
    hookUrl: ctx.hookServer.url,
    hooksMode: taskService.getSettings().claudeHooksMode,
    registry: getNpmRegistry()
  }))
  ipcMain.handle(IPC.pickDirectory, async () => {
    const w = ctx.getWindow()
    const options = { properties: ['openDirectory' as const] }
    const r = w ? await dialog.showOpenDialog(w, options) : await dialog.showOpenDialog(options)
    return r.canceled ? null : (r.filePaths[0] ?? null)
  })
  ipcMain.handle(IPC.revealPath, (_e, p: string) => {
    shell.showItemInFolder(p)
  })
}
```

- [ ] **步骤 2：创建托盘与主进程入口**

`src/main/tray.ts`：

```ts
import { app, Menu, nativeImage, Tray } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import type { AppContext } from './appContext'

export function createTray(ctx: AppContext, showWindow: () => void, quitApp: () => void): Tray {
  const base = app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), 'resources')
  const iconPath = path.join(base, 'tray.png')
  const icon = fs.existsSync(iconPath) ? nativeImage.createFromPath(iconPath) : nativeImage.createEmpty()
  const tray = new Tray(icon)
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
```

`src/main/index.ts`（整体替换）：

```ts
import { app, BrowserWindow, nativeImage, Notification, Tray } from 'electron'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { AppContext } from './appContext'
import { openDb } from './db/db'
import { listTasks } from './db/taskRepo'
import { unreadAlertCount } from './db/alertRepo'
import { HookServer } from './monitor/hookServer'
import { TaskService } from './queue/taskService'
import { VersionManager } from './version/versionManager'
import { ALERT_TITLES } from './alerts/alertService'
import { sendWebhook } from './alerts/webhook'
import { ensureGlobalClaudeHooks } from './sessions/hooksSettings'
import { registerIpc } from './ipc'
import { createTray } from './tray'
import type { PanelEvent } from '../shared/ipc'
import type { Alert, AlertLevel, Task } from '../shared/types'

let mainWindow: BrowserWindow | null = null
let tray: Tray | null = null
let quitting = false
let ctx: AppContext | null = null

if (!app.requestSingleInstanceLock()) {
  app.quit()
}

app.on('second-instance', () => showWindow())

function showWindow(): void {
  if (!mainWindow) createWindow()
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.show()
    mainWindow.focus()
  }
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1280,
    minHeight: 800,
    backgroundColor: '#0d1117',
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  })
  mainWindow.on('close', (e) => {
    const closeToTray = ctx?.taskService.getSettings().closeToTray ?? true
    if (!quitting && closeToTray) {
      e.preventDefault()
      mainWindow?.hide()
    }
  })
  mainWindow.on('closed', () => {
    mainWindow = null
  })
  if (process.env.ELECTRON_RENDERER_URL) void mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'))
}

function emit(e: PanelEvent): void {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('panel:event', e)
}

function updateTray(): void {
  if (!tray || !ctx) return
  const tasks = listTasks(ctx.db)
  const running = tasks.filter((t) => t.status === 'running').length
  const waiting = tasks.filter((t) => t.status === 'waiting_permission').length
  const unread = unreadAlertCount(ctx.db)
  tray.setToolTip(`Agent Panel — 运行中 ${running} · 待确认 ${waiting} · 未读告警 ${unread}`)
  const base = app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), 'resources')
  const p = path.join(base, unread > 0 ? 'tray-alert.png' : 'tray.png')
  if (fs.existsSync(p)) tray.setImage(nativeImage.createFromPath(p))
}

app.whenReady().then(async () => {
  const appData = app.getPath('userData')
  fs.mkdirSync(appData, { recursive: true })
  const dbFile = path.join(appData, 'panel.db')
  const db = openDb(dbFile)
  const homeDir = os.homedir()
  const resourcesDir = app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), 'resources')
  const paths = {
    appData,
    dbFile,
    hookReporterPath: path.join(resourcesDir, 'hook-reporter.cjs'),
    pricingFallbackPath: path.join(resourcesDir, 'pricing-fallback.json'),
    ccSwitchDir: path.join(homeDir, '.cc-switch'),
    homeDir
  }

  let taskService!: TaskService
  const hookServer = new HookServer((msg) => taskService.handleHook(msg))
  await hookServer.start()

  const notifier = {
    toast: (alert: Alert, task: Task) => {
      if (!Notification.isSupported()) return
      const n = new Notification({ title: `【${ALERT_TITLES[alert.type]}】${task.title}`, body: alert.message })
      n.on('click', () => {
        showWindow()
        emit({ type: 'open-task', taskId: task.id })
      })
      n.show()
    },
    trayUpdate: () => updateTray(),
    sound: (level: AlertLevel) => emit({ type: 'play-sound', sound: level === 'strong' ? 'strong' : 'normal' }),
    webhook: (cfg: import('../shared/types').WebhookConfig, msg: import('./alerts/webhook').WebhookMessage) => sendWebhook(cfg, msg)
  }

  taskService = new TaskService({
    db,
    appData,
    hookReporterPath: paths.hookReporterPath,
    pricingFallbackPath: paths.pricingFallbackPath,
    ccSwitchDir: paths.ccSwitchDir,
    hookUrl: hookServer.url,
    hookToken: hookServer.token,
    notifier,
    emit
  })
  const versions = new VersionManager()
  ctx = { db, taskService, versions, paths, hookServer, emit, getWindow: () => mainWindow, updateTray }

  if (taskService.getSettings().claudeHooksMode === 'global') {
    ensureGlobalClaudeHooks(path.join(homeDir, '.claude', 'settings.json'), paths.hookReporterPath, path.join(appData, 'backups'))
  }
  taskService.recoverOnStartup()
  registerIpc(ctx)
  createWindow()
  tray = createTray(ctx, showWindow, () => app.quit())
  updateTray()

  setInterval(() => taskService.poll(), 500)
  setInterval(() => taskService.tickAlerts(), 30_000)
  const checkVersions = async () => {
    const list = await versions.checkAll()
    emit({ type: 'versions-changed', versions: list })
  }
  void checkVersions()
  setInterval(() => void checkVersions(), 24 * 60 * 60 * 1000)
})

app.on('before-quit', () => {
  quitting = true
  try {
    ctx?.taskService.shutdown()
  } catch {
    // ignore
  }
})

app.on('window-all-closed', () => {
  const closeToTray = ctx?.taskService.getSettings().closeToTray ?? true
  if (quitting || !closeToTray) app.quit()
})
```

- [ ] **步骤 3：实现 preload 桥**

`src/preload/index.ts`（整体替换）：

```ts
import { contextBridge, ipcRenderer } from 'electron'
import { IPC } from '../shared/ipc'
import type { PanelEvent } from '../shared/ipc'
import type { AgentKind, Alert, AppInfo, AppSettings, DailyTotals, NewTaskInput, ProviderSnapshot, Task, TaskView, VersionInfo, WebhookConfig } from '../shared/types'

const invoke = ipcRenderer.invoke.bind(ipcRenderer)

const api = {
  listTasks: (): Promise<TaskView[]> => invoke(IPC.tasksList),
  createTasks: (inputs: NewTaskInput[]): Promise<Task[]> => invoke(IPC.tasksCreate, inputs),
  interruptTask: (id: string): Promise<void> => invoke(IPC.tasksInterrupt, id),
  cancelQueuedTask: (id: string): Promise<void> => invoke(IPC.tasksCancelQueued, id),
  resumeTask: (id: string, prompt?: string): Promise<Task | null> => invoke(IPC.tasksResume, id, prompt),
  renameTask: (id: string, title: string): Promise<void> => invoke(IPC.tasksRename, id, title),
  archiveTask: (id: string, archived: boolean): Promise<void> => invoke(IPC.tasksArchive, id, archived),
  deleteTask: (id: string): Promise<void> => invoke(IPC.tasksDelete, id),
  reorderQueue: (ids: string[]): Promise<void> => invoke(IPC.tasksReorderQueue, ids),
  terminalHistory: (id: string): Promise<string> => invoke(IPC.tasksHistory, id),
  openLog: (id: string): Promise<void> => invoke(IPC.tasksOpenLog, id),
  getDailyTotals: (): Promise<DailyTotals> => invoke(IPC.dailyTotals),
  writeTerminal: (id: string, data: string): void => ipcRenderer.send(IPC.terminalWrite, id, data),
  resizeTerminal: (id: string, cols: number, rows: number): void => ipcRenderer.send(IPC.terminalResize, id, cols, rows),
  getProviders: (): Promise<ProviderSnapshot> => invoke(IPC.providersGet),
  refreshProviders: (): Promise<ProviderSnapshot> => invoke(IPC.providersRefresh),
  setDefaultProvider: (agent: AgentKind, providerId: string): Promise<{ ok: boolean; error?: string }> => invoke(IPC.providersSetDefault, agent, providerId),
  getSettings: (): Promise<AppSettings> => invoke(IPC.settingsGet),
  saveSettings: (s: AppSettings): Promise<AppSettings> => invoke(IPC.settingsSave, s),
  listAlerts: (): Promise<Alert[]> => invoke(IPC.alertsList),
  markAlertRead: (id: number): Promise<void> => invoke(IPC.alertsMarkRead, id),
  markAllAlertsRead: (): Promise<void> => invoke(IPC.alertsMarkAllRead),
  testWebhook: (cfg: WebhookConfig): Promise<{ ok: boolean; error?: string }> => invoke(IPC.webhookTest, cfg),
  getVersions: (): Promise<VersionInfo[]> => invoke(IPC.versionsGet),
  checkVersions: (): Promise<VersionInfo[]> => invoke(IPC.versionsCheck),
  upgradeAgent: (agent: AgentKind): Promise<{ ok: boolean; error?: string }> => invoke(IPC.versionsUpgrade, agent),
  appInfo: (): Promise<AppInfo> => invoke(IPC.appInfo),
  pickDirectory: (): Promise<string | null> => invoke(IPC.pickDirectory),
  revealPath: (p: string): Promise<void> => invoke(IPC.revealPath, p),
  onEvent: (cb: (e: PanelEvent) => void): (() => void) => {
    const listener = (_: unknown, e: PanelEvent): void => cb(e)
    ipcRenderer.on('panel:event', listener)
    return () => ipcRenderer.removeListener('panel:event', listener)
  }
}

export type PanelApi = typeof api

contextBridge.exposeInMainWorld('panel', api)
```

`src/preload/index.d.ts`（整体替换）：

```ts
import type { PanelApi } from './index'

declare global {
  interface Window {
    panel: PanelApi
  }
}

export {}
```

- [ ] **步骤 4：验证类型检查与构建**

运行：`npm run typecheck && npm run build && npm test`
预期：均通过。

> 实现修订（质量审查后）：主进程新增纯函数校验模块 `src/main/validation.ts`：`sanitizeSettings`（以既有设置与默认值为底合并校验：`maxConcurrent` 夹紧 1..20、枚举/布尔/数值/渠道/webhook 校验，`recentWorkdirs` 始终保留主进程侧值防渲染层旧值覆盖）、`validateTaskInputs`（数组/条目/agent/长度上限校验并规范化 trim）、`isSafeId`/`isSafeProviderId`/`sanitizeWebhookConfig`/`isValidTerminalData`；`TaskService.saveSettings` 存/发合并后设置；`ipc.ts` 对任务创建、终端写入（≤256KB）、各 id、告警 id、webhook 配置、providerId 做边界校验，设置保存切换到 global 钩子模式时尝试 `ensureGlobalClaudeHooks`（失败仅记录）。`AlertService` 增加 `onChange` 回调，插入告警与 webhook 结果写回时广播 `alerts-changed`（实时刷新 UI）；`alertsMarkRead` 不再重复 `updateTray`。`index.ts`：`AppInfo.nodeAvailable`、`loadURL/loadFile` 失败提示、`uncaughtException/unhandledRejection` 记录、timer 回调隔离、`recoverOnStartup` 移到窗口/托盘创建后、`emit` 对 `new-task/open-task/play-sound` 在渲染层未就绪时缓冲并在 did-finish-load 冲刷、`close` 仅在托盘存在时隐藏、`before-quit` 幂等并停止 HookServer/销毁托盘/关闭 DB、`updateTray` 用 SQL 聚合计数并缓存图标、`app.setAppUserModelId`、`sandbox: true`、tasklist 绝对路径、npm registry 缓存进行中 Promise、升级 busy/取消时不重复 checkAll。新增 `tests/unit/validation.test.ts` 与 alerts `onChange` 断言。

- [ ] **步骤 5：Commit**

```bash
git add src/main/appContext.ts src/main/ipc.ts src/main/tray.ts src/main/index.ts src/preload/index.ts src/preload/index.d.ts
git commit -m "feat: 接通 Electron 主进程、IPC 与托盘

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

## 任务 17：渲染层基础（数据订阅、顶栏、侧栏、终端组件、样式）

**文件：**
- 创建：`src/renderer/src/utils.ts`、`src/renderer/src/usePanelData.ts`、`src/renderer/src/components/TerminalPane.tsx`、`src/renderer/src/components/TopBar.tsx`、`src/renderer/src/components/Sidebar.tsx`、`src/renderer/src/styles.css`
- 修改：`src/renderer/src/main.tsx`

- [ ] **步骤 1：实现工具函数与数据订阅 hook**

`src/renderer/src/utils.ts`：

```ts
import type { TaskStatus, TaskView } from '../../shared/types'

export function fmtDuration(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m`
  return `${Math.floor(m / 60)}h${m % 60}m`
}

export function fmtTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`
  return String(n)
}

export function fmtCost(costUsd: number | null, unknown: boolean): string {
  if (unknown || costUsd === null) return '费用未知'
  if (costUsd > 0 && costUsd < 0.01) return `$${costUsd.toFixed(4)}`
  return `$${costUsd.toFixed(2)}`
}

export const STATUS_META: Record<TaskStatus, { label: string; color: string }> = {
  queued: { label: '排队中', color: '#8b949e' },
  running: { label: '运行中', color: '#3fb950' },
  waiting_permission: { label: '待确认', color: '#d29922' },
  idle: { label: '已完成', color: '#58a6ff' },
  closed: { label: '已结束', color: '#8b949e' },
  interrupted: { label: '已中断', color: '#f85149' },
  failed: { label: '失败', color: '#f85149' },
  cancelled: { label: '已取消', color: '#8b949e' }
}

export function taskElapsed(view: TaskView, now: number): number {
  const t = view.task
  if (!t.startedAt) return 0
  return Math.max(0, (t.endedAt ?? now) - t.startedAt)
}

export function totalTokens(usage: { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number } | null): number {
  if (!usage) return 0
  return usage.inputTokens + usage.outputTokens + usage.cacheReadTokens + usage.cacheWriteTokens
}

export function playBeep(kind: 'strong' | 'normal'): void {
  try {
    const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
    const ctx = new Ctor()
    const beep = (freq: number, start: number, dur: number): void => {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.frequency.value = freq
      osc.type = 'sine'
      gain.gain.setValueAtTime(0.08, ctx.currentTime + start)
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + start + dur)
      osc.connect(gain)
      gain.connect(ctx.destination)
      osc.start(ctx.currentTime + start)
      osc.stop(ctx.currentTime + start + dur)
    }
    if (kind === 'strong') {
      beep(880, 0, 0.15)
      beep(880, 0.2, 0.15)
    } else {
      beep(660, 0, 0.12)
    }
    setTimeout(() => void ctx.close(), 800)
  } catch {
    // 浏览器未允许音频时忽略
  }
}
```

`src/renderer/src/usePanelData.ts`：

```ts
import { useCallback, useEffect, useState } from 'react'
import type { Alert, AppInfo, AppSettings, DailyTotals, ProviderSnapshot, TaskView, VersionInfo } from '../../shared/types'

export interface PanelData {
  tasks: TaskView[]
  settings: AppSettings | null
  providers: ProviderSnapshot | null
  alerts: Alert[]
  versions: VersionInfo[]
  appInfo: AppInfo | null
  daily: DailyTotals | null
}

export function usePanelData(): PanelData {
  const [tasks, setTasks] = useState<TaskView[]>([])
  const [settings, setSettings] = useState<AppSettings | null>(null)
  const [providers, setProviders] = useState<ProviderSnapshot | null>(null)
  const [alerts, setAlerts] = useState<Alert[]>([])
  const [versions, setVersions] = useState<VersionInfo[]>([])
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null)
  const [daily, setDaily] = useState<DailyTotals | null>(null)

  const refreshTasks = useCallback(async () => {
    setTasks(await window.panel.listTasks())
    setDaily(await window.panel.getDailyTotals())
  }, [])
  const refreshAlerts = useCallback(async () => {
    setAlerts(await window.panel.listAlerts())
  }, [])

  useEffect(() => {
    void (async () => {
      setSettings(await window.panel.getSettings())
      setProviders(await window.panel.getProviders())
      setVersions(await window.panel.getVersions())
      setAppInfo(await window.panel.appInfo())
      await refreshTasks()
      await refreshAlerts()
    })()
    const off = window.panel.onEvent((e) => {
      switch (e.type) {
        case 'tasks-changed':
        case 'usage':
        case 'terminal-exit':
          void refreshTasks()
          break
        case 'progress':
          setTasks((prev) => prev.map((v) => (v.task.id === e.progress.taskId ? { ...v, progress: e.progress } : v)))
          break
        case 'alerts-changed':
          void refreshAlerts()
          break
        case 'settings-changed':
          setSettings(e.settings)
          break
        case 'providers-changed':
          setProviders(e.snapshot)
          break
        case 'versions-changed':
          setVersions(e.versions)
          break
        default:
          break
      }
    })
    return off
  }, [refreshTasks, refreshAlerts])

  return { tasks, settings, providers, alerts, versions, appInfo, daily }
}
```

- [ ] **步骤 2：实现终端组件**

`src/renderer/src/components/TerminalPane.tsx`：

```tsx
import { useEffect, useRef } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'

export function TerminalPane({ taskId, interactive }: { taskId: string; interactive: boolean }): JSX.Element {
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!ref.current) return
    const term = new Terminal({
      fontSize: 12,
      fontFamily: 'Consolas, "Cascadia Mono", "Courier New", monospace',
      theme: { background: '#0d1117', foreground: '#c9d1d9' },
      disableStdin: !interactive,
      scrollback: interactive ? 3000 : 500,
      convertEol: true
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(ref.current)
    const doFit = (): void => {
      try {
        fit.fit()
      } catch {
        // 容器尚未有尺寸
      }
    }
    doFit()
    const ro = new ResizeObserver(() => {
      doFit()
      if (interactive) window.panel.resizeTerminal(taskId, term.cols, term.rows)
    })
    ro.observe(ref.current)
    const inputSub = interactive ? term.onData((d) => window.panel.writeTerminal(taskId, d)) : null
    if (interactive) window.panel.resizeTerminal(taskId, term.cols, term.rows)

    let cancelled = false
    void window.panel.terminalHistory(taskId).then((h) => {
      if (!cancelled && h) term.write(h)
    })
    const off = window.panel.onEvent((e) => {
      if (e.type === 'terminal-data' && e.taskId === taskId) term.write(e.data)
    })
    return () => {
      cancelled = true
      off()
      inputSub?.dispose()
      ro.disconnect()
      term.dispose()
    }
  }, [taskId, interactive])

  return <div ref={ref} style={{ width: '100%', height: '100%', overflow: 'hidden' }} />
}
```

- [ ] **步骤 3：实现顶栏与侧栏**

`src/renderer/src/components/TopBar.tsx`：

```tsx
import type { DailyTotals } from '../../../shared/types'
import { fmtCost, fmtTokens } from '../utils'
import type { MouseEvent } from 'react'

export interface TopBarProps {
  running: number
  waiting: number
  queued: number
  daily: DailyTotals | null
  search: string
  onSearch: (v: string) => void
  onNewTask: () => void
  onOpenQueue: () => void
  onOpenSettings: () => void
  onOpenAlerts: () => void
  unreadAlerts: number
  updateAvailable: boolean
  onToggleSidebar: () => void
}

export function TopBar(p: TopBarProps): JSX.Element {
  const stop = (fn: () => void) => (e: MouseEvent) => {
    e.stopPropagation()
    fn()
  }
  return (
    <header className="topbar">
      <button className="btn icon" onClick={p.onToggleSidebar} title="折叠/展开侧栏">☰</button>
      <b className="brand">Agent Panel</b>
      <span className="chip">运行中 {p.running}</span>
      <span className="chip" style={{ color: '#d29922' }}>待确认 {p.waiting}</span>
      <button className="chip chip-btn" onClick={p.onOpenQueue}>{`并发 · 排队 ${p.queued}`}</button>
      <span className="dim">{p.daily ? `今日 ${fmtTokens(p.daily.totalTokens)} tok · ${fmtCost(p.daily.costUsd, false)}` : '今日 0 tok'}</span>
      <input className="input search" placeholder="搜索任务…" value={p.search} onChange={(e) => p.onSearch(e.target.value)} />
      <button className="btn primary" onClick={p.onNewTask}>＋ 新建任务</button>
      <button className="btn icon" onClick={p.onOpenAlerts} title="告警中心">
        🔔{p.unreadAlerts > 0 ? <span className="count">{p.unreadAlerts}</span> : null}
      </button>
      <button className="btn icon" onClick={p.onOpenSettings} title="设置">⚙{p.updateAvailable ? <span className="count">新</span> : null}</button>
    </header>
  )
}
```

`src/renderer/src/components/Sidebar.tsx`：

```tsx
import { useEffect, useState } from 'react'
import type { TaskView } from '../../../shared/types'
import { STATUS_META, fmtDuration, fmtTokens, taskElapsed } from '../utils'

interface Props {
  tasks: TaskView[]
  activeTaskId: string | null
  search: string
  onSelect: (taskId: string) => void
}

const GROUPS: { title: string; filter: (v: TaskView) => boolean }[] = [
  { title: '待确认', filter: (v) => v.task.status === 'waiting_permission' && !v.task.archived },
  { title: '运行中', filter: (v) => v.task.status === 'running' && !v.task.archived },
  { title: '排队中', filter: (v) => v.task.status === 'queued' && !v.task.archived },
  { title: '空闲/已完成', filter: (v) => (v.task.status === 'idle' || v.task.status === 'closed') && !v.task.archived },
  { title: '异常/中断', filter: (v) => (v.task.status === 'interrupted' || v.task.status === 'failed') && !v.task.archived },
  { title: '已取消', filter: (v) => v.task.status === 'cancelled' && !v.task.archived },
  { title: '已归档', filter: (v) => v.task.archived }
]

export function Sidebar({ tasks, activeTaskId, search, onSelect }: Props): JSX.Element {
  const [menu, setMenu] = useState<{ x: number; y: number; id: string } | null>(null)
  const [editing, setEditing] = useState<{ id: string; title: string } | null>(null)
  const now = Date.now()
  const q = search.trim().toLowerCase()
  const filtered = tasks.filter((v) => !q || v.task.title.toLowerCase().includes(q) || v.task.prompt.toLowerCase().includes(q))

  useEffect(() => {
    if (!menu) return
    const close = (): void => setMenu(null)
    window.addEventListener('click', close)
    return () => window.removeEventListener('click', close)
  }, [menu])

  const isActive = (s: string): boolean => s === 'running' || s === 'waiting_permission'

  const commitRename = async (): Promise<void> => {
    if (!editing) return
    await window.panel.renameTask(editing.id, editing.title)
    setEditing(null)
  }

  return (
    <aside className="sidebar">
      {GROUPS.map((g) => {
        const items = filtered.filter(g.filter)
        if (items.length === 0) return null
        return (
          <section key={g.title}>
            <div className="group-title">{g.title} ({items.length})</div>
            {items.map((v) => {
              const t = v.task
              const meta = STATUS_META[t.status]
              const editingThis = editing?.id === t.id
              return (
                <div
                  key={t.id}
                  className={`side-item ${activeTaskId === t.id ? 'active' : ''}`}
                  onClick={() => !editingThis && onSelect(t.id)}
                  onContextMenu={(e) => {
                    e.preventDefault()
                    setMenu({ x: e.clientX, y: e.clientY, id: t.id })
                  }}
                >
                  <span className="dot" style={{ background: meta.color }} />
                  {editingThis ? (
                    <input
                      className="input xs"
                      autoFocus
                      value={editing.title}
                      onChange={(e) => setEditing({ id: t.id, title: e.target.value })}
                      onBlur={() => void commitRename()}
                      onKeyDown={(e) => e.key === 'Enter' && void commitRename()}
                      onClick={(e) => e.stopPropagation()}
                    />
                  ) : (
                    <span className="side-title">{t.title}</span>
                  )}
                  <span className="dim side-meta">{fmtDuration(taskElapsed(v, now))}{v.usage ? ` · ${fmtTokens(v.usage.inputTokens + v.usage.outputTokens)}` : ''}</span>
                </div>
              )
            })}
          </section>
        )
      })}
      {menu && (
        <div className="ctx-menu" style={{ left: menu.x, top: menu.y }} onClick={(e) => e.stopPropagation()}>
          <div
            className="ctx-item"
            onClick={() => {
              const t = tasks.find((x) => x.task.id === menu.id)?.task
              setMenu(null)
              if (t) setEditing({ id: t.id, title: t.title })
            }}
          >
            重命名
          </div>
          <div
            className="ctx-item"
            onClick={() => {
              const v = tasks.find((x) => x.task.id === menu.id)
              setMenu(null)
              if (v && v.task.cliSessionId && !isActive(v.task.status)) void window.panel.resumeTask(menu.id).then((r) => r && onSelect(r.id))
            }}
          >
            恢复
          </div>
          <div
            className="ctx-item"
            onClick={() => {
              const v = tasks.find((x) => x.task.id === menu.id)
              setMenu(null)
              if (v) void window.panel.archiveTask(menu.id, !v.task.archived)
            }}
          >
            归档 / 取消归档
          </div>
          <div
            className="ctx-item danger"
            onClick={() => {
              setMenu(null)
              if (window.confirm('确定删除该任务及其日志？此操作不可撤销。')) void window.panel.deleteTask(menu.id)
            }}
          >
            删除
          </div>
        </div>
      )}
    </aside>
  )
}
```

- [ ] **步骤 4：样式与入口**

`src/renderer/src/styles.css`：

```css
* { box-sizing: border-box; }
html, body, #root { margin: 0; height: 100%; background: #0d1117; color: #c9d1d9; font-family: "Microsoft YaHei", system-ui, sans-serif; font-size: 13px; }
.app { display: flex; flex-direction: column; height: 100vh; }
.topbar { display: flex; align-items: center; gap: 8px; padding: 6px 10px; background: #161b22; border-bottom: 1px solid #30363d; flex: 0 0 auto; }
.brand { font-size: 14px; color: #e6edf3; margin-right: 4px; }
.chip { padding: 2px 8px; border-radius: 10px; background: #21262d; font-size: 12px; white-space: nowrap; }
.chip-btn { border: 1px solid #30363d; cursor: pointer; color: inherit; }
.input { background: #0d1117; border: 1px solid #30363d; color: #c9d1d9; border-radius: 4px; padding: 4px 8px; outline: none; }
.input:focus { border-color: #388bfd; }
.search { margin-left: auto; width: 220px; }
.btn { background: #21262d; border: 1px solid #30363d; color: #c9d1d9; border-radius: 4px; padding: 4px 10px; cursor: pointer; }
.btn:hover { border-color: #8b949e; }
.btn.primary { background: #238636; border-color: #2ea043; color: #fff; }
.btn.danger { border-color: #da3633; color: #ff7b72; }
.btn.icon { padding: 4px 7px; position: relative; }
.btn:disabled { opacity: 0.5; cursor: not-allowed; }
.count { position: absolute; top: -4px; right: -4px; background: #f85149; color: #fff; border-radius: 8px; font-size: 10px; padding: 0 4px; }
.dim { color: #8b949e; font-size: 12px; }
.body { display: flex; flex: 1 1 auto; min-height: 0; }
.sidebar { width: 240px; flex: 0 0 240px; overflow-y: auto; background: #0d1117; border-right: 1px solid #30363d; padding: 6px; }
.group-title { font-size: 11px; color: #8b949e; margin: 8px 4px 4px; letter-spacing: 1px; }
.side-item { display: flex; align-items: center; gap: 6px; padding: 5px 6px; border-radius: 4px; cursor: pointer; }
.side-item:hover, .side-item.active { background: #1f2937; }
.side-title { flex: 1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.side-meta { flex: 0 0 auto; font-size: 11px; }
.dot { width: 8px; height: 8px; border-radius: 50%; display: inline-block; flex: 0 0 auto; }
.ctx-menu { position: fixed; z-index: 100; background: #161b22; border: 1px solid #30363d; border-radius: 6px; padding: 4px; min-width: 120px; box-shadow: 0 4px 16px rgba(0,0,0,0.5); }
.ctx-item { padding: 5px 8px; border-radius: 4px; cursor: pointer; }
.ctx-item:hover { background: #21262d; }
.ctx-item.danger { color: #ff7b72; }
.main { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; overflow: hidden; }
.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(440px, 1fr)); gap: 10px; padding: 10px; overflow-y: auto; align-content: start; height: 100%; }
.tile { background: #161b22; border: 1px solid #30363d; border-radius: 8px; display: flex; flex-direction: column; height: 260px; overflow: hidden; cursor: pointer; }
.tile:hover { border-color: #58a6ff; }
.tile-wait { border-color: #d29922; box-shadow: 0 0 0 1px #d29922; }
.tile-err { border-color: #da3633; }
.tile-head { display: flex; align-items: center; gap: 6px; padding: 6px 8px; border-bottom: 1px solid #30363d; font-size: 12px; white-space: nowrap; overflow: hidden; }
.tile-title { font-weight: 600; overflow: hidden; text-overflow: ellipsis; max-width: 40%; }
.badge { font-size: 10px; padding: 1px 5px; border-radius: 4px; text-transform: uppercase; }
.badge-claude { background: #3a2a1e; color: #f0883e; }
.badge-codex { background: #1f3a2e; color: #3fb950; }
.tile-term { flex: 1 1 auto; min-height: 0; background: #0d1117; padding: 2px 4px; overflow: hidden; }
.tile-foot { display: flex; align-items: center; gap: 8px; padding: 5px 8px; border-top: 1px solid #30363d; font-size: 11px; white-space: nowrap; overflow: hidden; }
.tile-action { flex: 1; overflow: hidden; text-overflow: ellipsis; color: #c9d1d9; }
.empty { height: 100%; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 12px; color: #8b949e; }
.session { display: flex; flex-direction: column; height: 100%; }
.session-head { display: flex; align-items: center; gap: 8px; padding: 6px 10px; border-bottom: 1px solid #30363d; background: #161b22; }
.session-body { display: flex; flex: 1 1 auto; min-height: 0; }
.session-term { flex: 1 1 auto; min-width: 0; padding: 4px; background: #0d1117; }
.drawer { width: 320px; flex: 0 0 320px; overflow-y: auto; border-left: 1px solid #30363d; padding: 10px; background: #0d1117; }
.kv { display: flex; justify-content: space-between; gap: 8px; padding: 3px 0; border-bottom: 1px dashed #21262d; font-size: 12px; }
.kv span:first-child { color: #8b949e; flex: 0 0 auto; }
.kv span:last-child { text-align: right; word-break: break-all; }
.section-title { font-size: 11px; color: #8b949e; letter-spacing: 1px; margin: 12px 0 4px; }
.banner { padding: 6px 10px; font-size: 12px; }
.banner-wait { background: #3a2d0f; color: #e3b341; border-bottom: 1px solid #6e540f; }
.banner-idle { background: #12263f; color: #79c0ff; border-bottom: 1px solid #1f3f66; }
.overlay { position: fixed; inset: 0; background: rgba(0,0,0,0.6); display: flex; align-items: center; justify-content: center; z-index: 50; }
.modal { background: #161b22; border: 1px solid #30363d; border-radius: 10px; width: 640px; max-width: 94vw; max-height: 88vh; overflow-y: auto; padding: 16px; }
.modal h2 { margin: 0 0 10px; font-size: 16px; }
.field { display: flex; flex-direction: column; gap: 4px; margin-bottom: 10px; }
.field label { font-size: 12px; color: #8b949e; }
.row { display: flex; gap: 8px; align-items: center; }
textarea.input { width: 100%; min-height: 90px; resize: vertical; font-family: inherit; }
.tabs { display: flex; gap: 4px; border-bottom: 1px solid #30363d; margin-bottom: 12px; flex-wrap: wrap; }
.tab { padding: 6px 10px; cursor: pointer; border-radius: 4px 4px 0 0; }
.tab.active { background: #21262d; color: #e6edf3; }
table.matrix { width: 100%; border-collapse: collapse; font-size: 12px; }
table.matrix td, table.matrix th { border: 1px solid #30363d; padding: 4px 8px; text-align: center; }
table.matrix td:first-child, table.matrix th:first-child { text-align: left; }
.provider-row { display: flex; align-items: center; gap: 8px; padding: 6px; border: 1px solid #30363d; border-radius: 6px; margin-bottom: 6px; }
.pre { background: #0d1117; border: 1px solid #30363d; border-radius: 4px; padding: 6px; font-family: Consolas, monospace; font-size: 11px; white-space: pre-wrap; max-height: 160px; overflow: auto; }
.alert-row { display: flex; gap: 8px; align-items: flex-start; padding: 8px; border-bottom: 1px solid #21262d; }
.alert-row.unread { background: #17202b; }
.todo { font-size: 12px; padding: 2px 0; }
```

`src/renderer/src/main.tsx`（整体替换）：

```tsx
import { createRoot } from 'react-dom/client'
import App from './App'
import './styles.css'

createRoot(document.getElementById('root')!).render(<App />)
```

- [ ] **步骤 5：类型检查与提交**

> 实现修订（质量审查后）：重命名输入框处理 IME 组合态（`isComposing`/keyCode 229 时不提交/Escape），空标题或未变化不发 IPC，`maxLength=60`，编辑 token 防晚到请求关闭新编辑；右键菜单坐标 clamp 到视口并支持 Escape/捕获阶段 mousedown 关闭；恢复菜单项仅在 `cliSessionId` 存在且状态非 running/waiting_permission/queued 时可用；侧栏 token 用 `totalTokens`、排队按 `queueOrder`、无开始时间显示 `—`、显示 agent 徽标。`usePanelData` 对 tasks/daily/alerts 刷新用容错并行并在失败后补拉；`TerminalPane` 增加交互模式自动聚焦、resize 去重、交互模式 `convertEol:false`；`TopBar` 增加 `maxConcurrent` 显示 `并发 {running+waiting}/{max} · 排队 {queued}`；`utils` 数值兜底与单例 AudioContext；`preload.onEvent` 改为单监听 + Set 分发。新增 `tests/unit/rendererUtils.test.ts`。

运行：`npm run typecheck`
预期：通过（`App.tsx` 仍为任务 1 的占位实现，不引用未创建组件）。

```bash
git add src/renderer/src/utils.ts src/renderer/src/usePanelData.ts src/renderer/src/components/TerminalPane.tsx src/renderer/src/components/TopBar.tsx src/renderer/src/components/Sidebar.tsx src/renderer/src/styles.css src/renderer/src/main.tsx
git commit -m "feat: 实现渲染层数据订阅、终端组件、顶栏与侧栏

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

## 任务 18：终端宫格、全屏会话视图、新建任务弹窗与队列抽屉

**文件：**
- 创建：`src/renderer/src/components/TaskTile.tsx`、`TileGrid.tsx`、`SessionView.tsx`、`NewTaskDialog.tsx`、`QueueDrawer.tsx`
- 修改：`src/renderer/src/App.tsx`（整体替换为任务 18 版本）

- [ ] **步骤 1：实现宫格与卡片**

`src/renderer/src/components/TaskTile.tsx`：

```tsx
import type { TaskView } from '../../../shared/types'
import { STATUS_META, fmtCost, fmtDuration, fmtTokens, taskElapsed, totalTokens } from '../utils'
import { TerminalPane } from './TerminalPane'

export function TaskTile({ view, now, onOpen }: { view: TaskView; now: number; onOpen: (id: string) => void }): JSX.Element {
  const { task, progress, usage } = view
  const meta = STATUS_META[task.status]
  const done = progress?.todos.filter((t) => t.status === 'completed').length ?? 0
  const total = progress?.todos.length ?? 0
  return (
    <div
      className={`tile ${task.status === 'waiting_permission' ? 'tile-wait' : ''} ${task.status === 'failed' || task.status === 'interrupted' ? 'tile-err' : ''}`}
      onClick={() => onOpen(task.id)}
    >
      <div className="tile-head">
        <span className="dot" style={{ background: meta.color }} />
        <span className="tile-title">{task.title}</span>
        <span className={`badge badge-${task.agent}`}>{task.agent}</span>
        <span className="dim">{task.providerName ?? '—'}{task.model ? ` / ${task.model}` : ''}</span>
        <span className="dim" style={{ marginLeft: 'auto' }}>{fmtDuration(taskElapsed(view, now))}</span>
      </div>
      <div className="tile-term">
        <TerminalPane taskId={task.id} interactive={false} />
      </div>
      <div className="tile-foot">
        <span style={{ color: meta.color }}>{meta.label}</span>
        <span className="tile-action">{progress?.currentAction ?? task.errorMessage ?? ''}</span>
        {total > 0 && <span className="dim">清单 {done}/{total}</span>}
        <span className="dim" style={{ marginLeft: 'auto' }}>
          {usage ? `${fmtTokens(totalTokens(usage))} tok · ${fmtCost(usage.costUsd, usage.costUnknown)}` : '0 tok'}
        </span>
      </div>
    </div>
  )
}
```

`src/renderer/src/components/TileGrid.tsx`：

```tsx
import type { TaskView } from '../../../shared/types'
import { TaskTile } from './TaskTile'

export function TileGrid({
  tasks,
  search,
  now,
  onOpen,
  onNewTask
}: {
  tasks: TaskView[]
  search: string
  now: number
  onOpen: (id: string) => void
  onNewTask: () => void
}): JSX.Element {
  const q = search.trim().toLowerCase()
  const visible = tasks.filter(
    (v) => !v.task.archived && (!q || v.task.title.toLowerCase().includes(q) || v.task.prompt.toLowerCase().includes(q))
  )
  if (visible.length === 0) {
    return (
      <div className="empty">
        <div>{q ? '没有匹配的任务' : '还没有任务'}</div>
        <button className="btn primary" onClick={onNewTask}>＋ 新建任务</button>
      </div>
    )
  }
  return (
    <div className="grid">
      {visible.map((v) => (
        <TaskTile key={v.task.id} view={v} now={now} onOpen={onOpen} />
      ))}
    </div>
  )
}
```

- [ ] **步骤 2：实现全屏会话视图**

`src/renderer/src/components/SessionView.tsx`：

```tsx
import { useState } from 'react'
import type { TaskView } from '../../../shared/types'
import { STATUS_META, fmtCost, fmtDuration, fmtTokens, taskElapsed } from '../utils'
import { TerminalPane } from './TerminalPane'

export function SessionView({
  view,
  now,
  onBack,
  onOpen
}: {
  view: TaskView
  now: number
  onBack: () => void
  onOpen: (taskId: string) => void
}): JSX.Element {
  const { task, progress, usage } = view
  const meta = STATUS_META[task.status]
  const [editing, setEditing] = useState(false)
  const [title, setTitle] = useState(task.title)
  const [resumePrompt, setResumePrompt] = useState('')
  const [copied, setCopied] = useState(false)
  const active = task.status === 'running' || task.status === 'waiting_permission'
  const canResume = !!task.cliSessionId && !active && task.status !== 'queued'

  const summary = [
    `[${meta.label}] ${task.title}`,
    `${task.agent} · ${task.providerName ?? '-'} / ${task.model ?? '-'}`,
    `目录 ${task.workdir}`,
    `耗时 ${fmtDuration(taskElapsed(view, now))}`,
    usage ? `token ${usage.inputTokens}/${usage.outputTokens} 费用 ${fmtCost(usage.costUsd, usage.costUnknown)}` : '',
    task.errorMessage ? `错误：${task.errorMessage}` : ''
  ]
    .filter(Boolean)
    .join('\n')

  return (
    <div className="session">
      <div className="session-head">
        <button className="btn" onClick={onBack}>← 宫格</button>
        <span className="dot" style={{ background: meta.color }} />
        {editing ? (
          <input
            className="input"
            autoFocus
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onBlur={() => {
              setEditing(false)
              if (title.trim() && title !== task.title) void window.panel.renameTask(task.id, title.trim())
            }}
            onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
          />
        ) : (
          <b onDoubleClick={() => setEditing(true)}>{task.title}</b>
        )}
        <span className={`badge badge-${task.agent}`}>{task.agent}</span>
        <span style={{ color: meta.color }}>{meta.label}</span>
        {active && (
          <button
            className="btn danger"
            onClick={() => {
              if (window.confirm('确定中断该会话？')) void window.panel.interruptTask(task.id)
            }}
          >
            中断
          </button>
        )}
      </div>
      {task.status === 'waiting_permission' && <div className="banner banner-wait">⚠ 正在等待权限确认——请到下方终端中处理（在终端内输入 y / Esc 等）</div>}
      {task.status === 'idle' && <div className="banner banner-idle">已完成本轮任务，终端仍在线，可直接在终端中继续输入。</div>}
      <div className="session-body">
        <div className="session-term">
          <TerminalPane taskId={task.id} interactive />
        </div>
        <div className="drawer">
          <div className="section-title">任务信息</div>
          <div className="kv"><span>状态</span><span style={{ color: meta.color }}>{meta.label}</span></div>
          <div className="kv"><span>开始时间</span><span>{task.startedAt ? new Date(task.startedAt).toLocaleString() : '—'}</span></div>
          <div className="kv"><span>耗时</span><span>{fmtDuration(taskElapsed(view, now))}</span></div>
          <div className="kv"><span>工作目录</span><span>{task.workdir}</span></div>
          <div className="kv"><span>Provider</span><span>{task.providerName ?? '—'}</span></div>
          <div className="kv"><span>模型</span><span>{task.model ?? '默认'}</span></div>
          {task.resumeOf && <div className="kv"><span>恢复自</span><span>{task.resumeOf}</span></div>}
          {task.errorMessage && <div className="kv"><span>错误</span><span style={{ color: '#f85149' }}>{task.errorMessage}</span></div>}

          <div className="section-title">Prompt</div>
          <div className="pre">{task.prompt || '（仅恢复会话，无新消息）'}</div>

          <div className="section-title">进度</div>
          <div className="kv"><span>当前动作</span><span>{progress?.currentAction ?? '—'}</span></div>
          <div className="kv"><span>工具调用</span><span>{progress?.toolCallCount ?? 0} 次</span></div>
          {progress && progress.todos.length > 0 && (
            <div>
              {progress.todos.map((t, i) => (
                <div key={i} className="todo">
                  {t.status === 'completed' ? '☑' : t.status === 'in_progress' ? '◐' : '☐'} {t.content}
                </div>
              ))}
            </div>
          )}

          <div className="section-title">用量</div>
          <div className="kv"><span>输入</span><span>{fmtTokens(usage?.inputTokens ?? 0)}</span></div>
          <div className="kv"><span>输出</span><span>{fmtTokens(usage?.outputTokens ?? 0)}</span></div>
          <div className="kv"><span>缓存读</span><span>{fmtTokens(usage?.cacheReadTokens ?? 0)}</span></div>
          <div className="kv"><span>缓存写</span><span>{fmtTokens(usage?.cacheWriteTokens ?? 0)}</span></div>
          <div className="kv"><span>预估费用</span><span>{fmtCost(usage?.costUsd ?? null, usage?.costUnknown ?? true)}</span></div>

          <div className="section-title">操作</div>
          {canResume && (
            <div className="field">
              <input className="input" placeholder="恢复时附加的新消息（可选）" value={resumePrompt} onChange={(e) => setResumePrompt(e.target.value)} />
              <button
                className="btn"
                onClick={async () => {
                  const r = await window.panel.resumeTask(task.id, resumePrompt.trim() || undefined)
                  if (r) {
                    setResumePrompt('')
                    onOpen(r.id)
                  }
                }}
              >
                恢复会话
              </button>
            </div>
          )}
          <div className="row" style={{ flexWrap: 'wrap' }}>
            <button className="btn" onClick={() => void window.panel.archiveTask(task.id, !task.archived)}>
              {task.archived ? '取消归档' : '归档'}
            </button>
            <button className="btn" onClick={() => void window.panel.openLog(task.id)}>打开日志</button>
            <button
              className="btn"
              onClick={() => {
                void navigator.clipboard.writeText(summary).then(() => {
                  setCopied(true)
                  setTimeout(() => setCopied(false), 1500)
                })
              }}
            >
              {copied ? '已复制' : '复制摘要'}
            </button>
            <button
              className="btn danger"
              onClick={() => {
                if (window.confirm('确定删除该任务及其日志？此操作不可撤销。')) {
                  void window.panel.deleteTask(task.id)
                  onBack()
                }
              }}
            >
              删除
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
```

- [ ] **步骤 3：实现新建任务弹窗与队列抽屉**

`src/renderer/src/components/NewTaskDialog.tsx`：

```tsx
import { useEffect, useState } from 'react'
import type { AgentKind, AppSettings, ProviderSnapshot } from '../../../shared/types'

export function NewTaskDialog({
  providers,
  settings,
  onClose,
  onCreated
}: {
  providers: ProviderSnapshot | null
  settings: AppSettings | null
  onClose: () => void
  onCreated: () => void
}): JSX.Element {
  const [agent, setAgent] = useState<AgentKind>('claude')
  const list = (providers?.providers ?? []).filter((p) => p.appType === agent)
  const [providerId, setProviderId] = useState('')
  const [model, setModel] = useState('')
  const [workdir, setWorkdir] = useState(settings?.recentWorkdirs[0] ?? '')
  const [prompt, setPrompt] = useState('')
  const [batch, setBatch] = useState(false)
  const [runNow, setRunNow] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const fallback = providers?.defaults[agent] ?? list[0]?.id ?? ''
    if (!list.some((p) => p.id === providerId)) setProviderId(fallback)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agent, providers])

  const selected = list.find((p) => p.id === providerId)

  const submit = async (): Promise<void> => {
    const prompts = (batch ? prompt.split('\n') : [prompt]).map((s) => s.trim()).filter(Boolean)
    if (!workdir.trim()) return setError('请填写工作目录')
    if (!providerId) return setError('请选择 Provider')
    if (prompts.length === 0) return setError('请填写 prompt')
    setBusy(true)
    try {
      await window.panel.createTasks(
        prompts.map((p) => ({
          prompt: p,
          workdir: workdir.trim(),
          agent,
          providerId,
          model: model.trim() || undefined,
          runNow
        }))
      )
      onCreated()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="overlay" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h2>新建任务</h2>
        <div className="field">
          <label>Agent</label>
          <div className="row">
            {(['claude', 'codex'] as AgentKind[]).map((a) => (
              <button key={a} className={`btn ${agent === a ? 'primary' : ''}`} onClick={() => setAgent(a)}>
                {a === 'claude' ? 'Claude Code' : 'Codex'}
              </button>
            ))}
            <button className="btn" style={{ marginLeft: 'auto' }} onClick={() => void window.panel.refreshProviders()}>
              刷新配置
            </button>
          </div>
        </div>
        <div className="field">
          <label>Provider（来自 cc-switch）</label>
          <select className="input" value={providerId} onChange={(e) => setProviderId(e.target.value)}>
            {list.length === 0 && <option value="">（无可用 provider）</option>}
            {list.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}{p.isCurrent ? '（当前默认）' : ''}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label>模型（可留空用 provider 默认）</label>
          <input className="input" list="model-options" value={model} onChange={(e) => setModel(e.target.value)} placeholder={selected?.models[0] ?? ''} />
          <datalist id="model-options">
            {(selected?.models ?? []).map((m) => (
              <option key={m} value={m} />
            ))}
          </datalist>
        </div>
        <div className="field">
          <label>工作目录</label>
          <div className="row">
            <input className="input" style={{ flex: 1 }} value={workdir} onChange={(e) => setWorkdir(e.target.value)} placeholder="C:\\Projects\\my-app" />
            <button className="btn" onClick={async () => { const d = await window.panel.pickDirectory(); if (d) setWorkdir(d) }}>浏览…</button>
          </div>
          {(settings?.recentWorkdirs.length ?? 0) > 0 && (
            <div className="row" style={{ flexWrap: 'wrap' }}>
              {settings!.recentWorkdirs.slice(0, 5).map((d) => (
                <button key={d} className="btn" onClick={() => setWorkdir(d)} title={d}>{d.split(/[\\/]/).pop()}</button>
              ))}
            </div>
          )}
        </div>
        <div className="field">
          <label className="row">
            <input type="checkbox" checked={batch} onChange={(e) => setBatch(e.target.checked)} /> 批量模式（每行一条 prompt，各生成一个任务）
          </label>
          <textarea
            className="input"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder={batch ? '每条 prompt 一行…' : '描述要交给 agent 完成的任务…'}
            autoFocus
          />
        </div>
        <label className="row dim">
          <input type="checkbox" checked={runNow} onChange={(e) => setRunNow(e.target.checked)} /> 立即运行（插到队首并立即尝试调度）
        </label>
        {error && <div style={{ color: '#f85149', marginTop: 8 }}>{error}</div>}
        <div className="row" style={{ justifyContent: 'flex-end', marginTop: 14 }}>
          <button className="btn" onClick={onClose}>取消</button>
          <button className="btn primary" disabled={busy} onClick={() => void submit()}>
            {batch ? `创建 ${prompt.split('\n').map((s) => s.trim()).filter(Boolean).length} 个任务` : '创建任务'}
          </button>
        </div>
      </div>
    </div>
  )
}
```

`src/renderer/src/components/QueueDrawer.tsx`：

```tsx
import { useEffect, useState } from 'react'
import type { AppSettings, TaskView } from '../../../shared/types'

export function QueueDrawer({ tasks, settings, onClose }: { tasks: TaskView[]; settings: AppSettings | null; onClose: () => void }): JSX.Element {
  const queued = tasks.filter((v) => v.task.status === 'queued').sort((a, b) => a.task.queueOrder - b.task.queueOrder)
  const [max, setMax] = useState(settings?.maxConcurrent ?? 3)
  useEffect(() => {
    if (settings) setMax(settings.maxConcurrent)
  }, [settings])

  const ids = queued.map((v) => v.task.id)
  const reorder = (fn: (arr: string[]) => string[]): void => {
    void window.panel.reorderQueue(fn([...ids]))
  }
  const saveMax = async (): Promise<void> => {
    if (!settings) return
    await window.panel.saveSettings({ ...settings, maxConcurrent: Math.max(1, Number(max) || 1) })
  }

  return (
    <div className="overlay" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h2>任务队列</h2>
        <div className="row" style={{ marginBottom: 10 }}>
          <span>并发上限</span>
          <input className="input" type="number" min={1} max={20} value={max} onChange={(e) => setMax(Number(e.target.value))} style={{ width: 80 }} />
          <button className="btn" onClick={() => void saveMax()}>保存并发</button>
          <span className="dim" style={{ marginLeft: 'auto' }}>排队 {queued.length} 个</span>
        </div>
        {queued.length === 0 && <div className="dim">队列为空</div>}
        {queued.map((v, idx) => (
          <div key={v.task.id} className="row" style={{ padding: '5px 0', borderBottom: '1px solid #21262d' }}>
            <span className="dim">{idx + 1}.</span>
            <span className="badge" style={{ marginLeft: 0 }}>{v.task.agent}</span>
            <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{v.task.title}</span>
            <button className="btn" disabled={idx === 0} onClick={() => reorder((a) => { const [x] = a.splice(idx, 1); a.unshift(x); return a })}>置顶</button>
            <button className="btn" disabled={idx === 0} onClick={() => reorder((a) => { ;[a[idx - 1], a[idx]] = [a[idx], a[idx - 1]]; return a })}>↑</button>
            <button className="btn" disabled={idx === queued.length - 1} onClick={() => reorder((a) => { ;[a[idx + 1], a[idx]] = [a[idx], a[idx + 1]]; return a })}>↓</button>
            <button className="btn danger" onClick={() => void window.panel.cancelQueuedTask(v.task.id)}>取消</button>
          </div>
        ))}
        <div className="row" style={{ justifyContent: 'flex-end', marginTop: 12 }}>
          <button className="btn" onClick={onClose}>关闭</button>
        </div>
      </div>
    </div>
  )
}
```

- [ ] **步骤 4：组装 App（任务 18 版本）与验证**

`src/renderer/src/App.tsx`（整体替换为最终版本，设置与告警弹窗在任务 19 接入）：

```tsx
import { useEffect, useMemo, useState } from 'react'
import { usePanelData } from './usePanelData'
import { TopBar } from './components/TopBar'
import { Sidebar } from './components/Sidebar'
import { TileGrid } from './components/TileGrid'
import { SessionView } from './components/SessionView'
import { NewTaskDialog } from './components/NewTaskDialog'
import { QueueDrawer } from './components/QueueDrawer'
import { playBeep } from './utils'

type View = { type: 'grid' } | { type: 'session'; taskId: string }

export default function App(): JSX.Element {
  const data = usePanelData()
  const { tasks, settings, providers, daily, alerts, versions } = data
  const [view, setView] = useState<View>({ type: 'grid' })
  const [search, setSearch] = useState('')
  const [sidebarOpen, setSidebarOpen] = useState(true)
  const [newTaskOpen, setNewTaskOpen] = useState(false)
  const [queueOpen, setQueueOpen] = useState(false)
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])

  useEffect(
    () =>
      window.panel.onEvent((e) => {
        if (e.type === 'play-sound') playBeep(e.sound)
        if (e.type === 'new-task') setNewTaskOpen(true)
        if (e.type === 'open-task' && e.taskId) setView({ type: 'session', taskId: e.taskId })
      }),
    []
  )

  const counts = useMemo(
    () => ({
      running: tasks.filter((v) => v.task.status === 'running').length,
      waiting: tasks.filter((v) => v.task.status === 'waiting_permission').length,
      queued: tasks.filter((v) => v.task.status === 'queued').length
    }),
    [tasks]
  )
  const active = view.type === 'session' ? tasks.find((v) => v.task.id === view.taskId) : undefined

  return (
    <div className="app">
      <TopBar
        running={counts.running}
        waiting={counts.waiting}
        queued={counts.queued}
        daily={daily}
        search={search}
        onSearch={setSearch}
        onNewTask={() => setNewTaskOpen(true)}
        onOpenQueue={() => setQueueOpen(true)}
        onOpenSettings={() => {}}
        onOpenAlerts={() => {}}
        unreadAlerts={alerts.filter((a) => !a.read).length}
        updateAvailable={versions.some((v) => v.updateAvailable)}
        onToggleSidebar={() => setSidebarOpen((s) => !s)}
      />
      <div className="body">
        {sidebarOpen && (
          <Sidebar
            tasks={tasks}
            activeTaskId={view.type === 'session' ? view.taskId : null}
            search={search}
            onSelect={(id) => setView({ type: 'session', taskId: id })}
          />
        )}
        <main className="main">
          {active ? (
            <SessionView view={active} now={now} onBack={() => setView({ type: 'grid' })} onOpen={(id) => setView({ type: 'session', taskId: id })} />
          ) : (
            <TileGrid tasks={tasks} search={search} now={now} onOpen={(id) => setView({ type: 'session', taskId: id })} onNewTask={() => setNewTaskOpen(true)} />
          )}
        </main>
      </div>
      {newTaskOpen && (
        <NewTaskDialog
          providers={providers}
          settings={settings}
          onClose={() => setNewTaskOpen(false)}
          onCreated={() => {
            setNewTaskOpen(false)
            setView({ type: 'grid' })
          }}
        />
      )}
      {queueOpen && <QueueDrawer tasks={tasks} settings={settings} onClose={() => setQueueOpen(false)} />}
    </div>
  )
}
```

运行：`npm run typecheck && npm run build`
预期：通过。

> 实现修订（审查后）：App 按 TopBar 必填 `maxConcurrent` 传 `settings?.maxConcurrent ?? 3`；顶栏 running/waiting 统计全部任务（归档运行中任务仍占并发槽）、queued 排除已归档，与调度器 active 口径一致。QueueDrawer 排除 `archived && queued`；采用乐观顺序 + 串行 flush（共享 `reconcileQueueOrder`）修复快速重排竞态；保存并发夹紧 1..20 并反馈失败/回滚；取消排队二次确认。NewTaskDialog 与 QueueDrawer 的 overlay 改用 `onMouseDown` 判定 `e.target === e.currentTarget`，避免在弹窗内拖选到外部松开时误关闭。SessionView：重命名 IME 防护/`maxLength=60`/防重复提交、复制摘要检测剪贴板并反馈失败、操作失败行内错误（`formatIpcError`）、恢复附加消息 `maxLength=20000` 且主进程 `tasksResume` 校验 `MAX_PROMPT_LENGTH`、App 传 `key={task.id}` 重置状态；会话视图任务暂不可见时显示占位与返回宫格。NewTaskDialog：settings 晚到回填工作目录、切 agent/provider 清 model、prompt 逐条长度 20000 与条数 100 校验、刷新 busy。App：弹窗互斥、`new-task`/`open-task` 事件关闭弹窗、错误提示统一。共享 `canResumeTask`/`isImeComposing`/`elapsedLabel`/`formatIpcError`/`reconcileQueueOrder` 并补单测（15 文件 / 324 用例）；`styles.css` 增加 `.session-title` 省略。已知限制（后续迭代）：宫格 xterm 未做懒挂载、每秒 tick 未下沉、Sidebar 操作失败仍静默、长度/条数上限常量在渲染层与主进程各有一份。

- [ ] **步骤 5：Commit**

```bash
git add src/renderer/src/components/TaskTile.tsx src/renderer/src/components/TileGrid.tsx src/renderer/src/components/SessionView.tsx src/renderer/src/components/NewTaskDialog.tsx src/renderer/src/components/QueueDrawer.tsx src/renderer/src/App.tsx
git commit -m "feat: 实现终端宫格、全屏会话视图、新建任务与队列抽屉

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

## 任务 19：设置页与告警中心

**文件：**
- 创建：`src/renderer/src/components/SettingsDialog.tsx`、`AlertCenter.tsx`
- 修改：`src/renderer/src/App.tsx`（整体替换为最终版本）

- [ ] **步骤 1：实现告警中心**

`src/renderer/src/components/AlertCenter.tsx`：

```tsx
import type { Alert } from '../../../shared/types'

const TYPE_LABELS: Record<string, string> = {
  interrupted: '异常中断',
  waiting_timeout: '等待确认超时',
  failed: '任务失败',
  stuck: '疑似卡住',
  completed: '任务完成'
}

export function AlertCenter({
  alerts,
  onClose,
  onOpenTask
}: {
  alerts: Alert[]
  onClose: () => void
  onOpenTask: (taskId: string) => void
}): JSX.Element {
  return (
    <div className="overlay" onClick={onClose}>
      <div className="modal" style={{ width: 720 }} onClick={(e) => e.stopPropagation()}>
        <div className="row" style={{ marginBottom: 8 }}>
          <h2 style={{ margin: 0 }}>告警中心</h2>
          <button className="btn" style={{ marginLeft: 'auto' }} onClick={() => void window.panel.markAllAlertsRead()}>
            全部标为已读
          </button>
        </div>
        {alerts.length === 0 && <div className="dim">暂无告警</div>}
        {alerts.map((a) => (
          <div key={a.id} className={`alert-row ${a.read ? '' : 'unread'}`}>
            <span className="dot" style={{ background: a.level === 'strong' ? '#f85149' : '#d29922', marginTop: 4 }} />
            <div style={{ flex: 1 }}>
              <div>
                <b>[{TYPE_LABELS[a.type] ?? a.type}]</b> {a.message}
              </div>
              <div className="dim">{new Date(a.ts).toLocaleString()}</div>
            </div>
            <button
              className="btn"
              onClick={() => {
                onOpenTask(a.taskId)
                onClose()
              }}
            >
              查看
            </button>
            {!a.read && (
              <button className="btn" onClick={() => void window.panel.markAlertRead(a.id)}>
                已读
              </button>
            )}
          </div>
        ))}
        <div className="row" style={{ justifyContent: 'flex-end', marginTop: 12 }}>
          <button className="btn" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>
    </div>
  )
}
```

- [ ] **步骤 2：实现设置页**

`src/renderer/src/components/SettingsDialog.tsx`：

```tsx
import { useEffect, useState } from 'react'
import type { AgentKind, AlertChannel, AlertType, AppInfo, AppSettings, ProviderSnapshot, VersionInfo } from '../../../shared/types'

const ALERT_TYPES: { key: AlertType; label: string }[] = [
  { key: 'interrupted', label: '异常中断（强）' },
  { key: 'waiting_timeout', label: '等待确认超时（强）' },
  { key: 'failed', label: '任务失败（强）' },
  { key: 'stuck', label: '疑似卡住（普通）' },
  { key: 'completed', label: '任务完成（普通）' }
]

const CHANNELS: { key: AlertChannel; label: string }[] = [
  { key: 'toast', label: '系统通知' },
  { key: 'tray', label: '托盘' },
  { key: 'sound', label: '提示音' },
  { key: 'webhook', label: 'Webhook' }
]

type Tab = 'alerts' | 'queue' | 'models' | 'versions' | 'integrations' | 'general'

export function SettingsDialog({
  settings,
  providers,
  versions,
  appInfo,
  onClose,
  onSaved
}: {
  settings: AppSettings
  providers: ProviderSnapshot | null
  versions: VersionInfo[]
  appInfo: AppInfo | null
  onClose: () => void
  onSaved: (s: AppSettings) => void
}): JSX.Element {
  const [tab, setTab] = useState<Tab>('alerts')
  const [draft, setDraft] = useState<AppSettings>(settings)
  const [testResult, setTestResult] = useState<string | null>(null)
  const [upgrading, setUpgrading] = useState<AgentKind | null>(null)
  const [upgradeOutput, setUpgradeOutput] = useState('')
  const [upgradeError, setUpgradeError] = useState<string | null>(null)
  const [modelMsg, setModelMsg] = useState<string | null>(null)
  const [checking, setChecking] = useState(false)

  useEffect(
    () =>
      window.panel.onEvent((e) => {
        if (e.type === 'upgrade-output') setUpgradeOutput((s) => (s + e.chunk).slice(-20000))
        if (e.type === 'upgrade-done') {
          setUpgrading(null)
          if (!e.ok) setUpgradeError(e.error ?? '升级失败')
        }
      }),
    []
  )

  const save = async (): Promise<void> => {
    const saved = await window.panel.saveSettings(draft)
    onSaved(saved)
  }

  const toggleChannel = (type: AlertType, ch: AlertChannel): void =>
    setDraft((d) => ({
      ...d,
      alertRules: {
        ...d.alertRules,
        channels: { ...d.alertRules.channels, [type]: { ...d.alertRules.channels[type], [ch]: !d.alertRules.channels[type][ch] } }
      }
    }))

  const testWebhook = async (): Promise<void> => {
    if (!draft.webhook.type || !draft.webhook.url) return setTestResult('请先选择类型并填写地址')
    setTestResult('发送中…')
    const r = await window.panel.testWebhook(draft.webhook)
    setTestResult(r.ok ? '发送成功' : `发送失败：${r.error}`)
  }

  const setDefault = async (agent: AgentKind, providerId: string): Promise<void> => {
    if (!window.confirm('“设为默认”会修改 cc-switch 与全局 ~/.claude / ~/.codex 配置，确定继续？')) return
    const r = await window.panel.setDefaultProvider(agent, providerId)
    setModelMsg(r.ok ? '已设为默认（原配置已备份）' : `失败：${r.error}`)
  }

  const startUpgrade = async (agent: AgentKind): Promise<void> => {
    if (!window.confirm('升级会执行 npm i -g @latest，仅对新会话生效。确定升级？')) return
    setUpgradeError(null)
    setUpgradeOutput('')
    setUpgrading(agent)
    await window.panel.upgradeAgent(agent)
  }

  return (
    <div className="overlay" onClick={onClose}>
      <div className="modal" style={{ width: 760 }} onClick={(e) => e.stopPropagation()}>
        <h2>设置</h2>
        <div className="tabs">
          {(
            [
              ['alerts', '告警'],
              ['queue', '队列'],
              ['models', '模型配置'],
              ['versions', '版本管理'],
              ['integrations', '集成状态'],
              ['general', '常规']
            ] as [Tab, string][]
          ).map(([k, label]) => (
            <div key={k} className={`tab ${tab === k ? 'active' : ''}`} onClick={() => setTab(k)}>
              {label}
            </div>
          ))}
        </div>

        {tab === 'alerts' && (
          <div>
            <div className="row" style={{ gap: 16, flexWrap: 'wrap' }}>
              <label className="row">
                等待确认超时（分钟）
                <input
                  className="input"
                  type="number"
                  min={1}
                  style={{ width: 70 }}
                  value={draft.alertRules.waitingPermissionMinutes}
                  onChange={(e) => setDraft({ ...draft, alertRules: { ...draft.alertRules, waitingPermissionMinutes: Math.max(1, Number(e.target.value) || 1) } })}
                />
              </label>
              <label className="row">
                疑似卡住（分钟）
                <input
                  className="input"
                  type="number"
                  min={1}
                  style={{ width: 70 }}
                  value={draft.alertRules.stuckMinutes}
                  onChange={(e) => setDraft({ ...draft, alertRules: { ...draft.alertRules, stuckMinutes: Math.max(1, Number(e.target.value) || 1) } })}
                />
              </label>
              <label className="row">
                去重窗口（分钟）
                <input
                  className="input"
                  type="number"
                  min={1}
                  style={{ width: 70 }}
                  value={draft.alertRules.dedupeMinutes}
                  onChange={(e) => setDraft({ ...draft, alertRules: { ...draft.alertRules, dedupeMinutes: Math.max(1, Number(e.target.value) || 1) } })}
                />
              </label>
            </div>
            <div className="section-title">事件 × 渠道开关</div>
            <table className="matrix">
              <thead>
                <tr>
                  <th>事件</th>
                  {CHANNELS.map((c) => (
                    <th key={c.key}>{c.label}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {ALERT_TYPES.map((t) => (
                  <tr key={t.key}>
                    <td>{t.label}</td>
                    {CHANNELS.map((c) => (
                      <td key={c.key}>
                        <input type="checkbox" checked={draft.alertRules.channels[t.key][c.key]} onChange={() => toggleChannel(t.key, c.key)} />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="section-title">Webhook</div>
            <div className="row" style={{ flexWrap: 'wrap' }}>
              <select
                className="input"
                value={draft.webhook.type ?? ''}
                onChange={(e) => setDraft({ ...draft, webhook: { ...draft.webhook, type: (e.target.value || null) as AppSettings['webhook']['type'] } })}
              >
                <option value="">不启用</option>
                <option value="dingtalk">钉钉</option>
                <option value="feishu">飞书</option>
                <option value="wecom">企业微信</option>
              </select>
              <input
                className="input"
                style={{ flex: 1, minWidth: 280 }}
                placeholder="机器人 Webhook URL"
                value={draft.webhook.url}
                onChange={(e) => setDraft({ ...draft, webhook: { ...draft.webhook, url: e.target.value } })}
              />
            </div>
            <div className="row" style={{ marginTop: 8 }}>
              <input
                className="input"
                style={{ flex: 1 }}
                placeholder="签名密钥（钉钉/飞书可选）"
                value={draft.webhook.secret}
                onChange={(e) => setDraft({ ...draft, webhook: { ...draft.webhook, secret: e.target.value } })}
              />
              <button className="btn" onClick={() => void testWebhook()}>
                发送测试
              </button>
            </div>
            {testResult && (
              <div className="dim" style={{ marginTop: 6 }}>
                {testResult}
              </div>
            )}
          </div>
        )}

        {tab === 'queue' && (
          <div>
            <div className="field">
              <label>并发上限（仅限制运行中/待确认的任务，空闲会话不占名额）</label>
              <input
                className="input"
                type="number"
                min={1}
                max={20}
                style={{ width: 100 }}
                value={draft.maxConcurrent}
                onChange={(e) => setDraft({ ...draft, maxConcurrent: Math.max(1, Number(e.target.value) || 1) })}
              />
            </div>
            <div className="dim">保存后立即按新上限调度排队任务。</div>
          </div>
        )}

        {tab === 'models' && (
          <div>
            <div className="row" style={{ marginBottom: 8 }}>
              <span className="dim">
                {providers?.fromCache
                  ? '来自缓存（cc-switch 暂不可用）'
                  : `实时读取自 cc-switch${providers?.fetchedAt ? ' · ' + new Date(providers.fetchedAt).toLocaleTimeString() : ''}`}
              </span>
              <button className="btn" style={{ marginLeft: 'auto' }} onClick={() => void window.panel.refreshProviders()}>
                刷新
              </button>
            </div>
            {(['claude', 'codex'] as AgentKind[]).map((agent) => (
              <div key={agent}>
                <div className="section-title">{agent === 'claude' ? 'Claude' : 'Codex'}</div>
                {(providers?.providers ?? [])
                  .filter((p) => p.appType === agent)
                  .map((p) => (
                    <div key={p.id} className="provider-row">
                      <div style={{ flex: 1 }}>
                        <div>
                          <b>{p.name}</b> {p.isCurrent && <span className="chip">当前默认</span>}
                        </div>
                        <div className="dim">倍率 {p.costMultiplier} · 模型 {p.models.join(', ') || '—'}</div>
                      </div>
                      <button className="btn" disabled={p.isCurrent} onClick={() => void setDefault(agent, p.id)}>
                        设为默认
                      </button>
                    </div>
                  ))}
              </div>
            ))}
            {modelMsg && <div style={{ marginTop: 6, color: modelMsg.startsWith('失败') ? '#f85149' : '#3fb950' }}>{modelMsg}</div>}
          </div>
        )}

        {tab === 'versions' && (
          <div>
            <div className="row" style={{ marginBottom: 8 }}>
              <span className="dim">npm registry：{appInfo?.registry ?? '—'}</span>
              <button
                className="btn"
                style={{ marginLeft: 'auto' }}
                disabled={checking}
                onClick={async () => {
                  setChecking(true)
                  try {
                    await window.panel.checkVersions()
                  } finally {
                    setChecking(false)
                  }
                }}
              >
                {checking ? '检查中…' : '检查更新'}
              </button>
            </div>
            {versions.map((v) => (
              <div key={v.agent} className="provider-row">
                <div style={{ flex: 1 }}>
                  <div>
                    <b>{v.agent === 'claude' ? 'Claude Code' : 'Codex'}</b> <span className="dim">{v.packageName}</span>
                  </div>
                  <div className="dim">
                    本地 {v.localVersion ?? '未知'} · 最新 {v.latestVersion ?? '未知'}
                    {v.updateAvailable && <span style={{ color: '#d29922' }}> · 有新版本</span>}
                    {v.error && <span style={{ color: '#f85149' }}> · 检查失败：{v.error}</span>}
                  </div>
                </div>
                <button className="btn primary" disabled={upgrading !== null || !v.localVersion} onClick={() => void startUpgrade(v.agent)}>
                  {upgrading === v.agent ? '升级中…' : '一键升级'}
                </button>
              </div>
            ))}
            {upgradeError && <div style={{ color: '#f85149', marginTop: 6 }}>{upgradeError}</div>}
            {upgradeOutput && <div className="pre" style={{ marginTop: 8 }}>{upgradeOutput}</div>}
            <div className="dim" style={{ marginTop: 6 }}>升级仅对新会话生效，正在运行或空闲的旧会话不受影响。</div>
          </div>
        )}

        {tab === 'integrations' && (
          <div>
            <div className="kv"><span>Claude 钩子模式</span><span>{appInfo?.hooksMode === 'global' ? '全局 settings.json（已备份）' : '独立 --settings 文件'}</span></div>
            <div className="kv"><span>钩子接收地址</span><span>{appInfo?.hookUrl ?? '—'}</span></div>
            <div className="kv"><span>Codex 通知</span><span>每个会话独立 CODEX_HOME + notify</span></div>
            <div className="kv"><span>cc-switch</span><span>{providers?.fromCache ? '缓存快照' : '已连接'}</span></div>
            <div className="kv"><span>数据目录</span><span>{appInfo?.paths.appData ?? '—'}</span></div>
            <div className="pre" style={{ marginTop: 8 }}>{appInfo ? JSON.stringify(appInfo.paths, null, 2) : ''}</div>
            <button className="btn" style={{ marginTop: 8 }} disabled={!appInfo} onClick={() => appInfo && void window.panel.revealPath(appInfo.paths.appData)}>
              打开数据目录
            </button>
          </div>
        )}

        {tab === 'general' && (
          <div>
            <label className="row">
              <input type="checkbox" checked={draft.closeToTray} onChange={(e) => setDraft({ ...draft, closeToTray: e.target.checked })} /> 关闭窗口时最小化到托盘
            </label>
            <label className="row" style={{ marginTop: 8 }}>
              <input type="checkbox" checked={draft.launchOnStartup} onChange={(e) => setDraft({ ...draft, launchOnStartup: e.target.checked })} /> 开机自启
            </label>
            <label className="row" style={{ marginTop: 8 }}>
              <input type="checkbox" checked={draft.soundEnabled} onChange={(e) => setDraft({ ...draft, soundEnabled: e.target.checked })} /> 提示音总开关
            </label>
            <label className="row" style={{ marginTop: 8 }}>
              主题
              <select className="input" value={draft.theme} onChange={(e) => setDraft({ ...draft, theme: e.target.value as AppSettings['theme'] })}>
                <option value="dark">深色</option>
                <option value="light">浅色（预留）</option>
              </select>
            </label>
          </div>
        )}

        <div className="row" style={{ justifyContent: 'flex-end', marginTop: 14 }}>
          <button className="btn" onClick={onClose}>
            关闭
          </button>
          <button className="btn primary" onClick={() => void save()}>
            保存设置
          </button>
        </div>
      </div>
    </div>
  )
}
```

- [ ] **步骤 3：接入 App（最终版本）**

`src/renderer/src/App.tsx`（整体替换）：

```tsx
import { useEffect, useMemo, useState } from 'react'
import { usePanelData } from './usePanelData'
import { TopBar } from './components/TopBar'
import { Sidebar } from './components/Sidebar'
import { TileGrid } from './components/TileGrid'
import { SessionView } from './components/SessionView'
import { NewTaskDialog } from './components/NewTaskDialog'
import { QueueDrawer } from './components/QueueDrawer'
import { SettingsDialog } from './components/SettingsDialog'
import { AlertCenter } from './components/AlertCenter'
import { playBeep } from './utils'

type View = { type: 'grid' } | { type: 'session'; taskId: string }

export default function App(): JSX.Element {
  const data = usePanelData()
  const { tasks, settings, providers, daily, alerts, versions, appInfo } = data
  const [view, setView] = useState<View>({ type: 'grid' })
  const [search, setSearch] = useState('')
  const [sidebarOpen, setSidebarOpen] = useState(true)
  const [newTaskOpen, setNewTaskOpen] = useState(false)
  const [queueOpen, setQueueOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [alertsOpen, setAlertsOpen] = useState(false)
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])

  useEffect(
    () =>
      window.panel.onEvent((e) => {
        if (e.type === 'play-sound') playBeep(e.sound)
        if (e.type === 'new-task') setNewTaskOpen(true)
        if (e.type === 'open-task' && e.taskId) setView({ type: 'session', taskId: e.taskId })
      }),
    []
  )

  const counts = useMemo(
    () => ({
      running: tasks.filter((v) => v.task.status === 'running').length,
      waiting: tasks.filter((v) => v.task.status === 'waiting_permission').length,
      queued: tasks.filter((v) => v.task.status === 'queued').length
    }),
    [tasks]
  )
  const active = view.type === 'session' ? tasks.find((v) => v.task.id === view.taskId) : undefined

  return (
    <div className="app">
      <TopBar
        running={counts.running}
        waiting={counts.waiting}
        queued={counts.queued}
        daily={daily}
        search={search}
        onSearch={setSearch}
        onNewTask={() => setNewTaskOpen(true)}
        onOpenQueue={() => setQueueOpen(true)}
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenAlerts={() => setAlertsOpen(true)}
        unreadAlerts={alerts.filter((a) => !a.read).length}
        updateAvailable={versions.some((v) => v.updateAvailable)}
        onToggleSidebar={() => setSidebarOpen((s) => !s)}
      />
      <div className="body">
        {sidebarOpen && (
          <Sidebar
            tasks={tasks}
            activeTaskId={view.type === 'session' ? view.taskId : null}
            search={search}
            onSelect={(id) => setView({ type: 'session', taskId: id })}
          />
        )}
        <main className="main">
          {active ? (
            <SessionView view={active} now={now} onBack={() => setView({ type: 'grid' })} onOpen={(id) => setView({ type: 'session', taskId: id })} />
          ) : (
            <TileGrid tasks={tasks} search={search} now={now} onOpen={(id) => setView({ type: 'session', taskId: id })} onNewTask={() => setNewTaskOpen(true)} />
          )}
        </main>
      </div>
      {newTaskOpen && (
        <NewTaskDialog
          providers={providers}
          settings={settings}
          onClose={() => setNewTaskOpen(false)}
          onCreated={() => {
            setNewTaskOpen(false)
            setView({ type: 'grid' })
          }}
        />
      )}
      {queueOpen && <QueueDrawer tasks={tasks} settings={settings} onClose={() => setQueueOpen(false)} />}
      {settingsOpen && settings && (
        <SettingsDialog
          settings={settings}
          providers={providers}
          versions={versions}
          appInfo={appInfo}
          onClose={() => setSettingsOpen(false)}
          onSaved={() => setSettingsOpen(false)}
        />
      )}
      {alertsOpen && (
        <AlertCenter
          alerts={alerts}
          onClose={() => setAlertsOpen(false)}
          onOpenTask={(taskId) => setView({ type: 'session', taskId })}
        />
      )}
    </div>
  )
}
```

- [ ] **步骤 4：验证类型检查与构建**

运行：`npm run typecheck && npm run build`
预期：通过。

> 实现修订（审查后）：AlertCenter 与 SettingsDialog 采用 overlay `onMouseDown` 目标判定 + Escape（IME 防护）+ 统一 `busyBlockClose`（saving/upgrading/设为默认/刷新/检查/Webhook 测试）约束关闭与保存；全部异步 IPC 失败用 `formatIpcError` 行内反馈并加 `mountedRef` 防卸载后回调/状态更新；SettingsDialog 升级状态机用 `activeAgentRef` 过滤事件并按 agent 匹配，`upgrading` 仅在 `await upgradeAgent`（主进程完成 checkAll 后）的 `finally` 清除，检查与升级互斥、输出自动滚动；告警/队列数值改为字符串输入态，失焦/保存时用共享 `parseClampedInt` 解析夹紧（空/非法行内报错，不静默改值）；Webhook 测试用序号守卫丢弃过期结果，URL 校验抽到共享 `isValidWebhookUrl`（前缀 + new URL + 无空白/控制字符 + 2048 与主进程对齐），secret 输入为 password；cc-switch 来自缓存时禁用“设为默认”，确认文案按 agent 精确到全局文件并展示备份目录，升级确认含包名；集成状态显示 Node.js 可用性并在 `nodeAvailable=false` 时黄色告警且禁用检查/升级；两弹窗 `memo` 防每秒 tick 重渲染；AlertCenter “查看”仅调 `onOpenTask`、已读操作加同步防重。单测 15 文件 / 333 用例。已知限制：App 事件（new-task/open-task）仍可在升级中强制关闭设置弹窗（主进程升级继续，完成后 versions-changed 刷新；残留输出被忽略）；主进程 Webhook URL 校验仍仅前缀正则+长度（渲染层更严格，方向安全）。

- [ ] **步骤 5：Commit**

```bash
git add src/renderer/src/components/SettingsDialog.tsx src/renderer/src/components/AlertCenter.tsx src/renderer/src/App.tsx
git commit -m "feat: 实现设置页与告警中心

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

## 任务 20：端到端集成测试与真机验收文档

用假 Codex agent 子进程（真实 HTTP 钩子上报 + 真实日志文件）走通 TaskService 的完整链路：建任务 → 启动 → 日志解析 → 完成回合 → 告警 → 退出收尾。不消耗真实 API，也不依赖 node-pty。

**文件：**
- 创建：`tests/fake-agent.mjs`、`tests/integration/taskFlow.test.ts`、`docs/superpowers/smoke-checklist.md`

- [ ] **步骤 1：编写假 agent 与集成测试**

`tests/fake-agent.mjs`：

```js
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

const codexHome = process.env.CODEX_HOME || ''
const transcriptDir = path.join(codexHome, 'sessions', '2026', '12', '25')
fs.mkdirSync(transcriptDir, { recursive: true })
const transcript = path.join(transcriptDir, 'rollout-e2e.jsonl')
const append = (obj) => fs.appendFileSync(transcript, JSON.stringify(obj) + '\n')

console.log('fake agent started: ' + process.argv.slice(2).join(' '))

setTimeout(() => {
  append({ type: 'turn_context', payload: { model: 'fake-model' } })
  append({
    type: 'event_msg',
    payload: { type: 'token_count', info: { total_token_usage: { input_tokens: 1200, cached_input_tokens: 100, cache_write_input_tokens: 0, output_tokens: 30 } } }
  })
  append({ type: 'event_msg', payload: { type: 'item_completed', item: { type: 'CommandExecution', command: ['echo', 'hi'] } } })
  append({ type: 'event_msg', payload: { type: 'task_complete', last_agent_message: 'done' } })
  const reporter = process.env.AGENT_PANEL_FAKE_REPORTER
  if (reporter) {
    setTimeout(() => {
      try {
        execFileSync(process.execPath, [reporter, 'codex', JSON.stringify({ type: 'agent-turn-complete', 'thread-id': 'th-e2e' })], { env: process.env, timeout: 3000 })
      } catch {
        // ignore
      }
    }, 200)
  }
}, 300)

process.stdin.on('data', (d) => {
  if (d.toString().includes('exit')) process.exit(0)
})
process.stdin.resume()
```

`tests/integration/taskFlow.test.ts`：

```ts
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { TaskService } from '../../src/main/queue/taskService'
import { HookServer } from '../../src/main/monitor/hookServer'
import type { PtyLike, PtySpawner } from '../../src/main/sessions/sessionManager'
import { openDb } from '../../src/main/db/db'
import { getTask, listEvents } from '../../src/main/db/taskRepo'
import { getUsage } from '../../src/main/db/usageRepo'
import type { Alert } from '../../src/shared/types'

const fakeScript = path.resolve('tests/fake-agent.mjs')
const reporter = path.resolve('resources/hook-reporter.cjs')
const dirs: string[] = []
const cleanups: (() => Promise<void> | void)[] = []

afterEach(async () => {
  for (const c of cleanups.splice(0)) await c()
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

const waitFor = async (fn: () => boolean, timeoutMs = 10000): Promise<void> => {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (fn()) return
    await new Promise((r) => setTimeout(r, 50))
  }
  throw new Error('waitFor 超时')
}

describe('端到端任务流（假 Codex agent）', () => {
  it('runs a task through logs, hooks, usage, completion alert and exit', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ap-e2e-'))
    dirs.push(dir)
    process.env.AGENT_PANEL_FAKE_REPORTER = reporter

    const hookServer = new HookServer((msg) => svc.handleHook(msg))
    await hookServer.start()
    cleanups.push(() => hookServer.stop())

    const db = openDb(':memory:')
    const toasts: Alert[] = []
    let svc!: TaskService

    const childSpawner: PtySpawner = (file, args, opts) => {
      const fullArgs = file === 'fake' ? [fakeScript, ...args] : args
      const command = file === 'fake' ? process.execPath : file
      const child = spawn(command, fullArgs, { cwd: opts.cwd, env: opts.env, stdio: ['pipe', 'pipe', 'pipe'] })
      let dataCb: (d: string) => void = () => {}
      let exitCb: (e: { exitCode: number | null }) => void = () => {}
      child.stdout.on('data', (d) => dataCb(d.toString()))
      child.on('exit', (code) => exitCb({ exitCode: code }))
      const pty: PtyLike = {
        pid: child.pid ?? 0,
        onData: (cb) => {
          dataCb = cb
        },
        onExit: (cb) => {
          exitCb = cb
        },
        write: (d) => child.stdin.write(d),
        resize: () => {},
        kill: () => child.kill()
      }
      return pty
    }

    svc = new TaskService({
      db,
      appData: dir,
      hookReporterPath: reporter,
      pricingFallbackPath: path.join(dir, 'none.json'),
      ccSwitchDir: path.join(dir, 'no-cc'),
      hookUrl: hookServer.url,
      hookToken: hookServer.token,
      notifier: {
        toast: (a) => toasts.push(a),
        trayUpdate: () => {},
        sound: () => {},
        webhook: async () => ({ ok: true })
      },
      emit: () => {},
      spawnPty: childSpawner,
      commandResolver: () => 'fake'
    })
    cleanups.push(() => svc.shutdown())

    const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'ap-e2e-work-'))
    dirs.push(dir2)
    const [task] = svc.createTasks([{ prompt: 'do it', workdir: dir2, agent: 'codex', providerId: '' }])

    const pollTimer = setInterval(() => svc.poll(), 100)
    cleanups.push(() => clearInterval(pollTimer))

    await waitFor(() => getTask(db, task.id)?.status === 'idle')
    const afterIdle = getTask(db, task.id)!
    expect(afterIdle.cliSessionId).toBe('th-e2e')

    const u = getUsage(db, task.id)
    expect(u?.inputTokens).toBe(1200)
    expect(u?.outputTokens).toBe(30)
    expect(u?.cacheReadTokens).toBe(100)
    expect(u?.model).toBe('fake-model')

    const events = listEvents(db, task.id)
    expect(events.some((e) => e.kind === 'tool_use' && e.summary === '运行 echo hi')).toBe(true)
    expect(events.some((e) => e.kind === 'turn_end')).toBe(true)

    await waitFor(() => toasts.some((a) => a.type === 'completed' && a.level === 'normal'))

    svc.writeTerminal(task.id, 'exit\n')
    await waitFor(() => getTask(db, task.id)?.status === 'closed')
    expect(getTask(db, task.id)?.exitCode).toBe(0)

    delete process.env.AGENT_PANEL_FAKE_REPORTER
  })
})
```

运行：`npx vitest run tests/integration/taskFlow.test.ts`
预期：PASS。

- [ ] **步骤 2：编写真机验收清单**

`docs/superpowers/smoke-checklist.md`：

```markdown
# Agent Panel 真机验收清单

在安装了真实 `claude`、`codex` 的 Windows 机器上执行（`npm run dev`）。

1. [ ] 新建单个 Claude 任务（选 cc-switch 里的 provider）→ 终端自动打开并收到 prompt → 宫格卡片出现当前动作/Todo/token 实时更新 → 回合结束弹出完成通知。
2. [ ] 批量模式一次输入 5 条 prompt、并发设为 2 → 前 2 个运行、其余排队 → 第 1 个回合结束（idle）后第 3 个自动启动；在队列抽屉调整顺序与取消生效。
3. [ ] 新建 Codex 任务并选非默认 provider → 会话按该 provider 运行；检查 `~/.codex/config.toml` 未被改动。
4. [ ] 在 Claude 会话触发权限确认后放置超过 2 分钟 → 按设置矩阵触发等待确认超时告警（toast/托盘/提示音/Webhook）；处理后状态回到运行中。
5. [ ] 在任务管理器中杀掉某个正在运行的终端进程 → 触发异常中断强告警。
6. [ ] 关闭并重开面板 → 历史任务、终端日志、token 统计保留；对已完成的 Claude 与 Codex 任务点“恢复”→ 能接回原会话上下文；恢复期间面板崩溃/退出后对应任务显示已中断。
7. [ ] 四个告警渠道逐一验证：系统通知点击跳转任务；托盘 tooltip 计数正确；提示音强/普通不同；钉钉/飞书/企微 Webhook 用“发送测试”与真实告警各发一次。
8. [ ] 设置 → 版本管理：检查更新显示本地/最新版本；一键升级成功；故意断网后点升级显示 npm 错误且旧版本仍可用；升级时已有会话不受影响。
9. [ ] 设置 → 模型配置：在 cc-switch 新增一个 provider 后点刷新可见；“设为默认”生效（cc-switch 与全局配置被更新，备份目录生成），重启 cc-switch 确认显示一致。
10. [ ] 新建任务弹窗的批量模式、立即运行、模型候选；搜索框过滤侧栏与宫格；关闭窗口最小化到托盘，托盘菜单显示面板/新建任务/退出；开机自启开关生效。
```

- [ ] **步骤 3：运行全部测试并提交**

> 实现修订（审查后）：fake-agent 在写入 `turn_context/token_count/item_completed` 后同步调用 reporter（先完成 hook 的 `thread-id` 与 `turn_end`），再追加 `task_complete`，消除日志先 idle 而 `cliSessionId` 未写入的竞态；reporter 路径经 spawner 子进程 env 注入（不修改 `process.env`），`CODEX_HOME` 为空时明确失败。集成测试用 `import.meta.url` 定位脚本、捕获 stdout/stderr 尾部与轮询异常用于诊断、`waitFor` 5s、`close` 事件 + UTF-8 编码、cleanup 逆序并等待子进程退出后再删临时目录、清理失败 `console.warn`；保留 usage 1200/30/100、model、tool_use、turn_end/completed 各 1 次、closed+exitCode 0 断言，并新增无 notify 时仅靠日志解析进入 idle 的 fallback 用例（16 文件 / 335 用例）。为让真机验收第 11 条可执行，`SettingsDialog` 集成状态页新增 `claudeHooksMode` 下拉（flag/global，保存时主进程 `settingsSave` 负责备份合并全局 hooks），并补充说明文字。`smoke-checklist.md` 修正第 5 条告警类型（failed/interrupted 视退出码）、第 11 条改用 UI 入口与可观察判据（6 个 hook 事件含 SessionEnd）、第 12 条 notify 观察判据、第 13 条 `--` 参数顺序、第 14 条无 node PATH 需用构建后的 electron.exe 验收、第 9 条并入 cc-switch 写回真实切换流程与风险提示。

运行：`npm test && npm run typecheck`
预期：全部 PASS。

```bash
git add tests/fake-agent.mjs tests/integration/taskFlow.test.ts docs/superpowers/smoke-checklist.md
git commit -m "test: 增加假 agent 端到端测试与真机验收清单

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

## 任务 21：打包与收尾

**文件：**
- 创建：`scripts/gen-assets.mjs`、`electron-builder.yml`、`resources/pricing-fallback.json`、`README.md`
- 生成：`resources/tray.png`、`resources/tray-alert.png`、`resources/icon.png`

- [ ] **步骤 1：生成图标资源**

`scripts/gen-assets.mjs`：

```js
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'

function crc32(buf) {
  let c = ~0
  for (const b of buf) {
    c ^= b
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1))
  }
  return (~c) >>> 0
}

function chunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const td = Buffer.concat([Buffer.from(type), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(td))
  return Buffer.concat([len, td, crc])
}

function makePng(size, color, dotColor) {
  const raw = Buffer.alloc((size * 4 + 1) * size)
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0
    for (let x = 0; x < size; x++) {
      const o = y * (size * 4 + 1) + 1 + x * 4
      let [r, g, b, a] = color
      if (size > 4) {
        const pad = Math.floor(size * 0.18)
        if (x < pad || y < pad || x >= size - pad || y >= size - pad) [r, g, b, a] = [13, 17, 23, 255]
      }
      if (dotColor) {
        const cx = size * 0.68
        const cy = size * 0.32
        const rad = Math.max(1.5, size * 0.26)
        if ((x - cx) ** 2 + (y - cy) ** 2 <= rad ** 2) [r, g, b, a] = dotColor
      }
      raw[o] = r
      raw[o + 1] = g
      raw[o + 2] = b
      raw[o + 3] = a
    }
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(size, 0)
  ihdr.writeUInt32BE(size, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}

const out = 'resources'
fs.mkdirSync(out, { recursive: true })
fs.writeFileSync(path.join(out, 'tray.png'), makePng(16, [31, 111, 235, 255]))
fs.writeFileSync(path.join(out, 'tray-alert.png'), makePng(16, [31, 111, 235, 255], [248, 81, 73, 255]))
fs.writeFileSync(path.join(out, 'icon.png'), makePng(256, [31, 111, 235, 255], [255, 255, 255, 255]))
console.log('assets generated')
```

运行：`node scripts/gen-assets.mjs`
预期：生成 `resources/tray.png`、`resources/tray-alert.png`、`resources/icon.png`。

- [ ] **步骤 2：写入打包配置与说明**

`resources/pricing-fallback.json`：

```json
{ "version": 1, "models": [] }
```

`electron-builder.yml`：

```yaml
appId: com.oksec.agent-panel
productName: Agent Panel
directories:
  output: release
files:
  - out/**
  - package.json
extraResources:
  - from: resources
    to: .
    filter:
      - hook-reporter.cjs
      - pricing-fallback.json
      - tray.png
      - tray-alert.png
asarUnpack:
  - node_modules/node-pty/**
  - node_modules/better-sqlite3/**
npmRebuild: true
win:
  target:
    - nsis
    - dir
  icon: resources/icon.png
nsis:
  oneClick: false
  allowToChangeInstallationDirectory: true
  createDesktopShortcut: true
```

`README.md`：

```markdown
# Agent Panel

Windows 桌面端的 Claude Code / Codex 会话管理面板：内嵌真实终端（PTY + xterm.js），统一新建任务与排队、实时监控进度与 token、四渠道告警、集成 cc-switch 模型配置与 CLI 版本升级。

设计规格：`docs/superpowers/specs/2026-12-25-agent-panel-design.md`  
实现计划：`docs/superpowers/plans/2026-12-25-agent-panel.md`

## 开发

```bash
npm install
npm run dev          # 启动 Electron 开发模式
npm test             # 运行全部测试（含假 agent 端到端测试）
npm run typecheck    # 类型检查
npm run build        # 构建 out/
npm run package      # 构建并打包到 release/（NSIS 安装包 + 免安装目录）
```

## 数据位置

- 数据库：`%APPDATA%\agent-panel\panel.db`
- 终端日志：`%APPDATA%\agent-panel\logs\<taskId>.log`
- Codex 会话配置：`%APPDATA%\agent-panel\codex-homes\<taskId>\`
- 写回备份：`%APPDATA%\agent-panel\backups\`

## 实现注意

- 实现外部工具行为前先运行 `node scripts/probe.mjs` 并把结论记录在 `docs/superpowers/verification-notes.md`。
- 真机验收步骤见 `docs/superpowers/smoke-checklist.md`。
- 原生模块（`node-pty`、`better-sqlite3`）打包时由 electron-builder 重新编译；如打包报缺编译工具，先在 PowerShell 安装 Visual Studio Build Tools（C++ 工作负载）后重试。
```

- [ ] **步骤 3：打包验证**

运行：`npm run package`
预期：`release/` 下生成安装包与 `win-unpacked/` 目录；启动 `release/win-unpacked/Agent Panel.exe` 能打开面板（无真实 API 调用时也应正常显示空状态）。若打包环境暂时缺少签名/网络，可用 `npx electron-builder --dir` 先验证免安装目录版。

> 实现修订（打包验证后）：`npmRebuild: true` 在本机因缺少 Visual Studio Build Tools（node-gyp 找不到 VS）失败，改为 `npmRebuild: false`：`better-sqlite3@13.2.0` 与 `node-pty` 自带 win32-x64 预编译二进制，经 `asarUnpack` 解包后在 Electron 45.8.2 下以 `ELECTRON_RUN_AS_NODE=1 "release/win-unpacked/Agent Panel.exe"` 从打包 asar 实测 `better-sqlite3` 查询与 `node-pty` spawn 均可用；README 已说明原因与更换 Electron/平台时的复核方式。`src/main/index.ts` 的 `setAppUserModelId` 改为 `com.oksec.agent-panel` 与 `appId` 对齐。`npx electron-builder --dir` 与 `npm run package` 均成功：`release/Agent Panel Setup 0.1.0.exe`（约 130MB，未签名）与 `release/win-unpacked/`（约 407MB）；`resources/` 下四个 extraResources 文件与 `app.asar.unpacked` 两个原生模块的预编译二进制均已核对存在。未启动真实 GUI（窗口/托盘/Toast AUMID/安装流程留待 smoke-checklist 第 16 条真机验收）。`gen-assets.mjs` 以脚本位置定位仓库根并生成三张 PNG；`scripts/gen-assets.mjs`、图标、`pricing-fallback.json`、`electron-builder.yml`（含注释）、README 已提交。已知非阻塞优化（未做）：裁剪 asarUnpack 中非 win32-x64 平台二进制/源码与多余 Electron locales 可减小约 30MB+ 解包体积；托盘 16×16 图标在高 DPI 下可补 `@2x` 变体。

- [ ] **步骤 4：最终检查与提交**

运行：`npm test && npm run typecheck && npm run build`
预期：全部通过。

```bash
git add scripts/gen-assets.mjs electron-builder.yml resources/tray.png resources/tray-alert.png resources/icon.png resources/pricing-fallback.json README.md
git commit -m "build: 配置 Windows 打包、托盘图标与项目说明

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

- [ ] **步骤 5：清理临时目录**

删除头脑风暴阶段留在 `C:\Projects\tmp\agent-panel-brainstorm` 的原型文件（不属于项目仓库）。


> 最终整体审查修订（合并前）：修复 Claude transcript 错挂问题——无 sessionId 的回退扫描阈值由 `startedAt - 5000` 收紧为 `startedAt`；`MonitorService` 记录 `tailerPath` 并隔离跨任务占用（模糊绑定时排除其它 Claude runtime 已占用路径，自定义 locate 也做二次防御）；`SessionStart`/会话 ID 到达且精确路径与当前 tailer 不同时丢弃旧 tailer，待精确文件出现后从 0 读取。删除任务后补发 `alerts-changed`，Toast Notification 以 `liveNotifications` Set 持有直至 click/close/failed 或退出；测试夹具与验证笔记中的内部域名/Provider 名替换为 `example.com` / `demo`。已知残余（非阻塞，记录备查）：会话 ID 到达前窗口期内若 hooks 不可用仍可能发生模糊匹配互换/错挂（后续可评估启动时 `--session-id <uuid>` 预生成）；切换精确文件时之前已发出的用量增量无法回滚、内存进度计数可能残留；stuck 告警未计入终端输出增长；运行时长按墙钟计算（idle 期间仍累加）；recentWorkdirs 写入后不主动广播；新建任务不校验目录存在/CLI 可用；会话视图无 Esc 退出/最近事件展示；Webhook 消息字段与连续失败提示从简；global hooks 保存失败仅主进程日志；CMD 兜底路径仍存在参数二次解析风险（npm 标准 shim 已解析为直接启动）；Codex 多行 notify 去重未处理；版本升级无取消入口。

> 后续扩展修订（主题 / 四 Agent / Skills，2026-12-25）：
> - T1 主题与宫格美化（`c25e661`，修复 `88c23f5`、`4640d51`）：新增 `src/shared/themes.ts`（7 套主题、57 个 CSS 变量与终端调色板）与 `src/renderer/src/theme.tsx`，顶栏 `✦` 与设置页可切换并持久化 `AppSettings.theme`；宫格卡片重做（渐变顶条、状态点/等待/失败动效、provider/model 标签、终端内嵌、状态胶囊、todo 进度、用量胶囊）；修复隐藏 `.xterm-helper-textarea` 键盘焦点陷阱（非交互时 `tabIndex=-1` 且 capture mousedown 阻止聚焦，卡片 aria-label 补全全部可见信息）、主题切换竞态（单调序号 + 仅最新请求确认，settings 晚到补发、失败回退）、TopBar 主题弹层对话框焦点语义、SettingsDialog 主题草稿同步、matrix 主按钮对比度 ≥4.5 与 `color-scheme`。
> - T2 四 Agent 接入（`20fe27b`，修复 `ec2d48b`、`0185c9c`、`9bddbb0`）：`AgentKind` 扩展为 claude/codex/opencode/pi，`AGENT_KINDS/AGENT_META/AGENT_PACKAGES`（含 skillPrefix 与 supportsDefaultSwitch）；cc-switch 读取 4 类 provider/默认键/模型限定，OpenCode/Pi 不支持面板内设为默认；版本管理 4 个包、Pi 用 `omp --version`；Pi 启动（`ompLaunch`：隔离 `omp-homes/<taskId>`、models.json/config.yml、`--model provider/model` 归属解析、`--session-dir`、`--session-id`/`--resume`）、监控（`ompParser` 按真实 `stopReason` 仅 `stop` 判完成、toolResult phases todo、model_usage 辅助用量不覆盖主模型、`error`/`length` 不直接收尾以适配内部重试）与会话定位；OpenCode 改用 `opencode run` 非交互模式（退出码 0 触发 completion 告警并释放槽位），无用量/恢复；用户技能同步到隔离 Codex/Pi home（原子替换，活跃共享任务跳过）；最终审查后 Codex 恢复任务以 `startedAt: 0` 定位旧会话作基线、OpenCode 合并 config 与 provider、STATUS_META 改用主题变量；`noteTerminalActivity` 仅 opencode 用于 stuck 告警节流刷新。
> - T3 Skills 补全（`d8a9bf3`，修复 `601808e`、`29298c2`、`5a9e8b8`、`b2fffc8`、`6622278`）：`skillScanner` 按 Agent 扫描用户/项目技能目录（BOM/CRLF、frontmatter 引号/块标量/续行/行内注释、符号链接、git 根祖先、200 上限、64 KiB 读取上限、用户目录 scope 保护），IPC `skills:list` + preload `listSkills`；`skillAutocomplete` 纯逻辑（codex `$`/其余 `/`、token 边界吸收合法 query 字符、前缀优先过滤、`/`、`$`、`/skill:` 插入）；NewTaskDialog 集成防抖加载、`↑/↓/Enter/Tab/Esc`、`⚡ Skills` 按钮模式（范围随光标更新、不随输入自动开关）、IME 与修饰键保护、主题变量样式；为测试纯逻辑在 `tsconfig.node.json` include 中纳入 `src/renderer/src/skillAutocomplete.ts`。
> - 测试基线：19 个测试文件 / 494 个用例通过（`npm test`），`npm run typecheck` 与 `npm run build` 通过；真机交互仍以 `docs/superpowers/smoke-checklist.md` 第 17–19 条验收。
