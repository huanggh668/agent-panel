# Agent Panel 设计规格

- 日期：2026-12-25
- 状态：待用户审查
- 平台：Windows 桌面应用（Electron）
- 项目目录：`C:\Projects\agent-panel`

## 1. 背景与目标

日常在 Windows 上并行开发时，每个 Claude Code / Codex 会话都要单独开一个终端窗口。终端一多就出现：

- 不知道哪个窗口在跑什么任务、进行到哪一步；
- 不容易看清每个会话消耗了多少 token、花了多少钱；
- 会话被中断、卡住或停在权限确认上时没有任何提示；
- 切换模型供应商要在 cc-switch 里来回改全局配置，无法让不同会话用不同配置；
- CLI 版本升级得自己记着去执行。

Agent Panel 是一个直接在本机 Windows 上运行的桌面面板：内嵌真实终端（PTY）来承载 Claude Code 与 Codex 的交互式会话，统一下发任务（支持队列），监控进度与 token 消耗，异常时多渠道告警，并集成 cc-switch 的模型配置管理和两个 CLI 的版本升级。

## 2. 已确认的关键决策

| 议题 | 决策 |
|---|---|
| 终端形态 | A：内嵌真实终端（PTY + xterm.js），完整保留 Claude / Codex 交互式 TUI |
| 交付形式 | A：Electron 桌面应用（React 渲染层），托盘常驻，打包为 Windows 安装包 |
| 任务模型 | B：一个会话 = 一个任务；带任务队列与并发上限，支持批量下发 |
| 监控与告警 | C：日志增量解析 + 事件钩子（Claude hooks / Codex notify）双通道 |
| 告警渠道 | 系统通知、托盘状态、提示音、Webhook（钉钉/飞书/企微），各自带开关 |
| 配置集成 | A：复用 cc-switch 数据 + 会话级独立配置（不污染全局），支持写回默认 |
| 会话生命周期 | A：持久化 + 可恢复（官方 resume），运行中的终端随面板退出而结束 |
| 外部会话 | A：只管理面板自己启动的会话 |
| 版本升级 | A：检测 + 一键升级（npm 全局包） |
| 架构 | 方案一：Electron 单进程 + 模块化边界 |
| 主界面布局 | B：终端宫格（tile grid），点击进入全屏会话视图 |

## 3. 范围

### 3.1 本期范围

1. 新建任务：选工作目录、agent（Claude / Codex）、cc-switch 里的 provider、模型，填 prompt；批量模式。
2. 任务队列与并发控制；任务状态流转与终端交互。
3. 终端宫格主界面 + 全屏会话视图 + 左侧任务列表 + 队列抽屉 + 设置。
4. 监控：当前动作、Todo/步骤进度、token 明细、预估费用、运行时长。
5. 告警：五类规则 × 四类渠道，阈值与开关可配，告警记录与未读计数。
6. cc-switch 读取、会话级配置注入、“设为默认”写回。
7. `claude` / `codex` 版本检查与一键升级。
8. 会话持久化：历史记录、日志回放、token 统计保留、resume 恢复。
9. 托盘、系统通知、开机自启（可选）、关闭到托盘。

### 3.2 明确不做（YAGNI）

- 接入或接管在普通终端里启动的外部会话；
- 后台守护进程 / 关面板继续跑 / 远程或浏览器访问；
- 任务看板（按状态分列卡片）；
- 多用户、云同步；
- Claude / Codex 之外的 agent；
- macOS / Linux；
- 失败任务自动重试、预算限额；
- 面板自身的自动更新。

## 4. 架构

Electron 单进程 + 模块化。主进程负责全部后台能力，渲染进程只做界面，二者通过类型化 IPC 通信；终端数据流用 IPC 通道推送。

```
┌─ Electron 主进程 ───────────────────────────────────────┐
│ SessionManager ── TaskQueue ── Monitor(日志解析 + 钩子接收)│
│      │                │                │                  │
│  PTY(node-pty)     SQLite(WAL)     Notifier(4 渠道)       │
│                                         │                 │
│            ConfigSync(cc-switch) · VersionManager         │
└──────────┬──────────────────────────────┬────────────────┘
     终端数据流 / IPC                  IPC 事件 / 设置
┌──────────┴──────────────────────────────┴────────────────┐
│ Renderer(React): 顶栏 · 侧栏 · 终端宫格 · 全屏会话 · 设置  │
└───────────────────────────────────────────────────────────┘
```

主进程模块职责：

| 模块 | 职责 | 依赖 |
|---|---|---|
| `SessionManager` | 启动/结束 PTY 会话、注入环境、读写终端、首条 prompt 传参、进程树终止、resume | node-pty、ConfigSync |
| `TaskQueue` | 排队、并发名额调度、取消、调整顺序、批量建任务 | DB、SessionManager |
| `Monitor` | 钩子接收服务；按偏移增量解析 Claude/Codex 会话日志；产出状态/进度/token/费用事件；兜底检测 | DB、ConfigSync（价格表） |
| `Notifier` | 按规则与渠道开关发通知：Electron Notification、托盘、声音、Webhook；失败重试；告警入库 | DB、各渠道适配器 |
| `ConfigSync` | 只读 cc-switch 库与设置；生成会话级配置；对照缓存；“设为默认”写回 | cc-switch.db、~/.claude、~/.codex |
| `VersionManager` | 本地版本读取、npm 最新版查询、执行全局升级并流式输出 | npm |
| `Storage` | SQLite 建表/迁移、终端日志文件、备份 | better-sqlite3 |

每个模块只通过明确的接口与其它模块交互，可独立单测。日志解析等计算较重的逻辑放在独立模块，接口保持纯函数式（输入日志行 → 输出事件），便于测试和后续迁移到 utilityProcess。

### 4.1 技术栈

- Electron + TypeScript + Vite（electron-vite）
- React + xterm.js（`@xterm/xterm` + fit addon）
- 主进程：`node-pty`（Windows ConPTY）、`better-sqlite3`
- 测试：Vitest
- 打包：electron-builder → NSIS 安装包 + 免安装目录版
- 原生模块：实现时先确认 `node-pty`、`better-sqlite3` 在目标 Electron 版本下有预编译包，没有则用 electron-rebuild 编译

### 4.2 目录结构

```
agent-panel/
  docs/superpowers/specs/        # 本规格与后续计划
  src/main/                      # 主进程：db/ sessions/ queue/ monitor/ alerts/ config/ version/ ipc/
  src/preload/                   # 类型化 IPC 桥
  src/renderer/                  # React 界面
  src/shared/                    # 共享类型、常量
  resources/                     # hook-reporter.cjs、提示音、图标、内置价格表兜底
  tests/                         # 单测、fixtures、假 agent 脚本
```

## 5. 数据存储

### 5.1 位置

- 数据库：`%APPDATA%\agent-panel\panel.db`（SQLite，WAL 模式）
- 会话终端日志：`%APPDATA%\agent-panel\logs\<taskId>.log`（原始 PTY 输出，供回放；单文件上限 5 MB，超出只保留尾部并做截断标记）
- Codex 会话配置：`%APPDATA%\agent-panel\codex-homes\<taskId>\`

### 5.2 表结构（概要）

**`tasks`**

| 字段 | 说明 |
|---|---|
| `id` | UUID |
| `title` | 标题，默认取 prompt 首行（≤ 30 字，可改） |
| `prompt` | 首条 prompt 原文 |
| `workdir` | 工作目录绝对路径 |
| `agent` | `claude` 或 `codex` |
| `provider_id` / `provider_name` | cc-switch provider id 与名称快照 |
| `model` | 模型名（可空，空表示用 provider 默认） |
| `status` | 见 §6 状态机 |
| `queued_at` / `started_at` / `ended_at` | 时间戳 |
| `exit_code` | 进程退出码（可空） |
| `cli_session_id` | CLI 会话 id（用于 resume；Claude 来自 SessionStart 钩子，Codex 来自日志） |
| `codex_home` | 该任务的 Codex 配置目录（仅 codex 任务） |
| `resume_of` | 从哪个任务恢复而来（可空） |
| `notes` | 备注 |
| `archived` | 是否归档 |
| `error_message` | 失败/中断原因摘要 |

**`usage`**：`task_id`（主键）、`input_tokens`、`output_tokens`、`cache_read_tokens`、`cache_write_tokens`、`model`、`cost_usd`、`cost_unknown`（定价缺失标记）、`updated_at`。

**`usage_daily`**：`day`（本地日期 YYYY-MM-DD，主键）、累计 token 各字段、累计费用。

**`events`**：`id`、`task_id`、`ts`、`kind`（`tool_use` / `todo_update` / `turn_end` / `waiting` / `error`）、`summary`。只存摘要不存全文，每任务保留最近 200 条。

**`alerts`**：`id`、`task_id`、`type`、`level`、`message`、`ts`、`read`、`deliveries`（各渠道结果 JSON）。

**`settings`**：`key` → JSON 值。包括告警配置、阈值、并发上限、Webhook 配置、UI 偏好、最近工作目录、cc-switch 快照缓存。

## 6. 任务与会话生命周期

### 6.1 状态机

```
queued ──调度──▶ running ──回合结束(Stop/notify)──▶ idle（进程仍在线，可继续输入）
   │              │ ▲                                  │
   │              │ └────────用户发新消息──────────────┘
   │              ├─权限请求(Notification)─▶ waiting_permission ─(已确认/放行)─▶ running
   │              │
   │              ├─用户中断─▶ cancelled（不告警）
   │              ├─进程正常退出(code 0)─▶ closed
   │              ├─明确失败(启动失败 / 非零退出码 / 错误终止)─▶ failed（强告警）
   │              └─意外消失(被外部杀死/崩溃/面板退出)─▶ interrupted（强告警）
   └─用户取消─▶ cancelled（不告警）
```

- 交互式 Claude / Codex 跑完一轮不会退出，而是等待下一句输入。因此“任务完成”以**回合结束**为准（`idle`），而不是进程退出；界面显示为“已完成，终端仍在线，可继续输入”。
- `idle` 下进程正常退出（用户输入 `/exit` 等）→ `closed`，不告警。
- `waiting_permission` 仅在钩子可用时判定；钩子不可用时用日志/输出特征（权限确认提示文本）做尽力而为的识别，并以静默超时兜底。
- 面板退出或崩溃时仍存活的任务，下次启动统一改为 `interrupted`（面板退出时不弹告警，仅入库）。

### 6.2 队列与并发

- 先进先出；同一任务可被取消或调整顺序（调整后按新顺序调度）。
- `并发上限` 默认 **3**，可配置，限制同时处于 `running` 或 `waiting_permission` 的任务数。
- `idle` 的会话不占并发名额，避免停留在等输入的终端把队列卡住。
- “立即运行”= 插到队首并立即尝试调度；名额已满则排在队首等待。
- 调度器在任务进入终态、进入 `idle`、或并发上限调整后立即重新调度。

### 6.3 批量下发

- 新建任务弹窗里打开“批量模式”，每行一条 prompt（忽略空行），每行生成一个任务，共享同一组目录 / agent / provider / 模型设置，全部进入队列。
- 每个任务的标题默认取该条 prompt 的前 30 字。

### 6.4 启动会话与首条 prompt

- 每个任务一个独立 PTY（Windows ConPTY），通过解析 npm 全局 shim 启动对应 CLI（`claude` 或 `codex`）。
- 首条 prompt 以**命令行启动参数**传入（`claude "<prompt>"` / `codex "<prompt>"`），不模拟键盘输入。
- 用户可在终端里继续完整交互（权限确认、斜杠命令、追加消息等）。
- 用户点击“中断”时：向 PTY 发送 Ctrl+C 并终止进程树（`taskkill /T /F`），状态记为 `cancelled`。
- 传给 PTY 的环境变量中附带：`AGENT_PANEL_TASK_ID`、`AGENT_PANEL_HOOK_URL`、`AGENT_PANEL_HOOK_TOKEN`（供钩子上报）。

### 6.5 恢复（resume）

- 对 `idle`、`closed`、`interrupted`、`failed`（已有 `cli_session_id`）的任务提供“恢复”。
- 恢复会新建一个任务，`resume_of` 指向原任务，沿用原工作目录与 provider/模型配置：
  - Claude：`claude --resume <cli_session_id>`（如有新 prompt 则一并传入）；
  - Codex：`codex resume <cli_session_id>`，且**复用原任务的 `codex_home`**，保证能找到会话历史。
- 原任务记录保持不变。

## 7. 会话级配置注入（不污染全局）

### 7.1 Claude

- 从 cc-switch 该 provider 的 `settings_config.env` 取环境变量（如 `ANTHROPIC_BASE_URL`、`ANTHROPIC_AUTH_TOKEN` 等），合并进该 PTY 进程的环境。
- 模型选择通过 `--model <model>` 覆盖。
- 不修改 `~/.claude/settings.json`。

### 7.2 Codex

- 为任务生成独立目录 `%APPDATA%\agent-panel\codex-homes\<taskId>\`：
  - 写入由 provider `settings_config.config` 生成的 `config.toml`（追加 `notify` 通知钩子配置）；
  - 写入由 `settings_config.auth` 生成的 `auth.json`；
  - 复制 `config` 中引用的配套文件（如 `cc-switch-model-catalog.json`）；
  - 会话日志产在该目录的 `sessions/` 下，Monitor 从该目录读取。
- 启动时设置 `CODEX_HOME` 指向该目录。模型选择通过 `-m <model>` 覆盖。
- 任务被**彻底删除**时一并删除其 `codex_home`；归档或普通历史保留。

### 7.3 cc-switch 数据源

- 只读打开 `~/.cc-switch/cc-switch.db`（设置 busy_timeout），读取：
  - `providers` 表中 `app_type` 为 `claude` / `codex` 的条目：`id`、`name`、`settings_config`、`category`、`website_url`、`notes`、`cost_multiplier`、`is_current`、`provider_type`；
  - `provider_endpoints` 中对应 provider 的端点；
  - 当前默认 provider 取自 `~/.cc-switch/settings.json` 的 `currentProviderClaude` / `currentProviderCodex`（缺失时回退 `is_current`）。
- 更新时机：面板启动、打开新建任务弹窗、手动刷新、监听数据库文件修改时间。每次成功读取后写入 `settings` 作快照缓存；库缺失或被锁时使用快照并给出“来自缓存”提示。
- 模型候选项从 provider 配置中提取（如 `ANTHROPIC_MODEL`、`ANTHROPIC_DEFAULT_*`、Codex `config` 里的 `model` 等），输入框可手填。

### 7.4 “设为默认”写回

- 更新 cc-switch 数据库的 `is_current` 与 `settings.json` 当前 provider，并按 cc-switch 的转换规则写 `~/.claude/settings.json`、`~/.codex/config.toml` 与 `auth.json`，使全局默认立即生效。
- 安全措施：
  1. 实现前用 cc-switch 实际切换一次，逐字节对照其写盘结果，严格复刻转换逻辑；
  2. 写入前备份原文件与数据库；
  3. 检测到 cc-switch 进程在运行时提示用户先关闭再操作；
  4. 任一步骤校验失败即中止并恢复备份，不留半写状态；
  5. 界面提示该操作影响全局默认配置。
- 若实测无法可靠复刻，则降级为“只在面板内切换默认 provider（不改全局）”，并在设置页说明。

## 8. 监控

### 8.1 通道一：事件钩子（实时）

- **Claude**：面板生成独立的 hooks 设置文件，通过 `claude --settings <文件>` 随会话加载。若实测该参数无法加载 hooks，则退回合并写入 `~/.claude/settings.json`：写前备份，检测到被 cc-switch 覆盖后自动补回，并在设置页显示状态。
  - 监听事件：`SessionStart`（记录会话 id、确认启动）、`UserPromptSubmit`（→ `running`）、`PostToolUse`（进度）、`Notification`（`permission_prompt` → `waiting_permission`；`idle_prompt` 参考）、`Stop`（→ `idle`，回合结束）、`SessionEnd`（进程结束）。
- **Codex**：在会话独立 `CODEX_HOME` 的 `config.toml` 中配置 `notify`，在 `agent-turn-complete` 时回调面板（→ `idle`）。
- **钩子实现**：随应用打包的 `hook-reporter.cjs`，读取环境变量中的任务 id 与上报地址/token，连同 stdin 的钩子 JSON 发往本机 `127.0.0.1` 随机端口，带 token 鉴权；不在钩子内做复杂逻辑，失败静默退出以免阻塞 CLI。
- 面板主进程启动时创建钩子接收服务（仅绑定 `127.0.0.1`）。

### 8.2 通道二：日志增量解析（统计与兜底）

- 每 500 ms–1 s 按字节偏移读取新增行：
  - **Claude**：`~/.claude/projects/<编码工作目录>/<cli_session_id>.jsonl`。从 assistant 消息取 usage（input / output / cache_read / cache_create 与模型）；从工具调用块取动作摘要（`Edit`/`Write` 文件名、`Bash` 命令、`Read` 文件等）；从 `TodoWrite` 取任务清单进度。
  - **Codex**：`<codex_home>/sessions/.../rollout-*.jsonl`。取 `token_count` 事件的累计用量（按增量更新到任务用量）、命令执行与文件改动条目。
- 文件定位：Claude 优先用 SessionStart 钩子给出的会话 id 拼路径，否则按工作目录 + 启动时间匹配最新文件；Codex 在对应 `codex_home` 的 `sessions/` 下按工作目录 + 启动时间匹配。
- 解析容错：坏行跳过且不丢偏移；文件大小小于已记录偏移视为截断/轮转，重置偏移从头读；同一段用量按消息 id（或 Codex 累计值）幂等去重，避免重复计数。
- 钩子缺失或超时未达时，自动退回日志特征 + 静默超时判定状态，并在设置页标黄提示。

### 8.3 指标定义

| 指标 | 定义 |
|---|---|
| 当前动作 | 最近一次工具调用摘要，如“正在编辑 `src/auth.ts`”“运行 `npm test`” |
| 进度 | 工具调用计数 + Todo 清单完成数；agent 使用 TodoWrite / plan 时显示 `3 / 8` |
| Token | 每任务输入、输出、缓存读、缓存写四项，随日志增量实时更新 |
| 费用 | 按 `~/.cc-switch/model-pricing.json` 匹配模型单价，乘以该 provider 的 `cost_multiplier`，得预估美元；价格缺失时（含无倍率时按 1.0）标 `cost_unknown`，界面显示“费用未知”；内置一份价格表快照作为 cc-switch 价格文件缺失时的兜底 |
| 运行时长 | 任务处于 `running` / `waiting_permission` 状态的累计时间（不含排队与 `idle`） |
| 今日消耗 | `usage_daily` 当天汇总：token 总量 + 预估费用，显示在顶栏 |

### 8.4 状态判定来源对照

| 状态 | 主要来源 | 兜底 |
|---|---|---|
| `running` | `UserPromptSubmit` 钩子；日志出现新的 assistant/工具条目 | 启动成功即置 `running` |
| `waiting_permission` | `Notification(permission_prompt)` 钩子 | 输出/日志出现权限确认提示特征 |
| `idle` | `Stop` 钩子；Codex `notify` | 日志出现 assistant 最终回复、usage 统计写入后无新工具调用（回合收尾特征） |
| `closed` | 进程退出码 0 | — |
| `failed` | 启动失败；非零退出码；日志/钩子显示错误终止 | — |
| `interrupted` | 进程退出/消失但无正常结束 | — |

## 9. 告警

### 9.1 规则

| 事件 | 级别 | 触发条件 | 默认阈值 |
|---|---|---|---|
| 异常中断 | 强 | `running` / `waiting_permission` 中进程意外消失（非用户主动中断、非正常退出、非明确失败） | — |
| 等待确认超时 | 强 | 处于 `waiting_permission` 超过阈值 | 2 分钟 |
| 任务失败 | 强 | 启动失败、非零退出码或错误终止 | — |
| 疑似卡住 | 普通 | `running` 且连续无任何日志/终端输出增长超过阈值 | 5 分钟 |
| 任务完成 | 普通 | 进入 `idle`（回合结束） | — |

- 阈值可在设置页修改。
- 用户主动中断 / 取消（`cancelled`）、正常退出（`closed`）不告警。
- 同一任务同一类告警 **10 分钟**内不重复（`idle` 完成告警每回合只发一次，用户发新消息重新开始后再次完成才会再发）。
- 疑似卡住告警后若恢复活动，状态与计时自动重置。

### 9.2 渠道与开关

- **系统通知（toast）**：Electron Notification，展示任务标题与告警原因，点击聚焦窗口并打开对应任务。
- **托盘状态**：托盘图标未读角标 = 未读告警数，tooltip 显示 运行中 / 待确认 / 异常 数量；右键菜单：显示面板、新建任务、退出。
- **提示音**：内置按事件区分的提示音，可独立关闭。
- **Webhook**：支持钉钉、飞书、企微机器人；选类型、填 URL（钉钉/飞书可选签名密钥），按对应格式发 markdown 消息（内容含任务标题、agent、时长、状态、摘要、时间）；后台异步发送，失败按指数退避重试 3 次并记录每次结果到 `alerts.deliveries`；设置页提供“发送测试”。

**默认开关矩阵**（事件 × 渠道，设置页可逐格修改）：

| 事件 | 系统通知 | 托盘 | 提示音 | Webhook |
|---|---|---|---|---|
| 异常中断（强） | 开 | 开 | 开 | 开（未配置 URL 时跳过） |
| 等待确认超时（强） | 开 | 开 | 开 | 开（未配置 URL 时跳过） |
| 任务失败（强） | 开 | 开 | 开 | 开（未配置 URL 时跳过） |
| 疑似卡住（普通） | 开 | 开 | 关 | 关 |
| 任务完成（普通） | 开 | 开 | 关 | 关 |

- 告警记录在 `alerts` 表；面板内可查看历史并标为已读；托盘未读数随之更新。

## 10. 版本管理

- 管理两个 npm 全局包：`@anthropic-ai/claude-code`（命令 `claude`）与 `@openai/codex`（命令 `codex`）。
- 本地版本：`claude --version` / `codex --version`（解析版本号）。
- 最新版本：`npm view <包名> version`，10 秒超时；离线或失败显示“检查失败”，不影响其它功能。
- 检查时机：面板启动时、每 24 小时、设置页手动检查；有更新时设置页与顶栏显示提醒。
- 升级：执行 `npm i -g <包名>@latest`，实时输出到弹窗；执行期间禁用对应按钮；失败时保留原版本并展示 npm 错误输出；成功后重新读取本地版本。
- 升级提示：“仅对新会话生效”；正在运行或空闲的旧会话不受影响。
- 设置页显示当前 npm registry（`npm config get registry`）。

## 11. 界面

- **主题**：默认深色；中文界面。
- **窗口 / 托盘**：最小尺寸 1280×800；关闭可最小化到托盘；可选开机自启（Windows 登录项）。
- **顶栏**：状态计数（运行中 / 待确认 / 排队）、今日 token 与预估费用、队列指示（`并发 2/3 · 排队 2`，点击打开队列抽屉）、搜索框、“新建任务”主按钮、设置入口、版本更新提醒角标。
- **左侧栏**（可折叠）：任务列表按状态分组（运行中、待确认、排队、空闲/已完成、异常/中断、已归档），每项显示 agent 标识、标题、时长、token；右键菜单：重命名、恢复、归档、删除（删除有二次确认，并清理该任务 `codex_home`）。点击项打开对应会话。
- **主区域：终端宫格**
  - 自适应 2–3 列；
  - 每个卡片：只读实时终端缩略（跟随滚动）+ 卡片头（状态点、标题、agent 标识、provider/模型、时长、token/费用）+ 卡片脚（最近动作、Todo 进度 `3/8`、当前动作摘要）；`waiting_permission` 卡片高亮描边；`interrupted` / `failed` 卡片红色标识。
  - 卡片上的终端只读，输入在全屏会话视图中进行。
- **全屏会话视图**（点击卡片进入，Esc 或返回按钮退出）：
  - 大尺寸可交互终端（完整输入、复制粘贴、Ctrl+C 等，支持终端尺寸自适应）；
  - 右侧详情抽屉（可折叠）：prompt 原文、工作目录、agent / provider / 模型、`resume_of` 来源、Todo 清单与进度、token 明细与费用、最近事件；操作按钮：中断（二次确认）、恢复、重命名、归档、打开日志文件、复制摘要；
  - `idle` 时显示“已完成，终端仍在线，可继续输入”；`waiting_permission` 时有醒目提示条。
- **队列抽屉**：列出排队任务及其顺序，可取消、调整顺序（上移/下移/置顶）；显示并修改并发上限。
- **新建任务弹窗**：标题（默认自动取 prompt 首行）、工作目录（输入 + 目录浏览 + 最近使用）、agent、provider（按 agent 过滤 cc-switch 列表）、模型（可手填带候选）、prompt 多行输入、“批量模式”开关（每行一条 prompt → 多个任务）、提交方式“加入队列 / 立即运行”。校验：目录存在、agent 可用、prompt 非空；不可用时禁用并提示。
- **设置**（标签页）：
  1. 告警：阈值、事件 × 渠道开关矩阵、Webhook 配置与测试；
  2. 队列：并发上限；
  3. 模型配置：cc-switch provider 列表与当前默认、“设为默认”、刷新；
  4. 版本管理：两个 CLI 的本地/最新版本、检查更新、升级；
  5. 集成状态：Claude 钩子安装状态、Codex notify 状态、cc-switch 连接状态（实时/缓存）、数据目录入口；
  6. 常规：关闭到托盘、开机自启、提示音总开关、主题。

## 12. 错误处理与稳健性

- **启动自检**：检查 `claude`、`codex` 是否可用、cc-switch 库是否存在、数据库迁移；缺失时禁用相关入口并说明原因。
- **PTY 启动失败**：任务标为 `failed`，记录原因并触发告警。
- **cc-switch 库被锁/缺失**：使用缓存快照并显示横幅“配置来自缓存”；写回类操作禁用。
- **钩子未生效**：自动退回日志解析，设置页标黄提示。
- **日志解析**：坏行跳过、偏移不丢；截断/轮转检测；用量幂等去重；日志文件不可读时保留上次指标并提示。
- **文件截断**：终端日志超过 5 MB 时只保留尾部并写入截断标记。
- **面板退出/崩溃**：数据库 WAL；下次启动把遗留的 `running` / `waiting_permission` / `idle` 任务统一改为 `interrupted`（不弹告警）。
- **npm 离线 / 超时**：只提示失败，不阻塞。
- **Webhook 失败**：重试 3 次，结果入库，连续失败在设置页提示。
- **全局异常**：写入本地日志文件并弹窗提示；无遥测、无外发数据（Webhook 为用户主动配置）。
- **安全**：`contextIsolation` 开启、`nodeIntegration` 关闭、渲染层沙箱；preload 暴露白名单 IPC 方法；钩子接收服务仅绑定 `127.0.0.1` 并要求 token；provider 的密钥/token 在界面脱敏显示、不写入应用日志；写入用户配置文件前必须备份。

## 13. 测试策略与验收

### 13.1 单元测试（Vitest）

- Claude JSONL 与 Codex rollout 解析器（基于真实结构 fixture）：token 增量、幂等去重、工具动作摘要、Todo 进度、坏行容错、截断检测。
- 状态机转换表驱动测试（含钩子与日志兜底路径）。
- 队列调度：并发上限、`idle` 不占名额、插队、取消、重排队。
- 费用计算：模型匹配、倍率、缺失定价标记。
- cc-switch 适配层：fixture 数据库读取、快照缓存、默认 provider 解析。
- Codex 独立配置生成：config.toml / auth.json / 配套文件复制 / notify 追加。
- 告警：规则触发、去重窗口、默认开关矩阵、Webhook 消息格式（钉钉/飞书/企微）。

### 13.2 集成测试

- 假 agent 脚本：模拟 CLI 的 TUI 输出、写会话日志、按钩子协议上报事件；端到端验证 PTY 启动、prompt 传参、状态流转、排队、告警、恢复，不消耗真实 API。
- 假 cc-switch 库：验证读取、缓存与设为默认写回（含备份恢复）。

### 13.3 真机验收清单（Windows + 真实 CLI）

1. 新建单个 Claude 任务 → 自动打开终端并送入 prompt → 当前动作/Todo/token 实时更新 → 回合结束触发完成通知。
2. 批量 5 条、并发上限 2 → 按顺序排队执行，`idle` 会话不阻塞队列。
3. Codex 任务选择非默认 provider → 会话生效且 `~/.codex/config.toml` 未被改动。
4. 权限确认停留超过 2 分钟 → 触发强告警（对应渠道）。
5. 外部杀掉终端进程 → 触发中断告警。
6. 关闭并重开面板 → 历史任务、日志、token 统计保留，可对 Claude 与 Codex 任务执行恢复。
7. 四个告警渠道逐一实测（Webhook 三种机器人格式与测试按钮）。
8. 版本检查与一键升级成功、失败两条路径。
9. cc-switch 新增 provider 刷新后可见；“设为默认”生效且原配置已备份。

## 14. 实现前验证项

以下为外部工具行为的不确定点，实现之初先用最小实验确认，结果如与假设不符则按文中写明的降级路径处理：

1. `claude --settings <文件>` 能否加载自定义 hooks（否则退回合并写 `~/.claude/settings.json`）。
2. `claude --resume <id>`、`codex resume <id>` 的参数与交互行为；`claude "<prompt>"` / `codex "<prompt>"` 作为首条 prompt 启动参数的实际表现；`claude --model <model>` / `codex -m <model>` 覆盖模型的表现。
3. cc-switch 切换 provider 时的确切写盘内容（`~/.claude/settings.json`、`~/.codex/config.toml`、`auth.json`、数据库字段），用于“设为默认”的复刻与校验。
4. cc-switch 数据库 `providers.settings_config` 中 Claude `env` 与 Codex `auth` / `config` 的字段结构，以及 `cost_multiplier`、`model-pricing.json` 的实际格式。
5. Claude / Codex 会话日志中 token 用量与工具调用条目的确切字段（以本机真实版本的日志为准）。
6. Codex `notify` 回调的触发时机与 JSON 负载字段。
7. `node-pty`、`better-sqlite3` 在当前 Electron 版本下的预编译/重编译可行性。
