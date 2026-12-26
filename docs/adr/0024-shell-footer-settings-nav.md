# ADR-0024：首页与设置页共享底部状态栏、设置左栏导航样式与待办窗入口整合

- 状态：已接受（2026-12-26；首页壳与设置导航整合；独立分支 `feat/shell-footer-settings-nav`）
- 相关：`docs/项目方案书.md` §1.4 / §4.6.2 / §4.6.3 / §4.6.5 / §8.4 #10、`docs/plan/m7-acceptance-matrix.md` #10、`docs/user-guide.md` §10、`tests/e2e/specs/settings.spec.ts`、`tests/e2e/specs/prototype.spec.ts`、`tests/e2e/specs/keyboard-a11y.spec.ts`、`tests/e2e/specs/visual.spec.ts`

## 背景

用户提出三项界面一致性要求：

1. 首页底部区域保持与设置页底部 `footer` 同步；
2. 设置页左侧导航区参考图示 UI 样式（圆角搜索、弱化分组标签、单行图标 + 标题、中性圆角选中填充），忽略参考图中的配置项目，字号需与全局设置统一；
3. 首页取消**桌面与偏好**，待办窗融入设置左侧导航区，移除首页 `sidebar__foot` 区域中的旧内容，将设置入口嵌入此区域。

改造前首页 `AppShell` 侧栏底部包含“桌面与偏好”分组（头像、原型版本、待办窗按钮和其他元信息），设置页拥有自己独立渲染的状态栏；新增或调整状态时必须同时改两处，容易漂移。设置页左栏仍保留旧的标题/副标题两行结构、强调色选中样式与独立字号；待办窗只能从首页侧栏按钮或总览卡片进入。

本次要求在独立新分支完成分析、开发、审查与测试验证，全部测试通过后再提交并合并 `main`。不新增 IPC / preload / 数据库契约，不改变待办窗自身交互与持久化范围。

## 决策

### 1. 首页与设置页共享底部状态栏

- 新增 `apps/desktop/src/renderer/components/AppStatusBar.tsx`，导出 `StatusTone`、`DbStatusMeta`、`resolveDbStatus`、`useSystemStatus` 与 `AppStatusBar`。
- `useSystemStatus()` 提升到 `AppShell`：两套壳共用同一份真实 `window.api.system.getStatus()` 状态、加载标志与重试回调；错误时如实降级为 `unavailable`，不伪造连接成功。
- `AppStatusBar` 提供共享渲染与布局（左侧 CoTask、数据库真实状态、“本地工作区 · 无云端同步”；右侧当前主题/配色色块与名称、原型版本标识）。设置页通过 `testId="settings-statusbar"`、`indicatorTestIdPrefix="settings"`、`ariaLabel="设置状态栏"` 保留既有定位；首页使用默认 `app-statusbar` / `app-db-indicator` / `app-appearance-indicator`。
- 首页壳结构改为列布局：`.app-shell` 内 `.app-shell__main` 包裹侧栏与主内容，`AppStatusBar` 位于主区域下方贴底，保证与设置页 `.settings-page` 中 footer 等宽等高。
- 状态栏字号统一使用全局令牌 `--text-2xs`（11px），移除原 11.5px 硬编码；数据库状态项添加 `role="status"`、`aria-live="polite"` 与包含状态详情的 `aria-label`，保留 `title` 供鼠标悬停查看详情。

### 2. 首页侧栏收敛与设置入口

- 主导航拆分为 `.sidebar__nav-list` 与 `.sidebar__foot`（仅“设置”链接）；`sidebar__nav-list` 中“工作区”分组标签位于“会话”上方，作为上半区（总览、任务、收件箱、智能体）与下半区（会话）的分隔标签，折叠态隐藏；设置链接使用 `data-testid="sidebar-settings-link"`，仍位于原有 `<nav aria-label="主导航">` landmark 内，保留既有键盘 Tab 顺序、`aria-label`、折叠态 title 与测试发现方式。
- 移除首页“桌面与偏好”分组（头像、原型版本与桌面待办说明）、“待办窗”按钮以及旧 `.sidebar__meta*` 内容；删除无用的 `.sidebar__section-label--spaced`、`.sidebar__meta*`、`.nav-item--button` 样式。
- 待办窗预览仍可通过设置左栏入口、总览“预览待办窗”按钮或 `WIDGET_PREVIEW_EVENT` 打开；首页侧栏不再承载待办窗按钮。

### 3. 设置页左侧导航样式与字号统一

- 参考图示重排左栏：圆角搜索框（`--text-sm`）；分组标签使用弱化说明色、`--text-2xs`、字距 `.08em`；导航项改为单行 18px 图标 + 标题按钮（`--text-sm`、`min-height: 36px`、8px 圆角），悬停使用 `--bg-hover`，选中使用中性填充 `color-mix(in srgb, var(--text-primary) 9%, var(--bg-sidebar))`，焦点可见 2px 主色轮廓；长标题保留省略号。
- 移除旧 `settings-nav__text` / `settings-nav__sub` 两行结构及强调色选中边框，保留 `aria-current="page"` 与 `aria-label`；导航项保持原生 `<button>` 键盘语义。
- 侧栏身份信息副标题与待办计数等零散字号统一到 `--text-2xs`，设置左栏字号全部来自全局令牌，不再局部硬编码。

### 4. 待办窗并入设置左侧导航

- `SettingsSectionId` 新增 `'widget'`，位于“界面”分组、外观之后：标题“待办窗”，描述“桌面透明待办窗 · 预览与状态”，关键词覆盖待办窗、桌面、窗口、透明、折叠、胶囊、隐私、点击穿透、不透明度与预览。
- 新增 `WidgetSection`：展示未完成待办计数徽章（来自渲染层 store 中未完成待办数）、待办窗规格说明与“打开待办窗预览”按钮（`data-testid="settings-open-widget"`）；仅展示与打开预览，不新增配置写入面（透明度等仍在待办窗自身菜单调整）。
- 交互语义：点击左栏“待办窗”导航项同时选中面板并派发 `requestWidgetPreview()`，保持原首页待办窗按钮“一键打开预览”的习惯；面板内按钮只打开预览；搜索自动切换与搜索框回车只定位面板（调用 `setActiveId`），不自动弹出预览，避免键盘用户在搜索时被弹窗夺走焦点。
- `prototype.spec.ts`、`keyboard-a11y.spec.ts`、`visual.spec.ts` 的待办窗打开路径统一改为“主导航 → 设置 → 待办窗”。

### 5. 路由与 props 收敛

- `AppShell` 对 `location.pathname` 去除尾部斜杠后匹配 `/settings`，`/settings` 与 `/settings/` 均渲染独立设置壳并始终从同一 `useSystemStatus()` 传入真实状态与重试回调。
- 移除 `Routes` 中从未命中的 `/settings` 子路由（设置壳由 `AppShell` 提前返回）；`SettingsPageProps` 的 `mainRef`、`hydrateError`、`hydrating`、`onRetryHydrate`、`systemStatus`、`statusLoading`、`onRetryStatus` 改为必填并移除 `noop` / 默认空状态，防止 footer 回退为“本地预览”或重试失效。
- 不新增 IPC / preload / DB 迁移；仅渲染层与测试/文档变更。

### 6. 测试与可访问性

- `settings.spec.ts` 增补：首页与设置页 footer 等宽等高且规范化文本一致；首页 `.sidebar__foot` 仅含“设置”链接、侧栏不含“桌面与偏好”、`.sidebar__nav-list` 中“工作区”标签位于“智能体”与“会话”之间；待办窗导航点击与面板按钮均可打开预览、展示未完成待办数；搜索回车定位待办窗且不打开弹窗、焦点留在搜索框；外观切换持久化后首页 footer 同步更新。
- `visual.spec.ts`、`visual-stats.spec.ts`、`m8-visual.spec.ts` 在路由启动/统计视图后等待 `[data-testid$="-db-indicator"]` 显示“数据库正常”，避免异步状态切换导致截图抖动；待办窗预览基线不变，其余 14 张含 footer 基线因字号令牌统一刷新并人工检查。
- 状态栏数据库状态改变时通过 `role="status"` / `aria-live="polite"` 播报；详情进入 `aria-label`，鼠标悬停仍可经 `title` 查看。

## 测试与证据

- 分支门禁（`feat/shell-footer-settings-nav`，基线 `main` `22370c7`）全部通过：
  - 类型检查 / lint：`pnpm -r --if-present typecheck`、`pnpm exec eslint .` 通过。
  - 对比度：`node scripts/check-contrast.mjs` 通过（79 enforced pairs / 4 waived / 0 failure）。
  - 单元测试：`pnpm exec vitest run --maxWorkers=1` 通过（89 文件 715 项，0 失败；默认高并发下既有 `session-sync-service` / `external-agent-service` 计时用例在本机抖动，串行稳定通过，未改动测试条件）。
  - 契约测试：`pnpm --filter @cotask/contract-tests test` 通过（2 文件 8 项）。
  - 构建：`pnpm --filter @cotask/desktop build` 与 `pnpm -r --if-present build` 通过。
  - 安全测试：`pnpm --filter @cotask/security-tests test` 通过（13 文件 87 项）。
  - 数据库冒烟：隔离 `COTASK_DATA_DIR` 下 `pnpm --filter @cotask/desktop test:db` 通过（`passed:true`）。
  - 视觉：`playwright test --project=visual --update-snapshots` 刷新 12 张首页侧栏基线并人工检查，随后 `--project=visual` 校验 15/15 通过（33.0s）；设置 2 张因 footer 刷新、待办窗预览 1 张不变。
  - 全量 E2E：`pnpm --filter @cotask/e2e test` 通过（44/44，3.8m；含 `settings.spec.ts` 5 项：两栏/状态栏/返回、首页 footer 同步与侧栏“工作区”位于“智能体”与“会话”之间、外观同步、搜索回车不弹窗、最小窗口无溢出）。
- 主线合并（`75e7370`，`--no-ff` 合入 `b03a43e`）复跑：类型检查 / lint 通过；对比度 79 enforced / 4 waived / 0 failure；Vitest 串行 89 文件 715 项通过（152.56s）；契约 2 文件 8 项通过；递归构建通过；安全 13 文件 87 项通过；DB 冒烟通过；视觉 15/15 通过（33.5s，无基线变化）；全量 E2E 44/44 通过（3.9m）。
- 日志（未入库）：`/tmp/cotask-unit-full-w1.log`、`/tmp/cotask-branch-fast.log`、`/tmp/cotask-branch-build-security.log`、`/tmp/cotask-branch-db.log`、`/tmp/cotask-visual-update.log`、`/tmp/cotask-visual-verify.log`、`/tmp/cotask-branch-e2e.log`；主线复跑：`/tmp/cotask-main-fast.log`、`/tmp/cotask-main-unit-w1.log`、`/tmp/cotask-main-db.log`、`/tmp/cotask-main-visual.log`、`/tmp/cotask-main-e2e.log`。

## 影响与权衡

- **共享组件 + 提升 Hook**而非在两处各自维护 footer：首页与设置页共用同一真实状态与布局，彻底消除文案/状态/高度漂移；代价是 `AppShell` 需要始终挂载状态 Hook，并让 `SettingsPage` 接收必填 props。
- **`/settings` 仍由 `AppShell` 分支渲染而非顶层路由**：延续 ADR-0023 的复用方式，保留 Toast、待办窗预览、引导向导、全局快捷键与数据同步；移除死路由并归一化尾斜杠后不存在无状态 footer 的旁路。
- **待办窗导航项点击即预览**：保留原首页按钮一步打开预览的效率；为兼顾键盘搜索，搜索回车与自动切换只选中面板，显式点击导航项或面板按钮才打开弹窗。
- **首页侧栏不再直接显示待办窗/桌面与偏好**：按需求收敛信息架构，避免同一入口在首页与设置重复；用户可从设置左栏或总览卡片进入待办窗预览。
- **状态栏字号 11.5px → `--text-2xs`（11px）**：视觉差异约 0.5px，换取全局字号令牌一致；相应刷新 14 张视觉基线并人工检查。
- **验证范围**：本机 Windows 11 自动化与截图人工检查；未在 macOS 验证视觉/键位；未新增真实数据库故障注入 E2E（只读/不可用仍由已有状态展示逻辑与单测覆盖）；`milestone-*` 保持原位，不改变 RC 未通过结论，不打 `v1.0.0-rc.1`。

## 审查与关闭（2026-12-26）

- 独立审查结论：无 P0 / P1；P2 1 项与 P3 5 项均已在本分支关闭：
  - **P2** 搜索 `Enter` 在待办窗上误触预览弹窗：`handleSearchKeyDown` 改为只调用 `setActiveId(first.id)`；补充搜索回车不弹窗且焦点留在搜索框的 E2E 断言。
  - **P3** 死 `/settings` 路由与 `SettingsPage` 兜底 props 可能导致 footer 失同步：移除死路由、路径去尾斜杠归一化、状态 props 必填并移除 `noop` 默认值。
  - **P3** 首页视觉基线依赖异步数据库状态但未等待：`visual.spec.ts`、`visual-stats.spec.ts`、`m8-visual.spec.ts` 启动后等待 `-db-indicator` 显示“数据库正常”。
  - **P3** 覆盖缺口：补充待办窗面板按钮点击、未完成待办计数徽章、搜索 `Enter` 不弹窗、外观变更后首页 footer 同步更新断言。
  - **P3** 数据库状态详情仅 tooltip：为状态栏数据库项添加 `role="status"` / `aria-live="polite"` 与包含详情的 `aria-label`。
  - **P3** 状态栏/品牌硬编码 11.5px：替换为全局 `--text-2xs`，视觉基线刷新并人工检查。
- 收尾补充需求：首页导航“工作区”分组标签移至“会话”上方作为上下分区隔断（位于“智能体”与“会话”之间，折叠态隐藏）；补充 E2E 结构断言并刷新 12 张首页侧栏视觉基线，分支门禁全部重跑通过（见「测试与证据」）。
