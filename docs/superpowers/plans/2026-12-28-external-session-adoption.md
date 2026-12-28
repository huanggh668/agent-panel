# 外部会话接管实现计划

> 对应设计：`docs/superpowers/specs/2026-12-28-external-session-adoption-design.md`（2026-12-28 已确认）。

## 任务 M1：外部会话发现、拖拽识别与 staging

- 修改 `src/shared/types.ts`：`Task.adoptedFrom?`、外部会话/接管相关类型。
- 新增 `src/main/sessions/externalSessions.ts`：
  - 常量 `EXTERNAL_IDLE_THRESHOLD_MS = 60_000`、每 Agent 列表上限、元数据读取上限。
  - Claude / Codex / Pi 标准目录扫描与有界元数据解析（sessionId、workdir、title、model、mtime/size、active）。
  - 路径归属与安全校验（标准根目录、`..` 越界、控制字符）。
  - `inspectAdoptDrop`：文件、目录、文本（路径/`file://`/会话 ID）解析与 OpenCode 不支持提示。
  - `stageAdoptedSessionFile`：把 Codex/Pi 源会话文件复制到托管 home 的 `sessions/<相对路径>`。
- 测试：`tests/unit/externalSessions.test.ts`（临时目录 + 合成 fixture）。

## 任务 M2：任务存储、TaskService 接管流程、监控基线、IPC/preload

- `src/main/db/db.ts` + `src/main/db/taskRepo.ts`：`tasks.adopted_from` 兼容迁移、读写字段。
- `src/main/monitor/monitorService.ts`：`resume` 判定包含 `adoptedFrom`。
- `src/main/queue/taskService.ts`：
  - `listExternalSessions` / `inspectAdoptDrop` / `adoptExternalSession`。
  - 接管校验（重新解析、活跃、重复、Provider），任务创建、staging、失败回滚、最近工作目录、调度。
  - `startTask`：接管任务按 resume 启动（Claude/Codex/Pi），Claude locate 传入 `homeDir`，Codex locate `startedAt=0`。
- `src/shared/ipc.ts`、`src/main/ipc.ts`、`src/preload/index.ts`：`adopt:list` / `adopt:inspect-drop` / `adopt:create` 与 `getDroppedFilePath`。
- 测试：扩展 `taskService.test.ts`、`monitor.test.ts`、`ipc.test.ts`。

## 任务 M3：渲染层接管入口与弹窗

- 顶栏新增「接管」按钮（`TopBar`），`App.tsx` 增加全窗口拖拽蒙层与 `AdoptionDialog` 状态。
- 新增 `src/renderer/src/components/AdoptionDialog.tsx`：最近外部会话列表、Agent 过滤、刷新、活跃/已在面板状态、确认表单（Provider/模型/标题/错误）、接管成功回调。
- `preload` 使用 `webUtils.getPathForFile` 获取拖入文件/目录路径；文本拖入静默识别。
- `SessionView` 显示接管来源与空 Prompt 文案；`styles.css` 样式（沿用主题变量）。
- 构建与类型检查；手工核对渲染层交互（不启动真实 GUI）。

## 任务 M4：文档、审查与打包

- 更新 README、smoke-checklist、verification-notes。
- 运行 `npm test`、`npm run typecheck`、`npm run build`。
- 调用内置 `code-review` 审查本次改动并修复问题；重建 `release/Agent Panel Setup 0.1.0.exe`。
