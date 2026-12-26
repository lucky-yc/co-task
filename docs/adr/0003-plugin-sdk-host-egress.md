# ADR-0003: 插件 SDK、宿主隔离与出网代理

- 状态：Accepted
- 日期：2026-12-25
- 相关：方案书 §4.4、§11 决策 2/8；WBS E5

## 背景

外部数据源（禅道、飞书多维表格、GitHub Issues 及未来第三方）存在 API/鉴权差异与供应链风险。需求方已决策：首批内置三源；开放插件 SDK（类型、清单规范、示例插件、契约测试），客户端核心保持闭源。

## 决策

1. 契约按方案书 §4.4.1：`DataSourcePlugin`（`manifest`、`testConnection`、`pull`、可选 `getItem`）；`PluginManifest`（id/name/version/apiVersion/entry/poll/permissions/configSchema）；`PluginContext` 注入已校验配置、按需解密凭据、白名单 `http` 客户端、脱敏 logger、`AbortSignal` 与限流信号。
2. 所有数据源（含内置）运行在 `plugin-host` utilityProcess；插件不直接持有网络库、不访问 DB/任意本地文件/Agent 凭据；每次调用默认 15 秒超时 + AbortSignal；插件崩溃不影响主窗口。
3. 出站代理：按清单 `permissions.network` 白名单（支持 `$config.baseUrl` 动态主机）；默认禁止回环、链路本地、云元数据地址（`169.254.169.254` 等）除非用户显式允许；阻止 DNS 重绑定与重定向越权；跨源重定向仅保留安全头白名单（`accept`、`accept-language`、`user-agent`、`content-type`），清除 authorization/cookie/proxy-authorization 及自定义 Token 头（ADR-0013）；限制响应体大小。
4. 凭据：配置表单由 `configSchema` 渲染，密钥字段用 `safeStorage` 异步 API 加密存入 `secrets` 表，仅注入对应插件调用；日志与错误统一脱敏（token/cookie/Authorization）。
5. 归一化 `InboxItem`：`id/sourceId/externalId/type/title/body/url/externalStatus/priority/assignees/labels/createdAt/updatedAt/fingerprint/raw`；去重键 `(sourceId, externalId, fingerprint)`；统一字段映射（标题/状态/负责人/截止时间/优先级/标签/正文/链接），未映射字段保留 `raw`；新增数据源不改 UI 或数据库结构。
6. 错误模型：`auth_expired` / `rate_limited` / `network` / `schema_mismatch` / `unknown`；可恢复横幅（检查设置/重试/暂停）；连续失败 5 次自动暂停并通知；指数退避 1/2/4/8…最长 60 分钟。
7. 内置三源（P0，只读）：禅道（`baseUrl` + token/账号，按 `lastEditedDate` 增量；REST 版本与鉴权在真实联调时固定适配层）、飞书多维表格（`app_id`/`app_secret` → `tenant_access_token` 约 2 小时缓存，`records/search`，`page_token`，20 次/秒限流，`/wiki/` 链接解析）、GitHub Issues（细粒度 PAT，`since` 增量、`ETag`/`Link` 分页，默认排除 PR）。
8. 开放插件 SDK：`packages/plugin-sdk` 按可对外发布标准整理（类型、清单 schema、示例插件、契约测试、限流/错误约定）；第三方插件安装/签名/审核、`.appplugin` 包与生产禁用未签名插件放 P1。SDK 许可证与独立仓库归属在 M0 汇报时请需求方确认（建议 Apache-2.0、V1 暂留 monorepo）。

## 后果

- 三源先以 `tests/mock-services` 做契约测试（首次/增量/分页/去重/401/429/结构异常）；真实账号与禅道版本假设不阻塞 M0–M5 主线，后续补验。
- `apiVersion` 不兼容时拒绝加载并提示升级应用或插件。
- 插件 SDK 对外发布前需确认许可证与仓库归属（已登记为待确认项）。

## 备选

- 插件在主进程内运行：崩溃与供应链风险大，否决。
- 插件自带网络库直连：无法做白名单/防重绑定/脱敏，否决。
- 每个数据源单独硬编码集成：破坏内置源同 SDK 走查与可替换性，否决。
