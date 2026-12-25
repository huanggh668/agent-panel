# Agent Panel

Windows 桌面端的 Claude Code / Codex / OpenCode / Pi（omp）会话管理面板：内嵌真实终端（PTY + xterm.js），统一新建任务与排队、实时监控进度与 token、四渠道告警、集成 cc-switch 模型配置与 CLI 版本升级、7 套可切换主题，以及新建任务窗口的原生 skills 提示与自动补全。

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

新建任务窗口可选择 Claude Code、Codex、OpenCode、Pi（`omp`）四类 Agent。Claude/Codex 必须选择 cc-switch 中的 provider；OpenCode/Pi 的 provider 可选「（使用本机默认配置）」，也可选用 cc-switch 中对应 app 的 provider（若存在）。`cc-switch` 读取 4 个 app_type 与 `currentProviderClaude/Codex/OpenCode/Pi`（缺失时回退 `is_current`）；「设为默认」目前只支持 Claude 与 Codex，OpenCode/Pi 的设置页按钮禁用并提示在 cc-switch 中切换。

| Agent | CLI / npm 包 | 启动方式 | 监控与用量 | 恢复会话 |
| --- | --- | --- | --- | --- |
| Claude Code | `claude` / `@anthropic-ai/claude-code` | 交互 TUI；flag 或 global hooks（见下文） | hooks + `~/.claude/projects/**` 日志解析 | `--resume <id>`（hooks 提供 sessionId） |
| Codex | `codex` / `@openai/codex` | 交互 TUI；每个任务独立 `CODEX_HOME`（`codex-homes/<taskId>`），注入 `notify` | 会话 JSONL（token_count） + notify | `resume <id>`（notify 提供 thread-id） |
| OpenCode | `opencode` / `opencode-ai` | 非交互 `opencode run <prompt>`，每任务一个进程，session 空闲后自动退出 | 仅终端输出；无 transcript 监控、不采集 token | 暂不支持（面板不捕获 sessionId） |
| Pi（omp） | `omp` / `@oh-my-pi/pi-coding-agent` | 交互 TUI；选 cc-switch provider 时使用隔离 `omp-homes/<taskId>`（写入 `models.json` 与最小 `config.yml`），否则使用本机 agent 目录 | 会话 JSONL（`<agentDir>/sessions/**`）：用量、工具调用、todo（来自 `todo` 工具结果的 `details.phases`）、回合收尾/错误重试收敛 | `--resume <id>`（新任务启动时以 `--session-id <uuid>` 指定） |

补充说明：

- **Codex 用户技能**：由于面板启动 Codex 时 `CODEX_HOME` 为任务隔离目录，启动时会把 `~/.codex/skills` 同步到隔离 home 的 `skills/`，使面板提示的 Codex 技能在任务内可用；恢复任务与其他活跃任务共享 home 时跳过重同步（原子替换，避免运行中的会话读到半套技能）。
- **OpenCode**：`opencode run` 在会话空闲后退出，退出码 0 会触发完成告警并释放并发槽。非交互模式下权限请求默认被自动拒绝，如需放宽请在 OpenCode 自身配置中调整（面板不会自动加 `--auto`）。若 `opencode --version` 提示 postinstall 未执行（安装不完整），可执行 `npm i -g opencode-ai@latest` 重新安装。OpenCode 仍支持可选 provider 配置（`OPENCODE_CONFIG_CONTENT` 尽力从 cc-switch provider 构建）与本机默认配置。
- **Pi（omp）**：新任务会生成小写 UUID 作为会话 ID，并把会话文件精确定位到 `<agentDir>/sessions/**/<timestamp>_<id>.jsonl`；隔离 home 下通过 `PI_CODING_AGENT_DIR` 与 `--session-dir` 控制配置与日志位置。选了 provider 时会同步本机 `<ompAgentDir>/skills` 到隔离 home 的 `skills/`（`<ompAgentDir>` 优先取环境变量 `PI_CODING_AGENT_DIR`，否则 `~/.omp/agent`）；全局 `~/.agents/skills` 与经 `skills.enableClaudeUser: true` 启用的 `~/.claude/skills` 由 omp 直接读取。真实 omp 日志中 assistant 的终止字段为 `message.stopReason`（`stop`/`toolUse`/`aborted`/`error`/`length`）：只有 `stop` 判定回合完成；`aborted` 静默回 idle；`toolUse`/`error`/`length` 不直接收尾——真实 omp 会在内部重试（实测 `error` 后的重试间隔可达数分钟），因此任务保持 running、可正常中断且不提前释放并发槽，致命错误由进程退出（failed）或 stuck 告警体现。辅助 `model_usage`（judge/auto-thinking 等）计入 token 但不覆盖主模型。版本检查执行 `omp --version`；一键升级走 `npm i -g @oh-my-pi/pi-coding-agent@latest`，若本机仍由独立安装器提供且 PATH 优先级更高，升级可能需要手动更新。

## 主题

顶栏 `✦` 按钮或「设置 → 通用 → 主题」可在 7 套主题间切换：`dark`（默认）、`cyberpunk`、`aurora`、`sunset`、`matrix`、`midnight`、`light`。顶栏切换即时生效；设置页的主题下拉属于设置草稿，点击「保存」后生效（取消则丢弃）。主题选择持久化在设置中，切换时界面与终端（xterm 调色板）更新而无需重建会话；宫格卡片包含状态点/边框动效、provider/model 标签、终端预览、状态胶囊、todo 进度与用量胶囊，终端预览不进入 Tab 焦点序列。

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
- Pi（omp）隔离会话配置：`%APPDATA%\agent-panel\omp-homes\<taskId>\`（仅选用 cc-switch pi provider 时；含 `models.json`、`config.yml`、`sessions/` 与同步后的 `skills/`）
- Claude `--settings` 文件（flag 模式）：`%APPDATA%\agent-panel\claude-hooks\settings.json`
- 写回备份：`%APPDATA%\agent-panel\backups\`（包含 cc-switch 写回备份与 Claude 全局设置备份）

开发模式与安装版共用上述 `%APPDATA%\agent-panel` 数据目录（且单实例互斥，不能同时运行）；验收后切换运行方式会沿用同一份任务/设置数据。

## 实现注意

- 实现外部工具行为前先运行 `node scripts/probe.mjs` 并把结论记录在 `docs/superpowers/verification-notes.md`。
- 真机验收步骤见 `docs/superpowers/smoke-checklist.md`。
- Claude 钩子支持两种模式：默认 `flag`（通过独立 `--settings` 文件注入钩子）；若 flag 模式不生效，可在面板“设置 → 集成状态 → Claude 钩子模式”切换为 `global`（保存时先备份原文件并合并 `~/.claude/settings.json` 的 hooks，保留未知键与既有 hooks，需 `node` 在 PATH），保存后对新建 Claude 会话生效（重启面板亦可；界面上的“当前生效”行在重启前可能仍显示启动时读取的旧值）。切回 `flag` 不会自动移除已写入全局 `settings.json` 的 hooks；启用过 `global` 模式时，卸载面板前请切回 `flag` 或手工移除 `settings.json` 中指向 `hook-reporter.cjs` 的条目，避免卸载后残留失效命令。详见 `docs/superpowers/smoke-checklist.md` 第 11 条。
- 原生模块（`node-pty`、`better-sqlite3`）**未在打包时重新编译**（`electron-builder.yml` 中 `npmRebuild: false`）：本机未安装 Visual Studio Build Tools（C++ 工作负载），`npmRebuild: true` 会因 node-gyp 找不到 VS 而失败；`better-sqlite3@13.2.0` 随包携带预编译二进制（`prebuilds/win32-x64.node`），`node-pty` 同样使用 `prebuilds/win32-x64/*`（`package.json` 的 `allowScripts` 对 `better-sqlite3` 为 false 属防御性配置，`node-pty` 安装脚本仅用于构建期复制 conpty）。打包时这些文件经 `asarUnpack` 解包到 `resources/app.asar.unpacked/node_modules/`，并已在 Electron 45.8.2 下以 `ELECTRON_RUN_AS_NODE=1` 实测 `better-sqlite3`（`:memory:` 查询成功）与 `node-pty`（`spawn` 可用）均可从 asar 正常加载。**更换 Electron 大版本或目标平台时**需确认预编译二进制的 ABI/平台兼容性，必要时安装 Visual Studio Build Tools 并改回 `npmRebuild: true`（或在 `allowScripts` 中允许 `better-sqlite3` 安装脚本）后重新打包。
- `resources/pricing-fallback.json` 的 `models` 为空：未配置 cc-switch 或缺少 `model-pricing.json` 时无法估算费用，界面显示“费用未知”。
- 打包产物未配置代码签名证书，安装包/可执行文件未签名，Windows SmartScreen 可能提示；正式分发前需配置签名证书。
