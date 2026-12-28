# 外部会话接管设计

> 日期：2026-12-28。状态：已确认（方案 A）。

## 目标

支持把外部终端里的 Claude / Codex / Pi 会话接管到面板中：既可从面板「接管外部会话」列表选择，也可把会话文件、项目目录或会话路径/ID 文本拖入窗口识别。接管后在新任务的内嵌终端中以 resume 方式续接同一会话，并复用面板的队列、监控、告警与恢复能力。

## 非目标

- 不附加到外部终端进程的 PTY，也不抓取/镜像外部终端屏幕（Windows 无通用跨进程控制台附加能力）。
- OpenCode 外部会话本阶段不支持（面板 OpenCode 为非交互 `opencode run`，其外部存储格式未核实）。
- 不解析、不计入外部会话的历史用量；不从外部会话文件导入历史事件/费用。
- 不修改外部会话源文件；不接管面板自身隔离 `codex-homes/`、`omp-homes/` 中的会话。

## 支持范围

- 仅 Claude / Codex / Pi。
- 标准目录：
  - Claude：`<home>/.claude/projects/<encoded>/<sessionId>.jsonl`（仅项目目录下一级文件）
  - Codex：`<home>/.codex/sessions/**/*.jsonl`（首行 `session_meta`）
  - Pi：`<ompAgentDir>/sessions/**/<timestamp>_<uuid>.jsonl`（`<ompAgentDir>` 优先 `PI_CODING_AGENT_DIR`，否则 `<home>/.omp/agent`）
- 每次发现每个 Agent 最多列出最近 30 个会话（按文件 mtime 倒序）；元数据只读文件开头最多 256 KiB，不整文件读取。
- 元数据字段：`agent, sessionId, filePath, workdir, title, model, updatedAt, sizeBytes, active, existingTaskId`。

## 外部会话识别与标题

- Claude：`sessionId` 取文件名（不含 `.jsonl`）；`cwd` 从首部行的 `cwd` 字段获取；标题优先 `type: "summary"` 的 `summary`，否则第一条用户消息文本；模型取首部 assistant 行的 `message.model`。
- Codex：首行 `type: "session_meta"` 的 `payload.id` / `payload.session_id` 作为会话 ID，`payload.cwd` 为工作目录（首行可能超过 8 KiB，统一按 256 KiB 上限读取）；标题优先取 `event_msg` 的 `user_message`，跳过 `<environment_context>` 等注入包装与 `AGENTS.md` 指令后取 `response_item` 用户消息文本；模型取 `turn_context.payload.model` 等。
- Pi：真实 omp 会话可能以 `type: "title"` 行开头，在前几行中查找首个 `type: "session"` 行的 `id`（缺省用文件名最后 `_` 后 UUID），`cwd` 为工作目录；标题取首部 `type: "message"` 且 `message.role === "user"` 的文本；模型取 `model_change` 或 `message.model`。
- 缺少合法 `sessionId` 或 `workdir` 的文件跳过；标题去除控制字符、折叠空白并截断到 60 字符，缺省为 `<Agent> 会话 <id 前 8 位>`。
- 会话 ID 只允许 `[A-Za-z0-9._-]{1,128}`，且不能为 `.`/`..`；所有发现/拖入路径必须位于对应 Agent 的标准根目录之下。

## 入口与拖拽

### 顶栏「接管」按钮

顶栏新增「接管」按钮，打开 `AdoptionDialog`：

- 打开时调用 `adopt:list` 获取最近外部会话，按 Agent 过滤（全部/Claude/Codex/Pi），提供刷新按钮。
- 每行显示 Agent、标题、工作目录、最后写入时间、状态：
  - 可接管
  - 活跃中（会话文件最近 60 秒内仍有写入）
  - 已在面板（`existingTaskId` 存在，提示已有任务）
- 选中可接管的行进入确认区：标题（可编辑）、工作目录（只读）、会话 ID、Provider 下拉、模型输入（默认填会话记录中的模型，可修改/清空用 Provider 默认）、错误提示、接管按钮。
  - Provider 规则与新建任务一致：Claude/Codex 必须选择对应 Agent 的 Provider；Pi 可选「（使用本机默认配置）」或对应 Provider。
  - 模型：Claude/Codex 默认填入会话记录中最后使用的模型；Pi 选面板 Provider 时默认留空使用 Provider 默认模型，避免沿用外部会话中带旧 provider 前缀的模型导致 omp 解析失败；均可修改或清空。
  - 若该 Agent 在面板没有可用 Provider，提示前往 设置 → 模型配置 添加。
  - 来源会话为活跃中或已在面板时不可选；确认时后端会再次校验。接管请求进行中禁止切换选中项/筛选/刷新/关闭，避免旧请求因组件卸载丢失 busy 状态。

### 全窗口拖拽

- 拖动文件/目录经过窗口时显示拖拽蒙层「松开以接管外部会话」；松手后由 preload 的 `webUtils.getPathForFile` 取得本地路径，连同 `text/plain` 调用 `adopt:inspect-drop`。
- 支持 payload：
  - 标准目录下的 `.jsonl` 会话文件 → 直接得到对应候选；
  - 项目目录 → 列出 `workdir` 匹配该目录的外部会话（按工作目录扫描，不受最近 30 条全局上限截断）；若拖入的是会话根目录（或其中子目录），列出该子树下的会话；目录在会话根内但没有可识别文件时提示「该目录下未找到可识别的会话文件」；
  - 文本（会话文件路径、目录路径、会话 ID；支持 `file://` 路径；仅绝对路径/盘符路径按路径解析）→ 解析为上述路径或匹配已发现会话 ID；无法识别的普通文本（含相对词）静默忽略（不弹窗干扰）；
  - 弹窗已打开时再次拖入新的会话/目录/文本会立即替换列表并定位到新候选。
- 无法识别或不在标准目录的会话文件返回提示；明显属于 OpenCode 存储路径（`.local/share/opencode`、`.config/opencode`、`.opencode`）提示「OpenCode 外部会话本阶段暂不支持接管」。
- 识别到候选后打开 `AdoptionDialog` 并定位到候选确认区；若没有候选但有错误提示，在弹窗中展示原因。

## 空闲判定与并发防护

- 定义常量 `EXTERNAL_IDLE_THRESHOLD_MS = 60_000`。文件 `mtime` 距当前时间不足 60 秒视为活跃（`active: true`），列表禁止接管。
- `adopt:create` 时重新解析源文件并检查：文件必须仍存在、元数据一致、`now - mtimeMs >= 60_000`；否则返回错误（提示退出外部终端并等待约 60 秒后重试）。
- 同一 Agent 下 `cliSessionId` 相同的已有任务（任意状态）阻止再次接管，返回「该外部会话已在面板任务中」。
- 已知限制：Windows 上无法可靠地把外部终端窗口映射到具体会话，空闲判定基于会话文件写入时间；外部终端保持打开但长时间空闲仍存在并发写入风险，界面提示用户先退出外部终端。

## 接管任务行为

- 任务表新增列 `adopted_from TEXT`（已有数据库通过 `PRAGMA table_info` 检查后 `ALTER TABLE` 迁移）。
- `Task` 新增可选字段 `adoptedFrom`；`CreateTaskFields` 接受 `adoptedFrom`。
- 接管创建任务：
  - `title`：用户输入（截断 60）或外部会话标题；`prompt: ''`；`workdir`：外部会话工作目录；`agent` 为外部会话 Agent；`providerId/providerName` 为所选 Provider（Pi 允许为 null）；`model` 为输入模型或外部会话记录中的模型（去除空串）；`cliSessionId` 为外部会话 ID；`adoptedFrom` 为源文件路径；`resumeOf: null`；`status: queued`、`queueOrder` 置顶；`runNow` 语义直接排队到最前并触发调度。
  - Codex：强制要求面板 Provider；创建后计算托管目录 `appData/codex-homes/<taskId>`，把源会话文件复制到 `<codexHome>/sessions/<相对源 sessions 根目录的路径>`，写入 `codexHome` 字段；复制失败删除任务并返回错误。
  - Pi：选择面板 Provider 时计算 `appData/omp-homes/<taskId>`，把源会话文件复制到 `<ompHome>/sessions/<相对源 sessions 根目录的路径>` 并写入 `codexHome`；选择本机默认配置时 `codexHome` 保持 null，直接使用本机 agent 目录。
  - Claude：无需复制（源文件即 `~/.claude/projects` 下的会话文件）；要求面板 Provider。
  - 创建成功后刷新最近工作目录、发送 `tasks-changed` 并 `schedule()`；返回最新任务行。
- 启动（`startTask`）：
  - `isResumeLike = resumeOf != null || adoptedFrom != null`；Claude/Codex 的 `resumeSessionId` 取 `task.cliSessionId`；Pi 的 `isResume = isResumeLike`，使用 `--resume <id>` 而不是新生成会话 ID。
  - Claude：`locateClaudeTranscript` 传入注入的 `homeDir`，精确按 `sessionId` 定位源日志。
  - Codex：`locateCodexTranscript` 在恢复/接管任务中 `startedAt = 0`，从托管 `codexHome/sessions` 下定位复制文件。
  - Pi：有托管 home 时 `writeOmpHome` 保留 `sessions/` 下复制的会话文件。
- 监控（`MonitorService`）：`resume` 判定为 `resumeOf != null || adoptedFrom != null`；注册时以转录文件当前大小为基线，只解析接管之后的新增内容，不计入历史用量/事件；Codex 首个累计用量仍按既有基线逻辑跳过。
- UI 展示：SessionView 显示「接管自外部会话」与 `adoptedFrom` 路径；Sidebar/TileGrid 如有任务标题角标不必强制（可仅 SessionView）；Prompt 为空时显示「（接管外部会话，无新消息）」。
- 接管任务结束后可继续使用现有「恢复」按钮（`resumeTask` 复制 `cliSessionId` 与 `codexHome`）；删除任务时按既有逻辑只清理面板托管目录/日志，不改动外部源文件。

## IPC 与类型

- `src/shared/types.ts` 新增：
  - `ExternalSessionInfo`（字段见上，`active: boolean`、`existingTaskId: string | null`）
  - `ExternalSessionListResult { sessions: ExternalSessionInfo[]; now: number; idleThresholdMs: number }`
  - `AdoptDropPayload { paths: string[]; text?: string }`
  - `AdoptDropResult { sessions: ExternalSessionInfo[]; messages: string[] }`
  - `AdoptExternalInput { agent: AgentKind; sessionId: string; filePath: string; providerId?: string | null; model?: string | null; title?: string }`
  - `AdoptExternalResult { ok: boolean; error?: string; task?: Task }`
- `src/shared/ipc.ts` 新增通道 `adoptList: 'adopt:list'`、`adoptInspectDrop: 'adopt:inspect-drop'`、`adoptCreate: 'adopt:create'`。
- `src/main/ipc.ts` 注册处理并对入参做类型/长度/字符校验；异常转为 `{ ok: false, error }` 或空结果，不让渲染层输入导致主进程崩溃。
- `src/preload/index.ts` 暴露 `listExternalSessions`、`inspectAdoptDrop`、`adoptExternalSession`、`getDroppedFilePath(file)`（`webUtils.getPathForFile`）。
- `TaskService` 新增 `listExternalSessions()`、`inspectAdoptDrop(payload)`、`adoptExternalSession(input)`；内部使用新增的 `src/main/sessions/externalSessions.ts`（发现、元数据解析、拖入解析、会话文件 staging）。

## 错误处理

- 发现目录不存在/无权限静默跳过，不影响其他 Agent。
- 解析失败/非标准目录/路径不存在返回中文提示；不输出文件内容与凭证。
- 复制失败、Provider 不存在、会话活跃、会话已在面板、源文件在排队期间失效（启动时复制文件不存在）都返回明确错误；任务进入 `failed` 或创建阶段直接失败不留脏任务。
- 路径校验防止目录穿越：所有相对路径经 `path.relative` 检查不得以 `..` 开头或是绝对路径；Windows 比较大小写不敏感。

## 测试

- 新增 `tests/unit/externalSessions.test.ts`：临时 home 构造 Claude/Codex/Pi 会话 fixture，覆盖发现、元数据解析、标题/模型提取、活跃判定、已有任务标注（服务层测试）、拖入文件/目录/文本/会话 ID/`file://`、OpenCode 不支持提示、非法路径与越界拒绝、staging 复制。
- 扩展 `tests/unit/taskService.test.ts`：接管 Claude/Codex/Pi（provider 与 Pi 默认配置）创建与启动参数、基线不计历史用量、活跃/重复/Provider 校验、复制失败回滚、删除只清理副本、接管后恢复。
- 扩展 `tests/unit/ipc.test.ts`：`adopt:list` / `adopt:inspect-drop` / `adopt:create` 入参校验与错误返回。
- `tests/unit/monitor.test.ts`：`adoptedFrom` 任务按 resume 基线处理。
- 全部测试使用临时目录、合成数据与假 PTY，不读写真实用户目录/凭证，不启动真实 CLI/GUI。

## 文档

- README 增加「接管外部会话」说明与限制；smoke-checklist 增加真机验收项；verification-notes 增加设计/验证口径；计划文档记录任务与提交。
