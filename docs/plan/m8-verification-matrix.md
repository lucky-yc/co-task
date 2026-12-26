# M8 验证与验收矩阵（模板；2026-12-26 建立）

- 范围：M8 紧急任务——Qoder CN 外部智能体（检测/安装指引/只读更新提示/真实 ACP）与禅道 REST API v1 只读数据源（受控登录换 Token、GET-only 硬守卫、`allowPrivateNetwork`）。
- 约束：仅调试只读接口；除用户显式点击 `POST {apiBase}/tokens` 外不访问任何创建、修改、删除类接口；凭据不写入任何文件/日志/证据。
- 结论口径：`通过（本机/mock）`、`部分`、`未验证`、`阻塞`。**WorkBuddy/CodeBuddy 与自定义智能体未实现**；不移动 `milestone-*` 标签，不宣称 RC/可发布；§8.4 #3 仅记录 Qoder CN 真机结果，不判定达标。
- 环境：Windows 11，Node 24.16.0，pnpm 12.30.1，Electron 45.8.2；本机 `qodercn 1.2.6`（npm 全局，包 `@qodercn-ai/qoderclicn`）。

## 1. 功能验收

| 编号 | 验收要点 | 证据（mock / 自动化） | 真实证据 | 状态与缺口 |
|---|---|---|---|---|
| M8-1 | Qoder CN 自动发现、版本与登录状态、安装指引、更新只读提示、启用/路径覆盖/验证 | 待填（M8.1 测试） | `docs/evidence/m8/real/qodercn.md`（待填） | 待验证 |
| M8-2 | Qoder CN 真实 ACP：握手/能力/新会话/流式/权限/取消/恢复/认证错误 | 待填（M8.2 mock ACP + 单测） | 待填 | 待验证 |
| M8-3 | 禅道 v1 只读任务同步、受控登录换 Token、GET-only 守卫、私网放行、UI | 待填（M8.3 单测/契约/安全/E2E） | `docs/evidence/m8/real/zentao.md`（待填；只读审计） | 待验证 |
| M8-4 | 外部智能体页签、旧智能体页回归、Inbox 禅道配置与 HTTP 警告 | 待填（E2E/视觉） | — | 待验证 |

## 2. 安全验收

| 项 | 要求 | 证据 | 状态 |
|---|---|---|---|
| S-1 | 插件宿主只允许 GET；任意非 GET 被拒且 mock 零触达 | 待填 | 待验证 |
| S-2 | `allowPrivateNetwork` 默认关闭；仅 RFC1918；回环独立；链路本地/元数据/保留/组播永拒；DNS 钉选/重定向复验；跨源认证重定向拒绝；TLS 不跳过 | 待填 | 待验证 |
| S-3 | 禅道登录仅精确 `/api.php/v1/tokens`；密码/Token 不进日志、错误、IPC 返回值、SQLite 明文、渲染状态、证据 | 待填 | 待验证 |
| S-4 | 外部智能体探测无 shell、敏感环境剥离、输出上限/超时/进程树清理、路径越界伪造拒绝 | 待填 | 待验证 |
| S-5 | ACP 不注入 `--yolo`，不读取 `.auth/`，认证错误脱敏中文提示 | 待填 | 待验证 |

## 3. 自动验证记录

- 待填（每次合并前 `pnpm verify`、`test:db`、`test:security`、`test:e2e`、`test:visual` 结果）。

## 4. 真实与缺口记录

- 待填（Qoder CN 真机矩阵、禅道真实只读联调或阻塞原因、WorkBuddy/自定义智能体暂缓说明）。
