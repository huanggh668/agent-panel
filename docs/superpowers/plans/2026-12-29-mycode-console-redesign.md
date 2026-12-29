# MyCode 风格控制台改版实现计划

> 对应设计：`docs/superpowers/specs/2026-12-29-mycode-console-redesign-design.md`（2026-12-29 已确认）。

## 任务 M1：后端数据与 IPC

- `src/shared/types.ts`：`AppSettings.workspaces`、`AppInfo.version/hostname`、`RecentEvent`、`SkillSource/SkillCatalogEntry/SkillDetail`、`SpecFileInfo/SpecFileReadResult`、`McpServerInfo/McpServerInput`。
- `src/shared/defaults.ts`：`DEFAULT_SETTINGS.workspaces: []`。
- `src/main/db/settingsRepo.ts`、`src/main/validation.ts`：工作区列表合并/校验（≤20 项、trim、去重、长度/控制字符）。
- `src/main/db/usageRepo.ts`：`getDailyRange(db, days, now)`；`src/main/db/eventRepo.ts`（或 taskRepo）：`listRecentEvents(db, limit)`。
- `src/main/skills/skillScanner.ts`：内部记录 filePath，新增 `scanSkillsWithPathsForAgent` 与 `scanSkillCatalog`/`readSkillDetail`。
- 新增 `src/main/config/specFiles.ts`：`listSpecFiles`、`readSpecFile`、`saveSpecFile`（允许清单、原子写、全局备份）。
- 新增 `src/main/config/mcpConfig.ts`：`listMcpServers`、`saveMcpServer`、`toggleMcpServer`、`deleteMcpServer`（`~/.claude.json` + DB 停用暂存 + 备份 + env 保留）。
- `src/shared/ipc.ts`、`src/main/ipc.ts`、`src/preload/index.ts`：新增 IPC 与校验；`AppInfo` 增加 version/hostname；`AppContext.openPopout`。
- `src/main/index.ts`：`emit` 广播到所有窗口；`openPopout` 创建独立窗口（query `popout`）。
- 测试：`tests/unit/usageRepo`/`events`/`validation`/`skillsCatalog`/`specFiles`/`mcpConfig`/`ipc`/`db` 扩展。

## 任务 M2：控制台外壳与总览

- 主题：`src/shared/themes.ts` 与 `styles.css :root` 将 `dark` 调整为石墨+琥珀橙（对比度测试通过）；保留其余 6 套主题。
- 新增 `src/renderer/src/components/ConsoleNav.tsx`（品牌、导航、工作区、版本）、`ConsoleHeader.tsx`（面包屑、队列按钮、主题菜单、新建分裂按钮）、`BottomDock.tsx`、`ThemeMenu` 可复用逻辑；替换 App 中 `TopBar`/`Sidebar`/`TileGrid`。
- `App.tsx`：页面状态（overview/sessions/skills/specs/mcp/alerts/models/settings）、`selectedTaskId`、工作区状态与持久化（settings.workspaces + localStorage active）、快捷键 Ctrl+N/Ctrl+1..8/Alt+←→、弹窗状态、底部栏、新建/接管入口、页面渲染、SessionView 详情。
- 新增 `OverviewPage.tsx`、`SessionCard.tsx`：今日用量/30 天柱状统计（`usage:daily-range`）、筛选 chips、卡片网格（置顶/拖拽排序/归档）、实时动态（`events:recent` + alerts，3s 刷新）、快捷操作。
- CSS：新增控制台外壳、导航、页头、统计卡、chips、卡片网格、右侧栏、底部栏、输入/搜索等样式（主题变量）。
- 测试/构建：typecheck + build 通过。

## 任务 M3：核心页面与独立窗口

- 新增 `SessionsPage.tsx`：表格、筛选/搜索、打开/恢复/弹出/归档/删除。
- 新增 `SkillsPage.tsx`：聚合技能列表、搜索、详情预览、刷新、打开目录。
- 新增 `SpecFilesPage.tsx`：分组列表、编辑器、重置/保存/新建、未保存提示。
- 新增 `McpPage.tsx`：服务卡片列表、启用开关、添加/编辑弹窗、删除、env 占位保留。
- 改造 `AlertCenter.tsx` 支持 `embedded`（告警页）；`SettingsDialog.tsx` 支持 `embedded`/`initialTab` 与 general 页工作区管理。
- 新增 `PopoutApp.tsx` 与 `main.tsx` 路由（`?popout=`）；会话卡片/会话表支持弹出独立窗口。
- 清理/移除不再使用的旧 `TopBar`/`Sidebar`/`TileGrid`/`TaskTile` 或保留必要辅助函数并删除死代码。
- 样式补齐：表格、技能双栏、编辑器、MCP 卡片/表单、独立窗口、嵌入设置/告警。

## 任务 M4：文档、测试、审查与打包

- 更新 README（控制台布局、页面、快捷键、新配置/API 说明与限制）、smoke-checklist（控制台改版验收项）、verification-notes（2026-12-29 改版口径）。
- 运行 `npm test`、`npm run typecheck`、`npm run build`。
- 调用内置 `code-review` 审查本次改动并修复；重建 `release/Agent Panel Setup 0.1.0.exe`；push 到 GitHub 仓库 `huanggh668/agent-panel`。
