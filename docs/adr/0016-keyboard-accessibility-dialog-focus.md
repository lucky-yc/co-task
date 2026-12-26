# ADR-0016：核心页面键盘可达自动化与外部状态弹窗焦点归还

- 状态：已接受（2026-12-26，M7 后补验；不改变带缺口里程碑结论）
- 相关：方案书 §8.4「核心页面键盘可达且自动对比度通过」、§7.2、ADR-0006、ADR-0013、ADR-0014、`tests/e2e/specs/keyboard-a11y.spec.ts`、`apps/desktop/src/renderer/components/ModalContent.tsx`、`docs/plan/status.md`

## 背景

M6/M7 验收矩阵与发布检查表把「核心页面键盘可达且自动对比度通过」记录为**部分通过**：`check:contrast` 只审计设计 token 对比度，视觉基线只验证静态渲染；引导向导虽有 radiogroup 键盘处理与焦点样式，但没有 DOM 焦点遍历或弹窗焦点管理的自动化证据。该缺口属于不依赖外部输入、可在本机补齐的验证范围。

在编写键盘 E2E 时发现两个真实缺陷：

1. 应用内 13 处 Radix `Dialog.Content` 均由外部状态打开，没有 `Dialog.Trigger`。Radix Dialog 的 `onCloseAutoFocus` 会阻止默认恢复并尝试聚焦 `context.triggerRef.current`；当 trigger 不存在时焦点不会归还任何控件，键盘用户关闭弹窗（如新建任务）后焦点落回 `body`。
2. 独立待办窗入口 `widget.html` 未加载设计 token：`tokens.css` 仅经主窗口 `app.css` 打包，独立待办窗只引入 `widget-ui.css` 与透明样式，`var(--accent)` 等变量未定义，导致控件焦点轮廓声明失效（计算 `outline-style: none`），主题/配色变量也未解析；待办窗预览在主窗口文档内渲染，因此此前的预览截图与视觉基线未暴露该问题。

## 决策

### 1. 共享 `ModalContent` 归还焦点

- 新增 `apps/desktop/src/renderer/components/ModalContent.tsx`，包装 `Dialog.Content`：挂载时用 `useState` 惰性初始化记录当前焦点元素（提交前读取，早于输入框 `autoFocus` 与 Radix FocusScope 的焦点移动；若焦点在 `body` 或不存在则记为 `null`）。
- `onCloseAutoFocus` 先调用调用方传入的回调；若调用方已 `preventDefault` 则直接返回。否则 `preventDefault` 跳过 Radix 依赖 `Dialog.Trigger` 的默认处理，将焦点归还给仍挂载的打开者；若打开者已卸载、不可聚焦或聚焦未生效，则回退到 `#main-content`。
- 7 个渲染层文件（`OnboardingWizard.tsx`、`TaskDialogs.tsx`、`WidgetPreviewDialog.tsx`、`AgentsPage.tsx`、`InboxPage.tsx`、`SessionsPage.tsx`、`StatsView.tsx`）共 13 处 `Dialog.Content` 替换为 `ModalContent`；`Dialog.Root/Portal/Overlay/Title/Description/Close` 保持不变。弹窗 DOM 结构不变，视觉基线无需更新。

### 2. 待办窗入口加载设计 token

- `apps/desktop/src/renderer/widget.tsx` 增加 `import '@cotast/ui/tokens.css'`（`@cotast/ui` 已导出该样式入口）；独立待办窗构建产物加载包含 token 定义的 CSS chunk，`ThemeProvider` 写入的 `data-theme`/`data-accent` 可正常解析 `--accent` 等变量，焦点轮廓与主题配色恢复。主窗口与预览基线未改动。
- 焦点快照在活动元素自身无轮廓时检查祖先容器轮廓，以识别 `.widget-add:focus-within` 在快速添加输入框外框绘制的焦点环（输入框自身 `outline: none` 是既有设计）。

### 3. 键盘无障碍 E2E（`tests/e2e/specs/keyboard-a11y.spec.ts`）

新增 4 项 Playwright Electron 用例，断言焦点存在、可见、可读名称（`aria-label`/`placeholder`/`title`/文本或关联 label）且活动元素或其容器计算样式 `outline-style !== none`、`outline-width > 0`：

1. **引导向导**：主题/配色 radiogroup 用 `Home`/`ArrowDown` 切换并同步 `html[data-theme]`/`data-accent`；键盘 Enter 逐步推进 5 步；第 5 步首个任务输入框自动聚焦；键入标题后 Enter 完成，向导隐藏、总览标题可见且桌面待办出现该任务。
2. **跳过链接、主导航与六个核心页面**：首次 Tab 聚焦 `.skip-link` 且可见轮廓；Tab 到主导航，Shift+Tab 返回后 Enter 聚焦 `#main-content`；依次键盘进入任务/收件箱/智能体/会话/设置/总览，校验 hash、h1 与主内容焦点，并在每个页面从主内容区开始逐次 Tab 直至焦点离开主内容区（上限 100 步），断言每个停靠点可见、有名称、轮廓可见。这覆盖每页初始状态下主内容区的全部 Tab 顺序。
3. **设置页、任务弹窗与待办窗预览**：设置页主题/配色 radiogroup 键盘切换并轮询 `api.appearance.get()` 持久化为 `dark:amber`；任务页 `任务视图` 分段控件 `ArrowRight`/`ArrowLeft` 切换；键盘打开新建任务弹窗，标题输入自动聚焦且轮廓可见，Escape 关闭后焦点与可见轮廓归还「新建任务」；键盘打开待办窗预览，从首个焦点起按 Tab 直至焦点在弹窗内回绕到起点（上限 20 步），每一步都位于弹窗内且轮廓可见，证明焦点陷阱不逃逸，Escape 关闭后焦点与可见轮廓归还「待办窗」。
4. **待办窗**：Tab 到「更多选项」Enter 打开菜单，焦点落在「隐私模式」，`ArrowDown` 移动到「点击穿透」，Escape 关闭并归还菜单按钮；Tab 遍历至快速添加输入框（每一步焦点均需可见轮廓，输入框由 `.widget-add:focus-within` 外框提供），键入并 Enter 创建待办；Tab 到完成复选框 Space 完成，聚焦撤销按钮 Enter 恢复，并校验主窗口待办计数「1」。

### 4. 验证结果（2026-12-26）

- `corepack pnpm verify`：通过（typecheck/lint；contrast 79 enforced pairs / 4 waived / 0 failure；vitest 81 文件 648 项；契约 2 文件 8 项；递归构建）。
- `corepack pnpm test:e2e`：**33/33** 通过（3.8m；新增 4 项，原 29 项无回归；在待办窗 token 修复与测试加固后全量复跑）。
- 定向复跑 `specs/keyboard-a11y.spec.ts`：**4/4** 通过（13.1s）。
- `corepack pnpm test:security`：12 文件 80 项通过。
- `corepack pnpm test:visual`：11/11 通过（无基线变化）。
- 合并 `main`（`d2327f6`）后主线复跑：`verify`、安全 12 文件 80 项、视觉 11/11、全量 E2E 33/33（3.9m）通过。

## 后果

- 键盘用户可通过键盘完成引导、主导航与六个核心页面主内容区遍历、设置页单选/分段控件、任务弹窗与待办窗预览的打开/关闭；关闭弹窗后焦点稳定回到打开它的控件，13 处弹窗共享同一修复。独立待办窗恢复主题/配色变量解析，控件焦点轮廓可见。
- 「核心页面键盘可达且自动对比度通过」从「部分（无自动化）」转为**通过（本机 Windows 11 自动化范围）**；`docs/plan/m7-acceptance-matrix.md` §2、`docs/release/release-checklist.md` 第 14 项与 `docs/plan/status.md` 同步更新。
- 限制与未验证：仅自动遍历六个页面初始状态下的主内容区，不覆盖每个页面打开后的全部弹窗/抽屉逐一断言；13 处弹窗中仅新建任务与待办窗预览强断言焦点归还，其余 11 处未逐一断言（其中 `analyze-dialog`（InboxPage）与 `add-agent-dialog`（AgentsPage）在 `tests/e2e` 无既有 E2E 覆盖，其余 9 处仅有既有打开/关闭引用）；测试快照的祖先轮廓检查未限定 `:focus-within`（复审确认为非阻断：当前 CSS 下不会误认，后续可收紧）；不验证屏幕阅读器/无障碍树朗读、焦点顺序的语义合理性、局部文字对比度或 macOS；不替代真实安装包验证。Windows 签名/公证/macOS 13+、真实 2 个 ACP Agent、真实三源账号、真实 staging/升级安装、Beta 崩溃自由会话率与 §7.2 其余性能差距仍未关闭。
- **RC 结论不变**：§8.4 #3 与 #11 未通过，发布检查表未签署通过；不移动 `milestone-m7`，不创建 `v1.0.0-rc.1`，不改变「带缺口里程碑、不可发布」结论。

## 审查与关闭

- 初审（代码审查员）：同意合并，无 P0/P1。P2：文档中「其余弹窗由既有 E2E 验证」表述过度声明（`analyze-dialog`、`add-agent-dialog` 无既有 E2E 引用）。P3：状态账本过早写「已关闭」、预览焦点陷阱断言偏弱、标签回退逻辑不可达、待办窗固定 3 次 Tab 较脆弱。已在 `d521c57` 与文档提交中处理：测试改用回绕循环与可达标签提取，待办窗改为 Tab 循环并暴露、修复独立入口缺少 token；文档改为准确披露 11 处未逐一验证及 2 处无既有 E2E 覆盖；状态账本更新为准确状态。
- 复审（代码审查员，2026-12-26）：审查 `9a9aceb..b1cb3fb` 四个提交（`dcffd91`、`e4bb018`、`d521c57`、`b1cb3fb`），**同意合并，未发现 P0/P1/P2/P3 问题**。逐项核实初审问题关闭：文档准确披露 11 处未逐一断言及 `analyze-dialog`/`add-agent-dialog` 无既有 E2E（其余 9 处有引用）；状态账本无提前关闭/合并表述；预览回绕循环、标签回退、待办窗 Tab 循环与 token 导入均已落实；全仓无遗留 `Dialog.Content` 直接使用；构建产物 `widget-*.css` 含 `--accent`，主窗口不受影响；日志数字与文档一致。非阻断建议：测试快照祖先轮廓检查后续可限定 `:focus-within`。
- 关闭：审查通过；`feat/m7-keyboard-a11y` 以 `--no-ff` 并入 `main`（`d2327f6`，2026-12-26）；主线复跑 `verify`（contrast 79/4/0、vitest 81 文件 648 项、契约 2 文件 8 项、递归构建）、安全 12 文件 80 项、视觉 11/11、全量 E2E 33/33（3.9m）通过，详见 `docs/plan/status.md`。`milestone-m7` 仍指向 `e8bb6c0`，不创建 `v1.0.0-rc.1`。

## 备选

- **为每个弹窗补 `Dialog.Trigger` 或手写 trigger ref**：拒绝；这些弹窗由键盘快捷键、菜单、列表/空态等多入口与外部状态打开，逐处补 trigger 需改动 7 个组件并仍无法覆盖程序化/嵌套打开路径，集中在 `ModalContent` 处理更小且一致。
- **让焦点回退到 `body` 或仅依赖 Radix FocusScope 默认恢复**：拒绝；已实测外部状态弹窗无 trigger 时焦点丢失，必须显式归还并保留主内容区兜底。
- **仅在视觉/对比度审计中宣称键盘可达**：拒绝；对比度 token 审计和截图不能证明 Tab 顺序、焦点可见性、弹窗焦点陷阱与归还。
- **仅在测试中放宽轮廓断言或在 `widget-ui.css` 复制 token**：拒绝；独立待办窗确实未加载 token，放宽断言会掩盖焦点不可见与主题变量失效；从 `@cotast/ui/tokens.css` 单一来源导入既修复问题又保持与主窗口一致。
- **对所有弹窗与抽屉逐一新增 E2E 焦点归还断言**：本次仅对新建任务与待办窗预览强断言；其余 11 处中 9 处有既有 E2E 打开/关闭引用（未断言焦点归还），`analyze-dialog` 与 `add-agent-dialog` 无既有 E2E 覆盖；如需更全覆盖可在后续补验中扩展，不改变共享修复。
