# ADR-0026：首页会话侧栏布局、会话标题摘要、折叠对话链路与智能体厂商图标

- 状态：已接受（2026-12-27；首页会话侧栏与对话区布局；独立分支 `feat/home-session-layout`，基于 `main` `804cac8`；2026-12-28 会话区三项缺陷修复见 §9，分支 `fix/session-conversation-issues`）
- 相关：`docs/项目方案书.md` §1.4 / §4.6.2 / §4.6.5、`docs/plan/m7-acceptance-matrix.md` #10、`docs/user-guide.md` §5 / §7 / §10、`packages/core/src/sessions.ts`、`apps/desktop/src/renderer/components/SidebarNav.tsx`、`apps/desktop/src/renderer/components/AgentLogo.tsx`、`tests/e2e/specs/home-layout.spec.ts`

## 背景

按参考图 UI 调整首页信息架构与对话区：

1. 会话列表从右侧主区域移入左侧导航栏，展示在「工作区」和「最近任务」两棵树下，右侧主区域不再展示列表，腾出空间给对话与思考/执行链路。
2. 「工作区」标题后新增展开/折叠箭头，右侧从左至右新增「分组和排序」「展开和折叠」「新建工作区」按钮；目录行悬停展示「更多」「新建会话」，点击目录展开/折叠。
3. 「工作区」下方新增「最近任务」，仅展示无工作区目录的会话，分组/排序/展开折叠/新建会话等操作与工作区区同步。
4. 会话首次开始时，从用户提问提取不超过 15 个字的摘要作为标题。
5. 点击会话进入对话区，参考图示调整 UI，思考/工具/计划链路默认折叠。
6. 将外部智能体厂商图标（35 张 PNG）引入项目，外部智能体展示对应厂商图标。

约束：在独立分支完成规划、开发、审查、测试后提交，不直接改 `main`、不推送远程；调试保持最小 token 输出。

## 决策

### 1. 左侧导航的会话树（工作区 / 最近任务）

- 新增 `apps/desktop/src/renderer/components/SidebarNav.tsx` 接管原 `App.tsx` 内联主导航，保留 `.sidebar__nav-list`（总览/任务/收件箱/智能体，以及作为上下分区隔断的「工作区」标签与「会话」入口）和 `.sidebar__foot`（仅「设置」），不破坏既有 `settings.spec.ts`、`keyboard-a11y.spec.ts` 对导航项数量、顺序、可访问名称及跳过链接的断言。
- 展开态在「会话」入口下方新增 `.sidebar__sessions`：顶部为「新的任务」按钮与「搜索会话」输入框（沿用 `aria-label="搜索会话"`，匹配标题与摘要），随后是「工作区」树与「最近任务」区。
- 会话按 `session.cwd` 是否存在目录归属：有目录的进入「工作区」树并按目录（或按智能体，取决于分组模式）分组；无目录（`cwd` 为空）的进入「最近任务」。无目录时在渲染层不做默认目录推断。分组/排序/路径工具在 `apps/desktop/src/renderer/lib/sessionWorkspace.ts` 中实现并单测。
- 「工作区」标题为 `<button>` 切换展开/折叠，带箭头与 `aria-expanded`/`aria-controls`；右侧按钮固定顺序为 `分组和排序`（菜单：按工作区目录/平铺最近任务、按智能体分组；最近更新优先/按名称排序）、`展开和折叠`（全部目录折叠/展开，空列表时回退为折叠/展开区块）、`新建工作区`。
- 「最近任务」标题同样可点击折叠，并复用同一分组/排序菜单、全部折叠/展开与新建会话按钮；无目录会话在「按工作区目录」模式下平铺，在「按智能体分组」模式下按智能体分组。
- 每个目录/分组行：点击切换子会话展开/折叠；悬停（及 `:focus-within`、菜单打开时）显示「更多」与「新建会话」图标按钮；「更多」菜单提供新建会话、复制路径、折叠/展开目录，自定义工作区额外提供「移除工作区」。悬停按钮 `stopPropagation` 避免误触目录折叠；自定义目录空列表展示「暂无任务 :)」。
- 会话行保留既有 `打开会话：${title}` 可访问名称与 `aria-current`，点击导航到 `/sessions?session=<id>`；新会话导航到 `/sessions?new=1`，来自目录的新会话附带 `workspace=<cwd>`。
- 侧栏 UI 偏好（自定义工作区、分组/排序、两区块展开状态、折叠目录集合）持久化到 `localStorage` 键 `cotask.sidebar.workspacePrefs.v1`，解析失败或环境不可用时回退默认值，不新增数据库表或 IPC。
- 「新建工作区」弹窗仅登记本机**已存在**的绝对目录记录：名称与目录路径均必填，非绝对路径提示「请输入绝对目录路径」，大小写不敏感去重；仅保存到侧栏偏好，不创建/修改/删除磁盘文件；移除自定义工作区只删记录并提示不删除磁盘目录。会话真正开始时由主进程再次校验目录存在且为目录。

### 2. 右侧单列会话区与默认折叠链路

- `SessionsPage.tsx` 移除右侧会话列表，改为单列 `.sessions-layout--single`；点击左侧会话直接展示 `SessionCenter`。未选中/新建时展示 `NewTaskView`，复用卡片式输入区；新建任务输入框挂载后异步聚焦，避免覆盖既有键盘焦点行为。
- 对话区参考图示重排：标题/状态/智能体图标头部；使用量区块折叠为 `<details className="session-usage session-usage--folded" data-testid="session-usage">`；连续出现的 `thought` / `tool_call` / `plan` 时间线项由 `buildTimelineSegments` 合并为原生 `<details className="chain-group" data-testid="chain-group-...">`，**默认不带 `open` 属性即折叠**；`<summary>` 显示「已处理」或运行中的「正在执行中」、执行工具次数与失败次数，运行中附加脉冲状态元素；权限确认卡、Agent 回复气泡、回合 footer、系统提示、主动建任务卡等仍渲染在折叠链路之外，保持可操作且不改变既有选择器/测试契约。
- 运行中显示思考态 `思考中...`（`.tl-thinking`，带 `role="status"`）；输入区改为 `.composer.composer--card` 卡片样式，占位「长按鼠标说话 · / 查命令，@ 添加上下文」，工具栏包含添加附件、添加上下文、权限标识、模型标识、语音输入、运行中取消按钮 `data-testid="cancel-turn"` 与发送/停止按钮，底部展示「本地」与上下文用量；暂未开放的按钮保持 `disabled`，不伪装能力。
- 修复折叠链路在受约束 flex 布局中被压缩到不可见/无法点击的问题：`.timeline > :not(.timeline__empty) { flex-shrink: 0; }`，`.timeline__empty` 保持居中空态。

### 3. 会话标题摘要（≤15 字）

- `packages/core/src/sessions.ts` 导出 `SESSION_TITLE_MAX_LENGTH = 15`、`DEFAULT_SESSION_TITLE = '新会话'`、`deriveSessionTitle(prompt, maxLength = 15)`、`isPlaceholderSessionTitle(title)`。
- 摘要规则：剥离代码围栏/行内代码/图片/链接与 URL；折叠空白；取首个句末标点（`。！？!?；;`）之前的首句；去除列表前缀（`> # * + - • 数字.`）；循环剥离常见请求前缀（请/请你/麻烦/帮我/帮忙/我想/我要/我需要/能不能/能否/可以/可否/劳驾/辛苦…）；去除尾随标点；无有效文字或纯标点回退「新会话」；按 Unicode code point 截断（默认最多 15 个字，超长保留前 14 字加 `…`）。
- 主进程 `SessionManager.doStartSession`：首次启动带 prompt 时直接以 `deriveSessionTitle(prompt)` 作为持久化标题；无 prompt 时先用任务标题，若为占位标题（空、`新会话` 或 `新会话 · ...`）则标记 `live.pendingTitle`，首个用户消息经 `beginTurn` 时替换为摘要且只替换一次；已有真实标题（含导入会话）不被覆盖。渲染层 `store.startSession` 同步按 prompt 推导初始/乐观标题，首条消息发送时更新占位标题。

### 4. 会话 `cwd` 可选与「最近任务」数据来源

- `sessionStartInputSchema.cwd` 扩展为 `string(trim, 1..4096).nullable().optional()`：`null` 表示无工作区目录的会话（左侧「最近任务」），省略时保持原行为（落到智能体默认工作区并持久化目录），显式字符串必须为主进程校验通过的绝对且存在的目录，否则返回 `VALIDATION_FAILED`（`details.field='cwd'`）。`SessionDto.cwd` 原本即可空，无数据库迁移。
- `doStartSession`：`cwdInput === null` 时持久化 `cwd=null`，但运行期仍为 ACP 进程创建/使用智能体默认工作区根目录（不把该运行时目录回写为会话工作区目录）；显式目录使用解析后的真实路径；省略时使用默认工作区并持久化。渲染层 `StartSessionOptions.cwd` 区分 `undefined`/`null`/非空字符串，仅新建任务（最近任务）传 `null`，目录「新建会话」传该目录，其他调用方保持原行为；`live.ts mapSessionDto` 继续把空 `dto.cwd` 映射为空字符串，侧栏据此归入「最近任务」。
- IPC/preload 已透传完整 `start` 入参，无需新增通道；对非法/不存在目录返回既有校验错误，不创建目录、不读外部文件。

### 5. 外部智能体厂商图标

- 将 35 张 PNG（国内 21、国际 14）引入 `apps/desktop/src/renderer/assets/agent-logo/`，由 Vite `import.meta.glob(..., { eager: true, import: 'default' })` 打包。
- `apps/desktop/src/renderer/components/AgentLogo.tsx` 内置 35 条 `LOGO_RULES`（厂商键、文件名前缀、关键词），按 `providerId`、`agent.id`、`agent.name`、`agent.command` 拼接小写后按规则顺序匹配；`Microsoft Copilot` 规则排在 `GitHub Copilot` 之前避免通用 `copilot` 误匹配。匹配成功渲染带 `data-agent-logo`/可选 `data-testid` 与可访问 `alt` 的图标，失败返回调用方 fallback。
- 外部智能体卡片（`AgentsPage.tsx`）使用 `AgentLogo` 展示厂商图标（`external-agent-logo-${providerId}`，当前 Qoder CN 对应 `国内-17_Qoder`）；左侧会话行、按智能体分组的目录行也优先展示对应图标，会话状态回退为状态点；内置智能体在智能体页保留既有头像，不改动其他头像体系。
- 仅渲染层静态资源与匹配逻辑，无 IPC/preload/数据库/外部网络变更。

### 6. 测试与可访问性

- 新增 `packages/core/test/session-title.test.ts`（4 项）：前缀/首句/标点/截断/回退/占位判定；`apps/desktop/test/renderer-session-workspace.test.ts`（3 项）：目录名提取、有无目录分组、排序；`apps/desktop/test/collaboration/session-manager.test.ts` 追加 3 项：prompt 推导标题、占位标题首次消息替换、`cwd` 绝对/存在校验与 `null` 语义；`packages/core/test/collaboration-contracts.test.ts` 补充 `cwd` 契约断言（`null`/省略/非法空串）。
- 新增 `tests/e2e/specs/home-layout.spec.ts`（3 项）：工作区/最近任务头与按钮顺序、折叠/展开、目录悬停操作与菜单、分组排序、新建工作区（真实隔离临时目录，仅登记记录）、搜索；新的任务发送「请处理工作区文件」进入最近任务且标题 ≤15 字、对话链路默认折叠可展开、发送按钮 `发送`；外部智能体卡片显示 Qoder 图标且内置智能体保留既有头像。
- 既有 E2E 契约保持：`settings.spec.ts` 侧栏结构与「工作区」标签位置、`keyboard-a11y.spec.ts` 跳过链接/主导航 Tab 顺序、`collaboration.spec.ts`/`m5-sessions-usage.spec.ts`/`m7`/`perf` 会话入口与时间线选择器、`m8-external-agents.spec.ts` 外部卡片、`visual.spec.ts` 会话截图路径。
- 可访问性：侧栏切换/目录/新建会话等均使用原生按钮与 `aria-expanded`/`aria-controls`/`aria-label`；分组菜单使用 `menuitemradio` 与 `aria-checked`；新建工作区使用 Radix Dialog 并聚焦名称输入；折叠链路使用原生 `<details>/<summary>`，键盘可操作。
- 视觉基线：因左侧栏新增会话树、右侧单列对话区与外部智能体厂商图标，刷新 12 张受影响基线并人工检查；设置 2 张与待办窗预览 1 张保持不变。


### 7. 后续调整：精简入口并与会话详情统一为新会话页面（2026-12-27 用户反馈）

按用户反馈修正首版多余入口与展示：

- **侧栏入口精简**：移除主导航中独立的「会话」项（首页不再出现该 `nav-item is-active`）与底部 `.sb-new-task` / `sidebar-new-task` 按钮；新建工作区、最近任务新建会话与目录「新建会话」入口统一使用 `Plus`（＋）图标按钮；目录行悬停保留「更多」与 ＋。点击会话优先导航到 `/sessions?task=<taskId>`，无任务关联时回退 `/sessions?session=<sessionId>`。
- **会话页面去冗余**：移除会话页的 `page-head`、`session-head`、`page-footnote` 与使用量折叠详情，只保留轻量 `.conversation-bar`（标题、状态、会话标签/任务芯片、使用统计与移除操作）和对话时间线；输入区保留权限与模型选择控件。
- **新会话与详情共用同一页面**：`/sessions?new=1`（可带 `workspace=<cwd>`）与 `/sessions?session=...`、`/sessions?task=...` 共享 `.session-center` 页面壳与 `SessionComposer`。`SessionsPage` 同时按会话 ID 或任务 ID 解析当前会话，点击不同会话即可加载各自的对话记录；新建会话态中间区域展示已配置且启用的外部智能体卡片（无外部智能体时回退到启用智能体），选中后在底部对话框选择该智能体模型并发送首条消息，成功后替换为对应会话详情 URL。
- **会话级权限与模型**：
  - `composer__perm` 为当前任务对话的权限选项（只读 / 询问 / 自动接受编辑 / 全部放行），会话创建时默认取所选智能体权限，可随会话更新；主进程 `SessionManager.effectivePermissionMode` 优先使用会话持久化的 `permissionMode`，再回退智能体默认权限。
  - `composer__model` 动态加载智能体可选模型：新增核心契约 `agents:models`（`agentModelsInputSchema` / `agentModelsOutputSchema`）、`sessions:update`（`sessionUpdateInputSchema`），`AgentDto` 模型选项由 `SessionManager.listAgentModels` 通过 ACP `newSession` 的 `models.availableModels` / `configOptions` 归一化得到；`SessionManager.updateSessionSettings` 更新权限或模型（会话执行中拒绝切换模型），并通过 ACP `session/set_config_option` 应用到在线会话，模型持久化在会话 `modelModeJson`。
  - `packages/acp-host` 新增 `AcpHostSession.setConfigOption` 封装 `session/set_config_option`；会话启动、恢复与续聊时按已持久化模型重新应用配置；mock ACP agent 提供 4 个示例模型（默认 `dfmodel`）、`configOptions` 并支持 `session/set_config_option`。
  - 渲染层 `store` 新增 `loadAgentModels`、`updateSessionSettings`，会话启动入参透传 `permissionMode` / `model`；preload/IPC/contract 同步新增桥接。

测试同步调整：`home-layout.spec.ts` 改为从最近任务/目录 ＋ 进入新会话态，验证无旧头部、外部智能体区域、权限/模型下拉与创建后对话记录；`collaboration`、`m5-sessions-usage`、`settings`、`prototype`、`keyboard-a11y`、`m3-system`、`m7-acceptance-matrix`、`perf-*` 改用侧栏会话入口与 `session-status` 选择器；`session-manager.test.ts` 新增模型列表、会话级权限/模型覆盖、关闭会话更新与执行中拒绝切模型用例；`packages/core/test/collaboration-contracts.test.ts` 补充新契约断言；视觉基线按新侧栏/会话头部刷新并人工检查。

### 8. 会话页视觉精修：居中列、消息气泡、链路与选择控件（2026-12-27 用户反馈）

按用户参考图继续精修会话页：

- **居中单列与去边框**：会话页主区域使用 `--session-col: 880px`、`--session-gutter: 24px` 居中列；`.conversation-bar`、`.conversation-banners`、`.session-foot` 与时间线内容对齐到同一列，时间线保持全宽滚动并把滚动条留在最右侧；`.session-center-panel` 移除边框、圆角、背景与阴影，`.timeline`/`.session-foot` 背景与页面一致且去除顶部分隔线。
- **消息气泡**：用户消息右对齐展示为紧凑强调色气泡（`width: fit-content`、最大宽度 `min(78%, 640px)`），不再显示可见的「我」标题行，通过 `role="group" aria-label="我"` 保留语义；智能体消息改为纯文本/Markdown 展示，移除头像与卡片边框，仅流式生成或回放内容时展示角色/状态行。移除用户行内每行隐藏节点（保留在无障碍树中会拖慢 10,000 行滚动渲染）。
- **折叠链路与步骤**：链路默认折叠、去边框，摘要使用小型方框箭头 + 文案（仅思考/计划为「已处理」，含工具为「执行工具 N 次」，运行中为「正在执行中」+ 计时）；展开后显示缩进紧凑步骤：状态图标（完成/运行中/失败/待处理）、类型（「已思考」「执行计划」、工具类别）、状态标签与单行预览，步骤可展开查看思考全文、计划清单或工具参数/差异/输出/待处理草稿操作。
- **对话框控件**：移除语音输入按钮（`.composer__tool` 中的 `Mic`），保留附件/上下文占位按钮；权限 `.composer__perm` 与模型 `.composer__model ui-mono` 保留原生 `<select>` 供测试/无障碍访问，外层改为幽灵样式 `<label class="composer__select">`，带权限图标（按模式着色）、当前值文案与下拉箭头，支持悬停、焦点环、禁用与点击图标/箭头打开选择。

测试同步调整：`home-layout.spec.ts` 断言语音输入按钮不存在、用户气泡无可见角色行且宽度不再被压窄、会话面板无边框、会话顶栏宽度限制在 880px 列内，并断言展开工具步骤显示「工具调用」「已运行」与精确预览「记录 mock 请求」以及思考步骤类型「已思考」；刷新会话页浅色视觉基线并人工检查。

审查修正（P2，合并前关闭）：① 输入框占位文案移除语音措辞，改为「输入消息 · / 查命令，@ 添加上下文」并同步 E2E；② 运行链路不再把每秒变化的计时数字放入 `role="status"`，实时状态仅由静态「正在执行中」标签承担，计时器拆为独立子组件且对读屏隐藏；③ 智能体气泡补充 `role="group"` 与智能体名称标签，与用户气泡语义对齐；④ 思考步骤通过 `title` 保留「过程可折叠，不进入后续上下文」提示；⑤ 禁用状态模型选择不再触发悬停高亮并显示默认光标。

### 9. 会话区三项缺陷修复：移除已处理权限卡、独立多轮输出、展示流式思考（2026-12-28 用户反馈）

按用户截图反馈修复会话区三个问题（独立分支 `fix/session-conversation-issues`，完成后 `--no-ff` 合并回 `main`）：

- **已处理权限卡不再进入会话记录**：`PermissionCard` 简化为仅渲染待确认态（标题、风险、工具、等待状态、描述/目标/范围与允许一次 / 本会话始终允许 / 拒绝操作），移除 `allowed_once` / `allowed_session` / `rejected` / `auto_allowed` / `auto_denied` / `cancelled` 已处理态及对应说明文案；`mapSessionEvents` 在 `permission.resolved` 时直接删除对应 `permission_request` 项，原型 `store.resolvePermission` 同样从时间线移除；待确认卡仍可直接操作且实时模式保持原有通知/消息契约。根因：此前渲染层把 resolve 事件映射为已处理状态并保留在时间线，自动放行也会留下记录卡。
- **多轮输出不再拼接**：根因是外部 ACP agent 的 `agent_message_chunk` / `agent_thought_chunk` 不带 `messageId` 时，`AcpEventMapper` 使用固定 fallback 常量 `agent-message` / `agent-thought`，每轮都复用同一 id，按 messageId 归并导致第二轮消息与思考被追加到第一轮节点。修复：① `AcpEventMapper` fallback id 改为带 `randomUUID` 的唯一值，在每个回合完成、用户消息切换、工具调用与消息/思考通道切换时轮换，`completeTurn` 清空集合后重置，`userMessage` 使用 UUID；② 渲染层 `mapSessionEvents` 增加 `turnScope`（`turn.completed` 或新用户轮次且上一轮已有助手内容时递增）作为 user/agent/thought 项 id 作用域，兼容数据库历史中已落库的重复 id 会话；`thought.delta` 不再把回放内容标为流式（仅 `origin === 'acp_live'` 才标记），并新增单测覆盖回放多轮无 `turn.completed` 及共享 fallback id 的场景。
- **思考中展示推理内容**：给 thought 时间线项增加 `streaming` 标记；流式思考时 `ChainGroup` 自动展开、摘要显示「思考中」，`ChainStep` 以可见块直接展示「思考中」状态与完整推理正文；收到消息/工具/权限/完成等非独立事件或 `thought.completed` 后关闭流式并自动折叠为「已处理」/「已思考」，底部 `.tl-thinking` 在已有流式 thought 时隐藏避免重复；非运行会话（历史/导入/中断）强制清除残留流式标记，避免回放末尾思考片段长期显示「思考中」。链路自动展开后若工具仍在运行则保持展开，用户手动切换过分组时不再强制折叠；流式思考块标题改为「思考过程进行中，完成后可折叠查看全文」。
- **mock ACP agent 与测试**：slow 模式在发送 `agent_thought_chunk` 后增加约 1200ms 的思考观察窗口（期间 `session/cancel` 仍立即生效），同步 README；`collaboration.spec.ts` 慢速回合用例直接断言流式思考的「思考中」摘要、推理正文可见、底部重复指示隐藏，以及进入回复后链路自动折叠；权限矩阵、区外访问与 `m3-system.spec.ts` 通知用例改为断言处理后的权限卡从 DOM 消失；新增/调整 `mapper-broker.test.ts` 与 `renderer-live-timeline.test.ts` 覆盖 fallback 唯一性、通道/工具分段、多轮与回放分离、流式 thought 生命周期与权限卡移除。

测试与验证（本机 Windows 11，mock ACP agent）：

- 定向单测：`corepack pnpm exec vitest run apps/desktop/test/collaboration/mapper-broker.test.ts apps/desktop/test/renderer-live-timeline.test.ts tests/mock-acp-agent/test/prompt.test.mjs tests/mock-acp-agent/test/triggers.test.mjs tests/mock-acp-agent/test/protocol.test.mjs` 通过（5 文件 33 项）。
- 完整门禁：`corepack pnpm verify` 通过（typecheck / lint / contrast 79 enforced + 4 waived / 0 failure；Vitest 96 文件 795 项；契约 2 文件 8 项；构建通过）。
- 定向 E2E：`collaboration.spec.ts` 6 项与 `home-layout.spec.ts` 3 项共 9 项通过，`m3-system.spec.ts` 权限通知用例通过；`visual.spec.ts` 实时会话待权限基线 1 项通过（待确认卡布局未变化，无需更新基线）。
- 边界：验证基于 mock ACP Agent，未与真实 Qoder CN / 其他外部 ACP 实测；仅 Windows 11 本机自动化与视觉检查，未验证 macOS；不移动 milestone tag，不创建 `v1.0.0-rc.1`，不推送远程。

## 测试与证据

- 分支 `feat/home-session-layout`（基于 `main` `804cac8`）门禁：
  - 类型检查 / lint：`pnpm -r --if-present typecheck`、`pnpm exec eslint .` 通过。
  - 对比度：`node scripts/check-contrast.mjs` 通过（79 enforced pairs / 4 waived / 0 failure）。
  - 契约测试：`pnpm --filter @cotask/contract-tests test` 通过（2 文件 8 项）。
  - 单元测试：`pnpm exec vitest run --maxWorkers=1` 通过（91 文件 727 项，0 失败）。
  - 安全测试：`pnpm --filter @cotask/security-tests test` 通过（13 文件 87 项）。
  - 数据库冒烟：隔离 `COTASK_DATA_DIR` 下 `pnpm --filter @cotask/desktop test:db` 通过（`passed:true`）。
  - 构建：`pnpm --filter @cotask/desktop build` 与 `pnpm -r --if-present build` 通过。
  - 视觉：刷新 12 张基线并人工检查，`playwright test --project=visual` 校验 15/15 通过（42.0s）。
  - 定向 E2E（后续调整后复跑）：`home-layout.spec.ts` 3/3、`keyboard-a11y.spec.ts` 4/4 通过（35.2s），`m5-sessions-usage.spec.ts` 5/5 通过（1.0m）。
  - 全量 E2E：`tests/e2e` `pnpm test` 通过（47/47，6.0m；后续调整后复跑，含新增 `home-layout.spec.ts` 3 项及既有设置、M8、协作、M5、键盘无障碍与视觉/原型回归）。
  - 分支 `feat/session-ui-refine`（基于 `2b676fe`，已含主线 `f2fbfb3` 合并）门禁：typecheck / lint 通过；对比度 79 enforced / 4 waived / 0 failure；Vitest 串行 93 文件 758 项、契约 2 文件 8 项、安全 13 文件 87 项、DB 冒烟（`passed:true`）、桌面构建通过；视觉 16/16（刷新并人工检查会话页浅色基线）；全量 E2E 49/49（审查修正后复跑 5.8m，含键盘无障碍遍历选择控件焦点环）；定向性能：ACP 上屏中位数 19ms / 最大 35ms（目标 ≤100ms），10k 滚动 60.32fps / p95 17ms / 0 长帧（目标 ≥55fps）。未宣称全量 `perf` 全绿：既有 `perf.spec.ts` 严格内存项仍超阈值，`perf-replay-import.spec.ts` 的 p95 在 33.33ms 阈值附近受本机负载偶发抖动；已移除全部 `:has()` 与高开销渲染属性（`content-visibility` / `contain` / `will-change`），焦点轮廓改由 `.composer__select:focus-within` 提供。
- 日志（未入库）：`/tmp/cotask-unit-final.log`、`/tmp/cotask-sec-db.log`、`/tmp/cotask-visual-verify.log`、`/tmp/cotask-fast-latest.log`、`/tmp/cotask-build-latest.log`、`/tmp/cotask-home-latest.log`、`/tmp/cotask-e2e-final.log`。

## 影响与权衡

- **侧栏树替代右侧会话列表**：释放对话区宽度并贴近参考图信息架构；代价是会话搜索/分组/排序下沉到侧栏，窄窗口下侧栏信息密度更高，偏好仅保存在本机渲染层 `localStorage`，不同步到数据库或其他窗口。
- **「最近任务」= 持久化 `cwd` 为空的会话**：复用现有会话表与 `cwd` 可空字段，无迁移；代价是这些会话运行期仍需要 ACP 工作目录，因此使用智能体默认工作区作为进程根目录，但 UI 不将其误显示为工作区目录；「工作区」与「最近任务」的归属在首次创建后固定。
- **自定义工作区只登记既有目录**：避免用户误以为对话框会创建目录或改磁盘文件；目录是否存在由主进程在真正开会话时强制校验，侧栏本身不进行文件系统探测，移除记录不删除磁盘目录。
- **标题摘要规则确定性、离线**：不调用 LLM、不引入网络/成本，按字面启发式提取并严格 ≤15 个 code point；代价是复杂/多句提问只取首句且剥离请求前缀，极端输入可能不如模型摘要自然，必要时用户仍可看到原任务标题或后续标题编辑（本次未新增重命名 UI）。
- **折叠链路使用原生 `<details>`**：默认折叠、零额外状态且键盘原生可用；运行中的摘要/脉冲滚动与工具计数仍实时更新，但被折叠的步骤不会自动展开，需用户主动展开查看细节。
- **厂商图标按关键词启发式匹配**：35 张图标均已入库并按 provider/id/name/command 匹配；完全自定义且名称不含厂商关键词的智能体回退现有字母/状态样式，不做远程图标拉取。当前外部 provider 仅 Qoder CN，其余映射由单测/规则覆盖但不代表对应 ACP 已接入。
- **验证范围**：本机 Windows 11 自动化与截图人工检查；未在 macOS 验证视觉/键位；未新增真实厂商联调；不移动 `milestone-*`、不改变 RC 未通过结论、不打 `v1.0.0-rc.1`。

## 审查与关闭（2026-12-27）

- 自查发现并关闭：
  - 折叠链路在受限 flex 容器中高度被压缩、点击被覆盖：为 `.timeline` 非空态子项设置 `flex-shrink: 0`，定向 E2E 重新通过。
  - 新建工作区默认填入的演示目录可能不存在，导致真正开会话时主进程校验失败：弹窗改为必填「目录路径」且仅登记已有绝对目录，提示不会创建/修改磁盘文件；E2E 在隔离数据目录创建真实临时目录验证。
  - 外部图标匹配顺序：`GitHub Copilot` 的通用关键词 `copilot` 可能抢占 `Microsoft Copilot`，调整规则顺序并移除重复规则。
  - 新建任务输入框 `autoFocus` 覆盖 AppShell 焦点行为：改为挂载后定时 `focus`，保持既有键盘/路由焦点契约。
  - 新建任务发送按钮与 E2E 断言统一为既有契约「发送」，保持原功能不回归。
- 测试观察项：全量 E2E 中 `prototype.spec.ts` 曾在较早一次并发负载下出现导航时序失败（点击「收件箱」后仍停留 `/sessions`），隔离重跑 3/3 通过，最终全量复跑 47/47 通过且原型用例全部通过；未修改该用例断言。
- 自动化证据以 Windows 11 本机为准；无未关闭 P0/P1 代码问题。
