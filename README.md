# Agent Panel

Windows 桌面端的 Claude Code / Codex 会话管理面板：内嵌真实终端（PTY + xterm.js），统一新建任务与排队、实时监控进度与 token、四渠道告警、集成 cc-switch 模型配置与 CLI 版本升级。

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

## 数据位置

- 数据库：`%APPDATA%\agent-panel\panel.db`
- 终端日志：`%APPDATA%\agent-panel\logs\<taskId>.log`
- Codex 会话配置：`%APPDATA%\agent-panel\codex-homes\<taskId>\`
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
