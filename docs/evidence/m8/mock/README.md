# M8 Mock 与自动化证据索引

- 日期：2026-12-26
- 范围：Qoder CN 外部智能体（M8.1/M8.2）与禅道 v1 只读数据源（M8.3）的单元、契约、安全、E2E、视觉与 mock 服务测试。真实环境结果见 `docs/evidence/m8/real/qodercn.md`、`docs/evidence/m8/real/zentao.md`（mock 与真实分开登记）。
- 环境：Windows 11，Node 24.16.0，pnpm 12.30.1，Electron 45.8.2，Vitest 5.1.2，Playwright；视觉基线为 Win32。
- 测试确定性：E2E 通过 `COTASK_DISABLE_EXTERNAL_AGENTS_STARTUP=1` 禁用宿主机已安装 Qoder CN 的启动检测（`tests/e2e/specs/support/launch.ts`），外部智能体用例使用隔离 `PATH` 与 `tests/e2e/specs/support/qoder-fixture.ts` 生成受控 npm 前缀/CLI 夹具；禅道用例使用本地回环 mock 服务。

## 1. Qoder CN 检测、更新、ACP（mock/单测）

| 覆盖点 | 测试文件 | 关键用例 |
|---|---|---|
| 启动器探测、版本/登录状态解析、优先级、npm shim 严格解析与伪造拒绝、POSIX 原生候选 `--help` 校验、探测 cwd 不可用失败关闭且不派生进程、无 shell、环境净化、受控缓存 cwd、超时/输出上限/进程树清理、安装指引注册表 | `apps/desktop/test/external-agents/qodercn.test.ts`（15 项） | `resolves the npm shim strictly...`、`treats forged or non-template npm shims as unsupported and never falls back to a shell`、`prefers manual override, then QODERCN_CLI_BIN, then native executables over npm shims`、`requires --help validation for POSIX native candidates and skips rejected executables`、`fails closed without spawning when the probe working directory is unavailable`、`degrades status/version probe failures without throwing and parses only logged_in`、`not_installed`、`runs probes with a sanitized environment, output caps and a timeout`、`runs probes in an explicit or app cache cwd and never in the process cwd`、`exposes the single qoder-cn registry entry with install guidance` |
| 启动更新检查 semver 比较（含预发布数值/标识符比较）、只读 GET、非 npm `unknown`、失败/畸形/超时映射、从不执行更新/安装 | `apps/desktop/test/external-agents/qodercn.test.ts` | `compares semver and reports available updates with a read-only registry GET`（含 `beta.10 > beta.2`、`beta.1 < beta.alpha` 等）、`returns unknown for non-npm installs without network access`、`maps invalid versions, HTTP errors, malformed bodies, timeouts and network errors to check_failed` |
| ACP spawn 参数（exe 与 node+JS）、只追加 `--acp`、不传 `--yolo`、权限计划与 `qodercn login` 提示 | `apps/desktop/test/external-agents/qodercn.test.ts` | `builds argv-only spawn specs with --acp and never passes yolo/dangerous flags`、`plans permissions without claiming a read-only sandbox and hints at qodercn login` |
| 服务层列表/持久化/脱敏、冷却与单飞、未登录、手动路径覆盖/重置、启用开关、更新提示、ACP 验证与认证提示、启动异步检查、实例重载、受控探测缓存 cwd、检测异常降级 `unsupported`、detect/checkUpdates/verify 并发写入合并最新记录并丢弃过期结果 | `apps/desktop/test/external-agents/external-agent-service.test.ts` | 16 个用例（含 `lists the default qoder-cn entry and persists detection without leaking account values`、`verifies ACP readiness through probeAgent and maps auth failures to a login hint`、`passes the configured probe cache cwd and records detection exceptions as unsupported without a launcher`、`reloads persisted state into a new service instance`、`ignores a stale in-flight detection after the executable path override changes`、`preserves a disable toggle made while a detection is in flight`、`preserves enablement changes made during an update check`、`discards stale update results after the executable path changes mid-check`、`discards a stale ACP verification result after the path changes during the probe`、`does not re-enable an agent disabled while ACP verification is running`） |
| 外部智能体启动/探测 preflight（缺失/停用/不支持/未安装/未登录/启动文件缺失）给出可操作中文指引，登录提示指向 `qodercn login` 与设置页，未知外部 ID 不硬编码登录命令 | `apps/desktop/test/external-agents/preflight.test.ts` | 2 个用例（`returns actionable Chinese guidance pointing to external agent settings`、`accepts a ready native or node launcher whose files exist`）；`apps/desktop/test/collaboration/session-manager.test.ts` 覆盖启动/探测/恢复/继续阻断与提示仅作用于 `external:qoder-cn`（含 recover/continue 401 认证提示回归） |
| 外部智能体工作区目录名净化（路径分隔符与 `.`/`..` 编码） | `apps/desktop/test/external-agents/agent-workspace.test.ts` | 2 个用例 |
| ACP `elicitation/create` 表单能力仅在有处理器时声明、默认安全拒绝；Qoder 风格 models/configOptions 规范化 | `packages/acp-host/test/elicitation-models.test.ts` | 4 个用例（含 `advertises form elicitation only when a handler is supplied...`、`stays compatible without an elicitation handler by declining and not advertising`） |
| mock ACP Agent 完整协议/能力 profile/工具/权限/取消/恢复/未知更新/空模型等 fixture 支撑 | `tests/mock-acp-agent/test/*.test.mjs` | 5 文件模型/协议/触发/会话同步/提示词测试（覆盖 initialize 能力矩阵、权限允许/拒绝/未知结果、取消、`session/resume`、未知 vendor update 透传、elicitation 客户端能力分支） |
| E2E：外部智能体页签与 ACP 验证 | `tests/e2e/specs/m8-external-agents.spec.ts` | 4 项：未安装安装指引且不自动安装；不受支持启动器拒绝与恢复自动检测；未登录提示 `qodercn login` 且不回显账号；已安装更新提示/重新检测/启用开关/验证 ACP/路径覆盖/旧智能体页签回归（断言调用参数含 `--acp`，不含 `update`/`install`/`--yolo`） |
| 视觉：外部智能体浅色/深色 | `tests/e2e/specs/m8-visual.spec.ts` | 2 张基线：`tests/e2e/specs/m8-visual.spec.ts-snapshots/external-agents-{light,dark}-visual-win32.png` |

## 2. 禅道 v1 只读、登录与出网守卫（mock/单测/安全）

| 覆盖点 | 测试文件 | 关键用例 |
|---|---|---|
| v1 清单（readOnly v0.2.0、执行 ID、`$config.baseUrl`）、baseUrl 规范化与拒绝、执行 ID 校验、轻量 GET 测试连接、分页/GET-only 拉取/字段规范化、响应 `limit` 分页判定、确定性、页码/增量过滤、schema_mismatch、401/403/429 映射、出网守卫、取消信号转发 | `packages/plugins/zentao/test/zentao.test.ts` | 14 个用例（含 `exposes a valid read-only v0.2.0 manifest...`、`normalizes baseUrl to {siteRoot}/api.php/v1 and rejects unsafe forms`、`pages through execution tasks via GET only and normalizes fields`、`uses the response limit when deciding whether more pages exist`、`filters by since client-side in incremental mode (strictly greater)`、`goes through the egress guard (loopback blocked without the test-only flag)`；403 映射 `auth_expired` 与执行查看权限提示） |
| 受控登录仅一次精确 POST `/tokens`、仅加密 Token 落安全存储、回环显式开关、非法输入零网络、固定中文错误不回显上游、畸形/超长响应拒绝、重定向拒绝、安全存储不可用失败关闭 | `apps/desktop/test/inbox/zentao-auth.test.ts` | 7 个用例 |
| 插件 worker GET-only 硬守卫：仅显式登记的禅道进入 GET-only 集合；强制 `readOnlyOnly`、忽略请求覆盖、任意非 GET 在到达 mock 服务前被拒；worker 路径飞书 POST 鉴权/检索保持可用（`manifest.readOnly` 仅表示无外部写回） | `apps/desktop/test/plugins/plugin-read-only.test.ts` | 3 个用例（`forces readOnlyOnly from the manifest flag and ignores request-supplied overrides`、`blocks every non-GET request from a read-only plugin before it reaches the mock server`、`keeps Feishu POST auth and records search working through worker host options`；`isGetOnlyPlugin` 显式集合断言） |
| M8 安全：所有非 GET 方法返回 `read_only_violation` 且零触达服务端；在 DNS/白名单前拒绝非 GET；登录通道拒绝重定向；`allowPrivateNetwork` 仅 RFC1918 且不含回环/元数据/链路本地/CGNAT/保留/组播/ULA；URL 字面量与 DNS 应答矩阵；重定向逐跳复验拒绝元数据 | `tests/security/test/egress-m8.test.ts` | 7 个用例 |
| 既有出网守卫回归（回环显式、私网/元数据拦截、DNS 钉选/重解析、同源重定向、跨源凭据头拒绝/剥离、worker 环境白名单与错误脱敏） | `tests/security/test/sources-security.test.ts` | 8 个用例（含 `blocks loopback by default and allows it only with explicit allowLoopback`、`still blocks private, link-local, metadata and reserved ranges when allowLoopback is enabled`、`keeps authorization on same-origin hops, rejects auth-header cross-origin hops, and strips other headers`） |
| 禅道 mock 服务：mock 凭据换 Token/拒绝非法、审计仅方法+路径、7 条 v1 任务/对象指派人与 ISO 时间、分页、401/429/schema 破坏、业务路径非 GET 405 且状态不变、确定性变更 | `tests/mock-services/test/zentao.test.mjs` | 9 个用例 |
| 源同步服务/转任务回归（外部内容标记、来源关联、幂等、增量、错误恢复等）；非密钥缺省保存仅限禅道、飞书缺密钥拒绝 | `apps/desktop/test/inbox/sources-service.test.ts`（13 项，含 `only allows saving without a secret for ZenTao password-login setup`）、`apps/desktop/test/inbox/inbox-convert.test.ts`、`tests/mock-services/test/{control,cli}.test.mjs` | 既有与扩展用例 |
| E2E：禅道登录换 Token→只读同步→转任务，审计仅 `POST /tokens` + `GET tasks`，数据目录扫描无明文密码/Token | `tests/e2e/specs/m8-zentao.spec.ts` | `要求账号登录换 Token、只读同步、转任务，审计仅 POST /tokens 与 GET tasks 且无明文凭据`（二次增量同步获取 0/新增 0/去重 0；`sourceRef` 保留） |
| E2E：粘贴 API Token 保存且不触发登录接口，出网策略默认仅回环 | `tests/e2e/specs/m8-zentao.spec.ts` | `支持粘贴 API Token 保存且不触发登录接口，出网策略默认仅回环` |
| 视觉：禅道 v1 配置浅色/深色（HTTP 告警、私网/回环选项、凭据不回显） | `tests/e2e/specs/m8-visual.spec.ts` | 2 张基线：`tests/e2e/specs/m8-visual.spec.ts-snapshots/zentao-config-{light,dark}-visual-win32.png` |

## 3. 约束与未覆盖声明

- mock/自动化证明：Qoder CN 检测/更新/ACP 参数与服务行为、外部智能体 preflight 指引、禅道 GET-only 守卫与登录路径白名单、worker 路径飞书 POST 兼容性、`allowPrivateNetwork` 地址矩阵、凭据不落日志/错误/SQLite 明文/渲染状态/数据目录、UI 交互与视觉基线。
- 守卫边界：GET-only 仅作用于显式登记的禅道插件，覆盖插件 `ctx.fetch` 出网路径，不宣称对恶意插件代码构成完整 Node 沙箱（当前仅内置受信任插件）；飞书因鉴权/检索需要 POST，不在 GET-only 集合内。
- 已接受限制：桌面不提供 `elicitation/create` 表单 UI、不注册处理器并默认安全拒绝，不声明表单能力；真实 Qoder 若依赖表单 elicitation 的流程未验证（ADR-0021）。
- mock/自动化不证明：真实 Qoder CN 在线更新服务可用性、真实 Qoder 账号模型/elicitation 表单行为、真实禅道更多执行/分页与令牌过期行为；相关真实结果与限制见 `docs/evidence/m8/real/`。
- 分支最终自动门禁（2026-12-26，复审修复后复跑）：`pnpm verify`（89 文件 715 项 + 契约 8 项 + 构建）、`test:db` 通过、`test:security` 13 文件 87 项、`test:e2e` 39/39（4.2m）、`test:visual` 15/15（33.2s）；主线合并 `main`（`d221aa1`）后复跑同样全部通过：`pnpm verify`（89 文件 715 项 + 契约 8 项 + 构建）、`test:db` 通过、`test:security` 13 文件 87 项、`test:e2e` 39/39（4.2m）、`test:visual` 15/15（33.1s）；日志索引见 `docs/plan/m8-verification-matrix.md` §3 与 `docs/plan/status.md`。WorkBuddy/CodeBuddy 与自定义智能体未实现。
