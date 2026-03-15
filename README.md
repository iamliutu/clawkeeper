

# ClawKeeper（龙虾饲养员）

ClawKeeper 是一个基于 Tauri v2 的桌面应用，用于管理 OpenClaw Gateway 实例，支持本地与远程两种连接模式。

## 功能概览

- **本地模式**：通过 Tauri `invoke()` + WebSocket RPC 管理本机 Gateway
- **远程模式**：通过 WebSocket RPC 连接远程 Gateway（无本地文件系统权限）
- 提供 Dashboard、Agents、Models、Settings 等管理页面

## 技术栈

- **前端**：TypeScript（原生 SPA）+ Vite 7 + Tailwind CSS v4
- **后端**：Rust + Tauri v2
- **包管理器**：pnpm

## 快速开始

```bash
pnpm install
pnpm dev
```

## 开发与构建

```bash
# 前端开发
pnpm dev

# TypeScript 检查 + 前端构建
pnpm build

# Tauri 开发模式（前后端一起）
pnpm tauri dev

# 构建桌面应用
pnpm tauri build
```

## 项目结构

```
src/        前端代码（页面、路由、状态与 WS 客户端）
src-tauri/  Rust 后端与 Tauri 命令
Docs/       参考资料（OpenClaw / ClawPanel / WS 方法）
SPEC.md     产品与交互规范
```

## 参考

- `SPEC.md`
- `Docs/ws-methods-reference.md`