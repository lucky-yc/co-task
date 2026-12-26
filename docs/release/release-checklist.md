# CoTast 发布检查表（M7 / RC 门槛）

- 评估日期：2026-12-26
- 版本/分支：0.0.1，`feat/m7-bridge-loopback`（M7 后补验；`milestone-m7` tag 保持原位未移动）
- 依据：方案书 §8.4 / §7.2、批准计划 M7 门禁、`docs/plan/m7-acceptance-matrix.md`、ADR-0015
- **总体结论：未通过，不可发布；不打 `v1.0.0-rc.1`。** 允许按计划打「带缺口里程碑」tag `milestone-m7`（已打并保持不动）；M7 后补验（ADR-0015）关闭「打包应用内 bridge→主进程 RPC 回环」缺口，仍余真实 Agent/账号/签名/公证/macOS/staging/升级安装/性能/崩溃率缺口；下一步由用户决定补齐外部输入或明确接受缺口。

## 1. 发布门槛核对

| # | 检查项 | 证据 | 结果 |
|---|---|---|---|
| 1 | §8.4 #1 引导与免配置任务管理 | `tests/e2e/specs/m7-onboarding.spec.ts`、`m3-capture.spec.ts` | 通过（本机/mock；真实安装包见 #11） |
| 2 | §8.4 #2 手动/一句话/LLM/降级与三处一致 | `m7-acceptance-matrix.spec.ts`、`m3-capture.spec.ts`、`m3-widget.spec.ts` | 通过（本机/mock LLM） |
| 3 | §8.4 #3 至少 2 个真实 ACP Agent 全链路 | mock `collaboration.spec.ts`、`m7-acceptance-matrix.spec.ts`、`m5-sessions-usage.spec.ts`、单测 | **未通过**：仅有 mock ACP Agent 与单测，2 个真实 Agent 未联调 |
| 4 | §8.4 #4 权限四档、工作区外与符号链接、会话级授权 | `path-guard`/`policy-redact`/`session-manager`/`collaboration` 测试 | 通过（本机/mock） |
| 5 | §8.4 #5 主动建任务默认关闭、按设备开启、审计撤销、工作区隔离 | `collaboration.spec.ts`、`proactive.test.ts`、`collaboration-security.test.ts`、`mcp-bridge.test.ts` | 通过（本机/mock） |
| 6 | §8.4 #6 三内置源（mock）同步/去重/映射/转任务/错误 | `m4-sources.spec.ts`、三插件单测、inbox/sources 单测、plugins 冒烟 17/17 | 通过（mock 服务，符合条款）；真实账号兼容性未验证 |
| 7 | §8.4 #7 厂商会话同步默认不导入/显式多选/幂等/续聊/能力降级/副本隔离 | `m5-sessions-usage.spec.ts`、`session-sync-service.test.ts`、`session-import-projection.test.ts` | 通过（本机/mock） |
| 8 | §8.4 #8 用量采集/未上报/覆盖率/分币种/筛选 CSV/清空隔离 | `m5-sessions-usage.spec.ts`、`usage-service.test.ts`、`session-usage-security.test.ts` | 通过（本机/mock） |
| 9 | §8.4 #9 透明待办窗全部交互与多显示器位置恢复 | `m3-widget.spec.ts`、`prototype.spec.ts`、`widget-geometry.test.ts`、widget 冒烟 16/16 | 通过（本机 Win11；真实多屏/macOS 未验证） |
| 10 | §8.4 #10 设置页仅外观、主题/配色/重启/双窗一致 | `appearance.spec.ts`、`m7-onboarding.spec.ts`、对比度脚本、视觉基线 11 项 | 通过（本机 Win11） |
| 11 | §8.4 #11 已签名安装包、可自动更新 staging、无 Node/CSP/IPC/凭据/脱敏/净化/统计不暴露 MCP | 安全测试 12 文件 80 项通过；未签名 NSIS + 本地回环 feed 发布冒烟 17/17（重新打包 `v0.0.1-r8`/`v0.0.2-r7`，含打包应用内 bridge→主进程 RPC 回环与无效 token 401，ADR-0015） | **未通过**：Authenticode、Apple 签名/公证/macOS 13+、staging 自动更新与升级安装/卸载未验证 |
| 12 | §8.4 #11 渲染进程无 Node、CSP、IPC 来源校验、凭据加密、日志脱敏、导入净化、统计不暴露 MCP | 安全套件 + `appearance.spec.ts` 隔离断言 | 通过（自动测试范围内） |
| 13 | 无 P0/P1 安全问题 | 安全 80 项 + M7 新增面审计（主窗口通道限定、widget 拒绝、无 shell 命令解析、限长、zod 校验）+ 补验审计（bridge 冒烟钩子仅打包态 CLI 绝对路径、用户目录隔离、瞬态令牌不落日志/证据） | 通过（无外部渗透测试） |
| 14 | 核心页面键盘可达且自动对比度通过 | `corepack pnpm check:contrast` 通过；无 DOM 焦点遍历自动化 | **部分**：对比度通过，键盘可达性缺自动化证据 |
| 15 | §7.2 性能全部达标或有经评审的差距说明 | 见下方性能核对与 `m7-acceptance-matrix.md` §2 | **未关闭**：见下方差距 |
| 16 | Beta 崩溃自由会话 ≥99.5% | 无遥测/样本 | **未验证** |
| 17 | 用户/安装/隐私/SDK 文档 | `docs/user-guide.md`、`docs/install.md`、`docs/privacy.md`、`docs/sdk.md`、`docs/release/signing-runbook.md` | 已提供 |
| 18 | 证据归档与 mock/真实口径 | `docs/plan/m7-acceptance-matrix.md`、`docs/plan/status.md`、`docs/evidence/m0/` | 已记录（区分 mock/真实、Win/macOS 未验证） |
| 19 | 仓库无证书/私钥/密码/`.env` 凭据 | `.gitignore` 忽略证书/密钥/`.env`；提交前检查 | 通过（提交内容不含证书/私钥/凭据/`.env`） |
| 20 | 发布检查表签署 | 本表 | **未签署通过**（缺口未关闭） |

## 2. §7.2 性能核对（最终复跑 2026-12-26）

- 达标：冷启动 1826ms（≤3.0s）、热启动 1043ms（≤1.5s）、待办窗启动首次显示 40ms、缓存切换中位数 1.12ms（≤150ms）、单批写 10 事件 3.15ms（≤10ms）、2,000 条回放 DB 事务 293.11ms / 投影重建 61.76ms、100k 用量 30 天聚合中位数 257.8ms（≤300ms，单次最大 335ms）。
- **未关闭差距**：待办窗空闲未创建中位数 569ms（目标 ≤500ms，样本 486–616ms）；空闲内存严格 workingSetSize 作用域 682.28MB / 全进程 1548.46MB 超 350MB（privateBytes 作用域 207.3MB 仅辅助口径，不等于 RSS）；2,000 条回放导入 UI 不阻塞无 E2E 计时（主进程同步事务约 0.28s）；ACP 更新→界面与 10k 事件滚动无基准/未优化。
- 未验证：Beta 崩溃自由会话率 ≥99.5%。

## 3. 签字

| 角色 | 结论 | 备注 |
|---|---|---|
| 项目经理（本表维护） | 记录为「带缺口里程碑，不通过发布」 | 需用户提供真实 Agent/账号/签名证书/macOS 等外部输入，或明确接受缺口 |
| 测试工程师复跑 | 安全 12/80；`verify`（vitest 81 文件 648 项、契约 2 文件 8 项）、冒烟 6/6（release 17/17，重新打包 r8/r7）复跑通过；此前后续 M7 全量门禁 DB/视觉 11/11/E2E 29/29/性能结果见 `docs/plan/status.md`「M7 验证记录」与「M7 后补验」；本次补验未重跑 DB/视觉/E2E/性能（改动仅打包态冒烟开关、运行时探针与冒烟脚本） | 未有真实环境输入；性能未关闭差距保留 |
| 代码审查员 | M7 审查无 P0/P1，P2 5 项关闭（ADR-0014「审查与关闭」） | 不替代发布签署 |
| 代码审查员（M7 后补验） | 无 P0/P1/P2 阻断；P3 5 项全部关闭（ADR-0015「审查与关闭」） | 仅覆盖打包回环冒烟补验；不替代发布签署 |

> 只有第 3、11、15、16 项缺口关闭或用户明确书面接受并更新本表、所有复选框通过后，才可创建 `v1.0.0-rc.1` tag。当前禁止打 RC。
