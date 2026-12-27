# 面板原生模型配置实现计划

> 对应设计：`docs/superpowers/specs/2026-12-27-native-model-config-design.md`（2026-12-27 已确认）。

## 任务 M1：数据层、首次导入、价格与脱敏配置

- `src/main/db/db.ts`：新增 `providers`、`model_prices` 表与索引（`CREATE TABLE IF NOT EXISTS`，兼容旧库）。
- `src/shared/types.ts`：`ProviderInfo` 增加 `defaultModel/baseUrl/hasApiKey/api/npm/maskedConfig`；新增 `ProviderInput`、`ModelPriceInput`、`ModelPriceRow`。
- `src/shared/defaults.ts`：`PROVIDER_SECRET_MASK`。
- `src/main/config/providerConfig.ts`：`extractProviderFields`、`extractModels`（迁移并扩展）、`maskSecrets`、`restoreSecrets`、`buildProviderConfig`（四 Agent 简洁表单映射 + 高级配置还原 + 校验）、slug 生成。
- `src/main/config/providerStore.ts`：CRUD、默认切换、`loadProviderSnapshot(db, now)`、`redactSnapshot`（`settingsConfig: {}` + `maskedConfig`）。
- `src/main/config/ccSwitchImport.ts`：首次启动只读导入 Provider/默认/价格；`ensureCcSwitchMigrated(db, ccSwitchDir, now)`（幂等，写 `ccswitch_migrated`）。
- `src/main/config/pricingRepo.ts`：`loadPricingFromDb`、`listModelPrices`、`saveModelPrice`、`deleteModelPrice`、校验；复用 `pricing.ts` 的 `parsePricing/findPrice/computeCost`。
- 删除 `ccSwitch.ts` 运行期读取职责（导入逻辑独立）。

## 任务 M2：全局默认写入与主进程/任务接入

- `src/main/config/configWriteUtils.ts`：备份/恢复/原子写/JSON/TOML 工具（自 `ccSwitchWriter.ts` 抽出）。
- `src/main/config/globalConfigWriter.ts`：`mergeClaudeSettings`、`mergeCodexConfig`、`mergeOpenCodeGlobalConfig`、`mergePiGlobalConfig`、`applyGlobalDefault`（四 Agent，备份/回滚）。
- 重命名 Codex 模型目录文件为 `agent-panel-model-catalog.json`（`codexLaunch.ts` 与全局写入一致）。
- `providerStore`/服务层：`setDefaultProviderNative`（写全局 → 设置 DB 默认 → 返回 backupDir）。
- `TaskService`：移除 `ccSwitchDir` 依赖；启动时 `ensureCcSwitchMigrated`；快照与价格来自 DB；`refreshProviders` 重新读 DB；`recomputeCost` 用 DB 价格；启动模型优先 `task.model ?? provider.defaultModel`；价格刷新逻辑（价格编辑后重算/新任务生效）。
- `src/main/ipc.ts` / `preload`：`providers:save/delete/set-default`（保留 get/refresh）、`pricing:list/save/delete`；校验与错误处理；删除 cc-switch 运行检测。
- `src/main/index.ts`：路径与依赖更新。
- 删除 `ccSwitchWriter.ts`；迁移测试。

## 任务 M3：设置页模型配置与价格编辑界面

- `SettingsDialog` 模型配置页：四 Agent Provider 列表、新增/编辑/删除/设为默认（四 Agent 启用、确认文案按 Agent 说明全局文件）。
- `ProviderEditor`：简洁表单 + 高级 JSON（脱敏、占位符说明、advancedDirty 语义）、API Key 已保存/清除、模型列表、Pi API 类型、OpenCode npm、费用倍率；保存/校验错误展示。
- 模型价格区：搜索、列表、增改删、校验错误。
- `NewTaskDialog`：Provider 下拉来自面板、无 Provider 提示、模型 placeholder 用默认模型；移除 cc-switch 文案。
- 其它文案清理（设置/确认弹窗/README 引用）。

## 任务 M4：测试、文档、审查与打包

- 单测：store/脱敏/config 映射/导入/全局写入/价格/TaskService/IPC（临时目录、假值）。
- 更新 README、smoke-checklist、verification-notes、plan 修订；内置 code-review 复查并修复；`npm test`、`typecheck`、`build`、`package` 重建安装包。
