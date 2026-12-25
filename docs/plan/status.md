# CoTast 执行状态账本

- 更新时间：2026-12-25
- 当前阶段：M0 预研与原型（进行中）
- 计划文件：`C:\Users\JCraft\.qoder-cn\plans\tidal-stream-lark.md`

## 里程碑账本

| 里程碑 | 工作包 | 状态 | tag | 验证摘要 | 缺口 / 待补 |
|---|---|---|---|---|---|
| M0 W1–2 | E0 预研与原型 | 进行中 | — | — | 真实 2 Agent、三源账号、签名证书、macOS 待补 |
| M1 W3–4 | E1 底座 | 待开始 | — | — | — |
| M2 W5–7 | E2 主干 + E3 | 待开始 | — | — | — |
| M3 W8–9 | E2 完 + E4 + E3 尾 | 待开始 | — | — | — |
| M4 W10–11 | E5 主干 + E6 后端 | 待开始 | — | — | — |
| M5 W12–13 | E6 完 + E9 | 待开始 | — | — | — |
| M6 W13–14 | E7 + 安全/性能/可访问性加固 | 待开始 | — | — | — |
| M7 W14–15 | E8 内测与 RC | 待开始 | — | — | — |

## 当前 WIP（同一时刻每人一个未合并模块）

| owner | 模块 | WBS | 分支 | 状态 |
|---|---|---|---|---|
| 项目经理 / 全栈 A | 仓库初始化 + ADR + 状态账本 + C3 工具链锁定 | E0 | main | C1–C3 完成，进入 M0 模块开发 |

## 角色与共享文件 owner 表

| 范围 | owner |
|---|---|
| 根配置 / `pnpm-lock.yaml` / 迁移编号 / `packages/core` 公共契约 | 全栈 A（项目经理复核） |
| `apps/desktop` renderer / `packages/ui` / 待办窗 / 统计视图 | 全栈 B |
| `packages/plugin-sdk` / `packages/plugins/*` / `plugin-host` / `packages/session-import` | 全栈 C |
| `tests/mock-acp-agent` / `tests/mock-services` / E2E / 安全 / 性能 | 测试工程师 |
| `docs/adr` / `docs/plan` | 项目经理 |

## 工作规则（摘要）

- trunk-based `main`；模块短分支 `feat/<wbs>-<slug>`，评审验证后 `--no-ff` 合入；里程碑 annotate tag `milestone-m0`…`milestone-m7`；`v1.0.0-rc.1` 仅在 8.4 全过时打。
- Conventional Commits：一个提交 = 一个可评审切片 + 同切片测试；禁止 WIP；body 引用 WBS / ADR。
- 契约先行；共享文件单 owner；并行任务独立 worktree；迁移编号串行分配。
- DoD：WBS 验收点 + `pnpm typecheck` + `pnpm lint` + 受影响单测/契约/E2E/安全 + 文档/ADR + 审查员批准 + main 绿色。
- 汇报格式：目标 / 已完成 / 命令与结果 / 未验证项 / 下一步。

## 验证记录

| 日期 | 里程碑/模块 | 命令 | 结果 | 证据 | 未覆盖 |
|---|---|---|---|---|---|
| 2026-12-25 | 环境核对 | npm view 基线版本 | 全部存在 | 终端输出 | 实际安装兼容性待 C3 |
| 2026-12-25 | 环境核对 | git config user.name/email、node/pnpm/git/python、桌面会话 | 就绪 | 终端输出 | cl/MSVC 不在 PATH，待 C3 验证 |
| 2026-12-25 | C3 工具链锁定 | `corepack pnpm verify`（typecheck/lint/test/test:contract/build）；`electron out/main/index.js` 启动 | 通过：12 包 typecheck、lint 0 错、vitest 2、契约 2、electron-vite 多入口构建；启动存活至超时（124），缺 CSP 警告属预期 | `pnpm-lock.yaml`；ADR-0005 C3 实测结果 | better-sqlite3 Electron ABI 重建筑 M0 #9；CSP 安全壳属 M0 |

## M0 冒烟与真实补验清单

| # | 冒烟项 | mock 状态 | 真实待补 |
|---|---|---|---|
| 1 | 透明窗体 | 待做 | macOS 13+、异常显卡降级实测 |
| 2 | ACP（握手/流式/权限/取消/list/load/resume/close/用量） | 待做 | 2 个真实 ACP Agent 能力矩阵与用量实测（8.4 #3） |
| 3 | MCP 建任务（默认关闭/开启/作用域） | 待做 | 真实 Agent 调 MCP 兼容性 |
| 4 | 插件宿主 + 三源（mock 服务） | 待做 | 真实账号；禅道 REST 版本与鉴权假设 |
| 5 | 厂商会话回放导入（暂存/原子替换/幂等/截断） | 待做 | 真实 Agent 回放时长/上限/续聊 |
| 6 | 签名 / 更新（未签名 NSIS + 本地更新源） | 待做 | Windows 签名证书、Apple 公证、真实 staging、macOS |

## 阻塞 / 待用户确认

- 插件 SDK 许可证与独立仓库归属（M0 汇报时确认；建议 Apache-2.0、V1 暂留 monorepo）。
- 真实 2 个 ACP Agent、禅道/飞书多维表格/GitHub Issues 测试账号、Windows 签名证书、Apple Developer ID + 公证、macOS 13+ 机器（不阻塞 M0–M5 的 mock 主线）。
