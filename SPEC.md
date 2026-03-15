# ClawKeeper 项目规范

## 1. 连接模式

| 模式 | 说明 |
|------|------|
| **本地模式** | 管理运行在本机的 OpenClaw Gateway，同时拥有 Tauri 本地调用权限 |
| **远程模式** | 通过 WebSocket 连接到任意 IP/端口的 OpenClaw Gateway，无本地文件系统权限 |

模式由 `src/lib/connection-profile.ts` 中的 `ConnectionProfile.type` 决定，持久化在 `localStorage`。

---

## 2. 数据来源规范

### 2.1 仅本地模式可用（Tauri `invoke()`）

调用 Rust 后端命令，需要在宿主机上执行，**远程模式下不可用**。

| 功能 | API | 说明 |
|------|-----|------|
| OpenClaw 安装/运行状态 | `api.getOpenClawStatus()` | 检测本地 CLI 是否存在、是否运行 |
| Gateway 启动 | `api.startGateway()` | 执行 `openclaw gateway` 进程 |
| Gateway 停止 | `api.stopGateway()` | 杀掉本地 gateway 进程 |
| Gateway 重启 | `api.restartGateway()` | stop + start |
| 安装 OpenClaw 本体 | `api.installPackage()` | 通过 npm 安装 openclaw/openclaw-zh |
| 卸载 OpenClaw | `api.uninstallPackage()` | 通过 npm 卸载 |
| 安装渠道插件（npm包） | `api.installOpenclawPlugin()` | 运行 `openclaw plugins install <name>` CLI |
| 检查渠道插件是否安装 | `api.checkPluginInstalled()` | 本地文件检测 |
| 环境检查 | `api.checkNode/Npm/Git/Network()` | 检测本地依赖环境 |
| npm 镜像配置 | `api.getNpmRegistry/setNpmRegistry()` | 读写本地 npm 配置 |
| 镜像延迟测试 | `api.testMirrorLatency()` | 本地网络测速 |
| 读取 Gateway 信息 | `api.getGatewayInfo()` | 读取 port/token（仅本地模式初始化时） |
| 打开本地目录 | `api.openDirectory()` | 在系统文件管理器中打开 |
| 获取 package 版本列表 | `api.fetchPackageVersions()` | 向 npm registry 查询 |
| 通道配对管理 | `api.readChannelPairing/approveChannelPairing/removeChannelPairing()` | 读写本地配对文件 |
| 通道 AllowFrom 列表 | `api.readChannelAllowFrom()` | 读取本地白名单文件 |

> **渠道插件 vs 技能（Skills）的区别**
> - **渠道插件**：npm 包形式（如微信/Telegram 接入），只能通过本地 CLI 安装
> - **技能（Skills）**：Gateway 内置工具能力，可通过 `skills.install` WS RPC 远程安装

### 2.2 本地/远程均可用（Gateway WebSocket RPC）

通过 `gwApi.request()` 经 WebSocket 发送，**本地和远程模式均支持**。参考 `Docs/ws-methods-reference.md`。

#### 系统与状态

| RPC 方法 | 功能 | 封装状态 |
|----------|------|----------|
| `health` | 健康检查、获取版本号 | ✅ `gwApi.health()` |
| `status` | 网关整体状态摘要 | ❌ 未封装 |
| `update.run` | 触发 Gateway 更新 | ✅ `gwApi.updateRun()` |
| `logs.tail` | 拉取/尾随日志 | ❌ 未封装 |
| `wake` | 触发唤醒/调度 | ❌ 未封装 |

#### 配置

| RPC 方法 | 功能 | 封装状态 |
|----------|------|----------|
| `config.get` | 读取配置 | ✅ `gwApi.configGet()` / `gwApi.configGetSnapshot()` |
| `config.set` | 覆盖配置 | ✅ `gwApi.configSet()` |
| `config.patch` | 局部补丁更新 | ✅ `gwApi.configPatch()` |
| `config.apply` | 应用配置并重启生效 | ✅ `gwApi.configApply()` |
| `config.schema` | 获取配置 schema | ❌ 未封装 |

#### 模型 / 技能 / 工具

| RPC 方法 | 功能 | 封装状态 |
|----------|------|----------|
| `models.list` | 列出可用模型 | ✅ `gwApi.modelsList()` |
| `tools.catalog` | 工具目录及权限 | ✅ `gwApi.toolsCatalog()` |
| `skills.status` | 技能状态与可用性 | ✅ `gwApi.skillsStatus()` |
| `skills.install` | **安装技能**（远程可用） | ✅ `gwApi.skillsInstall()` |
| `skills.update` | 更新技能配置（启停/Key） | ✅ `gwApi.skillsUpdate()` |

#### Agent 管理

| RPC 方法 | 功能 | 封装状态 |
|----------|------|----------|
| `agents.list` | Agent 列表 | ✅ `gwApi.agentsList()` |
| `agents.create` | 创建 Agent | ✅ `gwApi.agentsCreate()` |
| `agents.update` | 更新 Agent | ✅ `gwApi.agentsUpdate()` |
| `agents.delete` | 删除 Agent | ✅ `gwApi.agentsDelete()` |
| `agents.files.list/get/set` | Agent 文件管理 | ❌ 未封装 |

#### 会话

| RPC 方法 | 功能 | 封装状态 |
|----------|------|----------|
| `sessions.list` | 会话列表 | ✅ `gwApi.sessionsList()` |
| `sessions.delete` | 删除会话 | ✅ `gwApi.sessionsDelete()` |
| `sessions.patch` | 更新会话元信息 | ✅ `gwApi.sessionsPatch()` |
| `sessions.reset` | 重置会话 | ✅ `gwApi.sessionsReset()` |
| `sessions.compact` | 压缩会话 | ❌ 未封装 |

#### 渠道

| RPC 方法 | 功能 | 封装状态 |
|----------|------|----------|
| `channels.status` | 渠道健康/连接状态 | ✅ `gwApi.channelsStatus()` |
| `channels.logout` | 渠道登出 | ✅ `gwApi.channelsLogout()` |

#### 其他

| RPC 方法 | 功能 | 封装状态 |
|----------|------|----------|
| `cron.list/add/update/remove/run` | 定时任务管理 | ❌ 未封装 |
| `exec.approvals.*` | 审批策略管理 | ❌ 未封装 |
| `usage.cost` | 用量/费用统计 | ✅ `gwApi.usageCost()` |
| `node.list/describe` | 节点管理 | ❌ 未封装 |
| `device.pair.*` | 设备配对 | ❌ 未封装 |

### 2.3 本地模式策略

配置读写：
```
RPC 连接时 → config.get / config.patch（唯一路径）
RPC 未连接 → 不允许编辑，提示"Gateway 未连接"
```

版本号的取值优先级：
```
1. gwApi.hello.server.version（WebSocket hello-ok 握手帧，连接时即得）
2. health.server.version / health.version（RPC health 响应）
3. api.getOpenClawStatus().version（CLI 检测，本地模式兜底）
```

---

## 3. 缓存规范

| 缓存 | 变量 | 有效期 | 失效时机 |
|------|------|--------|----------|
| OpenClaw 状态 | `statusCacheTime` | 60 秒 | 启动/停止/重启/安装/升级/断开连接 |
| Agent 列表 | `agentCacheTime` | 60 秒 | Gateway 停止/断开连接 |
| 远端凭证 | `localStorage[clawkeeper.remote.creds]` | 永久 | 手动覆盖 |

页面重新进入时：
- 缓存新鲜 → 同步渲染缓存数据，后台异步刷新
- 缓存过期 → 等待 `refreshStatus` 完成后渲染

---

## 4. UI 状态规范

### 4.1 仪表盘

- 本地模式：显示启动/停止/重启/安装/升级按钮
- 远程模式：显示连接/断开按钮
- 模式切换：`status.running === true` 时不可切换，需先停止/断开

### 4.2 设置页

依赖 Gateway 的区块（模型、Gateway 配置、Agent 工具权限、绑定通道）：
- 未连接时：整体 `opacity:0.45; pointer-events:none`，标题旁加黄色 "Gateway 未连接" 标签
- 连接后：自动恢复可用（通过 subscribe 回调重建页面）

仅本地操作的区块（配置文件、OpenClaw 管理）：
- 远程模式：整体 `opacity:0.45; pointer-events:none`，标题旁加黄色 "远程模式不可用" 标签
- 本地模式：始终可用（不依赖 Gateway 连接状态）

### 4.3 虚拟员工页

- 已连接：通过 RPC 拉取 Agent 列表
- 未连接：立即显示 "Gateway 未连接"（有缓存则先展示缓存数据）
- 连接后：自动刷新数据

### 4.4 服务管理页

- 通过 subscribe 自动响应全局状态变化，无需手动刷新

---

## 5. 文件职责

### 前端

| 文件 | 职责 |
|------|------|
| `src/main.ts` | 应用入口、侧边栏渲染、路由注册、调用 `initGatewayState()` |
| `src/router.ts` | SPA 路由（hash-based）、页面加载与 cleanup |
| `src/lib/gateway-state.ts` | **集中式 Gateway 状态管理**（见下文架构说明） |
| `src/lib/connection-profile.ts` | 连接模式持久化（type / host / port / token） |
| `src/lib/api.ts` | Tauri invoke 封装 + gwApi WebSocket 单例 + RPC 类型定义 |
| `src/lib/gateway-ws.ts` | Gateway WebSocket 客户端底层实现（协议握手、设备认证、消息收发） |
| `src/lib/device-identity.ts` | 设备身份密钥对生成与持久化（WebCrypto ECDSA） |
| `src/lib/dropdown.ts` | 自定义下拉组件 |
| `src/lib/confirm.ts` | 确认对话框工具函数 |
| `src/lib/theme.ts` | 主题切换（亮/暗） |
| `src/lib/update-checker.ts` | ClawKeeper 自身更新检查 |
| `src/pages/dashboard.ts` | 仪表盘：状态展示、模式切换、安装/升级 |
| `src/pages/settings.ts` | 设置：Gateway 配置读写、通道管理、卸载 |
| `src/pages/agents.ts` | Agent 管理（RPC） |
| `src/pages/models.ts` | 模型服务商配置（嵌入 settings 页） |
| `src/pages/service.ts` | 服务管理：Gateway 控制与健康检查 |

---

## 6. Gateway 状态管理架构

### 6.1 设计原则

所有页面共享一个全局 Gateway 状态（`gateway-state.ts`），解决之前各页面各自维护独立状态副本导致的以下问题：

- **状态不同步**：仪表盘启动 Gateway 后，切到设置页仍显示"未连接"
- **重复检测**：每个页面各自调用 `api.getOpenClawStatus()`、`gwApi.configGet()` 等
- **竞态条件**：页面的 `loadData().then()` 与 `onHello` 回调竞争 DOM 替换

### 6.2 模块 API

```
gateway-state.ts
├── GatewayState          -- 状态接口 { connected, isRemote, status, gwInfo, config }
├── initGatewayState()    -- main.ts 调用一次，建立 WS 连接并注册全局 onHello/onClose
├── getState()            -- 同步读取当前状态快照
├── subscribe(fn)         -- 订阅状态变化，返回 unsubscribe 函数
├── refreshState()        -- 主动刷新（启动/停止/重启后调用），返回最新状态
└── setRemoteMode(bool)   -- 仪表盘切换模式后调用
```

### 6.3 数据流

```
gwApi.onHello / onClose
        │
        ▼
  gateway-state（更新 _state + notify）
        │
        ▼
  所有 subscribe 回调执行
        │
        ▼
  各页面更新 UI（updatePageUI / rebuildCurrentPage / etc.）
```

### 6.4 各页面接入方式

| 页面 | 接入方式 | 说明 |
|------|---------|------|
| **main.ts** | `initGatewayState()` | 启动时调用一次，建立 WS 连接 |
| **dashboard** | `syncFromGlobal()` + `subscribe()` + `refreshState()` | 启动/停止/重启后调用 refreshState，subscribe 接收跨页面通知 |
| **service** | `syncFromGlobal()` + `subscribe()` | subscribe 自动更新控制面板 UI |
| **agents** | `subscribe()` | 监听 connected 变化，连接时拉取数据，断开时显示提示 |
| **settings** | `syncFromGlobal()` + `subscribe()` + `rebuildCurrentPage()` | 连接/断开时整页重建（因为区块启用/禁用状态变化） |

### 6.5 页面 UI 连接状态规范

两个维度：**连接模式**（本地/远程） × **连接状态**（已连接/未连接）

| 区块 | 本地+已连接 | 本地+未连接 | 远程+已连接 | 远程+未连接 |
|------|-----------|-----------|-----------|-----------|
| 模型配置 | 可用 | 禁用 | 可用 | 禁用 |
| Gateway 配置 | 可用 | 禁用 | 可用 | 禁用 |
| Agent 工具权限 | 可用 | 禁用 | 可用 | 禁用 |
| 绑定通道 | 可用 | 禁用 | 可用 | 禁用 |
| 配置文件(打开目录) | 可用 | 可用 | 禁用 | 禁用 |
| OpenClaw 管理 | 可用 | 可用 | 禁用 | 禁用 |

禁用方式：`opacity:0.45; pointer-events:none`，标题旁加黄色标签（"Gateway 未连接" 或 "远程模式不可用"）。

连接状态变化时自动刷新（通过 `subscribe` 回调），无需手动导航。

---

### 后端 (Rust / Tauri)

| 文件 | 职责 |
|------|------|
| `src-tauri/src/main.rs` | Tauri 应用入口 |
| `src-tauri/src/lib.rs` | Tauri 插件注册、命令注册 |
| `src-tauri/src/commands/mod.rs` | 命令模块汇总 + enhanced_path 工具 |
| `src-tauri/src/commands/gateway.rs` | Gateway 进程管理、状态检测、配置读写、Agent/通道文件操作 |
| `src-tauri/src/commands/install.rs` | 安装/卸载 npm 包、渠道插件安装 |
| `src-tauri/src/commands/env_check.rs` | 环境依赖检查（Node/npm/Git/网络） |
| `src-tauri/src/commands/models.rs` | 模型测试、远程模型列表获取 |
| `src-tauri/src/commands/update.rs` | ClawKeeper 自身更新 |

---

## 7. 待办事项

- [x] **本地模式启动/停止状态闪烁修复**（见 §6.6，已实施）

---

## 6.6 本地模式状态过渡态规范（已实施）

### 问题

本地模式下，点击停止/启动按钮后，UI 状态出现闪烁：停止中 → 运行中 → 未启动。原因是 Rust `stop_gateway` kill 信号发出后立即返回，进程尚未退出，而 `refreshStatus` 立即查询到旧状态。

### 方案：过渡态锁定 + 快速轮询

**核心思路：点击操作后立即进入过渡态（启动中/停止中/重启中），锁死 UI 和状态更新，将定时器从常规间隔缩短到 500ms 快速轮询，检测到目标状态后解锁并恢复常规间隔；超时后强制解锁。**

#### 状态定义

```typescript
type TransitionPhase = "starting" | "stopping" | "restarting" | null;
let _transition: TransitionPhase = null;
let _transitionStart = 0;
const TRANSITION_TIMEOUT = 10_000;   // 最大锁定时间
const TRANSITION_POLL_INTERVAL = 500; // 过渡态轮询间隔
const NORMAL_POLL_INTERVAL = 15_000;  // 常规轮询间隔（service.ts 为 10s）
```

#### 操作流程

```
点击按钮:
  _transition = "stopping"              // 立即进入过渡态
  showLoading("停止中...")              // UI 锁定显示过渡态
  clearInterval(statusTimer)            // 替换为快速轮询
  statusTimer = setInterval(500ms)
  await api.stopGateway()               // 发送 kill 信号
  gwApi.disconnect()                    // 防止 WS 自动重连

每 500ms refreshStatus:
  await refreshState()                  // 调用 getOpenClawStatus() 获取真实进程状态
  syncFromGlobal()
  if (_transition):
    检查目标状态是否达成 || 超时
    如果仍在过渡态 → return（不更新 UI）
    如果已达成/超时 → _transition = null, 恢复常规定时器
  updateStatusUI()                      // 只有解锁后才更新 UI
```

#### 锁定期间的保护

| 外部事件 | 处理方式 |
|---------|---------|
| `subscribe` 回调 | `_transition` 非空时直接 return |
| 定时器 | 已切换为快速轮询，在 `refreshStatus` 内部判断过渡态 |
| WS `onHello`/`onClose` | 触发 subscribe → 被拦截 |

#### 目标状态判定

| 过渡态 | 目标条件 |
|--------|---------|
| `starting` | `status.running === true` |
| `stopping` | `status.running === false` |
| `restarting` | `status.running === true` |

#### 边界情况

| 场景 | 处理方式 |
|------|---------|
| 进程杀不掉/启动失败 | 超时 10s 后强制解锁，显示实际状态 |
| WS 自动重连 | 停止前 `gwApi.disconnect()`；启动/重启确认后 `reconnectGatewayWs()` |
| 页面切换 | `cleanup()` 清理定时器和订阅，过渡态自然失效 |

#### 涉及文件

- `src/pages/dashboard.ts`：`enterTransition` / `checkTransitionDone` / `resetTimerToNormal`
- `src/pages/service.ts`：`enterSvcTransition` / `checkSvcTransitionDone` / `resetSvcTimerToNormal`
