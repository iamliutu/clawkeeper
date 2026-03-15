# Gateway WebSocket 接口参考（按源码）

## 接口来源文件

以下接口清单与说明来自这些源码文件：

- 方法总清单（基础内置）：`openclaw-main/src/gateway/server-methods-list.ts`（`BASE_METHODS`）
- 方法处理器聚合入口：`openclaw-main/src/gateway/server-methods.ts`（`coreGatewayHandlers`）
- 握手特例 `connect`：`openclaw-main/src/gateway/server-methods/connect.ts`
- 动态插件接口来源：`openclaw-main/src/channels/plugins/index.ts`（`plugin.gatewayMethods`）

说明：本文覆盖的是 Gateway 内置基础方法；插件可额外扩展方法。

## 调用方法

### 1) 直接走 WebSocket（推荐用于客户端集成）

- 握手后发送请求帧：`{ "type": "req", "id": "...", "method": "xxx", "params": { ... } }`
- 示例（查询 agent 列表）：

```json
{
  "type": "req",
  "id": "req-1",
  "method": "agents.list",
  "params": {}
}
```

### 2) 通过 CLI 转发调用

- 命令格式：`openclaw gateway call <method> --params '<json>'`
- 示例：

```bash
openclaw gateway call agents.list --params '{}'
openclaw gateway call sessions.list --params '{"limit":50}'
```

## 统一返回帧格式（所有接口）

```json
{
  "type": "res",
  "id": "与请求相同的 id",
  "ok": true,
  "payload": {},
  "error": null
}
```

字段说明：
- `type`: 固定为 `res`
- `id`: 与请求帧 `id` 对应
- `ok`: `true` 成功，`false` 失败
- `payload`: 成功时的业务返回体（本文各接口“出参”描述的对象）
- `error`: 失败时错误对象，格式为 `{ code, message, details? }`

## 连接与系统

| 接口 | 作用 |
|---|---|
| `connect` | WebSocket 首次握手认证与能力声明（仅首个请求有效） |
| `status` | 返回网关整体状态摘要 |
| `health` | 健康检查 |
| `doctor.memory.status` | 诊断记忆/索引状态 |
| `logs.tail` | 拉取/尾随日志 |
| `last-heartbeat` | 获取最近心跳信息 |
| `set-heartbeats` | 设置心跳策略 |
| `wake` | 触发一次唤醒/调度 |
| `system-presence` | 查询在线设备/角色 presence |
| `system-event` | 注入系统事件到处理流 |
| `update.run` | 触发更新流程 |

## 配置与向导

| 接口 | 作用 |
|---|---|
| `config.get` | 读取当前配置 |
| `config.set` | 写入配置 |
| `config.apply` | 应用配置并触发生效流程 |
| `config.patch` | 局部补丁更新配置 |
| `config.schema` | 获取配置 schema |
| `config.schema.lookup` | 按路径查询 schema 片段 |
| `wizard.start` | 启动引导流程 |
| `wizard.next` | 推进引导下一步 |
| `wizard.cancel` | 取消引导 |
| `wizard.status` | 查询引导状态 |
| `talk.config` | 读取/设置对话配置 |
| `talk.mode` | 切换对话模式 |

## 模型 / 工具 / 技能 / 语音

| 接口 | 作用 |
|---|---|
| `models.list` | 列出可用模型 |
| `tools.catalog` | 获取工具目录 |
| `skills.status` | 技能状态与可用性 |
| `skills.bins` | 返回技能可执行文件信息 |
| `skills.install` | 安装技能 |
| `skills.update` | 更新技能配置（启停/API Key 等） |
| `tts.status` | TTS 状态 |
| `tts.providers` | 可用 TTS Provider 列表 |
| `tts.enable` | 启用 TTS |
| `tts.disable` | 禁用 TTS |
| `tts.convert` | 文本转语音 |
| `tts.setProvider` | 设置默认 TTS Provider |
| `voicewake.get` | 获取语音唤醒配置 |
| `voicewake.set` | 更新语音唤醒配置 |

## Agent 与聊天

| 接口 | 作用 |
|---|---|
| `send` | 统一消息发送入口 |
| `agent` | 触发一次 agent 执行 |
| `agent.identity.get` | 获取 agent 身份信息 |
| `agent.wait` | 等待 agent 任务完成/状态变化 |
| `chat.send` | WebChat 原生发送消息 |
| `chat.history` | 获取聊天历史 |
| `chat.abort` | 中止当前聊天运行 |

## 会话（Sessions）

| 接口 | 作用 |
|---|---|
| `sessions.list` | 会话列表 |
| `sessions.preview` | 会话预览 |
| `sessions.patch` | 更新会话元信息 |
| `sessions.reset` | 重置会话状态 |
| `sessions.delete` | 删除会话 |
| `sessions.compact` | 压缩/整理会话存储 |

## Agents 管理

| 接口 | 作用 |
|---|---|
| `agents.list` | 列出 agent |
| `agents.create` | 创建 agent |
| `agents.update` | 更新 agent |
| `agents.delete` | 删除 agent |
| `agents.files.list` | 列出 agent 文件 |
| `agents.files.get` | 读取 agent 文件 |
| `agents.files.set` | 写入 agent 文件 |

## 渠道（Channels）

| 接口 | 作用 |
|---|---|
| `channels.status` | 渠道健康/连接状态 |
| `channels.logout` | 渠道登出 |

## Cron 定时任务

| 接口 | 作用 |
|---|---|
| `cron.status` | Cron 总体状态 |
| `cron.list` | 任务列表 |
| `cron.add` | 新增任务 |
| `cron.update` | 更新任务 |
| `cron.remove` | 删除任务 |
| `cron.run` | 立即执行任务 |
| `cron.runs` | 查询运行历史 |

## 审批（Exec Approvals）

| 接口 | 作用 |
|---|---|
| `exec.approvals.get` | 获取全局审批策略 |
| `exec.approvals.set` | 设置全局审批策略 |
| `exec.approvals.node.get` | 获取节点级审批策略 |
| `exec.approvals.node.set` | 设置节点级审批策略 |
| `exec.approval.request` | 发起审批请求 |
| `exec.approval.waitDecision` | 等待审批结果 |
| `exec.approval.resolve` | 审批通过/拒绝 |

## Secrets 与用量

| 接口 | 作用 |
|---|---|
| `secrets.reload` | 重新加载密钥源 |
| `secrets.resolve` | 解析密钥引用并返回映射 |
| `usage.status` | 用量系统状态 |
| `usage.cost` | 成本/用量统计 |

## 节点与设备

| 接口 | 作用 |
|---|---|
| `node.pair.request` | 节点发起配对请求 |
| `node.pair.list` | 列出节点配对请求 |
| `node.pair.approve` | 批准节点配对 |
| `node.pair.reject` | 拒绝节点配对 |
| `node.pair.verify` | 校验节点配对状态 |
| `device.pair.list` | 设备配对列表 |
| `device.pair.approve` | 批准设备配对 |
| `device.pair.reject` | 拒绝设备配对 |
| `device.pair.remove` | 移除设备配对 |
| `device.token.rotate` | 轮换设备令牌 |
| `device.token.revoke` | 撤销设备令牌 |
| `node.rename` | 节点重命名 |
| `node.list` | 节点列表 |
| `node.describe` | 节点详情 |
| `node.pending.enqueue` | 入队节点待执行任务 |
| `node.pending.pull` | 节点拉取待执行任务 |
| `node.pending.ack` | 节点确认任务 |
| `node.pending.drain` | 清空/提取待执行队列 |
| `node.invoke` | 调用节点命令 |
| `node.invoke.result` | 节点回传执行结果 |
| `node.event` | 节点上报事件 |
| `node.canvas.capability.refresh` | 刷新节点 canvas 能力快照 |

## 浏览器

| 接口 | 作用 |
|---|---|
| `browser.request` | 浏览器自动化统一请求入口 |

## 入参/出参（Schema 索引）

说明：以下“入参”优先对应 `openclaw-main/src/gateway/protocol/schema/*.ts` 中的 `*ParamsSchema`；
“出参”优先对应 `*ResultSchema`，若未公开统一 schema，则标注为“实现返回”。

| 接口 | 入参（Params） | 出参（Result） |
|---|---|---|
| `connect` | `ConnectParamsSchema` | `HelloOkSchema` |
| `status` | 无专用 `ParamsSchema` | `StatusSummary`：`linkChannel?`、`heartbeat{defaultAgentId,agents[]}`、`channelSummary[]`、`queuedSystemEvents[]`、`sessions{paths,count,defaults,recent,byAgent}` |
| `health` | 无专用 `ParamsSchema` | `HealthSummary`：`ok, ts, durationMs, channels, channelOrder, channelLabels, heartbeatSeconds, defaultAgentId, agents[], sessions{path,count,recent[]}` |
| `doctor.memory.status` | 无专用 `ParamsSchema` | `{ agentId, provider?, embedding{ ok, error? } }` |
| `logs.tail` | `LogsTailParamsSchema` | `LogsTailResultSchema` |
| `last-heartbeat` | 无专用 `ParamsSchema` | `HeartbeatEventPayload \| null`：`ts, status, to?, accountId?, preview?, durationMs?, hasMedia?, reason?, channel?, silent?, indicatorType?` |
| `set-heartbeats` | 无专用 `ParamsSchema` | `{ ok: true, enabled: boolean }` |
| `wake` | `WakeParamsSchema` | `{ ok: boolean }` |
| `system-presence` | 无专用 `ParamsSchema` | `PresenceEntry[]` |
| `system-event` | 无专用 `ParamsSchema` | `{ ok: true }` |
| `update.run` | `UpdateRunParamsSchema` | `{ ok, result{status,mode,reason?,steps[],durationMs,root?,before?,after?}, restart, sentinel{path,payload} }` |
| `config.get` | `ConfigGetParamsSchema` | `ConfigFileSnapshot(已脱敏)`：`path, exists, raw, parsed, resolved, valid, config, hash?, issues[], warnings[], legacyIssues[]` |
| `config.set` | `ConfigSetParamsSchema` | `{ ok: true, path, config(已脱敏) }` |
| `config.apply` | `ConfigApplyParamsSchema` | `{ ok: true, path, config(已脱敏), restart, sentinel{path,payload} }` |
| `config.patch` | `ConfigPatchParamsSchema` | `{ ok: true, path, config(已脱敏), restart, sentinel{path,payload} }` |
| `config.schema` | `ConfigSchemaParamsSchema` | `ConfigSchemaResponseSchema` |
| `config.schema.lookup` | `ConfigSchemaLookupParamsSchema` | `ConfigSchemaLookupResultSchema` |
| `wizard.start` | `WizardStartParamsSchema` | `WizardStartResultSchema` |
| `wizard.next` | `WizardNextParamsSchema` | `WizardNextResultSchema` |
| `wizard.cancel` | `WizardCancelParamsSchema` | `WizardStatusResult`：`status, error?` |
| `wizard.status` | `WizardStatusParamsSchema` | `WizardStatusResultSchema` |
| `talk.config` | `TalkConfigParamsSchema` | `TalkConfigResultSchema` |
| `talk.mode` | `TalkModeParamsSchema` | `{ enabled, phase: string\|null, ts }` |
| `models.list` | `ModelsListParamsSchema` | `ModelsListResultSchema` |
| `tools.catalog` | `ToolsCatalogParamsSchema` | `ToolsCatalogResultSchema` |
| `skills.status` | `SkillsStatusParamsSchema` | `SkillStatusReport`：`workspaceDir, managedSkillsDir, skills[]`（每项含 `name, description, source, bundled, filePath, baseDir, skillKey, primaryEnv?, emoji?, homepage?, always, disabled, blockedByAllowlist, eligible, requirements, missing, configChecks, install`） |
| `skills.bins` | `SkillsBinsParamsSchema` | `SkillsBinsResultSchema` |
| `skills.install` | `SkillsInstallParamsSchema` | `SkillInstallResult`：`ok, message, stdout, stderr, code, warnings?` |
| `skills.update` | `SkillsUpdateParamsSchema` | `{ ok: true, skillKey, config{enabled?,apiKey?,env?} }` |
| `tts.status` | 无专用 `ParamsSchema` | `{ enabled, auto, provider, fallbackProvider, fallbackProviders, prefsPath, hasOpenAIKey, hasElevenLabsKey, edgeEnabled }` |
| `tts.providers` | 无专用 `ParamsSchema` | `{ providers:[{id,name,configured,models,voices?}], active }` |
| `tts.enable` | 无专用 `ParamsSchema` | `{ enabled: true }` |
| `tts.disable` | 无专用 `ParamsSchema` | `{ enabled: false }` |
| `tts.convert` | 无专用 `ParamsSchema` | `{ audioPath, provider, outputFormat, voiceCompatible }` |
| `tts.setProvider` | 无专用 `ParamsSchema` | `{ provider }` |
| `voicewake.get` | 无专用 `ParamsSchema` | `{ triggers: string[] }` |
| `voicewake.set` | 无专用 `ParamsSchema` | `{ triggers: string[] }` |
| `send` | `SendParamsSchema` | `{ runId, messageId, channel, chatId?, channelId?, toJid?, conversationId?, pollId? }` |
| `agent` | `AgentParamsSchema` | `{ runId, status: "accepted", acceptedAt }` |
| `agent.identity.get` | `AgentIdentityParamsSchema` | `AgentIdentityResultSchema` |
| `agent.wait` | `AgentWaitParamsSchema` | `{ runId, status, startedAt?, endedAt?, error? }`（超时时通常为 `status:"timeout"`） |
| `chat.history` | `ChatHistoryParamsSchema` | `{ sessionKey, sessionId, messages[], thinkingLevel?, verboseLevel? }` |
| `chat.abort` | `ChatAbortParamsSchema` | `{ ok: true, aborted: boolean, runIds: string[] }` |
| `chat.send` | `ChatSendParamsSchema` | 通常先回 `{"runId","status":"started"}`；重复/进行中可能回 `{"runId","status":"in_flight"}`；停止场景可能回 `{"ok":true,"aborted":...,"runIds":...}` |
| `sessions.list` | `SessionsListParamsSchema` | `SessionsListResult`：`ts, path, count, defaults, sessions[]`（会话项含 `key, kind, label/displayName/derivedTitle, channel, updatedAt, token统计, model信息` 等） |
| `sessions.preview` | `SessionsPreviewParamsSchema` | `{ ts, previews:[{ key, status, items:[{ role, text }] }] }` |
| `sessions.patch` | `SessionsPatchParamsSchema` | `SessionsPatchResult`：`ok, path, key, entry, resolved{modelProvider?,model?}` |
| `sessions.reset` | `SessionsResetParamsSchema` | `{ ok: true, key, entry }`（`entry` 为重置后的会话条目） |
| `sessions.delete` | `SessionsDeleteParamsSchema` | `{ ok: true, key, deleted, archived }` |
| `sessions.compact` | `SessionsCompactParamsSchema` | `{ ok: true, key, compacted, reason?, kept?, archived? }` |
| `agents.list` | `AgentsListParamsSchema` | `AgentsListResultSchema` |
| `agents.create` | `AgentsCreateParamsSchema` | `AgentsCreateResultSchema` |
| `agents.update` | `AgentsUpdateParamsSchema` | `AgentsUpdateResultSchema` |
| `agents.delete` | `AgentsDeleteParamsSchema` | `AgentsDeleteResultSchema` |
| `agents.files.list` | `AgentsFilesListParamsSchema` | `AgentsFilesListResultSchema` |
| `agents.files.get` | `AgentsFilesGetParamsSchema` | `AgentsFilesGetResultSchema` |
| `agents.files.set` | `AgentsFilesSetParamsSchema` | `AgentsFilesSetResultSchema` |
| `channels.status` | `ChannelsStatusParamsSchema` | `ChannelsStatusResultSchema` |
| `channels.logout` | `ChannelsLogoutParamsSchema` | `ChannelLogoutResult`：`cleared, loggedOut?, ...plugin扩展字段` |
| `cron.status` | `CronStatusParamsSchema` | `CronStatusSummary`：`enabled, storePath, jobs, nextWakeAtMs` |
| `cron.list` | `CronListParamsSchema` | `CronListPageResult`：`jobs, total, offset, limit, hasMore, nextOffset`（`jobs` 为 `CronJob[]`） |
| `cron.add` | `CronAddParamsSchema` | `CronJob`（完整任务对象，含 `id,name,enabled,schedule,payload,state,updatedAtMs` 等） |
| `cron.update` | `CronUpdateParamsSchema` | `CronJob`（更新后的任务对象） |
| `cron.remove` | `CronRemoveParamsSchema` | `CronRemoveResult`：`{ ok, removed }` |
| `cron.run` | `CronRunParamsSchema` | `CronRunResult`：`{ok, ran:true}` 或 `{ok, enqueued:true, runId}` 或 `{ok, ran:false, reason}` |
| `cron.runs` | `CronRunsParamsSchema` | `CronRunLogPageResult`：`entries, total, offset, limit, hasMore, nextOffset`（`entries` 为 `CronRunLogEntry[]`） |
| `exec.approvals.get` | `ExecApprovalsGetParamsSchema` | `{ path, exists, hash, file{version,socket{path?},defaults?,agents?} }`（socket.token 已脱敏） |
| `exec.approvals.set` | `ExecApprovalsSetParamsSchema` | `{ path, exists, hash, file{version,socket{path?},defaults?,agents?} }`（socket.token 已脱敏） |
| `exec.approvals.node.get` | `ExecApprovalsNodeGetParamsSchema` | `ExecApprovalsSnapshot` |
| `exec.approvals.node.set` | `ExecApprovalsNodeSetParamsSchema` | `节点侧 `system.execApprovals.set` 原样返回（对象）` |
| `exec.approval.request` | `ExecApprovalRequestParamsSchema` | `两种：1) twoPhase=真先回 `{status:"accepted",id,createdAtMs,expiresAtMs}`，随后回 `{id,decision,createdAtMs,expiresAtMs}`；2) 单阶段直接回后者` |
| `exec.approval.waitDecision` | 无专用 `ParamsSchema` | `{ id, decision, createdAtMs?, expiresAtMs? }` |
| `exec.approval.resolve` | `ExecApprovalResolveParamsSchema` | `{ ok: true }` |
| `secrets.reload` | 无专用 `ParamsSchema` | `{ ok: true, warningCount }` |
| `secrets.resolve` | `SecretsResolveParamsSchema` | `SecretsResolveResultSchema` |
| `usage.status` | 无专用 `ParamsSchema` | `UsageSummary`：`updatedAt, providers[]`（provider 项含 `provider, displayName, windows[], plan?, error?`） |
| `usage.cost` | 无专用 `ParamsSchema` | `CostUsageSummary`：`updatedAt, days, daily[], totals`（含 token/cost 各分项） |
| `node.pair.request` | `NodePairRequestParamsSchema` | `{ status:"pending", request, created }`（request 含 `requestId,nodeId,displayName?,platform?,version?,coreVersion?,uiVersion?,deviceFamily?,modelIdentifier?,caps?,commands?,permissions?,remoteIp?,silent?,isRepair?,ts`） |
| `node.pair.list` | `NodePairListParamsSchema` | `{ pending: NodePairingPendingRequest[], paired: NodePairingPairedNode[] }` |
| `node.pair.approve` | `NodePairApproveParamsSchema` | `{ requestId, node }`（`node` 含 `nodeId,token,displayName?,platform?,version?,coreVersion?,uiVersion?,deviceFamily?,modelIdentifier?,caps?,commands?,permissions?,remoteIp?,bins?,createdAtMs,approvedAtMs,lastConnectedAtMs?`） |
| `node.pair.reject` | `NodePairRejectParamsSchema` | `{ requestId, nodeId }` |
| `node.pair.verify` | `NodePairVerifyParamsSchema` | `{ ok, node? }` |
| `device.pair.list` | `DevicePairListParamsSchema` | `{ pending: DevicePairingPendingRequest[], paired: PairedDevice(已脱敏)[] }` |
| `device.pair.approve` | `DevicePairApproveParamsSchema` | `{ requestId, device }`（device 为脱敏后的 paired 设备） |
| `device.pair.reject` | `DevicePairRejectParamsSchema` | `{ requestId, deviceId }` |
| `device.pair.remove` | `DevicePairRemoveParamsSchema` | `{ deviceId }` |
| `device.token.rotate` | `DeviceTokenRotateParamsSchema` | `{ deviceId, role, token, scopes, rotatedAtMs }` |
| `device.token.revoke` | `DeviceTokenRevokeParamsSchema` | `{ deviceId, role, revokedAtMs }` |
| `node.rename` | `NodeRenameParamsSchema` | `{ nodeId, displayName }` |
| `node.list` | `NodeListParamsSchema` | `{ ts, nodes:[{nodeId,displayName?,platform?,version?,coreVersion?,uiVersion?,deviceFamily?,modelIdentifier?,remoteIp?,caps,commands,pathEnv?,permissions?,connectedAtMs?,paired,connected}] }` |
| `node.describe` | `NodeDescribeParamsSchema` | `{ ts,nodeId,displayName?,platform?,version?,coreVersion?,uiVersion?,deviceFamily?,modelIdentifier?,remoteIp?,caps,commands,pathEnv?,permissions?,connectedAtMs?,paired,connected }` |
| `node.pending.enqueue` | `NodePendingEnqueueParamsSchema` | `NodePendingEnqueueResultSchema` |
| `node.pending.pull` | 无专用 `ParamsSchema` | `{ nodeId, actions:[{id,command,paramsJSON,enqueuedAtMs}] }` |
| `node.pending.ack` | `NodePendingAckParamsSchema` | `{ nodeId, ackedIds, remainingCount }` |
| `node.pending.drain` | `NodePendingDrainParamsSchema` | `NodePendingDrainResultSchema` |
| `node.invoke` | `NodeInvokeParamsSchema` | `{ ok: true, nodeId, command, payload, payloadJSON }` |
| `node.invoke.result` | `NodeInvokeResultParamsSchema` | `{ ok: true }` 或 `{ ok: true, ignored: true }` |
| `node.event` | `NodeEventParamsSchema` | `{ ok: true }` |
| `node.canvas.capability.refresh` | 无专用 `ParamsSchema` | `{ canvasCapability, canvasCapabilityExpiresAtMs, canvasHostUrl }` |
| `browser.request` | 无专用 `ParamsSchema` | 按 `path/method` 动态返回：成功时为对应 browser route 的 `result.body`；字段由具体路由决定 |
