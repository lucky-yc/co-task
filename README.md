# CoTast（暂定）

本地优先、以任务为轴、厂商中立的 ACP 智能体工作台桌面端。

- 项目方案书：[docs/项目方案书.md](docs/项目方案书.md)（V1.2）
- 执行状态账本：[docs/plan/status.md](docs/plan/status.md)
- 架构决策记录：[docs/adr/](docs/adr/)

## 目录结构

- `apps/desktop`：Electron 应用（主进程 / preload / renderer / workers）
- `packages/*`：领域与协议包（`@cotast/*`）
- `packages/plugins/*`：内置数据源插件（禅道 / 飞书多维表格 / GitHub Issues）
- `tests/*`：mock 设施、契约测试、E2E / 安全 / 性能
- `docs/`：方案书、ADR、执行计划与证据

## 常用命令

| 命令 | 说明 |
|---|---|
| `pnpm verify` | 类型检查 + lint + 单测 + 契约测试 + 构建 |
| `pnpm m0:smoke` | M0 六项冒烟（mock / 最小原型） |
| `pnpm test:contract` | 契约测试 |
| `pnpm test:e2e` | Playwright E2E |
| `pnpm test:security` | 安全用例 |
| `pnpm test:visual` | 可视化回归 |
| `pnpm perf` | 性能基准 |
| `pnpm package:win` | Windows 打包冒烟 |

> 当前处于 M0 预研与原型阶段；真实外部依赖（2 个真实 ACP Agent、三源账号、签名证书、macOS 机器）Mock 先行，后续补验。
