# 实现前验证笔记

## CLI 版本与帮助参数
### claude
version: 2.1.358 (Claude Code)
help contains "--settings": true
help contains "--resume": true
help contains "--model": true
help contains "-m": true
help contains "resume": true
help contains "notify": false
### codex
version: codex-cli 0.179.0
help contains "--settings": false
help contains "--resume": false
help contains "--model": true
help contains "-m": true
help contains "resume": true
help contains "notify": false

## 日志结构样本（仅字段名）
claude project files: 484
attachment x38 keys=parentUuid,isSidechain,agentId,type,uuid,timestamp,attachment,rendered,renderedRole,userType,entrypoint,cwd,sessionId,version,gitBranch,toolLimits payloadKeys=
user x67 keys=parentUuid,isSidechain,promptId,agentId,type,message,rowSource,uuid,timestamp,brief,userType,entrypoint,cwd,sessionId,version,gitBranch,toolLimits payloadKeys=
api-request-shape x1 keys=type,sessionId,agentId,shapeHash,timestamp,version,shape payloadKeys=
api-request-blob x20 keys=type,sessionId,agentId,hash,message payloadKeys=
api-request x50 keys=type,sessionId,agentId,id,timestamp,version,querySource,shapeHash,params,thread,echoWireToolInputs,keep,tail,cacheControl,requestDigest payloadKeys=
assistant x116 keys=parentUuid,isSidechain,agentId,message,thinkingDurationMs,thinkingDisplay,apiBlockIndex,requestRef,requestedModel,promptCacheRequested,attributionAgent,type,uuid,timestamp,effort,perTurnEffort,madeBy,userType,entrypoint,cwd,sessionId,version,gitBranch,toolLimits payloadKeys=
codex session files: 155
session_meta x1 keys=timestamp,ordinal,type,payload payloadKeys=account_scoped,session_id,id,timestamp,cwd,runtime_workspace_roots,originator,cli_version,source,thread_source,model_provider,base_instructions,history_mode,context_window
event_msg/task_started x1 keys=timestamp,ordinal,type,payload payloadKeys=type,turn_attribution,turn_id,root_turn_id,started_at,model_context_window,collaboration_mode_kind
response_item/message x4 keys=timestamp,ordinal,type,payload,metadata payloadKeys=type,id,role,content,internal_chat_message_metadata_passthrough
world_state x2 keys=timestamp,ordinal,type,payload payloadKeys=full,state
turn_context x1 keys=timestamp,ordinal,type,payload payloadKeys=turn_id,root_turn_id,disabled_plugin_ids,cwd,approval_policy,approvals_reviewer,permission_profile,model,multi_agent_version,realtime_active,summary,sandbox_policy
event_msg/thread_settings_applied x1 keys=timestamp,ordinal,type,payload payloadKeys=type,thread_id,thread_settings
event_msg/item_completed x3 keys=timestamp,ordinal,type,payload payloadKeys=type,thread_id,turn_id,item,started_at_ms,completed_at_ms
response_item/reasoning x1 keys=timestamp,ordinal,type,payload,metadata payloadKeys=type,id,summary,content,encrypted_content,internal_chat_message_metadata_passthrough
token_usage_record x1 keys=timestamp,ordinal,type,payload payloadKeys=thread_id,turn_id,session_id,root_turn_id,response_id,model,usage,turn_token_usage,thread_token_usage
event_msg/token_count x1 keys=timestamp,ordinal,type,payload payloadKeys=type,info,rate_limits
event_msg/task_complete x1 keys=timestamp,ordinal,type,payload payloadKeys=type,root_turn_id,turn_id,last_agent_message,started_at,completed_at,duration_ms,time_to_first_token_ms

## cc-switch 数据（脱敏，仅结构）
claude: name=oksec cost_multiplier=1.0 is_current=1 shape={"env":"{ANTHROPIC_BASE_URL,ANTHROPIC_AUTH_TOKEN,ANTHROPIC_DEFAULT_SONNET_MODEL,ANTHROPIC_DEFAULT_SONNET_MODEL_NAME,ANTHROPIC_DEFAULT_OPUS_MODEL,ANTHROPIC_DEFAULT_OPUS_MODEL_NAME,ANTHROPIC_DEFAULT_FABLE_MODEL,ANTHROPIC_DEFAULT_FABLE_MODEL_NAME,ANTHROPIC_DEFAULT_HAIKU_MODEL,ANTHROPIC_DEFAULT_HAIKU_MODEL_NAME,CLAUDE_CODE_SUBAGENT_MODEL,ANTHROPIC_MODEL}"}
codex: name=oksec cost_multiplier=1.0 is_current=1 shape={"auth":"{OPENAI_API_KEY}","config":"<string len=324>","modelCatalog":"{models}"}
model-pricing top keys: version,modelsDevSync,models,deletedModelIds; models[0] keys: modelId,displayName,inputCostPerMillion,outputCostPerMillion,cacheReadCostPerMillion,cacheCreationCostPerMillion

> 以上由 `scripts/probe.mjs` 自动生成（仅结构/键名/长度，不含密钥值）。
> 以下为人工补充结论（2026-12-25，本机 Windows；claude 2.1.358 / codex-cli 0.179.0 / Electron 45.8.2 / Node 24.22.0）。
> 全程未执行真实 cc-switch 切换、未启动任何会调用模型的 claude/codex 会话。

## 1. `claude --settings <file>` 能否加载自定义 hooks

- 帮助中存在 `--settings <file-or-json>`（支持文件路径或内联 JSON），另存在 `--setting-sources <sources>`、`--debug=hooks`、`--bare`（跳过 hooks）、`--safe-mode`（禁用 hooks）。
- 最小实测（不触发 API）：
  - 传入合法 hooks 设置文件 + `--resume <不存在的 uuid> -p test`：未报告设置加载失败，仅提示 `No conversation found with session ID: ...`。
  - 传入非法 JSON 设置文件：报错 `These settings did not load, so nothing in them is in effect, including hooks, permission rules and sandbox settings` —— 说明 `--settings` 文件中的 `hooks` 属于该加载路径。
- 是否真实触发 hook：**未实测**（需启动真实会话）。结论：help 支持 = 是；hooks 被加载路径纳入 = 是（间接证据）；真实触发 = 待任务 20 真机验收确认（届时可加 `--debug=hooks` 观察）。
- 按约束默认 `claudeHooksMode = 'flag'`；若任务 20 确认 flag 不触发 hooks，再切 `global`（任务 7 的 `ensureGlobalClaudeHooks`）。
- 相关观察：当前 `~/.claude/settings.json` 顶层键为 `env, autoMode, modelSettings`（无 `hooks`）；而 cc-switch 备份中曾有 `hooks`（Stop）。若走 global 模式，必须合并保留既有顶层键与 hooks 条目。

## 2. CLI 参数与最小实测

### claude
- 用法：`claude [options] [command] [prompt]`；`-r, --resume [value]`（session ID 或名称/搜索词）；`--model <model>`；`--settings <file-or-json>`；另有 `--session-id <uuid>`（可用预生成 UUID 固定会话 ID，便于日志定位，任务 7/9 可评估采用）。
- 实测 `claude --resume 00000000-0000-0000-0000-000000000000 -p "test"` → `No conversation found with session ID: ...`，说明 `--resume` 被识别且不触发 API。
- 实测 `claude --settings <file> --model foo --resume <不存在uuid> -p test` → 仅出现 `--model foo` 的上下文窗口提示 + `No conversation found`，未报参数非法。
- `claude "<prompt>"`：帮助声明支持位置 prompt；未启动真实会话实测（会调用模型）。

### codex
- 用法：`codex [OPTIONS] [PROMPT]`；`-m, --model <MODEL>`；`resume` 是子命令：`codex resume [OPTIONS] [SESSION_ID] [PROMPT]`（支持 `--last`、`--all`、`-m/--model`、`--include-non-interactive`）；help 中没有 `--settings` / `--resume` 标志。
- 实测 `codex resume <uuid>`（无 TTY）→ `Error: stdin is not a terminal`（交互式 TUI，必须经 PTY 启动；未触发 API）。
- 实测 `codex -m foo resume <uuid>` 与 `codex resume -m foo <uuid>` 均通过参数解析后报同一 `stdin is not a terminal` 错误；`-m` 放在子命令前是否实际作用于 resume 尚未经真机验证（任务 7 当前顺序为 `['-m', model, 'resume', id, prompt]`；任务 20 验证，必要时改为 `resume id -m model prompt`）。未知参数会被 clap 明确拒绝（`codex --bogus-flag` 报错）。
- `codex "<prompt>"`：帮助声明支持位置 prompt；未启动真实会话实测。
- `notify`：不在 `--help` 中（是 `config.toml` 顶层键，见第 5 节）。

### node-pty 启动实测（影响任务 10/16）
- Windows 下 `pty.spawn('claude', ['--version'])` / `pty.spawn('codex', ['--version'])` 直接失败：`Cannot create process, error code: 2`（PATH 上是 `.cmd` shim，node-pty 需真实可执行文件或经 cmd 解析）。裸 `pty.spawn('cmd', ...)` 也失败（`File not found`），必须给 `cmd.exe` 完整路径。
- 成功方式：`pty.spawn('C:\\Windows\\System32\\cmd.exe', ['/c', 'claude', '--version'])`、全路径 `claude.exe`、`cmd.exe /c codex --version`、全路径 `codex.exe` 均成功输出版本。
- 任务 10 的 `defaultPtySpawner` 在 win32 走 `process.env.ComSpec || 'cmd.exe'` + `['/d','/c', file, ...args]` 方向正确（ComSpec 通常为完整路径）；需确保 `spec.command` 为可由 cmd 解析的名字（`claude`/`codex`）或绝对路径，不能直接 `pty.spawn('claude')`。

## 3. cc-switch 写盘结构（只读观察；**未执行真实切换**）

> 未执行真实切换；任务 15 实现时必须实测一次切换并核对前后 diff（含 hooks 保留、数据库 `is_current` 与 `settings.json` 中 currentProvider* 同步）。

- `~/.cc-switch/settings.json` 顶层键含 `currentProviderClaude`、`currentProviderCodex`、`language`、`visibleApps`、`localMigrations` 等（任务 15 计划中的 `currentProvider*` 假设成立）。
- `~/.cc-switch/live-state.json`：`{version:1, apps:{claude:{mode:"direct"}, codex:{mode:"direct"}, ...}}`（当前为 direct 模式，非本地代理，故 `proxy_live_backup` 为空）。
- `~/.cc-switch/backups/`：有 `db_backup_*.db` 周期备份；`backups/live-first-write/` 保存 cc-switch 首次写 live 文件前的快照 + `*.source` 原路径（`~/.claude/settings.json`、`~/.codex/config.toml`、`~/.codex/auth.json`、`~/.codex/cc-switch-model-catalog.json`）。
- `cc-switch.db`：`providers` 表列：`id, app_type, name, settings_config, website_url, category, created_at, sort_index, notes, icon, icon_color, meta, is_current, in_failover_queue, cost_multiplier, limit_daily_usd, limit_monthly_usd, provider_type`（主键 `id+app_type`；`cost_multiplier` 为 TEXT `"1.0"`）。`settings` 表含 `common_config_claude`（JSON 字符串，键：includeCoAuthoredBy, permissions, hooks, skipDangerousModePermissionPrompt, CLAUDE_CODE_USE_POWERSHELL_TOOL, theme）、`common_config_codex`（TOML 字符串，如 `[tui] screen_reader_detection_done = true`）等。
- Claude provider `settings_config`：`{ env: {ANTHROPIC_BASE_URL, ANTHROPIC_AUTH_TOKEN, ANTHROPIC_DEFAULT_SONNET_MODEL, ..., CLAUDE_CODE_SUBAGENT_MODEL, ANTHROPIC_MODEL, CLAUDE_CODE_AUTO_MODE_SERVER} }`；`meta` 键 `commonConfigEnabled, endpointAutoSelect, apiFormat`。
- Codex provider `settings_config`：`{ auth: {OPENAI_API_KEY}, config: <TOML 字符串>, modelCatalog: {models:[{model,displayName,contextWindow,reasoningLevels}]} }`；`config` 仅含 `model, model_context_window, model_auto_compact_token_limit, model_provider, [agents].default_subagent_model, [model_providers.custom] {name, wire_api, requires_openai_auth, base_url}`。
- 当前 live 文件 vs 备份/DB 的差异（仅比对键名）：
  - `~/.claude/settings.json`：当前顶层 `env, autoMode, modelSettings`；live-first-write 备份（2026-10-15）顶层 `env, includeCoAuthoredBy, permissions, model, hooks, skipDangerousModePermissionPrompt, CLAUDE_CODE_USE_POWERSHELL_TOOL, theme`。→ 真实写回不是“整文件替换”：当前文件含 CLI/用户写入的 `autoMode/modelSettings` 且不含 `common_config_claude` 的键，任务 15 若整体覆盖会丢用户配置；应只合并 `env` 并保留未知顶层键，写前备份。
  - `~/.codex/config.toml`：当前顶层 `model_provider, model, approval_policy, sandbox_mode, model_catalog_json, model_context_window, model_auto_compact_token_limit`；`[model_providers.custom]` 当前含 `experimental_bearer_token`（旧备份无该字段且旧 `~/.codex/auth.json` 存在，当前 `auth.json` 不存在）；另有用户段 `projects.*`、`[tui]`、`[windows]`、`[agents]`、`[mcp_servers.rea]`。而 provider `settings_config.config` 只有约 324 字符（无 bearer token、无 projects/tui/windows/mcp_servers）。→ 真实写回应为「provider config + common_config_codex + 保留用户段」并按版本决定 token 写入 config.toml 还是 auth.json；任务 15 计划中“`config.toml` 原样写入、写 `auth.json`”与当前 live 状态不一致，必须实测一次切换确认后调整。
- `model-pricing.json`：顶层键 `version, modelsDevSync, models, deletedModelIds`；`models[0]` 键 `modelId, displayName, inputCostPerMillion, outputCostPerMillion, cacheReadCostPerMillion, cacheCreationCostPerMillion`（与探针输出一致）。

## 4. 真实 Claude / Codex 日志字段（与任务 9 parser/fixture 对照）

### Claude（2.1.358；扫描 `~/.claude/projects/**` 最新 25 个文件，18797 条 assistant 行）
- 顶层 `type:'assistant'`，`timestamp` 为 ISO 字符串，`sessionId` 存在；`message` 键：`content,id,model,role,stop_details,stop_reason,stop_sequence,type,usage`。
- `usage` 含 `input_tokens, output_tokens, cache_read_input_tokens, cache_creation_input_tokens`（均 number），另有 `cache_creation, fallback_credit, inference_geo, iterations, output_tokens_details, server_tool_use, service_tier, speed`。与任务 9 映射一致。
- `content` 块：`thinking{signature,thinking,type}`、`tool_use{id,input,name,type}`、`text{text,type}`。
- **差异：同一 `message.id` 的多个 content 块拆成多条 assistant 行**（各带相同 id/usage/stop_reason）。实测 570 个 message.id 对应 1291 条带 usage 的 assistant 行（tool_use id 不重复）。任务 11 已有 `seenUsageIds` 按 messageId 去重（计划 3288-3289 行），与实测一致，必须保留，否则用量重复计数约 2x+。
- `stop_reason` 实测：`tool_use` / `end_turn` / `stop_sequence` / `null`（仅旧日志）。
- **差异：任务 9 `assistant_final` 判定** `hasText && (!hasTool || stop_reason === 'end_turn')`：由于 text 块单独成行（该行通常无 tool_use），实测 103 条 text 行中 22 条 `stop_reason='tool_use'` 会被误判为 assistant_final（中间发言）。建议改为仅 `stop_reason === 'end_turn'`（或 `stop_sequence`）时判 final。
- **差异：TodoWrite 未在真实日志出现**：全量 `~/.claude/projects` 中 `"name": "TodoWrite"` 出现 0 次（此前文本检索命中的是计划/技能说明文本）。当前日志中出现的工具：Bash, PowerShell, Write, Read, Edit, Grep, Glob, Skill, AskUserQuestion, Agent, ToolSearch, SendMessage, SubagentHandback, ListAgents, TaskStop；无 TodoWrite/TaskCreate/TaskUpdate。任务 9 的 TodoWrite fixture 可保留作前向兼容，但任务 18/20 不能假定真实会话一定产生 Todo 数据，真机验收时确认。
- 工具 input 键核对：Bash `{command,description,run_in_background,timeout}`；Read `{file_path,limit,offset}`；Edit `{file_path,old_string,new_string,replace_all}`；Write `{content,file_path}`；Grep `{pattern,path,...}`；Glob `{pattern,path}`；PowerShell `{command,description,timeout}`。与 `summarizeToolUse` 假设匹配；注意 **PowerShell 未被 `summarizeToolUse` 覆盖**（会显示“调用 PowerShell”），可考虑与 Bash 同规则摘要。
- 会话目录编码：实测 `~/.claude/projects` 下目录名如 `C--Projects`、`C--Projects-toolbox`，即 workdir 非字母数字替换为 `-`，与 `encodeClaudeProjectDir` 一致；会话文件 `<sessionId>.jsonl`，且存在 `<sessionId>/subagents/agent-*.jsonl`（`walkJsonl` 会扫到，回退找“最新 jsonl”时可能命中 subagent 文件；应优先按 sessionId 精确路径，或任务 7 用 `--session-id <uuid>` 固定）。
- 日志中还混有大量非 assistant 行（`user, attachment, api-request*, api-request-shape/blob, call-started, ai-title, mode, permission-mode, file-history-*, queue-operation, system, ...`），按 `type==='assistant'` 过滤即可忽略。

### Codex（0.179.0；扫描 `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl` 120 个文件）
- 行类型：`session_meta, event_msg, response_item, world_state, turn_context, token_usage_record, compacted`。
- `event_msg` 类型：`task_started, thread_settings_applied, item_completed, token_count, task_complete, turn_aborted`。
- `item_completed.item.type`：`UserMessage, Reasoning, AgentMessage, CommandExecution, ContextCompaction, EnteredReviewMode, ExitedReviewMode, ImageView`。**无 FileChange**（任务 9 的 `FileChange` 分支无真实数据；文件修改以 shell 命令体现）。
- `CommandExecution` 键：`id,type,command(array of 3 strings),cwd,aggregated_output,exit_code,duration,status(completed|failed),source,parsed_cmd,(process_id)`。`command` 为字符串数组 ✓，与任务 9 的 item_completed 分支匹配。
- **差异：`response_item/function_call`**：实测 name 只有 `exec_command`、`write_stdin`、`view_image`（**无 `shell`**）；`exec_command.arguments` 解析后键为 `cmd(string), workdir, shell, login, tty, yield_time_ms, max_output_tokens, sandbox_permissions, justification, prefix_rule`（**是 `cmd` 字符串，不是 `command` 数组**）。任务 9 的该分支会落到“调用 exec_command”。建议支持 `exec_command` + `args.cmd`（或优先用 item_completed CommandExecution）。
- **差异：同一命令双事件**：实测 `response_item/function_call(exec_command)` 与 `event_msg/item_completed(CommandExecution)` 成对出现（157 : 157）。任务 9 若两条路径都解析会为一条命令产出 2 个 tool_use 事件；建议只取 `item_completed`（有 status/exit_code）或按 id 去重。
- **差异：AgentMessage.phase**：键 `content,id,phase,type`；实测 phase 取值 `commentary`(61) / `final_answer`(86) / 缺失(14)。任务 9 目前在 item_completed AgentMessage 一律发 `assistant_final`，会把 commentary 中间消息误判为最终回复；建议仅 `phase==='final_answer'` 或 phase 缺失时发出。
- `token_count`：`payload.info` 始终含 `last_token_usage, model_context_window, total_token_usage`（部分含 `last_usage_includes_reasoning`）；`total_token_usage` 键：`input_tokens, cached_input_tokens, cache_write_input_tokens, output_tokens, reasoning_output_tokens, total_tokens` ✓ 与任务 9 假设一致。
- 新顶层类型 `token_usage_record`（3797 条）：键 `thread_id, turn_id, session_id, root_turn_id, response_id, (model), usage, turn_token_usage, thread_token_usage`，三组 usage 均为上述 6 个 token 键，可作为按请求/回合用量来源（任务 9 未用，可选改进）。
- `task_complete` 键：`type, turn_id, root_turn_id, started_at, completed_at, duration_ms, last_agent_message, (time_to_first_token_ms), (error)` → `turn_end` ✓；个别含 `error`。
- `turn_aborted` 存在（5 条）——任务 9 未处理，中断任务时建议映射为 turn_end/aborted。
- `turn_context.payload.model` 存在 ✓；`thread_settings_applied.payload.thread_settings.model` 存在 ✓ → 模型解析匹配。
- `session_meta.payload` 含 `id, session_id, timestamp, cwd, cli_version, originator, model_provider` 等，可用于会话 ID/工作目录关联。
- 会话文件可能极大（本机最大单文件约 246MB），必须增量读取（LogTailer 方案正确），不要整文件 `readFileSync`。

## 5. Codex `notify` 回调（未启动真实会话）

- `notify` 是 `config.toml` 顶层键（不在 `--help`）；任务 7 把它写在所有 `[table]` 之前是必要的 ✓。
- 本机 `codex.exe` 0.179.0 二进制字符串中发现事件类型 `agent-turn-complete`（另有 approval-requested、plan-mode-prompt、async-question）与字段名 `type, thread-id, turn-id, cwd, client, input-messages, last-assistant-message`；与公开负载形状 `{"type":"agent-turn-complete","thread-id":...,"turn-id":...,"cwd":...,"input-messages":[...],"last-assistant-message":...}` 一致。
- **未实测**：真实回调是否把单个 JSON 作为最后一个 argv、以及触发时机（仅回合完成？中断/失败是否触发），待任务 20 真机验收确认。任务 8 的 reporter 应容忍 JSON 位于 argv 末位及附加参数。

## 6. Electron 下原生模块加载

- Electron 45.8.2（内嵌 Node 24.24.0，NODE_MODULE_VERSION 150）。
- 本次在 Electron 运行时下复核（`ELECTRON_RUN_AS_NODE=1 electron load-native.cjs`）：`better-sqlite3`（`:memory:` `select 1` 成功）与 `node-pty`（`spawn` 为 function，且实际 `pty.spawn` 跑通 claude/codex `--version`）均加载成功。
- 任务 1 已实测 Electron 45.8.2 下两模块可加载；本次结果一致。系统 Node 24.22.0 下 `better-sqlite3` 也可直接 require（探针读取 cc-switch.db 成功）。
