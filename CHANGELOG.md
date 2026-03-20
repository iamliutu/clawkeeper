# ClawKeeper 变更日志

## 2026-03-16 — 缺陷修复与代码质量改进

本次更新修复了代码审查中发现的全部 **20 个已知缺陷**（D-001 ~ D-020），涵盖安全漏洞、功能缺陷、用户体验和代码质量四大类。同时引入了测试框架和代码检查工具。

---

### 一、安全修复（P0）

#### D-001：Token 生成改用密码学安全随机数
- **文件**：`src-tauri/src/commands/gateway.rs`、`src-tauri/Cargo.toml`
- **问题**：Gateway Token 使用 `DefaultHasher` + 时间戳 + 进程 ID 生成，可被预测
- **修复**：新增 `rand` crate，使用 `OsRng` 生成 32 字节密码学安全随机数，hex 编码为 64 字符 Token
- **提交**：`f243d2b`

#### D-002 + D-019：移除全局 git 配置污染
- **文件**：`src-tauri/src/commands/install.rs`
- **问题**：安装过程中执行 `git config --global --add` 永久修改用户的 `~/.gitconfig`，影响所有项目
- **修复**：移除所有 `git config --global` 调用。GitHub 代理改用环境变量 `GIT_CONFIG_COUNT`/`GIT_CONFIG_KEY_0`/`GIT_CONFIG_VALUE_0`，仅对 npm 子进程生效，不污染用户全局配置
- **提交**：`d615dab`

#### D-003：移除全局 npm registry 污染
- **文件**：`src-tauri/src/commands/install.rs`
- **问题**：`set_npm_registry()` 执行 `npm config set registry` 永久修改全局 npm 配置
- **修复**：改为内存态存储镜像源 URL，通过 `--registry=<url>` 参数传递给每个 npm 命令，不再修改 `~/.npmrc`。新增 URL 校验（必须为 http/https）
- **提交**：`d615dab`

#### D-009：配置文件并发写入保护
- **文件**：`src-tauri/src/commands/gateway.rs`
- **问题**：多个 Tauri 命令可能同时读写 `openclaw.json`，无锁导致数据丢失
- **修复**：
  - 新增 `LazyLock<Mutex<()>>` 静态锁，所有配置写入函数（`update_gateway_config`、`write_openclaw_config`、`update_agent_identity`、`update_agent_model`、`set_agent_channels`、`start_gateway`）在读写前获取锁
  - 实现原子写入：先写临时文件（同目录），`sync_all` 后重命名覆盖，失败时清理临时文件
  - 新增并发写入单元测试验证两个写操作的数据都被保留
- **提交**：`bdbfe59`

#### D-017：JSON5 配置文件兼容
- **文件**：`src-tauri/src/commands/gateway.rs`、`src-tauri/Cargo.toml`
- **问题**：使用 `serde_json` 解析 `openclaw.json`，不支持 OpenClaw 最新版的 JSON5 格式（注释、尾逗号）
- **修复**：新增 `json5` crate，将所有 9 处配置文件解析从 `serde_json::from_str` 切换为 `json5::from_str`。写入仍使用 `serde_json::to_string_pretty` 输出标准 JSON。保留 BOM 处理。新增 JSON5 特性解析单元测试
- **提交**：`a4f9f6f`

---

### 二、核心功能修复（P1）

#### D-004：端口硬编码修复
- **文件**：`src-tauri/src/commands/gateway.rs`
- **问题**：`get_openclaw_status()` 硬编码返回端口 `18789`，用户修改端口后前端显示不一致
- **修复**：改为从 `openclaw.json` 读取 `gateway.port`，配置缺失或无法读取时回退默认 18789。Gateway 未运行时返回 `None`
- **提交**：`5ec7506`

#### D-005：WebSocket 请求超时机制
- **文件**：`src/lib/gateway-ws.ts`、`src/lib/api.ts`
- **问题**：`GatewayClient.request()` 无超时机制，服务端不响应则 Promise 永远挂起，导致内存泄漏
- **修复**：
  - 每个请求设置 30 秒默认超时（支持自定义）
  - 超时后自动 reject 并从 `pending` Map 移除，错误消息为中文："Gateway 响应超时，请检查连接状态"
  - 正常响应时清除超时计时器
  - 连接关闭时（`flushPending`）清除所有挂起的超时计时器
- **提交**：`91af903`

#### D-016：WebSocket 心跳机制
- **文件**：`src/lib/gateway-ws.ts`
- **问题**：无心跳/ping-pong 机制，静默断连（网络切换、路由器重启）无法被检测
- **修复**：
  - 连接建立（hello-ok）后启动周期性心跳，使用 `health` RPC
  - 心跳间隔 30 秒（可通过 `policy.tickIntervalMs` 配置）
  - 连续心跳失败后关闭 WebSocket 触发自动重连
  - 收到任何服务端消息时重置心跳倒计时
  - 断开/停止时清理心跳计时器
- **提交**：`91af903`

#### D-006：innerHTML XSS 修复
- **文件**：`src/lib/utils.ts`（新建）、`src/router.ts`、`src/pages/dashboard.ts`、`src/pages/settings.ts`、`src/pages/agents.ts`、`src/pages/models.ts`、`src/lib/update-checker.ts`、`src/lib/confirm.ts`、`src/lib/dropdown.ts`、`src/lib/emoji-picker.ts`
- **问题**：多处 `innerHTML` 直接拼接未转义的外部数据（错误消息、版本号、Gateway 返回值），存在 XSS 风险
- **修复**：
  - 新建 `src/lib/utils.ts`，提取统一的 `escapeHtml()` 函数（转义 `& < > " '`）和 `el()` DOM 辅助函数
  - 移除 `agents.ts`、`update-checker.ts`、`confirm.ts` 中的重复定义
  - 修复所有 innerHTML 模板字符串中的外部数据插值，全部使用 `escapeHtml()`
  - 覆盖范围：路由错误、版本号、安装错误、通道配置数据、Agent 名称、模型 ID、提供商名称
- **提交**：`66c21f9`

#### D-018：移除 Git 依赖检查
- **文件**：`src-tauri/src/commands/env_check.rs`、`src-tauri/src/lib.rs`、`src/lib/api.ts`、`src/pages/dashboard.ts`
- **问题**：环境检查包含 Git 检测，但安装流程实际不需要 Git，误导用户
- **修复**：
  - Rust 端删除 `check_git()` 函数及命令注册
  - 前端删除 `api.checkGit`
  - Dashboard 环境预检弹窗移除 Git 行，步骤数调整为 3（Node、npm、网络）
- **提交**：`45de277`

---

### 三、用户体验改进（P1/P2）

#### D-007：环境检查失败提供操作引导
- **文件**：`src/pages/dashboard.ts`
- **问题**：环境检查失败只显示"未通过"，小白用户无法自行解决
- **修复**：
  - Node.js 未安装 → 显示"需要安装运行环境"+ **「一键安装」** 按钮
  - Node.js 版本过低 → 显示"运行环境版本过低"+ **「一键升级」** 按钮
  - 网络不通 → 显示"网络连接失败，请检查网络后重试"+ **「重新检测」** 按钮
  - "继续安装"按钮仅受 Node、npm、网络三项关键检查控制
- **提交**：`02a421f`

#### D-008：安装日志过滤与错误翻译
- **文件**：`src/pages/dashboard.ts`
- **问题**：安装失败显示 npm 原始错误信息（英文技术语言），小白用户无法理解
- **修复**：
  - 新增 `filterInstallLine()` 和 `translateInstallError()` 函数
  - `npm WARN` → 抑制不显示
  - `EACCES` → "权限不足，请以管理员身份运行"
  - `ETIMEOUT` → "下载超时，请检查网络或更换镜像源"
  - `E404` → "未找到安装包，请检查镜像源是否正确"
  - `added X packages` → "安装完成 ✓"
  - 其他 `npm ERR!` → "安装过程出错，请重试或联系支持"
  - catch 块不再直接暴露原始错误对象到 UI
- **提交**：`25561e7`

#### D-020：设置页扩展 bind/auth 下拉选项
- **文件**：`src/pages/settings.ts`、`src-tauri/src/commands/gateway.rs`
- **问题**：Gateway 设置的 bind 和 auth 下拉选项不全，缺少 OpenClaw 最新版新增的模式
- **修复**：
  - **bind 下拉**新增：`auto`（自动）、`tailnet`（Tailscale 网络）、`custom`（自定义）
  - **auth 下拉**新增：`none`（无认证）、`trusted-proxy`（受信代理）
  - 选择 `none` 时显示醒目的中文安全警告
  - Rust 端 `update_gateway_config` 扩展校验接受新值
  - 修复了切换本地/远程模式时 bind 值被错误强制转换的问题
- **提交**：`152c66f`、`41359e5`

---

### 四、代码质量改进（P2）

#### D-010：删除 service.ts 死代码
- **文件**：`src/pages/service.ts`（删除）
- **问题**：完整页面实现但未注册路由，不可达
- **修复**：删除整个文件，确认无其他文件引用
- **提交**：`7d73800`

#### D-011：过渡态逻辑去重
- **文件**：`src/lib/transition.ts`（新建）、`src/pages/dashboard.ts`
- **问题**：dashboard.ts 和 service.ts 中过渡态逻辑（enterTransition/checkTransitionDone）完全重复
- **修复**：提取 `TransitionPhase` 类型、常量、enter/check/reset 函数到 `src/lib/transition.ts` 共享模块。dashboard.ts 改为导入使用
- **提交**：`62a9a42`

#### D-012：模块级变量重置规范化
- **文件**：`src/pages/dashboard.ts`、`src/pages/agents.ts`、`src/pages/settings.ts`
- **问题**：模块级变量在 `render()` 中未完全重置，导航来回可能看到旧状态
- **修复**：在每个页面 `render()` 入口添加完整的变量重置，包括 `_transition`、`_transitionStart`、`_refreshing`、`_wsReconnectTriggered`、`statusLoaded`、`agentCache`、`gatewayToken`、`modelConfigured`、`perAgentSkillDetails`、`pluginStatus` 等
- **提交**：`51404cf`

#### D-013：清理调试日志
- **文件**：`src/pages/dashboard.ts`、`src/pages/agents.ts`、`src/pages/models.ts`
- **问题**：大量 `console.log`/`console.warn` 调试日志残留
- **修复**：移除 dashboard.ts 中 27+ 条 `console.log`、agents.ts 中 5 条、models.ts 中 12 条。仅保留 catch 块中的 `console.error`
- **提交**：`51404cf`

#### D-014：navigator.platform 替换
- **文件**：`src/lib/gateway-ws.ts`
- **问题**：使用已弃用的 `navigator.platform`
- **修复**：新增 `getClientPlatform()` 函数，优先使用 `navigator.userAgentData?.platform`，回退 `navigator.platform`，最终回退 `'unknown'`
- **提交**：`51404cf`

#### D-015：引入测试框架和 linter
- **文件**：`package.json`、`vitest.config.ts`（新建）、`eslint.config.mjs`（新建）、`src/lib/__tests__/utils.test.ts`（新建）
- **问题**：项目无测试框架、无 linter、无 CI
- **修复**：
  - 引入 **vitest** 作为测试框架，新增 `pnpm test` 脚本
  - 引入 **eslint** + `@typescript-eslint` 作为 linter，新增 `pnpm lint` 脚本
  - 创建 `escapeHtml` 单元测试作为示例
  - 所有检查均通过：2 个前端测试 + 13 个 Rust 测试 + lint 无错误
- **提交**：`eabc8bd`

---

### 五、附加修复

#### 清理 service.ts 相关 CSS 残留
- **文件**：`src/style/pages.css`
- **修复**：删除 `.service-grid`、`.service-metric` 等已无引用的 CSS 选择器
- **提交**：`2894d0e`

#### transition.ts async 回调安全
- **文件**：`src/lib/transition.ts`
- **修复**：`onReconnect` 回调返回 Promise 时添加 `.catch()` 防止未处理拒绝
- **提交**：`2894d0e`

---

### 变更统计

| 类别 | 数量 |
|------|------|
| 修改文件 | 27 个 |
| 新增代码行 | ~2,466 行 |
| 删除代码行 | ~907 行 |
| 新增 Rust 依赖 | `rand`、`json5` |
| 新增 Node 依赖 | `vitest`、`eslint`、`@typescript-eslint/eslint-plugin`、`@typescript-eslint/parser` |
| Rust 单元测试 | 13 个（token 生成、JSON5 解析、端口读取、并发写入等） |
| 前端单元测试 | 2 个（escapeHtml） |
| 实现提交 | 16 个 |

### 验证结果

| 检查项 | 状态 |
|--------|------|
| `pnpm build`（TypeScript + Vite） | ✅ 通过 |
| `pnpm test -- --run`（vitest） | ✅ 2 测试通过 |
| `pnpm lint`（eslint） | ✅ 无错误 |
| `cargo check` | ✅ 通过 |
| `cargo test` | ✅ 13 测试通过 |
