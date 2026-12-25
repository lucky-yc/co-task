# ADR-0010: M3 捕获与待办闭环、透明待办窗、系统集成与插件/导入契约冻结

- 状态：Accepted
- 日期：2026-12-25
- 相关：方案书 §3.2、§3.3、§4.3.2、§4.4.1、§4.5、§4.6、§8.2 M3、§8.4 #2/#9/#10；ADR-0002、ADR-0003、ADR-0004、ADR-0006、ADR-0009

## 背景

M3 需要把任务捕获与桌面常驻入口闭环：一句话建任务（LLM 与本地规则降级）、总览「需要我」与实时待办、透明待办窗（多入口、透明度、点击穿透与恢复、折叠、隐私、多屏恢复）、托盘/全局快捷键/通知/退出确认、ACP 会话同步能力封装，并在进入 M4 前冻结 plugin-sdk 与 session-import 的对外契约。外部真实 LLM 服务、真实 ACP Agent 与三源账号仍缺失，本阶段以本地 mock LLM 服务与 mock ACP Agent 驱动。

## 决策

1. **任务草稿契约与本地规则解析**
   - `packages/core/src/drafts.ts` 定义 `TASK_DRAFT_SOURCES`（`llm`/`fallback`）、`DRAFT_LLM_STATUSES`（`ok`/`failed`/`skipped`）、`TASK_CAPTURE_METHODS`（`manual`/`nl`/`widget`）、`TaskDraft`/`DraftParseInput`/`DraftParseOutput`/`DraftCreateTaskInput`/`DraftCreateTaskOutput` 及严格 zod schema；输入文本上限 2000 字符、标题 200、提示最多 20 条。IPC 新增 `draft:parse`、`draft:create-task`、`llm:get-status`，主进程做输入/输出校验。
   - 本地规则 `parseLocalDueAt` 支持相对日（今天/明天/后天）、星期/本周/下周/星期几、明确日期、中文「N 点/点半/半」、冒号/点时间与时段修饰（上午/下午/晚上等，下午/晚上 12 小时制自动 +12），按本地日历真实跨月/跨年计算，非法日期（如 2月30日）返回 `null` 并给提示；`matchProject` 只接受上下文里的项目，未知 `@项目` 记提示不落库且提示截断（项目名 ≤80、单条 ≤300、总数 ≤20）以满足 schema。`mergeLlmDraft` 对 LLM 输出再次按上下文过滤 `projectId`/`suggestedAgentId`、校验 `dueAt`，丢弃越权或非法字段并给提示。
   - 创建任务时写入捕获元数据：`sourceType`（`nl`/`manual`）、`createdBy`（`{type:'user', captureMethod}`）与 `sourceRef`（含 `captureMethod`、`draftId`、`llmSource`、`subtasks`）；`draft:create-task` 以工作区内的 `idempotencyKey` 幂等，重复提交返回既有任务。状态机新增 `reopen`（`done`/`canceled` → `todo`，清空 `acceptanceMethod`），供待办窗取消勾选恢复。

2. **LLM 草稿服务与降级/用量记录**
   - `apps/desktop/src/main/services/drafts/llm-client.ts` 仅从环境变量读取 `COTAST_LLM_BASE_URL`、`COTAST_LLM_API_KEY`、`COTAST_LLM_MODEL`、`COTAST_LLM_TIMEOUT_MS`（默认 4000ms，钳制 100–30000ms）；未在数据库中保存密钥，`llm:get-status` 只返回 `configured`/`provider`/`model`/`endpointHost`/`timeoutMs`。调用 OpenAI 兼容 `POST <baseUrl>/chat/completions`，`temperature: 0`，用户消息只含最小上下文（文本、当前时间、时区、项目 id/名称、智能体 id/名称/描述），不含工作区其他数据或密钥；请求由 `AbortController` 超时中止，错误信息不含密钥。
   - `DraftService` 在无配置、`mode: 'local'`、超时、HTTP 失败、响应非法或字段校验失败时一律回退为 `buildFallbackDraft`，返回的 `draft.source` 标记 `llm` 或 `fallback`、`llmMeta.status` 标记 `ok`/`failed`/`skipped` 与提示。每次解析（含跳过/失败）尝试写入 `usage_records`（`source:'app_llm'`、`kind:'llm_call'`、`purpose:'task_draft'`），记录失败不阻断草稿返回；token 缺失时记 `null` 而不伪造 0。

3. **总览、需要我与待办三处一致**
   - 渲染端 `store.ts` 在存在 `window.api` 时接入 `tasks`/`drafts`/`llm`/`workspace` 实时数据；总览一句话创建展示来源/降级提示（`data-testid="draft-source"`），确认草稿后调用 `draft:create-task` 并刷新任务；「需要我」队列合并权限请求、等你回复、待验收与待确认草稿；删除/关闭草稿不创建任务。无桥接环境保留 fixture 回退。
   - 待办数据同源：总览指标与桌面待办面板、任务看板、待办预览与待办窗均以主进程任务列表为准；`widget-live.ts` 提供共享 `sortTodoItems`/`todoItemsFromTasks`（`todo`/`waiting_user`/`done` 映射、`waitingUser`/`dueSoon` 标记，排序为待回复优先 > 今日到期/逾期优先 > 优先级，已完成置后），渲染端 `store.ts` 的 live 刷新/水合、fixture 回退、总览待办面板、待办预览与 `TodoWidget` 全部复用同一映射排序；写操作后广播 `workspace:changed`，主窗口与待办窗据此重新拉取，E2E 断言创建/完成/撤销后三处状态一致（§8.4 #2）。

4. **透明待办窗与多入口**
   - `widget-window.ts` 创建独立 `widget.html` 无边框透明置顶窗口（`skipTaskbar`、`alwaysOnTop('floating')`），默认 340×460，折叠胶囊 180×48；状态持久化在 `settings` 键 `widget.state`（`x/y/displayId/alpha/windowOpacity/folded/privacy/clickThrough/alwaysOnTop`）。`widget-geometry.ts` 负责 `alpha`/`windowOpacity` 钳制 20–100（默认 88/100）、按 `displayId` 与工作区恢复位置、断开显示器回退主屏右下（24/48 边距）、重叠/越界回到最近工作区。
   - 背景不透明度通过 CSS 变量影响卡片背景，文字保持不透明；低不透明度添加描边/阴影提升可读性；整窗不透明度可选 `win.setOpacity`（默认 100，仅作为高级开关）。隐私模式隐藏标题与详情，仅显示数量/掩码，主窗口与托盘仍可操作；隐私模式下完成待办的撤销条显示通用文案「已完成一项待办」，切换隐私或加载隐私状态时清空待撤销标题（`widget.tsx` 状态清理 + `TodoWidget` 兜底遮罩），不通过撤销条泄露标题；折叠为胶囊保留数量提示与展开按钮。
   - 点击穿透用 `win.setIgnoreMouseEvents(true, { forward: true })` 并注册恢复快捷键（`CommandOrControl+Alt+P`，失败回退 `Alt+Shift+P`）；关闭穿透/折叠/退出时取消注册。启动时注册快速捕获全局快捷键（`CommandOrControl+Shift+Space`，失败回退 `Alt+Shift+Space`、`CommandOrControl+Alt+Space`）并显示托盘；快捷键注册失败只记录日志不阻断启动。
   - 多入口：总览一句话捕获、任务页 `Ctrl/Cmd+N` 新建任务、托盘「快速捕获/新建任务」、全局快速捕获快捷键、待办窗内快速添加与勾选完成/撤销、待办窗点击条目打开主窗口任务详情；待办窗捕获使用 `captureMethod: 'widget'` 与独立幂等键。待办窗渲染在无桥接时保留 fixture 回退，桥接可用时只展示来自主进程的任务（`todo`/`waiting_user`/`done` 且隐藏执行中状态）。

5. **托盘、通知与退出确认**
   - `tray-menu.ts` 生成菜单模型：显示主窗口、显示/隐藏待办窗、折叠/展开、开启/恢复点击穿透、快速捕获、新建任务、退出；`tray.ts` 在非 macOS 单击/双击托盘显示主窗口，待办窗状态变化后刷新菜单。`app-shortcuts.ts` 封装候选加速键注册/回退/释放与处理异常隔离。
   - `notification-service.ts` 对会话通知做本地化与脱敏：仅含任务/会话标题与通用文案，不写入原始提示词；去除控制字符并限制标题/正文长度；`targetRoute` 仅允许单前导斜杠相对路由。通知落库 `notifications` 表（`createNotificationService` 隔离持久化与系统通知失败）；会话进入等待授权/等待回复/等待验收/异常时写入，系统通知点击后显示主窗口并跳转路由。`quit-guard.ts` 在仍有 Agent 运行时通过主窗口确认框阻止退出（并发请求忽略、取消后允许重试），退出时销毁待办窗与托盘/快捷键并释放会话。

6. **ACP 会话同步方法封装**
   - `packages/acp-host/src/session-sync.ts` 新增能力驱动的 `AcpSessionSync`：从 initialize 快照的 `sessionCapabilities.list`/`resume`/`close` 与 `loadSession` 推导支持矩阵与路径（`list-load`/`manual-load`/`manual-resume`/`context-pack`）；`listSessions`/`loadSession`/`resumeSession`/`closeSession` 在能力缺失时抛 `AcpHostError('unsupported_capability')` 且不发起协议请求，close 在声明不支持时跳过。默认超时 15 秒（调用方可覆写），`listAllSessions` 分页上限 20 页/500 条并防游标循环；`openSession` 按 `prefer` 与能力选择 `load`/`resume`。本阶段只提供宿主 API 与单测，桌面会话中心/导入流程在 M4/M5 接入。

7. **plugin-sdk 与 session-import 契约冻结**
   - plugin-sdk v1（ADR-0003 对齐 §4.4.1）：`apiVersion: 1`，manifest 严格校验 `entry`/`poll{minIntervalSec,defaultIntervalSec}`/`permissions{network,secrets}`/`configSchema`（string/number/boolean，secret 属性与 `permissions.secrets` 必须完全一致）；运行时要求 `testConnection`/`pull`，可选 `getItem`，每次调用注入新的 `AbortSignal` 与 15 秒超时，`PullResult` 可带 `rateLimit` 并由宿主校验；三内置适配器全部迁移并提供 `testConnection`，且所有 `ctx.fetch` 请求显式传递 `signal: ctx.signal`，飞书适配器在获取 tenant token 后、发起 records 请求前检查 `ctx.signal.aborted` 并停止后续请求；新增契约测试锁定 manifest/插件方法。
   - session-import v1 冻结 `IMPORT_CONTRACT_VERSION = 1`、`REPLAY_HASH_PREFIX = 'cotast:replay:v1\n'`、`REPLAY_EVENT_KINDS` 及 `NormalizedReplayEvent`/`StagedReplayEvent`/`ReplayStageSummary` 类型；导入器内部使用公开 `ReplayStageSummary`，新增单测与契约测试锁定归一化字段、哈希输入与未知/非法事件行为。破坏性变更需同时提升契约版本与哈希前缀。

8. **Mock 优先与诚实边界**
   - LLM 的端到端验证使用本机 mock OpenAI 兼容 HTTP 服务（含成功、HTTP 500 降级、最小上下文检查与无密钥泄露）；未与真实模型服务商联调。ACP 会话同步使用 mock ACP Agent 与真实 AcpHost 协议往返；未与真实 2 个 ACP Agent 验证能力差异/超时（§8.4 #3）。三源适配器与新插件契约仍以 mock 服务验证，真实账号（§8.4 #4）未验证。
   - 自动化验证覆盖：一句话建任务（LLM mock、无配置降级、模型失败降级）；待办窗透明度/整窗不透明度/点击穿透恢复/折叠/隐私/快速添加/勾选撤销/重启持久化与几何多屏单测；主窗口与待办窗实时同步；托盘/快捷键注册、退出确认、通知脱敏落库（E2E + 单测）；plugin-sdk/session-import 单测与契约测试；§8.4 #10 由 M1 设置页外观 E2E 覆盖并无回归。
   - 未验证/缺口：真实 LLM 服务商（密钥、限流、模型差异）；物理按下全局快捷键与点击穿透快捷键、操作系统通知的真实展示/点击；真实多显示器热插拔；macOS 13+ 透明窗体与托盘行为；Windows 签名/Apple 公证；真实 Agent/三源账号；崩溃率 ≥99.5% 与性能基准（M5/M6）。已知边界：隐私模式仅隐藏待办窗内的标题与详情，系统通知（会话等待授权/回复/验收）与主窗口仍按脱敏摘要展示，不随待办窗隐私模式隐藏；待办窗加载失败（`did-fail-load` 或 `loadURL` 拒绝）会销毁窗口并释放 IPC/快捷键/显示器监听，不会残留不可用窗口。因此 M3 仅声明「带缺口里程碑」，不构成可发布结论。

## 后果

- 草稿解析只能经 `@cotast/core` 的 schema/归一化函数与 `DraftService`；任何新 LLM 字段必须同步 zod schema、最小上下文与降级测试，禁止把 API Key 写入数据库、日志或 IPC 状态。
- 任务状态机新增 `reopen` 后，任何终端状态恢复逻辑（待办窗勾选撤销、任务页重开）必须使用该动作并写事件，保持三处状态一致。
- 待办窗状态必须经 `normalizeWidgetState`/几何函数恢复；新增窗口行为须同时在单测（模拟多显示器）与 Windows E2E 覆盖；点击穿透开启时必须保证恢复快捷键或托盘路径可用，不能出现不可交互且无法恢复的窗口。
- 通知只能包含脱敏摘要，禁止把用户原始输入、工具输出或路径写入系统通知；会话通知路由必须是单前导斜杠相对路径。
- plugin-sdk 与 session-import 的 v1 契约已成下游冻结接口：后续新增字段需兼容或按 ADR-0003/ADR-0002 升级版本并更新 README、单测与契约测试；真实 ACP Agent、LLM、三源账号与签名/公证/macOS/崩溃率仍需在后续里程碑或真实环境补验。
- 待办窗与总览的实时数据依赖 `workspace:changed` 广播；新增写操作必须广播对应 scope，避免主窗口与待办窗状态漂移。验证基线仅 Windows 11，UI 改动需重新检查并更新视觉基线截图。

## 备选

- 把 LLM 密钥保存到设置表并提供设置页配置：M3 方案书要求设置页仅外观，且密钥落库与展示会扩大隐私面；采用环境变量配置、未配置即降级，设置页保持仅外观，密钥持久化与模型配置 UI 留给后续安全评估，否决。
- LLM 失败时直接报错或只使用本地规则而不调用模型：无法满足「一句话创建在模型不可用时仍成功」的验收；采用统一降级并记录 skipped/failed 用量，保证不阻塞创建，否决报错路径。
- 待办窗使用 `win.setOpacity` 作为唯一透明度实现：Linux 无效且整窗半透明会降低文字可读性；采用默认 CSS 背景 alpha + 可选整窗不透明度，两档独立持久化，否决单一整窗方案。
- 点击穿透采用鼠标悬停自动穿透：行为不可预测且实现复杂；保持显式开关 + 恢复快捷键 + 托盘入口，符合方案书 MVP 说明，否决隐式穿透。
- 会话同步直接调用原始 `host.listSessions/loadSession/...`：调用方需要自行判断能力，容易在不支持的 Agent 上发请求或误报可用；增加 `AcpSessionSync` 能力门面统一拒绝与超时，原始方法保留供内部/测试使用，否决分散判断。
- plugin-sdk/session-import 在 M3 仅内部使用不冻结版本：M4 将同时接入三源同步与会话导入，契约漂移会产生跨模块破坏；本阶段冻结 v1（常量/类型/校验/契约测试）并保留向后兼容扩展规则，否决延后冻结。

## 审查关闭记录（2026-12-25）

- 审查结论：修复后通过（无阻断项；2 项严重、4 项次要、1 项细节均已在合入前修复并复验）。
- 严重 #1 本地日期解析无法组合星期/时段/明确日期且跨月/跨年计算错误：`parseLocalDueAt` 重写星期/时段/冒号与中文点时间/日期组合解析（下午/晚上 12 小时制 +12，真实日历进位，非法日期返回 null），标题清理同步移除组合短语；`drafts.test.ts` 新增组合/跨年/非法日期用例。
- 严重 #2 隐私模式完成后撤销条泄露任务标题：`widget.tsx` 在隐私状态变化时清理撤销状态并按隐私渲染通用文案，`TodoWidget` 对撤销文案兜底遮罩；E2E `m3-widget.spec.ts` 新增隐私下完成/撤销不出现标题且撤销可用断言。
- 次要 #3 超长未知 `@项目` 提示可能超过 hint 300 字符 schema 上限：未知项目提示截断项目名至 80 字符，所有来源 hints 统一截断单条 300/最多 20 条，`drafts.test.ts` 校验 schema 通过。
- 次要 #4 待办窗加载失败未销毁窗口/未清理监听，`loadURL` 拒绝未处理：`widget-window.ts` 统一 `failLoad` 走幂等 `controller.destroy()`（清 IPC/快捷键/显示器监听并销毁窗口），`ready-to-show` 在已失败后忽略；新增 `widget-window.test.ts` 3 项（`did-fail-load`、`loadURL` 拒绝后 ready-to-show、正常 resolve/destroy 清理）。
- 次要 #5 总览/待办预览/待办窗待办映射与排序不同源（缺失 `waiting_user`/`dueSoon` 与排序）：抽取 `sortTodoItems`/`todoItemsFromTasks`，`store.ts` 的 live 刷新/水合与 fixture 回退、总览、预览、`TodoWidget` 共用；`widget-live.test.ts` 增加 waiting_user/dueSoon/优先级/已完成排序断言；视觉基线 `sessions-light` 因「等你回复」任务现在计入待办窗数量而刷新并人工确认。
- 次要 #6 三内置适配器 `ctx.fetch` 未透传 `ctx.signal`，飞书 token 后未检查取消：GitHub Issues/ZenTao/飞书共 4 处请求添加 `signal: ctx.signal`，飞书在 token 获取后检查 `ctx.signal.aborted` 不再发起 records 请求；三适配器测试新增 4 项（signal 透传、飞书取消短路）。
- 细节 #7 `reopenTask` 对不支持状态或未找到任务仍提示成功：live 分支对不支持状态/未找到返回 warning 提示（不再报成功），fixture 分支同样校验任务存在与状态；`reopenTask` 状态机行为无变化。
- 已知边界登记：系统通知不随待办窗隐私模式隐藏（见「未验证/缺口」）；真实补验项与 mock 边界见 ADR-0006。
