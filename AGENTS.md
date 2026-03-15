# AGENTS.md

## 项目概述

ClawKeeper（龙虾饲养员）是一个 Tauri v2 桌面应用，用于管理 OpenClaw Gateway 实例。支持两种连接模式：

- **本地模式**：通过 Tauri `invoke()` 命令 + WebSocket RPC 管理本机 Gateway
- **远程模式**：仅通过 WebSocket RPC 连接远程 Gateway（无本地文件系统权限）

完整规范见 `SPEC.md`，做架构变更前务必阅读。

## 构建与开发命令

```bash
# 前端开发服务器（端口 1420）
pnpm dev

# TypeScript 检查 + Vite 生产构建
pnpm build

# 完整 Tauri 应用开发模式（同时启动前端和 Rust 后端）
pnpm tauri dev

# 构建发布包
pnpm tauri build
```

包管理器为 **pnpm**。项目未配置测试框架或 linter。

Rust 后端构建由 Tauri CLI 自动处理。手动 Rust 命令：
```bash
cd src-tauri && cargo build
cd src-tauri && cargo check
```

## 技术栈

- **前端**：原生 TypeScript（无框架），Vite 7，Tailwind CSS v4（通过 PostCSS 插件）
- **后端**：Rust（Tauri v2），依赖 `tauri-plugin-shell`、`tokio`、`reqwest`、`dirs`
- **加密**：`@noble/ed25519` 用于设备身份密钥对（WebCrypto ECDSA）
- **打包**：Vite，目标 ES2021
- **TypeScript**：严格模式，ESNext 模块，bundler 解析

## 架构

### 前端 (`src/`)

纯 TypeScript SPA，基于 hash 路由，无虚拟 DOM，无框架。页面导出 `{ render, cleanup }`，按需懒加载。

**路由**：`router.ts` — hash 路由（`#/dashboard`、`#/agents`、`#/settings`）。模块首次加载后缓存。路由切换时调用页面的 `cleanup()`。

**状态管理**：`lib/gateway-state.ts` 是 Gateway 连接状态的唯一数据源。所有页面通过 `subscribe(fn)` 订阅并接收 `GatewayState` 快照。禁止在页面中维护独立的状态副本，始终从全局状态同步。

**双层 API**（`lib/api.ts`）：
- `api.*` — Tauri `invoke()` 封装，仅限本地操作（进程管理、文件系统、环境检测）
- `gwApi.*` — WebSocket RPC 客户端，与 Gateway 通信（两种模式均可用）

**WebSocket 协议**：`lib/gateway-ws.ts` 实现 Gateway WS 客户端，包含自定义握手（hello/hello-ok）、Ed25519 设备认证（`lib/device-identity.ts`）和 JSON-RPC 消息帧。

**连接配置**：`lib/connection-profile.ts` 将 `{ type, host, port, token }` 持久化到 `localStorage`。

### 后端 (`src-tauri/src/`)

Tauri 命令按模块组织在 `commands/` 目录：
- `gateway.rs` — Gateway 进程生命周期、配置读写、Agent/通道文件操作（最大文件，约 46KB）
- `install.rs` — npm 包安装/卸载、插件安装
- `env_check.rs` — Node/npm/Git/网络检测
- `models.rs` — 模型测试、远程模型列表获取
- `update.rs` — ClawKeeper 自身更新

`commands/mod.rs` 提供 `enhanced_path()` 函数，用于补充 PATH 中常见的 Node.js 安装路径（nvm、volta、fnm、homebrew），因为从 Finder/Dock 启动的 GUI 应用 PATH 非常有限。

### 关键模式

- **过渡态锁定**：Dashboard 和 Service 页面使用过渡阶段（`starting`/`stopping`/`restarting`）防止 Gateway 状态变化时 UI 闪烁。详见 SPEC.md §6.6。
- **缓存失效**：状态和 Agent 数据缓存 60 秒 TTL，在生命周期事件时失效。详见 SPEC.md §3。
- **UI 禁用模式**：不可用区块使用 `opacity:0.45; pointer-events:none`，标题旁加黄色标签（"Gateway 未连接" 或 "远程模式不可用"）。

### 参考文档

- `Docs/ws-methods-reference.md` — Gateway WebSocket RPC 方法完整目录
- `Docs/openclaw-main/` — OpenClaw 源码参考
- `Docs/clawpanel-main/` — ClawPanel（Web 面板）参考
- `src-tauri/test/` — OpenClaw Agent 人格测试工作区（与 ClawKeeper 测试无关）

## 开发规范

- UI 文本使用**中文（zh-CN）**，所有用户可见的字符串、标签和提示信息必须保持中文。
- 页面是原生 TS 文件，通过 createElement / innerHTML 命令式构建 DOM。无 JSX，无模板。
- 所有 Tauri 命令在 `src-tauri/src/lib.rs` 中注册，新增命令必须在此处添加。
- `withGlobalTauri` 已启用 — `window.__TAURI__` 全局可用。
- 窗口尺寸约束：默认 1000x700，最小 700x500，最大宽度 1000。
