# Agent Panel

Windows 桌面端的 Claude Code / Codex / OpenCode / Pi（omp）会话管理面板：MyCode 风格控制台布局（左侧导航与工作区、顶部面包屑/主题/新建、总览统计与实时动态、底部本机悬浮栏），内嵌真实终端（PTY + xterm.js），统一新建任务与排队、实时监控进度与 token、四渠道告警、面板内原生模型/Provider 配置与全局默认切换、模型价格编辑、外部终端会话接管、会话/技能/规范文件/MCP 管理页、独立终端窗口、CLI 版本升级、7 套可切换主题，以及新建任务窗口的原生 skills 提示与自动补全。

设计规格：`docs/superpowers/specs/2026-12-25-agent-panel-design.md`  
实现计划：`docs/superpowers/plans/2026-12-25-agent-panel.md`

## 环境要求

- Windows 10/11（64 位）
- Node.js 22.12+ 与 npm（开发、构建与测试；当前验证环境为 Node 24.22.0）
- 首次执行 `npm run package` 需要联网下载 Electron / NSIS 打包缓存

## 开发

```bash
npm install
npm run dev          # 启动 Electron 开发模式
npm test             # 运行全部测试（含假 agent 端到端集成测试）
npm run typecheck    # 类型检查
npm run build        # 构建 out/
npm run package      # 构建并打包到 release/（NSIS 安装包 + 免安装目录）
```

`npm run package` 会先重建 `out/`，再输出 `release/Agent Panel Setup <version>.exe` 与 `release/win-unpacked/`；`out/` 与 `release/` 已被 `.gitignore` 忽略。脚本不会清理 `release/` 中的旧版本安装包。

生成托盘与安装包图标（`resources/tray.png`、`resources/tray-alert.png`、`resources/icon.png`，已提交，需要时重新运行）：

```bash
node scripts/gen-assets.mjs
```

## Agent 接入

新建任务窗口可选择 Claude Code、Codex、OpenCode、Pi（`omp`）四类 Agent，Provider 来自面板自身的模型配置（见下文「模型配置」）。Claude/Codex 必须选择 Provider；OpenCode/Pi 的 Provider 可选「（使用本机默认配置）」，也可选用面板中为对应 Agent 添加的 Provider。每个 Agent 的默认 Provider 可在设置页设为默认，并同步写入该 Agent 的全局配置。

| Agent | CLI / npm 包 | 启动方式 | 监控与用量 | 恢复会话 |
| --- | --- | --- | --- | --- |
| Claude Code | `claude` / `@anthropic-ai/claude-code` | 交互 TUI；flag 或 global hooks（见下文） | hooks + `~/.claude/projects/**` 日志解析 | `--resume <id>`（hooks 提供 sessionId） |
| Codex | `codex` / `@openai/codex` | 交互 TUI；每个任务独立 `CODEX_HOME`（`codex-homes/<taskId>`），注入 `notify` | 会话 JSONL（token_count） + notify | `resume <id>`（notify 提供 thread-id） |
| OpenCode | `opencode` / `opencode-ai` | 非交互 `opencode run <prompt>`，每任务一个进程，session 空闲后自动退出 | 仅终端输出；无 transcript 监控、不采集 token | 暂不支持（面板不捕获 sessionId） |
| Pi（omp） | `omp` / `@oh-my-pi/pi-coding-agent` | 交互 TUI；选面板 Provider 时使用隔离 `omp-homes/<taskId>`（写入 `models.json` 与最小 `config.yml`），否则使用本机 agent 目录 | 会话 JSONL（`<agentDir>/sessions/**`）：用量、工具调用、todo（来自 `todo` 工具结果的 `details.phases`）、回合收尾/错误重试收敛 | `--resume <id>`（新任务启动时以 `--session-id <uuid>` 指定） |

补充说明：

- **Codex 用户技能**：由于面板启动 Codex 时 `CODEX_HOME` 为任务隔离目录，启动时会把 `~/.codex/skills` 同步到隔离 home 的 `skills/`，使面板提示的 Codex 技能在任务内可用；恢复任务与其他活跃任务共享 home 时跳过重同步（原子替换，避免运行中的会话读到半套技能）。
- **OpenCode**：`opencode run` 在会话空闲后退出，退出码 0 会触发完成告警并释放并发槽。非交互模式下权限请求默认被自动拒绝，如需放宽请在 OpenCode 自身配置中调整（面板不会自动加 `--auto`）。若 `opencode --version` 提示 postinstall 未执行（安装不完整），可执行 `npm i -g opencode-ai@latest` 重新安装。OpenCode 仍支持可选 Provider 配置（`OPENCODE_CONFIG_CONTENT` 从面板 Provider 配置构建，模型引用自动补全为 `provider/model`）与本机默认配置。
- **Pi（omp）**：新任务会生成小写 UUID 作为会话 ID，并把会话文件精确定位到 `<agentDir>/sessions/**/<timestamp>_<id>.jsonl`；隔离 home 下通过 `PI_CODING_AGENT_DIR` 与 `--session-dir` 控制配置与日志位置。选了 provider 时会同步本机 `<ompAgentDir>/skills` 到隔离 home 的 `skills/`（`<ompAgentDir>` 优先取环境变量 `PI_CODING_AGENT_DIR`，否则 `~/.omp/agent`）；全局 `~/.agents/skills` 与经 `skills.enableClaudeUser: true` 启用的 `~/.claude/skills` 由 omp 直接读取。真实 omp 日志中 assistant 的终止字段为 `message.stopReason`（`stop`/`toolUse`/`aborted`/`error`/`length`）：只有 `stop` 判定回合完成；`aborted` 静默回 idle；`toolUse`/`error`/`length` 不直接收尾——真实 omp 会在内部重试（实测 `error` 后的重试间隔可达数分钟），因此任务保持 running、可正常中断且不提前释放并发槽，致命错误由进程退出（failed）或 stuck 告警体现。辅助 `model_usage`（judge/auto-thinking 等）计入 token 但不覆盖主模型。版本检查执行 `omp --version`；一键升级走 `npm i -g @oh-my-pi/pi-coding-agent@latest`，若本机仍由独立安装器提供且 PATH 优先级更高，升级可能需要手动更新。

## 模型配置

设置 → **模型配置** 在面板数据库内维护各 Agent 的 Provider 与模型价格，不再依赖 cc-switch 运行期集成（仅首次启动做一次只读导入）：

- **Provider 管理**：按 Agent 分区列出 Provider，支持新增、编辑、删除。编辑器包含：
  - 简洁表单：名称、Base URL、API Key、默认模型、模型列表、费用倍率；Pi 额外提供 API 类型（默认 `openai-completions`），OpenCode 额外提供 npm 适配器（如 `@ai-sdk/openai-compatible`）。
  - 高级配置（JSON）：直接编辑该 Provider 的底层 `settings_config`（Claude env、Codex auth + config TOML + modelCatalog、Pi models 定义、OpenCode config JSON），导入的额外字段完整保留。密钥在界面中始终显示为占位符 `••••••••`，保存时占位符会还原为已保存的真实密钥，不会回显或提交明文；编辑过高级配置后保存以高级配置为准（名称、默认模型、费用倍率仍取表单字段）。
  - API Key 留空保持不变，可勾选「清除已保存的 API Key」移除；默认模型留空时回退模型列表第一项；任务启动模型优先 `任务指定模型 → Provider 默认模型 → 模型列表第一项`。
  - 渲染层永远拿不到明文密钥（列表快照中 `settingsConfig` 为空，仅含脱敏后的 `maskedConfig`）。
- **设为默认（写全局配置）**：四个 Agent 均支持。点击后先把原文件备份到 `%APPDATA%\agent-panel\backups\config-<时间戳>\`，再原子写入对应全局配置（保留未知键与既有配置/hooks；失败时自动恢复备份且面板默认不变）：
  - Claude：`~/.claude/settings.json`（合并 Provider 的 `env` 与顶层对象）
  - Codex：`~/.codex/config.toml`、`~/.codex/auth.json`、`~/.codex/agent-panel-model-catalog.json`（兼容并清理旧 `cc-switch-model-catalog.json` 托管引用）
  - OpenCode：`~/.config/opencode/opencode.json`（若已有 `opencode.jsonc` 则写该文件；支持读取 JSONC 注释与尾逗号，写回为合法 JSON，原注释会被移除，原文件已备份）
  - Pi：`<ompAgentDir>/models.json` 与 `<ompAgentDir>/config.yml` 的 `modelRoles.default: <provider>/<model>`（保留其余配置；`<ompAgentDir>` 优先取环境变量 `PI_CODING_AGENT_DIR`，否则 `~/.omp/agent`）
  - 编辑当前默认的 Provider 并保存后，会自动重新写入对应全局配置；写入失败时恢复保存前的 Provider 配置。
- **首次启动导入**：升级后首次启动且面板 Provider 表为空时，只读读取一次 `~/.cc-switch/cc-switch.db`（4 类 Provider、原 `settings_config` 与 `cost_multiplier`）、`settings.json`（`currentProvider*` / `is_current` 作为默认）与 `model-pricing.json`（价格），导入后写入迁移标记；无 cc-switch 则静默跳过。读取因临时占用/损坏失败时不写标记，下次启动重试。此后运行期不再读取或写入 cc-switch。导入时唯一且不冲突的 Provider ID 会保留以兼容已有任务的 `provider_id`；跨 Agent 重名 ID 会生成新 ID 并同步改写对应 Agent 的任务引用。
- **模型价格**：同一页面的「模型价格（每百万 token，USD）」区域支持搜索、新增、编辑、删除（input / output / cacheRead / cacheCreation）。价格变更后已有任务的费用会按新价格重算（历史任务的每日费用按其发生日期重建，不会记到今天）；未匹配到价格时显示「费用未知」。

## 接管外部会话

支持把外部终端里的 **Claude / Codex / Pi** 会话接管到面板中（OpenCode 本阶段不支持）：

- **入口**：顶栏「接管」按钮打开「接管外部会话」弹窗，列出本机最近的外部会话（按 Agent 筛选、刷新）；也可把以下内容直接拖入窗口：
  - 标准会话目录中的 `.jsonl` 会话文件；
  - 项目目录（列出工作目录匹配该目录的外部会话）或会话根目录/其子目录（列出该子树下的会话）；
  - 文本：会话文件路径、目录路径（支持 `file://`）或会话 ID。
- **发现范围**（只读文件开头最多 256 KiB，每个 Agent 最多列出最近 30 个）：
  - Claude：`~/.claude/projects/<encoded>/<sessionId>.jsonl`（仅项目目录下一级文件，忽略 subagents）
  - Codex：`~/.codex/sessions/**/*.jsonl`（首行 `session_meta`）
  - Pi：`<ompAgentDir>/sessions/**/<timestamp>_<uuid>.jsonl`（`PI_CODING_AGENT_DIR` 优先，否则 `~/.omp/agent`）
  - 面板自己的 `codex-homes/`、`omp-homes/` 不参与外部发现。
- **空闲判定**：会话文件最近 60 秒内仍有写入时标记为「活跃中」不可接管；确认接管时会重新校验，仍活跃则拒绝。同一会话已有面板任务时标记「已在面板」并禁止重复接管。**限制**：Windows 上无法可靠把外部终端窗口映射到具体会话，空闲判定基于会话文件写入时间；外部终端保持打开但长时间空闲仍有并发写入风险，建议先退出外部终端再接管。
- **接管行为**：创建一条新任务（`tasks.adopted_from` 记录来源文件，标题取自外部会话首条消息/摘要并可编辑），排到队列最前并等待并发槽位。启动时在原工作目录用 resume 方式续接会话：
  - Claude：`claude --resume <sessionId>`（要求选择面板中的 Claude Provider）
  - Codex：把外部 rollout 文件复制到任务隔离 `codex-homes/<taskId>/sessions/` 后 `codex resume <sessionId>`（要求选择面板中的 Codex Provider）
  - Pi：选择面板 Provider 时复制到 `omp-homes/<taskId>/sessions/` 后 `omp --resume <sessionId>`；选择「使用本机默认配置」时直接使用本机 agent 目录
  - Claude/Codex 模型默认带入会话记录中最后使用的模型；Pi 选面板 Provider 时默认使用该 Provider 的默认模型（不沿用外部会话带旧 provider 前缀的模型），均可修改或清空；不修改外部源文件，删除任务只清理面板副本、日志与托管目录。
  - 监控以接管时刻的转录文件末尾为基线，**不重放、不计入归档前历史用量/事件**，只统计接管后的新动作、todo、token 与费用；旧对话由 CLI 在恢复的会话中呈现。接管任务结束后仍可用「恢复」按钮继续续接。
- **错误提示**：非标准目录/无法识别的会话文件、明显属于 OpenCode 存储路径、路径不存在、Provider 不属于该 Agent、复制失败等都会返回明确中文提示；复制失败会回滚已创建的任务。

## 控制台布局与页面

- **左侧导航**：品牌 `Agent Panel.`（副标题「Agent 智慧控制台」）、总览（运行中徽标）、会话、技能、规范文件、MCP、告警（未读徽标）、模型配置、设置；工作区列表显示目录末段、完整路径与该目录任务数，当前工作区琥珀高亮，`＋ 添加工作区` 调目录选择写入 `settings.workspaces`，可移除；无显式工作区时回退显示最近使用目录；底部显示版本号。
- **顶部栏**：面包屑 `Agent Panel. / <页面>`（会话详情追加 `/ 会话`）、并发/排队状态按钮（打开队列抽屉）、主题选择、橙色 `＋ 新建` 分裂按钮（下拉含「接管外部会话」）。
- **底部悬浮栏**：`本机 · <hostname>`、当前工作区、`＋ 新建`、`Alt ← → 切换工作区` 提示。
- **快捷键**：`Ctrl+N` 新建任务，`Ctrl+1..8` 依次切换 总览/会话/技能/规范文件/MCP/告警/模型配置/设置，`Alt+←/→` 切换工作区（输入框中不拦截页面/工作区切换；`Esc` 沿用各弹窗）。
- **总览**：今日 Token 用量（总量、今日任务数、输入/输出/缓存读取/缓存写入堆叠条与公式）与运行画像（今日已完成、运行中/等待确认、今日预估费用、缓存命中率、最近 30 天每日用量柱状图与日均）；状态筛选 chips（全部/运行中/等待确认/待命/已完成/异常/排队/已取消，含数量）；会话卡片网格（状态点、标题、状态胶囊、置顶星标、Agent 徽标、工作区、Provider/模型、只读终端预览、当前动作/错误、耗时、Token/费用、归档按钮）；卡片点击打开会话，拖拽调整顺序，置顶与顺序持久化到 `localStorage['agent-panel:card-prefs']`，新任务按时间倒序补入；已归档任务不在总览显示。右侧「实时动态 LIVE」合并最近任务事件与告警（倒序最近 20 条，每 3 秒刷新），以及快捷操作（新建任务/接管外部会话/打开队列/告警中心/模型配置/设置）。
- **会话**：表格展示全部任务（含已归档），支持状态筛选与标题/目录/模型/Provider 搜索，操作包括打开、恢复（满足 `canResumeTask`）、弹出独立窗口、归档/取消归档、删除（二次确认）。
- **技能**：聚合当前工作区四个 Agent 的同名技能（记录 agents 与各来源 agent/scope/filePath）；左侧搜索与列表，右侧显示描述、来源路径、SKILL.md 内容（读取上限 64 KiB），支持刷新与定位/打开所在目录。
- **规范文件**：管理全局（`~/.claude/CLAUDE.md`、`~/.codex/AGENTS.md`）、工作区根（`<workspace>/CLAUDE.md`、`AGENTS.md`）与两层内项目级（跳过隐藏目录、`node_modules`、符号链接，最多 100 条）规范文件；不存在也列出可在编辑器中新建；保存前校验允许清单（拒绝路径穿越/非规范文件名）；工作区/项目文件原子写，全局文件先备份到 `backups/` 再原子写；内容上限 256 KiB，UTF-8 无 BOM。
- **MCP**：管理 Claude Code `~/.claude.json` 的 `mcpServers`（保留其它顶层键与服务）；支持新增/编辑（名称 `^[A-Za-z0-9._-]{1,64}$`，stdio 需 command，http/sse 需 http(s) URL）、启停（停用的服务移到面板数据库 settings `mcp_disabled_claude`，启用时取回）、删除。每次写入前备份为 `~/.claude.json.bak` 并原子替换；解析失败时拒绝写入；环境变量/请求头的值不回传渲染层，仅返回键名，编辑时留空或填 `••••••••` 保留原值，`清空已有` 可移除全部。
- **告警 / 模型配置 / 设置**：原 `AlertCenter` 与 `SettingsDialog` 嵌入页面（模型配置默认打开 models 页签，设置默认打开 general 页签，仍可切换其它页签）；设置 general 页新增工作区添加/移除；告警规则与 Webhook 仍在设置 → 告警。
- **会话详情与独立窗口**：点击卡片/表格行或告警「查看」进入 `SessionView`，`← 返回` 回到当前页面；会话页「独立窗口」/会话详情「独立窗口」调用 `tasks:popout` 创建独立 BrowserWindow（`?popout=<taskId>`，使用 `PopoutApp` 渲染标题栏、状态与可交互终端，关闭即销毁；主进程 `panel:event` 同时广播到主窗口与全部独立窗口）。

## 主题

顶栏 `✦` 按钮或「设置 → 通用 → 主题」可在 7 套主题间切换：`dark`（默认，2026-12-29 改为石墨琥珀：石墨灰底 + 琥珀橙强调 + 绿色运行态）、`cyberpunk`、`aurora`、`sunset`、`matrix`、`midnight`、`light`。顶栏切换即时生效；设置页的主题下拉属于设置草稿，点击「保存」后生效（取消则丢弃）。主题选择持久化在设置中，切换时界面与终端（xterm 调色板）更新而无需重建会话；`styles.css :root` 与 `themes.ts` 的 `dark` 严格一致，由主题单测校验。

## Skills 自动补全

新建任务窗口的 Prompt 输入框支持各 Agent 原生的 skills 提示：

- 触发符：Claude `/`、Codex `$`、OpenCode `/`、Pi `/skill:`；输入触发符后按当前 token 过滤并弹出列表（前缀匹配优先、再包含匹配，大小写不敏感）。
- 键盘：`↑/↓` 循环选择，`Enter`/`Tab` 选中（带 Shift/Ctrl/Alt/Meta 修饰键时不拦截，Shift+Enter 仍换行），`Escape` 只关闭补全层不关闭新建弹窗；输入法组合期间不拦截按键。
- 也可点击 Prompt 标签行右侧的 `⚡ Skills (n)` 按钮查看全部（按钮模式不随输入自动开关，替换范围跟随当前光标/触发 token）。选中后按 Agent 原生格式插入：`/name `、`$name `、`/name `、`/skill:name `（替换整个触发 token，包括光标位于 token 中间的情况）。
- 扫描范围（只读，不写入任何文件；SKILL.md 最多读取 64 KiB；名称需匹配 `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`；最多 200 条；同名先出现者胜，项目优先于用户）：
  - Claude：用户 `~/.claude/skills`；项目 `.claude/skills`
  - Codex：用户 `~/.codex/skills`、`~/.agents/skills`；项目 `.agents/skills`、`.codex/skills`
  - OpenCode：用户 `~/.config/opencode/skills`、`~/.claude/skills`、`~/.agents/skills`；项目 `.opencode/skills`、`.claude/skills`、`.agents/skills`（支持 skills 根目录下的 `*.md`，跳过 README.md）
  - Pi（omp）：用户 `<ompAgentDir>/skills`（`PI_CODING_AGENT_DIR` 或 `~/.omp/agent`）、`~/.claude/skills`、`~/.agent/skills`、`~/.agents/skills`、`~/.config/opencode/skills`；项目 `.omp/skills`、`.agent/skills`、`.agents/skills`、`.claude/skills`、`.codex/skills`、`.opencode/skills`、`.github/skills`（支持 skills 根目录下的 `*.md`，跳过 README.md）。`~/.codex/skills` 默认未在 omp 启用（需 `skills.enableCodexUser: true`），故不在 Pi 列表中显示。
  - 项目目录从工作目录向上扫描到最近的 `.git`（目录或文件）为止；无 `.git` 只扫描工作目录本身。目录内只读取一级子目录的 `SKILL.md`（符号链接/junction 会被跟随，不递归下层），忽略 `node_modules` 与 `.` 开头目录。frontmatter 支持 BOM/CRLF、引号、块标量（`>`/`|` 及 `-` 变体）、续行与未加引号标量的行内注释；description 折叠空白并截断到 240 字符。

## 数据位置

- 数据库：`%APPDATA%\agent-panel\panel.db`
- 终端日志：`%APPDATA%\agent-panel\logs\<taskId>.log`
- Codex 会话配置：`%APPDATA%\agent-panel\codex-homes\<taskId>\`
- Pi（omp）隔离会话配置：`%APPDATA%\agent-panel\omp-homes\<taskId>\`（仅选用面板 Pi Provider 时；含 `models.json`、`config.yml`、`sessions/` 与同步后的 `skills/`）
- 模型配置与价格：保存在面板数据库 `panel.db` 的 `providers` 与 `model_prices` 表
- 外部会话接管：来源路径记录在 `tasks.adopted_from`；Codex/Pi 选面板 Provider 时在 `codex-homes/<taskId>/sessions/`、`omp-homes/<taskId>/sessions/` 保留会话副本（原外部文件不动）
- Claude `--settings` 文件（flag 模式）：`%APPDATA%\agent-panel\claude-hooks\settings.json`
- 写回备份：`%APPDATA%\agent-panel\backups\`（设为默认时的全局配置备份 `config-<时间戳>/`、Claude 全局 hooks 设置备份、全局规范文件保存前备份）
- MCP：Claude `~/.claude.json`（写入前备份 `~/.claude.json.bak`；停用服务暂存在 `panel.db` settings key `mcp_disabled_claude`）
- 工作区与卡片偏好：`panel.db` settings key `app` 的 `workspaces`；前端 `localStorage` 的 `agent-panel:active-workspace`、`agent-panel:card-prefs`

开发模式与安装版共用上述 `%APPDATA%\agent-panel` 数据目录（且单实例互斥，不能同时运行）；验收后切换运行方式会沿用同一份任务/设置数据。

## 实现注意

- 实现外部工具行为前先运行 `node scripts/probe.mjs` 并把结论记录在 `docs/superpowers/verification-notes.md`。
- 真机验收步骤见 `docs/superpowers/smoke-checklist.md`。
- Claude 钩子支持两种模式：默认 `flag`（通过独立 `--settings` 文件注入钩子）；若 flag 模式不生效，可在面板“设置 → 集成状态 → Claude 钩子模式”切换为 `global`（保存时先备份原文件并合并 `~/.claude/settings.json` 的 hooks，保留未知键与既有 hooks，需 `node` 在 PATH），保存后对新建 Claude 会话生效（重启面板亦可；界面上的“当前生效”行在重启前可能仍显示启动时读取的旧值）。切回 `flag` 不会自动移除已写入全局 `settings.json` 的 hooks；启用过 `global` 模式时，卸载面板前请切回 `flag` 或手工移除 `settings.json` 中指向 `hook-reporter.cjs` 的条目，避免卸载后残留失效命令。详见 `docs/superpowers/smoke-checklist.md` 第 11 条。
- 原生模块（`node-pty`、`better-sqlite3`）**未在打包时重新编译**（`electron-builder.yml` 中 `npmRebuild: false`）：本机未安装 Visual Studio Build Tools（C++ 工作负载），`npmRebuild: true` 会因 node-gyp 找不到 VS 而失败；`better-sqlite3@13.2.0` 随包携带预编译二进制（`prebuilds/win32-x64.node`），`node-pty` 同样使用 `prebuilds/win32-x64/*`（`package.json` 的 `allowScripts` 对 `better-sqlite3` 为 false 属防御性配置，`node-pty` 安装脚本仅用于构建期复制 conpty）。打包时这些文件经 `asarUnpack` 解包到 `resources/app.asar.unpacked/node_modules/`，并已在 Electron 45.8.2 下以 `ELECTRON_RUN_AS_NODE=1` 实测 `better-sqlite3`（`:memory:` 查询成功）与 `node-pty`（`spawn` 可用）均可从 asar 正常加载。**更换 Electron 大版本或目标平台时**需确认预编译二进制的 ABI/平台兼容性，必要时安装 Visual Studio Build Tools 并改回 `npmRebuild: true`（或在 `allowScripts` 中允许 `better-sqlite3` 安装脚本）后重新打包。
- 模型费用估算使用面板数据库 `model_prices`（首次启动可从 cc-switch `model-pricing.json` 导入一次，之后在设置页编辑）；没有匹配价格时界面显示“费用未知”。
- 打包产物未配置代码签名证书，安装包/可执行文件未签名，Windows SmartScreen 可能提示；正式分发前需配置签名证书。
