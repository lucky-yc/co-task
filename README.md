# CoTask（暂定）

本地优先、以任务为轴、厂商中立的 ACP 智能体工作台桌面端。

> 名称说明：应用名曾误记为 CoTast，已于 2026-12-26 全量更正为 **CoTask**（见 [ADR-0019](docs/adr/0019-app-name-cotask.md)）。历史 ADR、执行账本、mock 矩阵与 `docs/evidence/` 保留旧名及当时实际路径，不再改写。

- 项目方案书：[docs/项目方案书.md](docs/项目方案书.md)（V1.2）
- 执行状态账本：[docs/plan/status.md](docs/plan/status.md)
- §8.4 验收矩阵与缺口：[docs/plan/m7-acceptance-matrix.md](docs/plan/m7-acceptance-matrix.md)
- 架构决策记录：[docs/adr/](docs/adr/)
- 用户指南：[docs/user-guide.md](docs/user-guide.md) · 安装与构建：[docs/install.md](docs/install.md) · 隐私说明：[docs/privacy.md](docs/privacy.md) · 插件 SDK：[docs/sdk.md](docs/sdk.md) · 发布检查表：[docs/release/release-checklist.md](docs/release/release-checklist.md) · 签名/更新 Runbook：[docs/release/signing-runbook.md](docs/release/signing-runbook.md)

## 目录结构

- `apps/desktop`：Electron 应用（主进程 / preload / renderer / workers）
- `packages/*`：领域与协议包（`@cotask/*`）
- `packages/plugins/*`：内置数据源插件（禅道 / GitHub Issues）与未接入桌面的独立飞书多维表格插件包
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

> 当前处于 M7 内测与 RC 门槛阶段（带缺口里程碑，不可发布）：真实外部依赖（2 个真实 ACP Agent、真实禅道 / GitHub 账号、Windows 签名证书、Apple Developer ID + 公证、macOS 13+、真实 staging）未补齐，§8.4 #3/#11 与部分 §7.2/崩溃率缺口未关闭，不得打 `v1.0.0-rc.1`。详见验收矩阵与发布检查表。
