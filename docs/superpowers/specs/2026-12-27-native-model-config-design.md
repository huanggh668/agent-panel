# 面板原生模型配置设计（去除运行期 cc-switch 集成）

日期：2026-12-27  
状态：已与用户确认（范围：任务级 + 全局默认；首次启动自动导入；价格迁入并可编辑；简洁表单 + 高级配置）

## 目标

把 cc-switch 的「模型 / Provider 配置与切换」能力迁入 Agent Panel 自身：面板数据库接管 Provider、默认选择与模型价格；在面板内完成 Provider 增删改查、设为默认（同时写入对应 Agent 的全局配置）与模型价格编辑；新建任务直接使用面板配置。除首次启动的一次性只读导入外，运行期不再读取或写入 cc-switch。

## 数据模型

面板 SQLite 新增：

- `providers`：`id, agent, name, default_model, settings_config(JSON), cost_multiplier, is_default, sort_order, created_at, updated_at`
  - `settings_config` 保留各 Agent 的底层配置结构（Claude env / Codex auth+config TOML+modelCatalog / Pi models 定义 / OpenCode config JSON），导入的额外字段原样保留。
  - `is_default` 每个 Agent 至多一条；面板默认同时是「设为默认」写入全局配置的来源。
- `model_prices`：`model_id, input_per_million, output_per_million, cache_read_per_million, cache_creation_per_million, updated_at`。
- `settings` 键 `ccswitch_migrated`：首次导入标记。

## 首次启动导入

`providers` 表为空且未标记迁移时，只读读取 `~/.cc-switch`：

1. `cc-switch.db` 的 4 类 app_type providers → 面板 providers（新 UUID，保留 settings_config/cost_multiplier）。
2. `settings.json` 的 `currentProviderClaude/Codex/OpenCode/Pi` 与 `is_current` → 面板默认。
3. `model-pricing.json` → `model_prices`（`models[].{modelId,inputCostPerMillion,...}`）。

无 cc-switch 或读取失败时静默跳过；无论是否导入成功都写入迁移标记，之后不再读取 cc-switch。启动导入逻辑独立于运行期代码（`ccSwitchImport.ts`），其余模块不引用 cc-switch。

## Provider 配置与脱敏

- 列表/快照（发往渲染层）不包含真实密钥：`settingsConfig` 置空；新增脱敏视图 `maskedConfig`（敏感键/TOML 赋值/JSON 配置中的密钥替换为固定占位符 `PROVIDER_SECRET_MASK`），并附 `baseUrl / hasApiKey / defaultModel / api / npm` 供简洁表单展示。
- 保存：
  - 简洁表单：服务端以现有 raw 为基底更新对应字段（保留未知字段），`apiKey` 为 undefined/空=保持原值、`null` 或 `clearApiKey`=清除、非空=覆盖。
  - 高级配置（`advancedConfig`，来自 `maskedConfig` 编辑）：`PROVIDER_SECRET_MASK` 占位符还原为服务端已有密钥；名称、默认模型、费用倍率仍取自单独字段。
  - 各 Agent 简洁字段映射：Claude（env `ANTHROPIC_BASE_URL`、`ANTHROPIC_AUTH_TOKEN`/`ANTHROPIC_API_KEY`，模型列表以顶层 `models` 元数据保存，默认模型由列驱动 `--model`）；Codex（`auth.OPENAI_API_KEY`、`config` TOML 的 `model_provider`/`model`/`model_providers.<name>.base_url`、`modelCatalog`）；OpenCode（`config` JSON 的 `provider.<slug>.{npm,options:{baseURL,apiKey},models}` 与 `model`）；Pi（`name`(key)/`baseUrl`/`api`/`apiKey`/`models` 数组，键值对象规范化为数组）。
  - 名称→key：Pi/OpenCode 的 provider key 由名称生成安全 slug（`[a-z0-9._-]`），空则用 id 前缀，避免空格/中文导致 `--model provider/model` 不可用。
- 校验：名称非空 ≤100、Base URL ≤2048 且 http(s) 或空（按 Agent 需要）、模型 id ≤200、价格 4 项为 ≥0 有限数。

## 设为默认（全局配置写入）

IPC `providers:set-default`：先写全局配置（写前备份到 `%APPDATA%\agent-panel\backups\`，原子写入，保留未知键与既有 hooks/配置，失败时回滚已备份文件），成功后更新面板 `is_default`，刷新快照并广播 `providers-changed`。支持全部 4 个 Agent：

- Claude：`~/.claude/settings.json` 合并 provider `env` 及顶层对象（沿用现有 mergeClaudeSettings）。
- Codex：`~/.codex/config.toml`（合并 provider TOML、顶层 `model_catalog_json`）、`~/.codex/auth.json`、`~/.codex/agent-panel-model-catalog.json`（原 `cc-switch-model-catalog.json` 改名）。
- OpenCode：`~/.config/opencode/opencode.json`（若已有 `opencode.jsonc` 则写该文件；合并 provider map 与顶层 `model`，保留其余键）。
- Pi：`~/.omp/agent/models.json`（合并 `providers[<key>]`）与 `~/.omp/agent/config.yml` 的 `modelRoles.default: <key>/<model>`（保留其余内容/BOM 处理）。

## 价格

`pricing.ts` 改为读取 DB `model_prices`；IPC `pricing:list / pricing:save / pricing:delete`。设置页提供模型价格编辑（modelId + 4 项每百万 token USD），无匹配价格时任务费用显示「费用未知」，`costMultiplier` 仍按 Provider 生效。

## 界面

- 设置 → 模型配置：按 Agent 分区列出 Provider（名称、Base URL、模型、当前默认），操作：新增、编辑、删除、设为默认（四 Agent 均可用）；不再显示/刷新 cc-switch 来源文案。
- Provider 编辑器：简洁表单（名称、Base URL、API Key 密码框 + 已保存/清除、默认模型、模型列表、Pi 的 API 类型、OpenCode 的 npm 适配器、费用倍率）+ 可展开「高级配置（JSON）」文本区（脱敏）；编辑高级配置后保存以高级配置为准。
- 模型价格区：搜索、新增/编辑/删除价格行。
- 新建任务：Provider 下拉来自面板；Claude/Codex 必选，OpenCode/Pi 可「（使用本机默认配置）」；模型占位使用默认模型；无可用 Provider 时提示到设置中添加。
- 任务启动优先使用 `task.model ?? provider.defaultModel ?? provider 配置默认`。

## 移除的集成

删除 `ccSwitch.ts` 运行期读取、`ccSwitchWriter.ts` 的 cc-switch DB/settings 写入及 cc-switch 运行检测；`TaskService` 不再依赖 `ccSwitchDir` 与 cc-switch 价格文件；旧相关测试迁移为面板 store / 导入 / 全局写入测试。保留一次性导入模块与其测试（仅启动时使用）。

## 测试与验证

- 新增/迁移单测：DB 表与 store CRUD/默认、脱敏不泄漏密钥、占位符还原、四 Agent 简洁表单映射、首次导入（临时 cc-switch 目录：多 Agent Provider/默认/价格/幂等/无 cc-switch 跳过）、四 Agent 全局写入（临时 homeDir：备份/未知键/BOM/原子/回滚/OpenCode json/jsonc/Pi config.yml）、价格 CRUD 与费用计算、TaskService 使用面板 Provider、IPC 参数校验。
- 不触真实用户目录/凭证；不运行真实 Agent 会话/GUI。
- 更新 README、smoke-checklist、verification-notes、plan 修订说明；最终 `npm test`、`npm run typecheck`、`npm run build`、`npm run package` 并通过内置 code-review。
