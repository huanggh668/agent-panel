# Agent Panel 真机验收清单

在安装了真实 `claude`、`codex` 的 Windows 机器上执行。常规流程使用 `npm run dev`；第 14 条（Node PATH 降级）不能直接用 `npm run dev`，需改用构建产物单独执行，见该条说明。验收时不要改动或提交测试机上的真实凭证；涉及全局配置的检查（如 `~/.claude/settings.json`、`~/.codex/config.toml`、`~/.cc-switch/`）先记录原始文件哈希与备份位置，并仅在测试机执行。

1. [ ] 新建单个 Claude 任务（选 cc-switch 里的 provider）→ 终端自动打开并收到 prompt → 宫格卡片出现当前动作/Todo/token 实时更新 → 回合结束弹出完成通知。
   - 说明：当前实测 Claude 日志中未出现 `TodoWrite` 工具（见 `docs/superpowers/verification-notes.md`），清单区域可能为空；重点确认当前动作、工具调用次数与 token 实时更新。
2. [ ] 批量模式一次输入 5 条 prompt、并发设为 2 → 前 2 个运行、其余排队 → 第 1 个回合结束（idle）后第 3 个自动启动；在队列抽屉调整顺序与取消生效。
3. [ ] 新建 Codex 任务并选非默认 provider → 会话按该 provider 运行，Codex 终端收到并执行 prompt；检查 `~/.codex/config.toml` 未被改动。
4. [ ] 在 Claude 会话触发权限确认后放置超过 2 分钟 → 按设置矩阵触发等待确认超时告警（toast/托盘/提示音/Webhook）；处理后状态回到运行中。
5. [ ] 在任务管理器中杀掉某个正在运行的终端进程 → 触发强告警（任务失败/异常中断，视退出码；Windows 上被杀进程通常以非零退出码结束），目标状态对应 `failed` 或 `interrupted`。
6. [ ] 关闭并重开面板 → 历史任务、终端日志、token 统计保留；对已完成的 Claude 与 Codex 任务点“恢复”→ 能接回原会话上下文；恢复期间面板崩溃/退出后对应任务显示已中断。
7. [ ] 四个告警渠道逐一验证：系统通知点击跳转任务（开发模式没有带 AUMID 的开始菜单快捷方式，Toast 归属/展示以安装版验收结果为准，可分别记录 dev 与安装版差异）；托盘 tooltip 计数正确；提示音强/普通不同；钉钉/飞书/企微 Webhook 用“发送测试”与真实告警各发一次。
8. [ ] 设置 → 版本管理：检查更新显示本地/最新版本；一键升级成功；故意断网后点升级显示 npm 错误且旧版本仍可用；升级时已有会话不受影响。
9. [ ] 设置 → 模型配置：需先退出 cc-switch（运行中会被拒绝）、先记录备份/哈希；仅在测试机执行，会修改真实全局配置。在 cc-switch 新增一个 provider 后点刷新可见；“设为默认”生效（cc-switch 与全局配置被更新，`backups/` 备份目录生成），确认 cc-switch 数据库 `is_current` 与全局文件一致，重启 cc-switch 后显示一致。（原第 16 条 cc-switch 写回真实切换验收已并入本条。）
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
