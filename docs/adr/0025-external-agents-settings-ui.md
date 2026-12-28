# ADR-0025：外部智能体设置迁入设置页、运行设置与静态可安装目录

- 状态：已接受（2026-12-27；基准 `main` `804cac8`；独立分支 `feat/settings-external-agents`；已以 `--no-ff` 合并 main `5e3f6d3` 并完成主线复跑）
- 相关：ADR-0020（Qoder CN 发现与更新检测）、ADR-0021（Qoder CN ACP）、ADR-0023（设置页两栏工作区）、ADR-0024（共享状态栏与设置导航）、`docs/privacy.md`、`docs/user-guide.md` §10、`docs/plan/m8-verification-matrix.md`、`docs/plan/status.md`、`tests/e2e/specs/m8-external-agents.spec.ts`、`tests/e2e/specs/m8-visual.spec.ts`、`tests/e2e/specs/settings.spec.ts`

## 背景

用户提供三张「设置 → 外部智能体」参考截图并提出：

1. 外部智能体设置迁入设置页面，参考图示 UI 改造，该摒弃的摒弃（旧「智能体 → 外部智能体」页签、旧「安装 / 代理」子页签与拖拽排序手柄不再保留）；
2. 已安装项折叠态展示名称/版本/状态与右侧设置、启用开关、展开按钮；展开态补充环境说明与「详情」折叠项；
3. 齿轮打开运行设置弹窗（默认模型 + 思考强度 + 启动超时），参考图 2/3；
4. 「可安装」使用双列卡片，包含 WorkBuddy 与 Codex 等，可先静态插入列表，目前不做接入开发；
5. 全流程在独立分支与 worktree 内完成规划、开发、审查、测试后提交，不触碰主工作区与其他任务。

仓库原有外部智能体页面位于 `AgentsPage` 的「外部智能体」页签，只支持 Qoder CN 单 provider 的检测/更新提示/ACP 验证/路径覆盖/启用开关，没有运行设置与可安装目录。本次不新增第二个真实外部智能体接入，也不伪造截图中未实现的能力。

## 决策

### 1. 设置页导航与旧页签收敛

- `SettingsPage` 的 `SettingsSectionId` 新增 `'external'`，位于「智能体」分组、`agents` 与 `models` 之间，标题「外部智能体」、搜索索引描述「外部智能体的安装、登录和状态。」（`description` 仅用于导航搜索匹配，面板头部只显示标题，不渲染 `.settings-view__desc` 说明块）；关键词包含“外部智能体 / 外部 CLI / 安装 / 登录 / 状态 / 检测 / 更新 / 运行 / 路径 / 可安装 / 目录 / 入口”，并刻意避开“模型 / 同步 / 待办窗 / 数据库 / 备份”，保持既有设置搜索命中数与语义不变。
- 设置页仍由 `AppShell` 在 `/settings` 分支渲染，不新增顶层路由，不持久化当前选中分区（刷新回到外观）。
- `AgentsPage` 删除外部智能体标签及其状态、导入与渲染分支，仅保留「智能体 / 模型服务」两个标签（`?tab=agents|models`）；`?tab=external` 不再存在。旧「安装 / 代理」子页签与拖拽排序手柄未实现。

### 2. 主面板与已安装列表

- 新增 `apps/desktop/src/renderer/components/ExternalAgentsSettings.tsx`：
  - 主卡片标题「这台电脑上的外部智能体」，右上角「重新检测」（进行中旋转图标并禁用，保留 `aria-label` 与文本）；
  - 「已安装 (N)」计数来自真实 `list()` 结果（排除 `not_installed`）；加载中、空列表与错误态如实展示；
  - 已安装行折叠态展示名称/版本/状态徽标（`未安装 / 登录状态未知 / 需要登录 / 已就绪 / 启动器不受支持`），右侧依次为运行设置齿轮、`Switch` 启用开关、展开按钮（`aria-expanded` + `aria-controls`）；
  - 展开态显示环境说明行（如「环境已就绪」「环境未就绪：未检测到 CLI」「环境未就绪：请在终端运行 qodercn login」）以及默认折叠的「详情」`<details>`；
  - 「详情」保留并重组原有能力：检查更新、验证 ACP、安装渠道徽标、登录状态（仅布尔与 `qodercn login` 指引，不显示账号/邮箱）、更新状态与升级提示（手动升级命令、不自动执行）、检测结果（CLI 路径、启动参数说明、错误提示）、手动 CLI 路径覆盖/恢复自动检测、安装说明与文档（原有注册表 URL，复制按钮）。
- 受控 `<details open>` 不使用 `onToggle`（初始占位状态挂载会触发 `toggle` 并把 map 锁为打开），改为在 `<summary>` 的点击中 `preventDefault()` 后按当前状态取反，覆盖「详情」「安装说明与文档」「可安装」三处。
- 启用开关、路径覆盖、重新检测、验证 ACP、检查更新均沿用原服务层并发/冷却/路径校验逻辑；启用开关与写操作在 `busy` 期间禁用，避免并发写覆盖。运行设置齿轮始终可点击，不随检测 `busy` 禁用，避免刚进入设置时点击无响应；读取与保存由 `openingSettingsRef`、`saving` 及卸载保护控制并发与陈旧结果。

### 3. 运行设置弹窗

- 点击每行齿轮打开对应 provider 的 Radix Dialog（标题 `{name} 运行设置`，说明“选择默认模型与思考强度，并设置启动超时；仅在 CoTask 内生效。”），复用 `ModalContent` 焦点归还。
- 默认模型控件展示 `{模型标签} · {思考强度}`（初始 `默认 · 高`）：
  - 展开后为**文档流内**面板（非绝对定位浮层，避免覆盖弹窗底部按钮），包含搜索框占位「搜索模型...」（按标签或值大小写不敏感过滤；无匹配显示「没有匹配的模型」）、`role="listbox"` 选项列表（`role="option"` + `aria-selected`，选项本身可聚焦，不嵌套按钮）与底部固定思考强度 `Segmented`（高 / 最高 / 低 / 无，默认高）。
  - 触发器为带 `aria-haspopup="listbox"`、`aria-expanded`、`aria-controls` 的按钮，展开后的搜索框为 `role="combobox"` 并带 `aria-activedescendant`；展开时聚焦搜索框，支持 `ArrowUp`/`ArrowDown`/`Home`/`End` 切换高亮、`Enter` 选择、`Escape` 仅关闭下拉并阻止冒泡（由 `ModalContent` 的 `onEscapeKeyDown` 在 `dropdownOpen` 时 `preventDefault()`，触发器/选项/搜索聚焦时均生效）。
  - 点击面板外区域（`click` 监听，而非 `pointerdown`，避免收缩布局导致随后的取消点击落空）关闭并清空搜索。弹窗顶部固定为 `max(16px, calc(50vh - 355px))` 且仅水平居中，避免内嵌面板展开使弹窗上移、触发器在指针下移位导致误选或取消按钮落空。
  - 模型列表从模型列表接口动态读取（`external-agents:list-models`，见 §4）：打开弹窗时调用 `listModels`，主进程启动该外部智能体的 ACP 临时会话（`initialize` + `session/new`），优先读取 `configOptions` 中 `type === 'select'` 且 `category === 'model'`（或 `category` 为空且 `id === 'model'`）选项的 choices（支持分组展平），若无可选值则回退到 `models.availableModels`；保留返回顺序、按 value 去重，过滤空值、控制字符与超长值（value ≤128、name ≤200、description ≤500、最多 200 项），规范化空白后在 UI 展示名称与说明。不再内置任何硬编码模型预设。
  - 下拉列表始终以 `默认`（存 `null`，说明“不指定默认模型，沿用该智能体当前配置”）为首项，其后为接口返回的模型（显示 name 与 description，搜索同时匹配名称、value 与说明，无匹配显示“没有匹配的模型”）。加载中显示“正在读取模型列表…”，失败显示错误信息与「重试」按钮（可重新请求），成功但未声明任何模型时显示“智能体未声明可选模型，仅可使用默认设置”并仅保留默认项。加载/失败/空列表状态不阻止保存思考强度、超时与默认项。
  - 已保存值映射：加载完成后若当前 `defaultModel` 等于某个选项 value 直接保留；否则按展示名大小写不敏感匹配（兼容旧版本保存的展示名别名，例如 `deepseek-flash` → `dfmodel`、`qwen4-max` → `qmodel_latest`）。仍无法匹配时把当前保存值作为附加选项显示（说明“当前保存值；智能体返回的模型列表未包含该项”），不静默丢弃或改写。
- 启动超时输入占位「默认」+ 单位「秒」，提示“留空用默认值，本机启动慢时调大。”；留空合法（存 `null`），非空先按 `/^\d+$/` 校验再要求 1–600 的整数秒（拒绝 `1e2` 等科学计数法），否则显示校验错误「请输入 1–600 的整数秒，或留空使用默认值」且不调用保存。说明文案明确“仅在 CoTask 内对新对话、委派和任务生效，不修改该工具的本地配置。”
- 保存成功关闭弹窗并更新本地状态；保存失败显示错误且保留输入；保存中禁用关闭按钮与动作；异步读取/保存带卸载保护（`mountedRef` 在 effect setup 中重置为 `true`，兼容 React StrictMode 开发态 effect 双调用，避免读取结果被静默丢弃），避免关闭后写状态；运行设置齿轮不因检测 busy 被禁用，打开弹窗不丢焦点，保存/取消后焦点回到齿轮按钮。
- 弹窗与外部智能体面板在 1080×680 最小窗口验证无横向溢出，弹窗内展开下拉后可滚动且「取消」始终可点击。

### 4. 持久化、契约与 ACP 应用

- 契约（`packages/core`）：
  - `EXTERNAL_AGENT_EFFORT_IDS = ['high', 'max', 'low', 'none']` 与 `ExternalAgentEffort`；
  - `EXTERNAL_AGENT_MODEL_VALUE_MAX_LENGTH = 128`；`externalAgentModelOptionSchema` 校验 `{ value: 去空白后 1–128 字符且不含控制字符, name: 1–200 字符, description: ≤500 字符或 null }`；`externalAgentModelListOutputSchema = { models: option[] }`（最多 200 项）；`ExternalAgentDefaultModel` 保留为受约束模型值字符串的别名（可为 `null` 表示默认）；
  - `externalAgentRuntimeSettingsSchema` 严格校验 `{ providerId: enum(['qoder-cn']), defaultModel: 动态模型值（去空白 1–128 字符且不含控制字符）|null, effort: enum, startupTimeoutSeconds: int 1..600|null }`；输入/输出 schema 复用同一约束；模型值不再限定固定枚举，以便保存各智能体 ACP 返回的不透明模型 ID；
  - IPC 新增 `external-agents:list-models`（输入 `{ providerId }`，输出 `{ models: ExternalAgentModelOption[] }`）以及 `external-agents:get-runtime-settings`、`external-agents:set-runtime-settings`，均加入 `MAIN_WINDOW_ONLY_CHANNELS`；preload 与渲染层类型同步暴露 `listModels` / `getRuntimeSettings` / `setRuntimeSettings`。
- 主进程 `ExternalAgentService`：
  - 存储键 `external-agent-runtime-settings`，数据库 `settings` 表形状 `{ providers: { [providerId]: { defaultModel, effort, startupTimeoutSeconds } } }`；`getRuntimeSettings` 未保存或存量条目非法/结构损坏时回退默认 `{ defaultModel: null, effort: 'high', startupTimeoutSeconds: null }`，`getStoredRuntimeSettings`（供会话应用）未保存/非法时返回 `null`（不改变既有会话行为）；
  - 读取以 `appDb.db` 是否可用为准：只读模式下可读取已保存值；数据库不可用时读取回退默认值；写入经 settings 仓库在只读/不可用时分别抛出 `DB_READ_ONLY` / `DB_UNAVAILABLE`；
  - `setRuntimeSettings` 校验失败抛 `AppError('VALIDATION_FAILED', '外部智能体运行设置校验失败')`；注册表未知 provider 抛 `AppError('VALIDATION_FAILED', '未知的外部智能体')`；
  - `collaboration-runtime` 注入 `externalAgentRuntime` 查询，并把列表、读取与保存运行设置的三个 IPC 分发到服务；
  - `listModels(providerId)` 为模型列表接口：按 provider 单飞去重；若尚无已检测记录或已检测记录缺少启动器，先执行一次非强制检测；无受支持启动器时抛 `AppError('CONFLICT', '…无法读取模型列表')`；以 `cacheDir/models`（无缓存目录时用系统临时目录下的 `cotask-external-agent-models`）为临时工作区，通过 `spawnAcpAgent` 启动该智能体 ACP 进程，调用 `initialize` + `session/new`，用 `extractModelOptions` 读取配置项/可用模型，探测完成后尽力 `session/close` 并在 `finally` 销毁宿主进程；探测初始化、新会话与关闭沿用已保存启动超时秒数（未保存时使用宿主默认），失败包装为 `AppError('INTERNAL', '读取模型列表失败：…')` 并附带登录提示（如适用）；
  - `extractModelOptions` 优先读取 `session/new` 返回的 `configOptions` 中 `category === 'model'`（或 `category == null && id === 'model'`）的 select 选项并递归展平分组选项，否则回退到 `models.availableModels`；按 value 去重、过滤非法值/控制字符并截断超长名称与说明（上限 200 项）；
  - `getRuntimeSettings` 的损坏存量条目回退仅针对结构性非法值（空/控制字符/超长默认模型、非法 effort 或超时）；任意合法受约束字符串作为动态模型值可读写。
- ACP 侧：
  - `@cotask/acp-host` `AcpHostSession.setConfigOption({ sessionId, configId, value, timeoutMs? })` 调用标准方法 `session/set_config_option` 并规范化返回的 `configOptions`；`newSession` / `resumeSession` / `load`（同步与回放捕获）返回规范化 `configOptions`（可能为 `null`/空）；
  - `SessionManager` 的 `startupOptionsFor` 将 `startupTimeoutSeconds * 1000` 作为 `timeoutMs` 传给 `initialize`、`newSession`、恢复/继续的 `resumeSession`、`probeAgent`、`setConfigOption` 以及继续会话的 `load` 回放 `captureContinueReplay`；未配置启动超时时沿用既有默认/replay 超时；
  - 在新建 ACP 会话、恢复既有会话（`recoverSession` 的 resume 或回退新建）、继续导入会话（`continueSession` 的 resume 或 load 回退）之后按 provider 运行设置应用配置：仅当 `configOptions` 中存在 `type === 'select'` 且 `category` 为 `model` / `thought_level`（或 `category` 为 `null`/未声明时 `id` 同名）时发送 `session/set_config_option`；支持分组选项；模型先按选项 value 精确匹配，未命中再按展示名大小写不敏感匹配（兼容旧版本保存的展示名别名，例如 `deepseek-flash` 映射到真实返回的 `dfmodel` / `DeepSeek-Flash`），思考强度按值或展示名匹配（`high: [high, 高]`、`max: [max, 最高]`、`low: [low, 低]`、`none: [none, 无]`），均先精确值后展示名且大小写不敏感，重复展示名取首个匹配；`defaultModel === null` 时不发送模型设置；
  - 该应用为尽力而为：单个配置项失败仅记录日志，不阻断会话；未声明对应配置项的智能体不会被写入；不修改外部工具本地配置文件。恢复/继续会话会按当前保存的运行设置尽力应用（不再保留旧模型/强度）；仅探测流程不应用模型/强度（只使用启动超时）。

### 5. 静态可安装目录

- `CATALOG_ENTRIES` 固定 7 项，标题「可安装」+ 实际条目数 `7`（不伪造截图中的 22）；卡片带「待接入」徽标，默认展开，文案统一使用“接入后……”的未来时态：
  - Codex：说明“接入后聊天界面将以 codex app-server 运行它；没装也可以使用其他 Agent。”+ 安装命令 `npm install -g @openai/codex` + 复制按钮；
  - Cursor：说明“接入后聊天界面将以 Cursor CLI 的 ACP 模式运行它；仅安装 Cursor 编辑器还不能执行任务。”+ 安装指引文案“按照 cursor.com/docs/cli/installation 安装最新 Cursor CLI”（无可复制命令，不显示复制按钮）；
  - OpenCode：`npm install -g @opencode/cli`；Pi：`npm install -g @earendil-works/pi-coding-agent`；均带未来时态说明与复制按钮；
  - DeepSeek Harness、Antigravity、WorkBuddy：不填命令与链接，显示“接入状态：待后续版本支持检测与启动”（或同等未来时态说明）；
- 目录为纯静态展示，不检测、不安装、不启动这些智能体；说明明确“当前仅 Qoder CN 支持检测与运行”。WorkBuddy 与 Codex 按用户要求插入列表。应用不伪造未声明的 URL、价格或能力；复制安装命令后通过 `aria-live="polite"` 状态区播报“已复制安装命令”。

### 6. 视觉、可访问性与响应式

- 复用设计令牌与 `.settings-*` 样式，无硬编码颜色；新增样式集中在 `app.css` 的 `.settings-external-*` 段。设置左栏直接子项（`.settings-sidebar__head` / `.settings-search` / `.settings-sidebar__nav` / `.settings-sidebar__foot`）设置 `flex: none`，窗口高度被压缩（如打开开发者工具）时搜索框保持 34px 高度，超出部分由 `.settings-sidebar` 纵向滚动。
- 弹窗宽度 `min(520px, calc(100vw - 48px))`，顶部固定且仅水平居中；模型下拉为流内面板，避免溢出弹窗或遮挡 footer；搜索图标左内边距 18px 避免与占位文字重叠；1080×680 下保持双列卡片同排与主面板无横向溢出，弹窗展开下拉后可滚动并验证取消按钮可点击。
- 可交互控件保留可见焦点与 `aria-label`/`aria-expanded`/`aria-controls`/`aria-activedescendant`/`role="combobox"`/`role="listbox|option"`/`aria-selected`/`role="switch"`/`aria-pressed`；错误信息使用 `role="alert"`；弹窗关闭后焦点归还 `ModalContent`（无可用触发器时回退 `#main-content`）。

### 7. Mock ACP Agent 与测试

- `tests/mock-acp-agent` 默认行为不变（`configOptions: []`、`session/set_config_option` 返回 `-32601`）；新增环境变量门控（均用 `MOCK_ACP_*` 前缀，避免宿主剥离 `COTASK_*` 与敏感变量）：
  - `MOCK_ACP_SESSION_CONFIG_OPTIONS=1` 开启 `model`（15 个选项，与 Qoder CN CLI 1.2.6 真实 `session/new` 返回值一致：`auto` / `qmodel_latest` / `qmodel_38max` / `qfmodel` / `jmodel` / `gmodel_latest` / `gmodel` / `gfmodel` / `kmodel_latest` / `kmodel` / `dmodel` / `dfmodel` / `mmodel_latest` / `mmodel` / `xmodel`，含展示名与 description）与 `thought_level` select 选项并支持 `session/set_config_option`；
  - `MOCK_ACP_CONFIG_LOG` 记录成功写入的 `{sessionId, configId, value}`；
  - `MOCK_ACP_CONFIG_REJECT_IDS` 指定拒绝写入的配置 id（不记日志、不改状态）；`MOCK_ACP_CONFIG_NULL_CATEGORY=1` 返回 `category: null` 选项；`MOCK_ACP_CONFIG_MODEL_CHOICES` 限定模型选项子集；`MOCK_ACP_LOAD_DELAY_MS` 延迟 `session/load` 以验证回放超时。
- 新增 `tests/mock-acp-agent/test/session-config.test.mjs` 6 项（较原 2 项新增 4 项：默认关闭/拒绝；开启后选项、写入、日志与非法值拒绝；`session/load` 与 `session/resume` 返回配置项；`category: null` 与受限模型子集；指定配置 id 拒绝不记日志/不改状态；`MOCK_ACP_LOAD_DELAY_MS` 延迟；合计 mock 套件 6 文件 55 项）；`helpers.mjs` 清除继承的新环境变量；README 与环境变量表更新。
- 单测：
  - `external-agent-service.test.ts` 26 项（运行设置默认与跨实例持久化、非法输入不覆盖、未知 provider 与结构性非法默认模型拒绝/动态模型值接受、数据库不可用回退/写入 `DB_UNAVAILABLE`、只读读取/写入 `DB_READ_ONLY`、损坏存量条目回退默认值、ACP 模型列表探测/并发单飞/空列表/无启动器冲突/探查失败包装等）；
  - `model-options.test.ts` 4 项（配置项优先与字段规范化/去重/过滤、`category: null` 与分组展平、`availableModels` 回退、空声明）；
  - `session-manager.test.ts` 38 项（新建会话应用 `model=dfmodel` 与 `thought_level=max`、旧展示名 `deepseek-flash` 映射到 `dfmodel`、恢复/继续 resume、继续 load 回退应用、单配置项失败不阻断、未声明配置项不改动、初始化与继续 load 回放启动超时传播、preflight 提示「设置 → 外部智能体」等）；
  - `packages/acp-host/test/elicitation-models.test.ts` 5 项（env 门控配置项、`setConfigOption` 更新、load/resume 返回配置项断言，使用真实模型值 `dfmodel`）。
- E2E：
  - `m8-external-agents.spec.ts` 6 项：设置页框架与静态目录（含面板无 `.settings-view__desc`、运行设置齿轮立即可用、WorkBuddy/Codex、无旧页签与配置类型组）；未安装；启动器不受支持；未登录；已就绪（折叠/展开、详情、更新、重新检测、启用、验证 ACP、路径覆盖、旧 AgentsPage 仅两个标签）；运行设置弹窗（combobox ARIA/搜索、方向键/Home/End/Enter、触发器/搜索/思考强度上的 Escape 只关下拉或按预期处理、无效超时 `1e2` 拒绝、保存、重开与刷新后持久化、保存/取消后焦点回齿轮）。
  - `settings.spec.ts` 5 项：导航项数 5→6、搜索「外部智能体」命中 1 项、1080×680 最小窗口外部智能体面板双列卡片无横向溢出且打开运行设置弹窗/下拉后无横向溢出并可点击取消关闭；用 CDP 将视口压缩到 1080×300 验证 `.settings-search` 高度 ≥34px 且侧栏滚动。
  - `m8-visual.spec.ts` 5 项：外部智能体浅/深色、新增运行设置弹窗（模型下拉展开）浅色、禅道配置浅/深色。
- 视觉基线：
  - `external-agents-{light,dark}-visual-win32.png` 随设置页新界面刷新；新增 `external-runtime-settings-light-visual-win32.png`；
  - `settings-{light,amber}-visual-win32.png` 随设置左栏新增「外部智能体」刷新；
  - `agents-light-visual-win32.png` 随智能体页仅保留两个标签刷新；
  - `stats-{unreported,low-coverage}-light-visual-win32.png` 因「近 7 天」日期标签跨天自然滚动刷新（与本次功能无关，已人工核对仅日期区间变化）。

## 测试与证据

分支 `feat/settings-external-agents`（基线 `main` `804cac8`）门禁（2026-12-27，本机 Windows 11；日志 `.tmp`/`/tmp` 未入库）：

- 类型检查 / lint：`pnpm -r --if-present typecheck`、`pnpm exec eslint .` 通过（审查修复后及最终弹窗交互修复后均复跑通过）。
- 对比度：`node scripts/check-contrast.mjs` 通过（79 enforced / 4 waived / 0 failure）。
- 单元测试：`pnpm exec vitest run --maxWorkers=1` 通过（90 文件 737 项，0 失败；串行运行避免既有计时用例抖动）。
- 契约测试：`pnpm --filter @cotask/contract-tests test` 通过（2 文件 8 项）。
- 安全测试：`pnpm --filter @cotask/security-tests test` 通过（13 文件 87 项，含运行设置通道主窗口限定断言）。
- Mock ACP Agent：`pnpm --filter @cotask/mock-acp-agent test` 通过（6 文件 55 项）。
- 数据库冒烟：隔离 `COTASK_DATA_DIR` 下 `pnpm --filter @cotask/desktop test:db` 通过（`passed:true`）。
- 构建：`pnpm -r --if-present build` 通过。
- 全量 E2E：`pnpm --filter @cotask/e2e test` 通过（46/46，5.0m；含 `m8-external-agents.spec.ts` 6 项与 `settings.spec.ts` 5 项）。
- 视觉：`pnpm --filter @cotask/e2e test:visual` 通过（16/16，41.3s；先以 `--update-snapshots` 新增 1 张并刷新其余 7 张基线并人工检查，最终复跑无差异）。

### 人工检查反馈修正（2026-12-27）

人工检查发现三项问题，均已在同一分支修正并实机（dev + Playwright CDP）复验：

1. 设置左栏搜索框在打开开发者工具压缩高度时被挤压：侧栏直接子项补 `flex: none`，1080×300 视口下 `.settings-search` 实测 34px（修复前 18px），侧栏 `clientHeight 268 / scrollHeight 501` 改为滚动；E2E 增加 CDP 视口覆盖断言。
2. 设置 → 外部智能体面板头部移除 `.settings-view__desc` 说明块：无 API 降级态与正常态都不再渲染；导航搜索仍保留 `description` 元数据用于命中；`m8-external-agents.spec.ts` 断言面板内 `.settings-view__desc` 数量为 0。
3. 外部智能体运行设置齿轮点击无效：① 移除齿轮 `disabled={busy !== null}`，不再因进入设置时的自动检测阻塞点击；② 修复 React StrictMode 下 `mountedRef` 在 effect 首次 cleanup 后永久为 `false` 导致 `getRuntimeSettings` 结果被丢弃（开发态静默无弹窗，生产构建不复现）；父组件与弹窗均改为 effect setup 重置 `true`。实机验证齿轮打开弹窗、取消、保存（保持原值）与展开切换正常；E2E 增加齿轮立即可用断言。

复跑门禁（2026-12-27，本机 Windows 11）：

- typecheck、eslint、contrast（79 enforced / 4 waived / 0 failure）、递归构建通过；
- Vitest 90 文件 737 项、契约 2 文件 8 项、安全 13 文件 87 项、Mock ACP 6 文件 55 项、DB 冒烟通过；
- 视觉 16/16（刷新 `external-agents-{light,dark}` 与 `external-runtime-settings-light` 3 张仅反映说明块移除/内容上移，人工查看实际截图确认无布局回退）；
- 全量 E2E 46/46（3.8m；修复新增的视口压缩用例初版误用窗口最小尺寸导致未生效，改为 CDP 视口覆盖后通过）。

### 人工检查反馈修正之二（模型列表读取，2026-12-27）

人工检查指出运行设置下拉展示的模型来自旧的硬编码预设，而非模型列表接口。核查发现旧预设中除 `auto` 外的模型 ID 与真实 Qoder CN CLI 返回不符（真实 ACP `session/new` 的 `model` select 选项 value 为 `qmodel_latest` / `qmodel_38max` / `qfmodel` / `dfmodel` 等，展示名为 `Qwen4-Max` / `Qwen3.8-Max` / `DeepSeek-Flash` 等，且带 `description`）。

- 修正：新增 `external-agents:list-models` IPC 与 `ExternalAgentService.listModels`；每次打开运行设置弹窗通过 ACP 临时会话读取真实模型列表（`configOptions` 模型 select 优先，`models.availableModels` 回退）；移除硬编码预设；渲染层展示加载/失败重试/未声明空态，支持动态名称、说明搜索与动态安全 test id；已保存旧展示名别名在加载后按展示名映射到真实 value，无法匹配的当前值保留为附加项并明确标注；契约放宽默认模型为受约束动态字符串（长度 ≤128、无控制字符）。
- 测试：`external-agent-service.test.ts` 新增 4 项模型列表探测/单飞/空列表/无启动器/探查失败；新增 `model-options.test.ts` 4 项；`session-manager.test.ts` 更新真实值并新增旧展示名映射 1 项；`mock-acp-agent` 模型配置更新为真实 Qoder CN 1.2.6 的 15 个值/名称/说明；E2E 运行设置用例改为等待 16 项（默认 + 15 个接口模型）并断言动态搜索、选择与 `dfmodel` 持久化；视觉基线在加载完整 15 项后重新生成。
- 边界：模型列表来自真实 ACP 模型列表接口，不调用 `--list-models`（该 CLI 输出仅含展示名与表头，缺少 ACP 选项 value/description）；打开弹窗会启动一次短暂 ACP 进程读取列表，探测失败不阻断用户保存思考强度/超时/默认项。
- 复跑门禁（2026-12-27，本机 Windows 11）：typecheck/lint 通过；对比度 79 enforced / 4 waived / 0 failure；mock ACP Agent 6 文件 55 项；Vitest 串行 91 文件 746 项（`external-agent-service.test.ts` 26 项、`model-options.test.ts` 4 项、`session-manager.test.ts` 38 项）；契约 2 文件 8 项；安全 13 文件 87 项（含 `external-agents:list-models` 主窗口限定断言）；递归构建通过；隔离 DB 冒烟通过（`passed:true`）；视觉 16/16（35.4s，`external-runtime-settings-light-visual-win32.png` 在等待列表加载完 16 项后重新生成并人工检查，其余基线无差异）；全量 E2E 46/46（4.6m；含运行设置用例断言 16 项动态模型、搜索、选择与 `dfmodel` 持久化；`settings.spec.ts` 最小窗口用例改用受控 Qoder fixture 与隔离环境变量）。
- 实机核对（2026-12-27，dev + Playwright CDP）：打开设置 → 外部智能体 → Qoder CN 运行设置，模型下拉加载出真实 Qoder CN CLI 1.2.6 的 15 个模型（加默认共 16 项）；搜索 `deepseek` 命中 DeepSeek-V4-Pro 与 DeepSeek-Flash，选择 DeepSeek-Flash 保存后重开，列表加载完成显示 `DeepSeek-Flash · 高`；随后恢复「默认 · 高」并关闭弹窗。

### 主线合并与复跑（2026-12-27）

- 合并：按用户「合并主分支」要求，在 worktree 内切换 `main`，以 `--no-ff` 合入 `feat/settings-external-agents`（分支最新 `633b76e`），生成合并提交 `5e3f6d3`；仅本地合并，未 push；主工作区 `feat/home-session-layout` 未触碰。
- 主线复跑（`5e3f6d3`，本机 Windows 11）：类型检查 / lint 通过；对比度 79 enforced / 4 waived / 0 failure；mock ACP Agent 6 文件 55 项通过；Vitest 串行 91 文件 746 项通过（首次整套运行中既有 `session-sync-service.test.ts > imports manually supplied session ids...` 单个计时用例 5000ms 超时，该文件隔离复跑 24/24 通过，整套 `--maxWorkers=1` 复跑 91 文件 746 项通过，耗时 133.83s）；契约 2 文件 8 项通过；安全 13 文件 87 项通过；递归构建通过；隔离 `COTASK_DATA_DIR` 下 DB 冒烟通过（`passed:true`）；视觉 16/16 通过（37.2s，无基线变化）；全量 E2E 46/46 通过（4.0m）。
- 日志（未入库）：分支 `/tmp/cotask-ext-*.log`；主线 `/tmp/cotask-main-fast.log`、`/tmp/cotask-main-eslint.log`、`/tmp/cotask-main-unit-w1.log`、`/tmp/cotask-main-sync-test.log`、`/tmp/cotask-main-unit-w2.log`、`/tmp/cotask-main-db.log`、`/tmp/cotask-main-visual.log`、`/tmp/cotask-main-e2e.log`。
- 本次主线复跑未重跑 `perf` / `m0:smoke` / 打包；不移动 `milestone-*`，不改变 RC 未通过结论。

## 影响与权衡

- **设置页迁入而保留服务层**：只改渲染层入口与交互，不重写检测/更新/ACP 验证；旧 `AgentsPage` 标签彻底移除，避免双入口漂移。
- **运行设置尽力应用**：外部智能体只需实现 ACP 标准 `session/set_config_option` 即可生效；未声明对应配置项、值不匹配或调用失败时保持智能体默认行为并记录日志，不伪称已生效。模型/强度在新建、恢复与继续会话时均按保存值尽力应用（继续会覆盖会话既有模型/强度）；启动超时作用于探测、初始化、新建、恢复/继续及 load 回放；不读取/修改 Qoder 本地配置文件。
- **可安装目录为静态**：诚实展示 7 项与「待接入」状态，不虚构 22 项、未声明链接/命令或检测能力；Cursor 仅给出安装指引文案，不提供可复制命令；未来接入需另开 ADR 与服务实现。
- **视觉日期依赖**：统计基线包含相对当前日期的「近 7 天」标签，本次因跨天同步刷新 2 张，属于既有基线维护而非功能变更。
- **边界**：不移动任何 `milestone-*` 标签，不改变 `milestone-m7` 与 RC 未通过结论；未触碰主工作区 `feat/home-session-layout` 及其未跟踪文件；真实 Qoder CN 在线更新比较与真实 UI 逐项点击限制沿用 ADR-0020/0021。

## 审查与关闭

独立只读代码审查（2026-12-27）结论与关闭记录：

- **P0**：无。
- **P1（已修复）**：ADR/用户文档与测试事实不符（声称覆盖未知 provider/DB 不可用/非致命失败/默认行为却未测，模型匹配仅写值精确，`user-guide` 误称探测应用模型/强度）。已补齐真实测试（service 22、session-manager 37、mock 55）、修正文档与 ADR 描述，并补充匹配先值后展示名、探测仅用启动超时的说明。
- **P2（已修复）**：
  1. 恢复/继续会话未应用模型/强度且 `load` 回退忽略启动超时：`acp-host` 的 load/resume 返回 `configOptions`；`SessionManager` 在恢复、继续 resume/load 回退后应用运行设置；`captureContinueReplay` 与继续 resume 均使用启动超时；补恢复/继续/load 回退/失败非致命/未声明选项/超时传播测试。
  2. `findSelectConfigOption` 忽略 `category: null`：改为 `category == null` 时按 id 匹配；mock 新增 `MOCK_ACP_CONFIG_NULL_CATEGORY` 与测试。
  3. 模型下拉键盘与 ARIA 缺陷：改为规范 combobox/listbox（焦点搜索、`aria-activedescendant`、方向键/Home/End/Enter、选项不嵌套按钮），Escape 在触发器/搜索/选项上仅关下拉，修复点击外部与固定弹窗顶部；补 E2E 覆盖。
  4. 缺失测试：补非致命失败、启动超时传播、未声明选项、恢复/继续、未知 provider、DB 不可用/只读/损坏条目以及安全测试主窗口限定通道断言。
- **P3（已修复/处理）**：
  - 超时校验改为 `/^\d+$/` + 1–600；打开弹窗焦点不再丢失，保存/取消后归还齿轮，异步增加卸载/陈旧保护；
  - 读取按 `appDb.db` 判断支持只读读取；补充未知 provider/只读/损坏条目测试（模型预设契约后续按人工反馈改为动态模型列表，见「人工检查反馈修正之二」）；
  - 目录文案改为未来时态，Cursor 改为不可复制安装指引，复制命令增加 `aria-live` 播报；1080×680 补充弹窗展开下拉与点击取消的 E2E 断言；
  - 已安装计数仅统计已检测安装项，但保留 Qoder CN 未安装/不受支持行在列表中用于展示检测与安装指引，为本版本单 provider 检测入口的有意保留（不宣称其已安装）。
- **复审与验证**：上述修复后完整复跑 typecheck/lint/对比度、mock 6 文件 55 项、Vitest 90 文件 737 项、契约 2 文件 8 项、安全 13 文件 87 项、递归构建、隔离 DB 冒烟、视觉 16/16、全量 E2E 46/46；最终弹窗交互修复（固定顶部、Escape 守卫、外部 click 关闭）后再次复跑 typecheck/lint/对比度、桌面构建、视觉 16/16 与全量 E2E 46/46 均通过。无未关闭的 P0/P1/P2；剩余验证边界为真实 Qoder CN 上运行设置的端到端应用未单独真机验证（由 mock ACP + 单测 + E2E 覆盖），静态目录 7 项未接入检测/安装/启动。
- **人工检查反馈修正（2026-12-27）**：设置侧栏搜索压缩、面板说明块移除与运行设置齿轮点击无效三项反馈已修正并实机复验，记录见「测试与证据」；复跑全部门禁通过，无新增未关闭问题。
- **人工检查反馈修正之二（2026-12-27）**：运行设置默认模型改为通过 ACP 模型列表接口动态读取、移除硬编码预设，并完成真实 Qoder CN CLI 列表读取与开发态实测，记录见「测试与证据」；复跑全部门禁通过，无新增未关闭问题。
- **主线合并（2026-12-27）**：已以 `--no-ff` 合并 main `5e3f6d3` 并完成主线复跑（见「测试与证据」）；无新增未关闭问题。
- **后续变更（ADR-0027，2026-12-28）**：展开态新增登录状态条与「检测登录状态 / 登录 / 退出登录」操作、登录链接面板（复制/打开登录页面/取消）与退出确认弹窗，详见 `docs/adr/0027-external-agent-auth-controls.md`。
