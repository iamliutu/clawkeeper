
# ClawKeeper（龙虾饲养员）

ClawKeeper 是一个基于 Tauri v2 的桌面应用，用于管理 OpenClaw Gateway 实例，支持本地与远程两种连接模式。

## 截图

### 仪表盘

![仪表盘](Docs/06.png)

### 虚拟员工

![虚拟员工](Docs/01.png)

### 新建员工

![新建员工](Docs/02.png)

### 设置

![设置](Docs/03.png)

### 技能商店 — 已安装

![技能商店 — 已安装](Docs/04.png)

### 技能商店 — 搜索安装

![技能商店 — 搜索安装](Docs/05.png)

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
Docs/       截图与参考资料
```

## 联系方式

- 交流群二维码：`Docs/qrcode.png`

![交流群二维码](Docs/qrcode.png)
