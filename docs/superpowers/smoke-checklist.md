# Agent Panel 真机验收清单

在安装了真实 `claude`、`codex`（以及可选的 `opencode`、`omp`）的 Windows 机器上执行。常规流程使用 `npm run dev`；第 14 条（Node PATH 降级）不能直接用 `npm run dev`，需改用构建产物单独执行，见该条说明。验收时不要改动或提交测试机上的真实凭证；涉及全局配置的检查（如 `~/.claude/settings.json`、`~/.codex/config.toml`、`~/.codex/auth.json`、`~/.config/opencode/opencode.json(c)`、`~/.omp/agent/`）先记录原始文件哈希与备份位置，并仅在测试机执行。

1. [ ] 新建单个 Claude 任务（选面板模型配置里的 Provider；若曾使用 cc-switch，首次启动应已自动导入）→ 终端自动打开并收到 prompt → 宫格卡片出现当前动作/Todo/token 实时更新 → 回合结束弹出完成通知。
   - 说明：当前实测 Claude 日志中未出现 `TodoWrite` 工具（见 `docs/superpowers/verification-notes.md`），清单区域可能为空；重点确认当前动作、工具调用次数与 token 实时更新。
2. [ ] 批量模式一次输入 5 条 prompt、并发设为 2 → 前 2 个运行、其余排队 → 第 1 个回合结束（idle）后第 3 个自动启动；在队列抽屉调整顺序与取消生效。
3. [ ] 新建 Codex 任务并选非默认 Provider → 会话按该 Provider 运行，Codex 终端收到并执行 prompt；检查 `~/.codex/config.toml` 未被改动。
4. [ ] 在 Claude 会话触发权限确认后放置超过 2 分钟 → 按设置矩阵触发等待确认超时告警（toast/托盘/提示音/Webhook）；处理后状态回到运行中。
5. [ ] 在任务管理器中杀掉某个正在运行的终端进程 → 触发强告警（任务失败/异常中断，视退出码；Windows 上被杀进程通常以非零退出码结束），目标状态对应 `failed` 或 `interrupted`。
6. [ ] 关闭并重开面板 → 历史任务、终端日志、token 统计保留；对已完成的 Claude 与 Codex 任务点“恢复”→ 能接回原会话上下文；恢复期间面板崩溃/退出后对应任务显示已中断。
7. [ ] 四个告警渠道逐一验证：系统通知点击跳转任务（开发模式没有带 AUMID 的开始菜单快捷方式，Toast 归属/展示以安装版验收结果为准，可分别记录 dev 与安装版差异）；托盘 tooltip 计数正确；提示音强/普通不同；钉钉/飞书/企微 Webhook 用“发送测试”与真实告警各发一次。
8. [ ] 设置 → 版本管理：检查更新显示本地/最新版本（Claude、Codex、OpenCode、Pi 四行；Pi 执行 `omp --version`；本机 opencode postinstall 未完成时显示本地未知属预期）；一键升级成功；故意断网后点升级显示 npm 错误且旧版本仍可用；升级时已有会话不受影响。
9. [ ] 设置 → 模型配置（原生，不再依赖 cc-switch 运行期）：
    - **首次启动导入**：若测试机存在 `~/.cc-switch/`，且面板之前未导入过（`panel.db` settings 中无 `ccswitch_migrated` 且 `providers` 为空），启动后设置页按 Agent 列出原 cc-switch Provider、默认标记与价格表；再次启动不会重复导入（之后在 cc-switch 中的修改也不会自动同步）。无 cc-switch 时列表为空、无报错。
    - **CRUD 与密钥脱敏**：新增/编辑/删除 Provider；简洁表单填写名称、Base URL、API Key、默认模型、模型列表、费用倍率（Pi 可见 API 类型，OpenCode 可见 npm 适配器）；API Key 留空保存保持不变，勾选「清除已保存的 API Key」后清除；高级配置（JSON）显示占位符 `••••••••` 而非明文，修改其他高级字段保存后原密钥仍有效（可用任务实际调用验证），不会把占位符写入真实配置。渲染进程/DevTools 中查看 `providers` 快照应无明文密钥（`settingsConfig` 为空，仅有脱敏 `maskedConfig`）。
    - **设为默认（四 Agent 均可）**：先记录原文件哈希；点击后 `%APPDATA%\agent-panel\backups\config-<时间戳>\` 生成备份，再检查对应全局文件：Claude `~/.claude/settings.json`（未知键与 hooks 保留、无 BOM）、Codex `~/.codex/config.toml` + `auth.json` + `agent-panel-model-catalog.json`（旧 `cc-switch-model-catalog.json` 托管引用被替换并清理）、OpenCode `~/.config/opencode/opencode.json(c)`（JSONC 注释按说明移除，写入合法 JSON；若仅有 `.jsonc` 则写 `.jsonc`）、Pi `~/.omp/agent/models.json` 与 `~/.omp/agent/config.yml`（`modelRoles.default` 指向新模型，其余保留）。编辑当前默认的 Provider 并保存后全局文件自动重新写入；故意将目标文件设为只读/目录不可写时保存或设为默认应报错，原全局文件与面板默认保持/恢复原状。
    - **模型价格**：搜索、新增、编辑、删除价格后已有任务费用按新价格重算（`费用未知` ↔ 数值切换正确）。
    - **新建任务弹窗**：Provider 下拉显示面板中对应 Agent 的 Provider（含默认标记），Claude/Codex 无 Provider 时给出前往设置的提示；编辑保存后无需重启即可在新建任务弹窗看到更新（或点刷新）。
10. [ ] 新建任务弹窗的批量模式、立即运行、模型候选；搜索框过滤侧栏与宫格；关闭窗口最小化到托盘，托盘菜单显示面板/新建任务/退出；开机自启开关生效。

## 真机待确认项（来自实现前验证笔记）

11. [ ] **Claude hooks 真实触发**：
    - 默认 `claudeHooksMode='flag'`（独立 `--settings` 文件）下新建 Claude 任务，验证可观察判据：等待权限确认时宫格卡片变为“待确认”、顶部待确认计数随之变化、允许后恢复运行；回合结束进入空闲并弹出完成通知。已注册事件共 6 个：`SessionStart / UserPromptSubmit / PostToolUse / Notification / Stop / SessionEnd`。
    - 面板内没有 `--debug=hooks` 入口，若要查看 hooks 调试输出，只能临时修改 `claudeLaunch` 参数或在终端中手工运行 claude 验证，不作为面板内验收步骤。
    - 若 flag 模式下上述判据均无反应（典型表现：权限等待不触发“待确认”、回合结束不变空闲且无完成通知），打开“设置 → 集成状态 → Claude 钩子模式”，选择“全局 settings.json（保存时自动备份并合并）”并保存（保存会先备份 `~/.claude/settings.json` 并合并 hooks；需 `node` 在 PATH），对新启动的 Claude 会话立即生效（重启面板亦可；“当前生效”显示行在重启前可能仍为启动时读取的旧值）；复测并把结论记入 `docs/superpowers/verification-notes.md`。
12. [ ] **Codex notify 形状与时机**：观察每个会话独立 `CODEX_HOME` 下 `config.toml` 的 `notify` 是否被 codex 调用、JSON 是否位于 argv 末位、是否仅在回合完成触发（中断/失败是否触发）。可观察判据：Codex 任务完成后侧栏任务右键菜单的“恢复”可用（说明 `thread-id` 已由 notify 写入 `cliSessionId`；Codex 日志解析不产出会话 ID），且回合完成进入空闲并弹出完成通知；notify 不可用时仅靠日志解析仍能正确进入 idle、更新用量并触发 completed 告警（对应 `tests/integration/taskFlow.test.ts` 的日志 fallback 集成测试），此时 `cliSessionId` 保持为空、“恢复”不可用。
13. [ ] **Codex `-m` 与 resume 参数顺序**：恢复 Codex 任务时确认所选模型生效（当前参数顺序 `codex -m <model> resume <id> -- <prompt>`）；若 resume 会话未采用 `-m` 指定模型，把启动参数改为 `codex resume <id> -m <model> -- <prompt>` 并复测。
14. [ ] **Node PATH 与降级**：该条不能使用 `npm run dev`（dev 本身依赖 PATH 中的 node/npm）。先在正常环境执行 `npm run build`，然后在移除 Node.js 目录的 PATH 环境中用 `node_modules\electron\dist\electron.exe .`（或任务 21 打包后的可执行文件）启动面板，确认“设置 → 集成状态”显示 Node.js 不可用黄色告警且检查更新/一键升级被禁用；hooks/notify 失效时日志解析仍可驱动状态与用量（可参考 `tests/integration/taskFlow.test.ts` 中不启用 notify 的日志 fallback 集成测试）。
15. [ ] **终端历史回放与缩放**：切到会话视图再回宫格、切换不同任务，确认 xterm 历史回放正常、无乱码/重复行（历史与实时流之间可能有极窄重复窗口，记录是否可接受）；终端 resize 后 CLI 换行/全屏 TUI 显示正常。构造大于 5MB 终端日志的方式：让 agent 连续输出大文本（例如提示词要求循环输出多段长文本/大文件内容，或运行循环打印命令），确认触发截断提示并保留后半段。
16. [ ] **安装版验收（打包产物）**：运行 `npm run package`（或直接使用 `release/` 产物），安装到默认目录（路径含空格）并启动：
    - 窗口/托盘图标（正常与告警状态）显示正常；Toast 通知点击能跳转任务（确认 AUMID `com.oksec.agent-panel` 生效）；
    - flag 模式与 global 模式的 hooks（路径含空格）均可触发；Codex notify 的 `config.toml` 路径含空格时仍可写入会话 ID；
    - 数据库与 PTY 正常（新建任务、终端交互、重启后数据保留）；
    - 覆盖安装/升级后数据保留；卸载前若启用过 global 模式，先切回 flag 或检查 `~/.claude/settings.json` 中无残留的 `hook-reporter.cjs` 条目；
    - 注意开发模式与安装版共用 `%APPDATA%\agent-panel` 且单实例互斥，验收前确认未同时运行 dev 实例。

## 新增功能（主题 / 四 Agent / Skills）

17. [ ] **主题切换与宫格展示**：顶栏 `✦` 可在 dark / cyberpunk / aurora / sunset / matrix / midnight / light 间切换并即时生效（不重建会话）；「设置 → 通用 → 主题」下拉修改草稿配色，点击「保存」后生效（取消则丢弃）；两者切换时宫格、侧栏、弹窗与终端调色板均生效，重启面板后保持；快速连点多个主题最终停在最后一次选择（无回弹闪烁）；点击当前已选主题不产生多余保存。浅色主题（light）下文字与主按钮可读；键盘 Tab 在宫格中只在任务卡片间移动，不进入终端预览的隐藏 textarea（Enter/Space 打开卡片）；等待确认/失败卡片有对应高亮，卡片 aria-label 包含标题、状态、Agent、provider/model、耗时、动作/错误、用量与 todo 进度。
18. [ ] **四类 Agent 真机验收**：
    - 回归：Claude（hooks/日志、恢复）与 Codex（隔离 `codex-homes`、notify、恢复）流程同第 1–6 条；Codex 启动后隔离 home 的 `skills/` 应包含 `~/.codex/skills` 的副本，任务内 `$skill` 可用；多个恢复子任务共享 home 时不会互相清空技能目录。
    - Pi（omp）：A) provider 选「使用本机默认配置」新建任务 → 使用 `~/.omp/agent`（若设置了 `PI_CODING_AGENT_DIR` 环境变量则为其目录），任务完成时状态转 idle 并弹完成通知，宫格显示工具动作、用量与 todo 进度（来自 `todo` 工具结果 `details.phases`）；点恢复用 `--resume <id>` 接回会话；执行期间 `stopReason:error`/`length` 不直接判完成（omp 会在内部重试，任务保持 running 且可中断，不提前释放并发槽；持续无输出最终由 stuck 告警提示），只有 `stop` 判回合完成、`aborted` 静默回 idle。B) 选用面板模型配置中的 Pi Provider → 任务独立目录 `%APPDATA%\agent-panel\omp-homes\<taskId>` 生成 `models.json`（key 与 `--model provider/model` 一致）与 `config.yml`（`skills.enableClaudeUser: true`），并同步本机 `<ompAgentDir>/skills` 到 `skills/`；删除任务后该托管目录清理。C) 设置→版本管理显示 `omp --version` 的本地版本；如由独立安装器提供，注意 npm 升级后的 PATH 优先级（见 README）。
    - OpenCode：先确认 `opencode --version` 可用（若提示 postinstall 未执行，先 `npm i -g opencode-ai@latest` 重装，不要用未验证二进制）；A) provider 选「（使用本机默认配置）」新建任务 → 终端执行 `opencode run "<prompt>"`，会话空闲后进程退出码 0 → 任务转 closed、弹出完成通知并释放并发槽启动排队任务；B) 若面板有 OpenCode Provider，确认注入 `OPENCODE_CONFIG_CONTENT` 且模型下拉与启动参数为 `provider/model` 限定形式；C) 注意非交互模式权限请求默认自动拒绝，不自动加 `--auto`；OpenCode 暂无用量统计与恢复按钮（符合当前限制）。
19. [ ] **外部会话接管**（仅在测试机执行，先记录外部会话文件哈希；不修改真实外部会话源文件）：
    - **列表入口**：在外部终端完成（退出）Claude / Codex / Pi 会话后等待 ≥60 秒，点顶栏「接管」→ 列表出现对应会话（标题、工作目录、最后写入时间正确，状态为「可接管」）；最近仍在外部运行的会话显示「活跃中」且不可选；已在面板接管过的会话显示「已在面板」；可刷新列表并按 Agent 筛选。
    - **拖拽入口**：把标准会话目录下的 `.jsonl` 会话文件拖入窗口 → 出现拖拽蒙层并弹出接管弹窗并定位确认区；拖入项目目录 → 列出工作目录匹配的会话；拖入会话路径/`file://`/会话 ID 文本 → 识别；拖入 OpenCode 存储路径或非标准目录文件 → 显示对应中文提示且不读取无关文件内容。
    - **接管确认与启动**：为 Claude/Codex 选择面板 Provider（无 Provider 时提示前往 模型配置），Pi 可选「使用本机默认配置」或 Provider；标题与模型可改/清空。确认后自动打开新任务会话页：内嵌终端已恢复到原会话历史，可继续输入并收到回复；任务详情显示「接管自」来源文件路径；外部源文件哈希未变化；Codex/Pi 选面板 Provider 时 `codex-homes/<taskId>/sessions/` 或 `omp-homes/<taskId>/sessions/` 出现副本。
    - **基线与统计**：接管后旧历史不计入任务事件/token/费用，只统计新回合；等待 60 秒内重新确认活跃会话应被拒绝；同一会话再次接管被拒绝；「恢复」按钮可续接接管任务；删除接管任务只清理面板日志/副本，不删除外部源文件。
    - **并发与权限**：并发槽位已满时接管任务进入排队，空出后自动启动；目标管理目录不可写时（可用只读/占位文件模拟）接管报错且不留下脏任务记录。
20. [ ] **Skills 自动补全**：
    - Claude 任务输入 `/` → 弹出 `~/.claude/skills`（与项目 `.claude/skills`）的列表并可按前缀过滤；`↑/↓` 循环、`Enter`/`Tab` 插入 `/name `、`Escape` 只关补全层不关新建弹窗；点击 `⚡ Skills (n)` 打开全部列表后继续输入不会自动关闭，选中会替换当前光标处的触发 token；输入法组合期间方向键/回车不误选。
    - 切换 Agent 后提示语与触发符正确：Codex `$`（并包含 `~/.codex/skills` 与 `~/.agents/skills`）、OpenCode `/`（包含 `~/.config/opencode/skills`、`~/.claude/skills`、`~/.agents/skills`，根级 `*.md` 生效）、Pi `/skill:`（包含 `<ompAgentDir>/skills`、`~/.claude/skills`、`~/.agent/skills`、`~/.agents/skills`、`~/.config/opencode/skills` 及项目 `.github/skills`；默认不列 `~/.codex/skills`），插入结果分别为 `/name `、`$name `、`/name `、`/skill:name `。
    - 修改工作目录（含仓库子目录）后防抖重载技能列表：项目层向上扫描到最近 `.git` 为止（无 `.git` 只扫工作目录）；同名技能项目覆盖用户并标注「项目/用户」；`node_modules`/隐藏目录被忽略，符号链接/junction 技能目录被跟随；`/my-skill` 光标在中间选择后不会残留后缀；`Shift+Enter` 仍换行；切换 Agent 时旧列表立即清空，不显示上一 Agent 的技能。

## MyCode 风格控制台改版（2026-12-29）

21. [ ] **控制台外壳与工作区**：左侧导航显示品牌与 8 个页面（总览运行中徽标、告警未读徽标）、版本号；工作区列表显示目录末段/完整路径/该目录任务数，当前工作区琥珀高亮；`＋ 添加工作区` 调目录选择并写入设置，移除后列表更新；无显式工作区时回退显示最近使用目录；点击工作区切换高亮；`Alt+←/→` 轮换工作区；底部悬浮栏显示 `本机 · <hostname>`、当前工作区、`＋ 新建` 与提示；顶部面包屑与页面标题一致，会话详情追加 `/ 会话`；`Ctrl+N` 打开新建任务，`Ctrl+1..8` 切换页面；`＋ 新建` 分裂按钮下拉「接管外部会话」可用。
22. [ ] **主题与总览**：默认 dark 为石墨灰底/琥珀橙强调/绿色运行态（重启保持）；顶栏 `✦` 可切换到全部 7 套主题且界面/终端即时生效。总览今日 Token 卡显示总量、今日任务数、输入/输出/缓存读取/缓存写入占比与图例；运行画像显示今日已完成、运行中/等待确认、今日费用、缓存命中率与 30 天柱状图（缺日补零、日均正确）；状态筛选 chips 数量正确且过滤生效；非归档任务以卡片显示（预览终端不可交互、不拦截滚轮，页面可滚动）；点击卡片进入会话，`← 返回` 回到总览；置顶星标/拖拽排序后刷新或重启保持顺序，新任务按时间倒序补入；归档按钮确认后卡片从总览消失并在会话页显示为已归档；右侧实时动态 3 秒刷新（新动作/告警出现，点击可打开对应任务），快捷操作均可跳转/打开对应弹窗。
23. [ ] **会话 / 技能 / 规范文件**：会话页包含已归档任务，状态筛选与标题/目录/模型/Provider 搜索生效；打开、恢复、弹出、归档/取消归档、删除（确认）均正常。技能页显示当前工作区四 Agent 聚合技能（同名合并、Agent 徽标、来源路径），搜索过滤、刷新、详情内容（≤64 KiB）与「打开所在目录/定位」正常。规范文件页按全局/工作区根/项目级分组（项目最多两层、跳过隐藏与 `node_modules`、不跟随符号链接），未创建条目可编辑并保存创建；切换文件时未保存修改有确认；工作区/项目文件原子写入，全局文件保存前在 `backups/` 生成备份；保存超过 256 KiB 或超出清单路径被拒绝；内容无 BOM。
24. [ ] **MCP（仅在测试机执行，先备份 `~/.claude.json`）**：列表显示启用（来自 `mcpServers`）与停用（来自面板 DB）服务及类型/命令或 URL/env 键名/cwd/source；新增 stdio 与 http/sse 服务成功且 `~/.claude.json.bak` 更新、其它顶层键与其它服务保留；编辑时留空 env 或使用 `••••••••` 保留原值、`清空已有` 生效，界面与 DevTools 中无 env 明文值；非法名称/缺 command/非 http(s) URL 显示中文错误且不写盘；停用后服务从 `~/.claude.json` 移除并进入 DB 暂存，重新启用后取回；删除启用与停用服务均生效；`~/.claude.json` 故意写坏 JSON 时读取报错且保存/启停/删除拒绝覆盖，原文件不变。
25. [ ] **嵌入设置/告警与独立窗口**：告警页嵌入显示列表、未读高亮、标记已读/全部已读、查看任务，Esc 不关闭页面；告警规则在设置 → 告警中仍可改。模型配置页默认 models 页签、设置页默认 general 页签且可切其它页签；general 页工作区添加/移除并保存后左侧导航同步；嵌入页保存设置后停留在当前页且主题/设置即时生效。会话表格/详情点「独立窗口」打开独立终端窗口：标题/Agent/状态/耗时正确、终端可输入并接收实时输出、状态随任务变化，关闭后窗口销毁且主窗口不受影响；主窗口与独立窗口同时收到事件。
