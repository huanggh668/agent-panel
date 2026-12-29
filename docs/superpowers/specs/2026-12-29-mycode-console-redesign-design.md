# MyCode 风格控制台改版设计

> 日期：2026-12-29。状态：已确认（控制台外壳 + 核心页面）。参考：本机 MyCode 控制台（v1.20.13）主窗口与各导航页。

## 目标

将 Agent Panel 调整为一版 MyCode 风格控制台：左侧品牌导航 + 工作区切换、顶部面包屑与新建/主题、总览统计与筛选、会话卡片网格、右侧实时动态/快捷操作、底部本机悬浮栏，并新增总览/会话/技能/规范文件/MCP/告警/模型配置/设置核心页面。保留现有四 Agent、队列与并发控制、告警、模型配置/价格、外部会话接管、CLI 版本管理等能力。

## 非目标

- 不做 MyCode 的 Shell 独立页面、远程空间/本机协助远程接入、专家、Rainbow 设备、公司配置同步。
- 技能页不做新建/安装技能；MCP 页不做实时连接测试与工具清单。
- 不改变现有任务执行、Provider/价格存储、外部会话接管与告警投递语义。

## 布局外壳

- **左导航**（约 220px，可折叠保留现有侧栏折叠按钮可选）：
  - 品牌：`Agent Panel.` + 副标题 `Agent 智慧控制台`，琥珀橙图标。
  - 导航：总览（运行中数量徽标）、会话、技能、规范文件、MCP、告警（未读徽标）、模型配置、设置。
  - 工作区：显示工作区列表（名称=目录末段、完整路径、该工作区任务数），当前工作区琥珀高亮；`＋ 添加工作区` 调目录选择并写入 `settings.workspaces`；支持从列表移除；无显式工作区时回退显示 recentWorkdirs。
  - 底部版本号 `Agent Panel. v<appInfo.version>`。
- **顶部栏**：面包屑 `Agent Panel. / <页面标题>`；右侧并发/排队状态按钮（打开队列抽屉）、主题选择、橙色 `＋ 新建` 分裂按钮（主按钮新建任务，下拉含「接管外部会话」）。
- **底部悬浮栏**：`本机 · <appInfo.hostname>`、`＋` 新建按钮、`Alt ← → 切换工作区` 提示。
- **快捷键**：`Ctrl+N` 新建任务，`Ctrl+1..8` 切换页面，`Alt+←/→` 切换工作区，`Esc` 关闭弹窗（沿用各弹窗自身 Esc 处理）。
- **默认主题**：调整 `dark` 为 MyCode 风格「石墨 + 琥珀橙 + 绿色运行态」；其余 6 套主题保持可切换；`styles.css :root` 与 `themes.ts dark` 同步（主题测试校验一致性）。
- 现有 `TopBar` / `Sidebar` / `TileGrid` 由新控制台组件替换；保留 `SessionView`、`TerminalPane` 与各弹窗组件。

## 页面

### 总览（Overview）

- 顶部统计区：
  - 今日 Token 卡：总 Token、今日任务数、输入/输出/缓存读取/缓存写入占比堆叠条与图例、与总览公式行。
  - 运行画像卡：今日完成任务数、当前运行中/等待确认数、预估费用、缓存命中率；最近 30 天用量柱状图（从 `usage:daily-range` 获取，缺日补零）与日均。
- 状态筛选 chips：全部、运行中、等待确认、待命（idle）、已完成（closed）、异常（failed/interrupted）、排队、已取消；含数量。右侧提示「点击卡片打开会话 · 拖拽卡片可调整顺序」。
- 会话卡片网格（2 列，窄屏 1 列）：状态点、标题、状态胶囊、置顶星标、Agent 徽标、工作区名、Provider/模型、只读终端预览（TerminalPane，pointer-events:none）、当前动作/错误摘要、耗时、Token/费用、归档按钮。已归档任务不在总览显示。支持置顶与拖拽排序（localStorage 持久化 `agent-panel:card-prefs`，新任务按时间倒序补入）。点击卡片打开会话详情；归档按钮二次确认。
- 右侧栏：
  - **实时动态 LIVE**：合并 `events:recent`（任务事件，带任务标题/Agent）与最新告警（alerts），按时间倒序显示最近 20 条；每 3 秒刷新一次；空态提示。
  - **快捷操作**：新建任务（Ctrl N）、接管外部会话、打开队列、告警中心、模型配置、设置，以及工作区切换提示。
- 底部悬浮栏如上。

### 会话（Sessions）

- 表格：会话（标题 + 状态胶囊）、Agent/工作区、工作目录、Provider/模型、耗时、用量/费用、操作；包含已归档（带已归档标记）。
- 顶部支持状态筛选与标题/目录/模型搜索；操作：打开、恢复（满足 `canResumeTask`）、弹出独立窗口、归档/取消归档、删除（二次确认）。
- 行点击打开会话详情。

### 技能（Skills）

- 后端聚合当前工作区下四个 Agent 的扫描结果：同名技能合并，记录 `agents` 与各来源（agent、scope、filePath）；`skills:catalog(workdir)` 返回目录。
- 页面：左侧搜索框 + 技能列表（名称、描述、来源 Agent 标签）；右侧详情显示描述、scope/来源路径、SKILL.md 内容（`skills:detail(workdir, name)` 按名重新扫描定位文件，读取上限 64 KiB），支持刷新、打开所在目录（revealPath）。

### 规范文件（Spec files）

- 文件清单：`specFiles:list(workspace)`：
  - 全局用户级：`<home>/.claude/CLAUDE.md`、`<home>/.codex/AGENTS.md`（不存在也列出，可新建）。
  - 工作区根：`<workspace>/CLAUDE.md`、`<workspace>/AGENTS.md`（不存在也列出）。
  - 项目级：在工作区下最多两层子目录中查找已存在的 `CLAUDE.md` / `AGENTS.md`（跳过隐藏目录、`node_modules`、符号链接目录；最多 100 条）。
- 页面：左侧文件列表（按全局/工作区/项目分组，显示路径、未创建/大小/修改时间）；右侧编辑器（textarea 等宽字体，重置/保存，未保存提示，保存后显示时间）；保存调用 `specFiles:save` 写回原文件：工作区/项目文件原子写；全局用户级文件先备份到 appData 备份目录后原子写；写入内容上限 256 KiB，UTF-8 无 BOM。
- `specFiles:read(workspace, filePath)` / `save` 均先用 `listSpecFiles` 生成允许路径集合并校验 filePath 必须命中，拒绝路径穿越/非规范文件名。

### MCP（MCP 服务）

- 管理 Claude Code 的 `~/.claude.json` 中 `mcpServers`：
  - 列表返回 enabled 服务（来自 `~/.claude.json` 的 `mcpServers`）与 disabled 服务（来自面板数据库 settings key `mcp_disabled_claude`），字段：name、enabled、type（stdio/http/sse/unknown）、command、args、url、envKeys、cwd、source。
  - `mcp:save(input)` 新增/编辑：校验 name `^[A-Za-z0-9._-]{1,64}$`，type；stdio 必须有 command，http/sse 必须有 http(s) url；env 文本以 KEY=VALUE 每行解析，支持保存占位符 `••••••••` 或留空时保留已有 env 值；写入前备份 `~/.claude.json.bak` 并以原子写更新 `~/.claude.json`（保留其他顶层键与其它 mcpServers）。
  - `mcp:toggle(name, enabled)`：停用从 `~/.claude.json` mcpServers 移除并存入面板 DB；重新启用从 DB 取回并写回 `mcpServers`；都备份并原子写。
  - `mcp:delete(name)`：从启用与停用存储中移除；若改了 `~/.claude.json` 则备份原子写。
- 页面：顶部统计（x / y 已启用）、添加按钮；每个服务卡片显示名称、状态、类型、配置文件来源、命令/URL、env 键、启用开关、编辑/删除按钮；新增/编辑弹窗；错误提示。env 值不回传渲染层（仅返回键名），编辑时留空或占位符保留原值。

### 告警 / 模型配置 / 设置

- 告警：复用现有 `AlertCenter` 内容，嵌入页面展示（列表、未读高亮、标记已读/全部已读、查看任务）；Esc 不再关闭页面；告警规则仍在设置内调整。
- 模型配置 / 设置：现有 `SettingsDialog` 增加 `embedded` 与 `initialTab` 支持，作为主内容页渲染（模型配置页默认 models tab；设置页默认 general tab，仍可切换其余 tab）；保存逻辑不变。设置 general 页增加工作区添加/移除（保存）。
- 队列抽屉、新建任务弹窗、接管弹窗、ProviderEditor 等保持现有浮层方式。

### 会话详情与独立窗口

- 主内容区选中任务时显示现有 `SessionView`（返回按钮回到之前的页面）；顶部栏面包屑追加 `/ 会话`。
- 新增 `tasks:popout(taskId)`：创建独立 BrowserWindow（不可最小化到托盘，关闭即销毁），加载渲染入口带 `?popout=<taskId>`；Renderer 检测到 `popout` 参数时渲染 `PopoutApp`：简洁标题栏（标题、状态、关闭）+ 可交互 `TerminalPane`，订阅任务视图更新（listTasks + panel 事件）；主进程 `emit` 广播 `panel:event` 到主窗口与所有独立窗口（缓冲逻辑仅针对主窗口）。

## 数据与 IPC

- `AppSettings` 新增 `workspaces: string[]`（默认 []）；`mergeSettings` 做类型过滤；`sanitizeSettings` 校验：数组最多 20 项、每项 trim 后非空 ≤1024、无控制字符、去重；允许渲染层更新（与 recentWorkdirs 不同）。
- `AppInfo` 新增 `version: string`、`hostname: string`。
- 新类型（`shared/types.ts`）：
  - `RecentEvent { id, taskId, taskTitle, agent, ts, kind, summary }`
  - `SkillSource { agent, scope, filePath }`、`SkillCatalogEntry { name, description, scope, agents, sources }`、`SkillDetail { ok, error?, name?, description?, scope?, sources?, content?, filePath? }`
  - `SpecFileInfo { id, fileName, scope: 'global'|'workspace'|'project', label, path, exists, sizeBytes, updatedAt, description }`
  - `McpServerInfo { name, enabled, type, command, args, url, cwd, envKeys, source }`、`McpServerInput { originalName?, name, type, command?, args?, url?, cwd?, envText?, envClear? }`
- 新 IPC（`shared/ipc.ts` / `main/ipc.ts` / `preload/index.ts`）：
  - `usage:daily-range (days=30)`
  - `events:recent (limit=40)`
  - `skills:catalog (workdir)`
  - `skills:detail (workdir, name)`
  - `spec-files:list (workspace)`
  - `spec-files:read (workspace, filePath)`
  - `spec-files:save (workspace, filePath, content)`
  - `mcp:list`
  - `mcp:save (input)`
  - `mcp:toggle (name, enabled)`
  - `mcp:delete (name)`
  - `tasks:popout (taskId)`
- `AppContext` 新增 `openPopout(taskId)`（由 index.ts 注入）。

## 安全与错误处理

- 所有路径由主进程基于允许清单校验；不信任渲染层传任意路径；规范文件仅允许 `CLAUDE.md`/`AGENTS.md` 文件名且命中 `listSpecFiles` 清单。
- 全局规范文件与 `~/.claude.json` 写入前备份（appData 备份目录 / `~/.claude.json.bak`），采用临时文件 + 原子替换；解析失败时拒绝写入并返回错误，不覆盖原文件。
- MCP env 与 Provider 密钥一样：快照不返回 env 值，仅返回键名；保存占位符/空值时保留原 env。
- 所有新单测使用临时目录/临时 DB/假数据，不读写真实用户目录与凭证。

## 测试与验收

- 单测：`usageRepo` 30 天区间、`events:recent` 查询、`workspaces` 设置校验、技能目录合并/详情、规范文件清单/读写/越界拒绝/备份、MCP 读取/保存/启停/删除/备份/env 保留、popout IPC 校验；现有 601 个测试继续通过。
- `npm test`、`npm run typecheck`、`npm run build`、`npm run package` 全部通过；更新 README、smoke-checklist、verification-notes；内置 code-review 后修完问题再打包。
