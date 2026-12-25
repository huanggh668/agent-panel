# Agent Panel 真机验收清单

在安装了真实 `claude`、`codex` 的 Windows 机器上执行（`npm run dev`）。验收时不要改动或提交测试机上的真实凭证；涉及全局配置的检查先记录原始文件哈希/备份位置（如 `~/.claude/settings.json`、`~/.codex/config.toml`、`~/.cc-switch/`）。

1. [ ] 新建单个 Claude 任务（选 cc-switch 里的 provider）→ 终端自动打开并收到 prompt → 宫格卡片出现当前动作/Todo/token 实时更新 → 回合结束弹出完成通知。
   - 说明：当前实测 Claude 日志中未出现 `TodoWrite` 工具（见 `docs/superpowers/verification-notes.md`），清单区域可能为空；重点确认当前动作、工具调用次数与 token 实时更新。
2. [ ] 批量模式一次输入 5 条 prompt、并发设为 2 → 前 2 个运行、其余排队 → 第 1 个回合结束（idle）后第 3 个自动启动；在队列抽屉调整顺序与取消生效。
3. [ ] 新建 Codex 任务并选非默认 provider → 会话按该 provider 运行；检查 `~/.codex/config.toml` 未被改动。
4. [ ] 在 Claude 会话触发权限确认后放置超过 2 分钟 → 按设置矩阵触发等待确认超时告警（toast/托盘/提示音/Webhook）；处理后状态回到运行中。
5. [ ] 在任务管理器中杀掉某个正在运行的终端进程 → 触发异常中断强告警。
6. [ ] 关闭并重开面板 → 历史任务、终端日志、token 统计保留；对已完成的 Claude 与 Codex 任务点“恢复”→ 能接回原会话上下文；恢复期间面板崩溃/退出后对应任务显示已中断。
7. [ ] 四个告警渠道逐一验证：系统通知点击跳转任务；托盘 tooltip 计数正确；提示音强/普通不同；钉钉/飞书/企微 Webhook 用“发送测试”与真实告警各发一次。
8. [ ] 设置 → 版本管理：检查更新显示本地/最新版本；一键升级成功；故意断网后点升级显示 npm 错误且旧版本仍可用；升级时已有会话不受影响。
9. [ ] 设置 → 模型配置：在 cc-switch 新增一个 provider 后点刷新可见；“设为默认”生效（cc-switch 与全局配置被更新，备份目录生成），重启 cc-switch 确认显示一致。
10. [ ] 新建任务弹窗的批量模式、立即运行、模型候选；搜索框过滤侧栏与宫格；关闭窗口最小化到托盘，托盘菜单显示面板/新建任务/退出；开机自启开关生效。

## 真机待确认项（来自实现前验证笔记）

11. [ ] **Claude hooks 真实触发**：以默认 `claudeHooksMode='flag'`（`--settings` 文件）启动 Claude 会话，开启 `--debug=hooks` 或在会话中触发权限提示/回合结束，确认 `SessionStart/UserPromptSubmit/Notification/PostToolUse/Stop` 钩子实际到达 HookServer（`appInfo.hookUrl` 可查）。若 flag 模式不触发 hooks，切到设置中的全局模式（会先备份 `~/.claude/settings.json`，保留未知键与既有 hooks），复测并把结论记入 `docs/superpowers/verification-notes.md`。
12. [ ] **Codex notify 形状与时机**：观察每个会话独立 `CODEX_HOME` 下 `config.toml` 的 `notify` 是否被 codex 调用、JSON 是否位于 argv 末位、是否仅在回合完成触发（中断/失败是否触发）；若 notify 不触发，确认仅靠日志解析仍能正确进入 idle 并触发 completed 告警。
13. [ ] **Codex `-m` 与 resume 参数顺序**：恢复 Codex 任务时确认所选模型生效（当前参数顺序 `codex -m <model> resume <id> <prompt>`）；若 resume 会话未采用 `-m` 指定模型，把启动参数改为 `codex resume <id> -m <model> <prompt>` 并复测。
14. [ ] **Node PATH 与降级**：在 PATH 中没有 `node` 的环境下启动面板，确认“设置 → 集成状态”显示 Node.js 不可用黄色告警且检查更新/一键升级被禁用；hooks/notify 失效时日志解析仍可驱动状态与用量。
15. [ ] **终端历史回放与缩放**：切到会话视图再回宫格、切换不同任务，确认 xterm 历史回放正常、无乱码/重复行（历史与实时流之间可能有极窄重复窗口，记录是否可接受）；终端 resize 后 CLI 换行/全屏 TUI 显示正常。大于 5MB 的终端日志按截断提示保留后半段。
16. [ ] **cc-switch 写回真实切换**：在测试机（非生产）执行“设为默认”，确认备份目录（`backups/`）生成、cc-switch 数据库 `is_current` 与全局文件一致、重启 cc-switch 后显示一致；此操作会修改真实全局配置，不在开发/自动化环境执行。
