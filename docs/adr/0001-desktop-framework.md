# ADR-0001: 桌面框架与前端技术栈

- 状态：Accepted
- 日期：2026-12-25
- 相关：方案书 §2.2、§2.3、§3.1、§3.3；WBS E0 / E1

## 背景

本项目需要：稳定管理多个本地 CLI 子进程（ACP Agent）与换行分隔 JSON-RPC；透明无边框置顶待办窗体、托盘、全局快捷键、多窗口；本地密钥加密与自动更新；React 生态快速实现流式会话、看板、统计与设置。方案书 §2.3 加权评分：Electron 4.45、Tauri 2 3.85、Flutter/Qt 3.15。

## 决策

1. 桌面容器：Electron 45.8.2（锁版），electron-vite 6.0.0，electron-builder 26.18.0，electron-updater 6.8.11。
2. 前端：React 19.3.1 + Vite 8.4.6 + TypeScript（见 ADR-0005 回退到 6.0.3）+ Tailwind CSS 4.3.5 + @tailwindcss/vite 4.3.5 + @vitejs/plugin-react 6.4.0 + Radix primitives + lucide-react 1.96.0 + Zustand 5.1.1 + TanStack Query 5.108.9 + react-router-dom 7.18.8（HashRouter）。
3. 数据层与控制台：better-sqlite3 13.2.0 + Drizzle ORM 0.45.4 + drizzle-kit 0.31.11（WAL + FTS5）；zod 4.6.7；electron-log 5.4.4；Vitest 5.1.2 + Playwright 1.66.1；pnpm 12.30.1（packageManager，corepack 已验证可运行）；Node 24.16.0（`.node-version`）。
4. pnpm workspace monorepo，内部包 scope 为 `@cotast/*`；仓库根直接为 CoTask 根目录（保留 `docs/`）。目录按方案书 §3.3：`apps/desktop`、`packages/{core,ui,acp-host,mcp-bridge,plugin-sdk,plugins,session-import}`、`tests/*`、`docs/adr`。
5. 进程边界：主进程只做 DB、路由、窗口与领域编排；`acp-host` 与 `plugin-host` 运行在 utilityProcess；待办窗体为独立轻量多页面入口（`widget.html`），不引入 Shiki/编辑器/拖拽库等重依赖。
6. 主进程与渲染进程共享 `packages/core` 的 IPC 契约与事件类型；业务层不直接依赖 ACP 协议消息格式。

## 后果

- 安装包预计约 90–130 MB、常驻内存约 180–350 MB（原型阶段实测校准）：待办窗体懒创建/可销毁，不常驻隐藏渲染进程，会话虚拟列表。
- ACP Host、插件宿主、MCP 桥接可直接复用 Node 生态与官方 SDK，与 React 共享类型与校验。
- better-sqlite3 为唯一必需原生模块，需按 Electron ABI 用 `electron-builder install-app-deps` 重建并验证 asar 外解包。
- 若后续出现硬性包体 < 20 MB 或内存 < 100 MB 要求，或团队以 Rust 为主，再评估 Tauri 2（需重写 ACP Host/插件宿主/终端管理，约 +4–6 周）。

## 备选

- Tauri 2（加权 3.85）：包体与内存更优，但 ACP Host、插件宿主、PTY/进程树清理需落到 Rust 侧，小团队多 4–6 周，WebView 差异增加透明窗体跨平台调试成本。
- Flutter / Qt（加权 3.15）：ACP/Node 子进程生态弱，UI 组件与迭代速度不足。
