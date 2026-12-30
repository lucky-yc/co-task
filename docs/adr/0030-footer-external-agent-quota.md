# ADR-0030：首页/设置共享底部状态栏展示外部智能体额度

- 状态：已实现（2026-12-30；分支 `feat/home-footer-agent-quota`；基于 `main` `11d124c`）
- 相关：ADR-0024（共享底部状态栏）、ADR-0025、ADR-0027、ADR-0028、`docs/privacy.md`、`docs/user-guide.md`、`tests/e2e/specs/settings.spec.ts`、`tests/e2e/specs/m8-external-agents.spec.ts`

## 背景

首页与设置页共享的底部状态栏原本展示“本地工作区 · 无云端同步”。用户要求：

1. 删除“本地工作区 · 无云端同步”；
2. 在该区域展示外部智能体的图标、名称与剩余额度百分比；
3. 鼠标悬浮时以小卡片展示图标、名称、总积分、剩余积分，积分单位以厂商单位为主；
4. 仅在「设置 → 外部智能体」中启用时展示。

## 决策

### 1. 真实额度来源（Qoder CN / WorkBuddy）与 Doubao 诚实降级

- **Qoder CN**：主进程通过既有 CLI 启动器以 argv-only、无 shell 方式运行 `[...launcher.args, '--sdk']`，发送 `daemon.initialize`（协议版本 2、`capabilities: ['multi_session_v2']`、`auth: { type: 'qodercli' }`）后调用 `daemon.get_usage_info`，解析 `userQuota` / `addOnQuota` / `orgResourcePackage`（或 `dedicatedResourcePackages`）的 `total`/`remaining`/`used` 汇总总积分、剩余积分与剩余百分比，单位归一化为 `Credits`；账号 ID、session 明细等一律丢弃。探测环境剔除 `*SDK_AUTH_PAYLOAD_FILE` 与 `*SDK_ACCESS_TOKEN`，不读取/复制 `.auth/` 凭据文件，沿用 CLI 自身登录态；12 秒超时、stdout 256KB 上限、退出/超时清理进程树，错误仅按错误码映射为固定中文提示。
- **WorkBuddy**：主进程在内存中读取既有认证目录内 `.info`（`resolveWorkBuddyCredentialPaths`，≤256KB）的 `auth.accessToken`/`auth.domain` 与 `account.uid`，仅允许 `www.workbuddy.cn` / `www.codebuddy.cn`，向 `https://<domain>/billing/meter/get-user-resource-summary` 发送只读 `POST {}`（8 秒超时、拒绝重定向、响应 ≤512KB），以 `TotalCredits` 为剩余积分、`CreditGroups[].CycleTotalCapacity`（缺失时回退 `Packages`）汇总总积分，单位 `积分`；令牌/UID 不写日志、不落库、不出现在 IPC 返回中，DNS/域名白名单之外直接拒绝；401/403 映射为重新登录提示。
- **Doubao**：当前 CLI 未提供可用额度接口，返回 `status: 'unavailable'` 与原因“豆包 CLI 暂未提供额度查询接口”，底部如实显示 `—` 与虚线额度轨，不伪造数字。
- 新增 `ExternalAgentQuotaDto` 严格契约与主窗口限定 IPC `external-agents:get-quotas`（输入 `undefined`），仅对已启用且已安装（`installed`/`needs_login`/`ready`）的提供方查询；未登录直接返回“请先登录”原因而不启动探测；服务内按提供方 60 秒缓存并合并并发查询，状态变更（启用/停用、检测、登录/退出等）时清空缓存。E2E 模式下 WorkBuddy 仅在配置本地回环 `COTASK_WORKBUDDY_QUOTA_URL` 时访问本地夹具，否则跳过外网请求。

### 2. 底部额度簇与悬浮卡片

- `AppStatusBar` 删除“本地工作区 · 无云端同步”文本与分隔符，改为在数据库状态后渲染 `ExternalAgentQuotaCluster`：仅显示 `enabled && status !== 'not_installed' && status !== 'unsupported'` 的外部智能体，无此类条目时该区域整体隐藏（不留空分隔线）。首页与设置页继续共享同一组件与数据源。
- 每个额度条目为紧凑按钮：16px 厂商图标（`AgentLogo` 新增 `xs` 尺寸）、名称、等宽数字剩余百分比，底部 2px 发丝额度轨按剩余比例填充并以语义色区分（≥30% 绿、10–30% 琥珀、<10% 红、未知虚线灰）；悬停或键盘聚焦时通过 Portal 在条目上方显示 272px 宽小卡片（`role="tooltip"`，`overflow` 不受 footer 裁剪，左右按视口夹取，支持点击固定/再次点击或 Esc 关闭、外部点击取消固定；`prefers-reduced-motion` 关闭动画），卡片展示图标、名称、厂商单位胶囊、剩余额度进度轨与详细百分比、总积分与剩余积分两行账本、不可用原因或“厂商额度 / 更新于 HH:mm”。首次查询未返回时显示 `…` 与“正在读取额度…”避免误报不可用。
- 前端通过 `window.api.externalAgents.list()` + `getQuotas()` 合并数据，监听 `workspace.onChanged` 的 `agents` 作用域、窗口聚焦/可见性与 120 秒轮询刷新；纯展示映射抽到 `lib/agentQuota.ts`。

### 3. 测试与文档

- 单元/契约：`apps/desktop/test/external-agents/quota.test.ts`（Qoder/WorkBuddy 解析、SDK 假进程协议、环境剔除、错误映射、超时清理、域名白名单、令牌不泄漏、Doubao 降级）、`quota-service.test.ts`（启用过滤、缓存 TTL、停用/启用）、`apps/desktop/test/renderer-agent-quota.test.ts`、`packages/core/test/collaboration-contracts.test.ts`、`tests/security/test/ipc-foundation.test.ts`。
- E2E：`m8-external-agents.spec.ts` 新增首页底部额度条目、悬浮卡片（总积分/剩余积分/厂商单位）与停用后隐藏用例；Qoder mock fixture 增加 `--sdk` 协议响应；`settings.spec.ts` 移除旧“本地工作区”文案断言。
- 文档：`docs/privacy.md` 增补额度快照数据向量与凭据处理说明；`docs/user-guide.md`、`docs/项目方案书.md` 更新底部状态栏描述。本机真机已验证 Qoder CN 与 WorkBuddy 额度接口可用；Doubao 未提供额度接口，真实界面在仅有 Doubao 时显示不可用原因；视觉基线未在本分支刷新（底部文案与新增额度条目导致既有截图 footer 差异，沿用既有基线漂移说明）。

## 影响与权衡

- **真实数据优先且诚实降级**：Qoder/WorkBuddy 展示真实厂商额度；Doubao 暂不可查询时不伪造百分比/积分。
- **凭据边界变化**：WorkBuddy 额度查询需要在主进程读取 `.info` 中的访问令牌并请求官方账单接口；仅用于只读额度汇总，不持久化、不写日志、不回传渲染层，详见 `docs/privacy.md`。
- **性能**：Qoder SDK 冷启动实测约 7.6 秒，WorkBuddy 约 0.35 秒；主进程 60 秒缓存与并发合并，界面先显示 `…` 占位后更新，不阻塞页面渲染。
