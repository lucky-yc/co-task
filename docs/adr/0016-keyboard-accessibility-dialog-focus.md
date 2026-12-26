# ADR-0016：核心页面键盘可达自动化与外部状态弹窗焦点归还

- 状态：已接受（2026-12-26，M7 后补验；不改变带缺口里程碑结论）
- 相关：方案书 §8.4「核心页面键盘可达且自动对比度通过」、§7.2、ADR-0006、ADR-0013、ADR-0014、`tests/e2e/specs/keyboard-a11y.spec.ts`、`apps/desktop/src/renderer/components/ModalContent.tsx`、`docs/plan/status.md`

## 背景

M6/M7 验收矩阵与发布检查表把「核心页面键盘可达且自动对比度通过」记录为**部分通过**：`check:contrast` 只审计设计 token 对比度，视觉基线只验证静态渲染；引导向导虽有 radiogroup 键盘处理与焦点样式，但没有 DOM 焦点遍历或弹窗焦点管理的自动化证据。该缺口属于不依赖外部输入、可在本机补齐的验证范围。

在编写键盘 E2E 时发现一个真实缺陷：应用内 13 处 Radix `Dialog.Content` 均由外部状态打开，没有 `Dialog.Trigger`。Radix Dialog 的 `onCloseAutoFocus` 会阻止默认恢复并尝试聚焦 `context.triggerRef.current`；当 trigger 不存在时焦点不会归还任何控件，键盘用户关闭弹窗（如新建任务）后焦点落回 `body`。

## 决策

### 1. 共享 `ModalContent` 归还焦点

- 新增 `apps/desktop/src/renderer/components/ModalContent.tsx`，包装 `Dialog.Content`：挂载时用 `useState` 惰性初始化记录当前焦点元素（提交前读取，早于输入框 `autoFocus` 与 Radix FocusScope 的焦点移动；若焦点在 `body` 或不存在则记为 `null`）。
- `onCloseAutoFocus` 先调用调用方传入的回调；若调用方已 `preventDefault` 则直接返回。否则 `preventDefault` 跳过 Radix 依赖 `Dialog.Trigger` 的默认处理，将焦点归还给仍挂载的打开者；若打开者已卸载、不可聚焦或聚焦未生效，则回退到 `#main-content`。
- 7 个渲染层文件（`OnboardingWizard.tsx`、`TaskDialogs.tsx`、`WidgetPreviewDialog.tsx`、`AgentsPage.tsx`、`InboxPage.tsx`、`SessionsPage.tsx`、`StatsView.tsx`）共 13 处 `Dialog.Content` 替换为 `ModalContent`；`Dialog.Root/Portal/Overlay/Title/Description/Close` 保持不变。弹窗 DOM 结构不变，视觉基线无需更新。

### 2. 键盘无障碍 E2E（`tests/e2e/specs/keyboard-a11y.spec.ts`）

新增 4 项 Playwright Electron 用例，断言焦点存在、可见、可读名称（`aria-label`/`placeholder`/`title`/文本或关联 label）且计算样式 `outline-style !== none`、`outline-width > 0`：

1. **引导向导**：主题/配色 radiogroup 用 `Home`/`ArrowDown` 切换并同步 `html[data-theme]`/`data-accent`；键盘 Enter 逐步推进 5 步；第 5 步首个任务输入框自动聚焦；键入标题后 Enter 完成，向导隐藏、总览标题可见且桌面待办出现该任务。
2. **跳过链接、主导航与六个核心页面**：首次 Tab 聚焦 `.skip-link` 且可见轮廓；Tab 到主导航，Shift+Tab 返回后 Enter 聚焦 `#main-content`；依次键盘进入任务/收件箱/智能体/会话/设置/总览，校验 hash、h1 与主内容焦点，并在每个页面从主内容区开始逐次 Tab 直至焦点离开主内容区（上限 100 步），断言每个停靠点可见、有名称、轮廓可见。这覆盖每页初始状态下主内容区的全部 Tab 顺序。
3. **设置页、任务弹窗与待办窗预览**：设置页主题/配色 radiogroup 键盘切换并轮询 `api.appearance.get()` 持久化为 `dark:amber`；任务页 `任务视图` 分段控件 `ArrowRight`/`ArrowLeft` 切换；键盘打开新建任务弹窗，标题输入自动聚焦且轮廓可见，Escape 关闭后焦点与可见轮廓归还「新建任务」；键盘打开待办窗预览，连续 6 次 Tab 焦点始终留在弹窗内且轮廓可见，Escape 关闭后焦点与可见轮廓归还「待办窗」。
4. **待办窗**：Tab 到「更多选项」Enter 打开菜单，焦点落在「隐私模式」，`ArrowDown` 移动到「点击穿透」，Escape 关闭并归还菜单按钮；Tab 到快速添加输入框键入并 Enter 创建待办；Tab 到完成复选框 Space 完成，聚焦撤销按钮 Enter 恢复，并校验主窗口待办计数「1」。

### 3. 验证结果（2026-12-26）

- `corepack pnpm verify`：通过（typecheck/lint；contrast 79 enforced pairs / 4 waived / 0 failure；vitest 81 文件 648 项；契约 2 文件 8 项；递归构建）。
- `corepack pnpm test:e2e`：**33/33** 通过（3.9m；新增 4 项，原 29 项无回归）。
- 扩展主内容区完整 Tab 遍历与焦点归还后可见轮廓断言后，定向复跑 `specs/keyboard-a11y.spec.ts`：**4/4** 通过（13.4s）。
- `corepack pnpm test:security`：12 文件 80 项通过。
- `corepack pnpm test:visual`：11/11 通过（无基线变化）。

## 后果

- 键盘用户可通过键盘完成引导、主导航与六个核心页面主内容区遍历、设置页单选/分段控件、任务弹窗与待办窗预览的打开/关闭；关闭弹窗后焦点稳定回到打开它的控件，13 处弹窗共享同一修复。
- 「核心页面键盘可达且自动对比度通过」从「部分（无自动化）」转为**通过（本机 Windows 11 自动化范围）**；`docs/plan/m7-acceptance-matrix.md` §2、`docs/release/release-checklist.md` 第 14 项与 `docs/plan/status.md` 同步更新。
- 限制与未验证：仅自动遍历六个页面初始状态下的主内容区，不覆盖每个页面打开后的全部弹窗/抽屉逐一断言（仅新建任务与待办窗预览断言焦点归还，其余弹窗由既有 E2E 打开/关闭回归覆盖）；不验证屏幕阅读器/无障碍树朗读、焦点顺序的语义合理性、局部文字对比度或 macOS；不替代真实安装包验证。Windows 签名/公证/macOS 13+、真实 2 个 ACP Agent、真实三源账号、真实 staging/升级安装、Beta 崩溃自由会话率与 §7.2 其余性能差距仍未关闭。
- **RC 结论不变**：§8.4 #3 与 #11 未通过，发布检查表未签署通过；不移动 `milestone-m7`，不创建 `v1.0.0-rc.1`，不改变「带缺口里程碑、不可发布」结论。

## 审查与关闭

- 待独立审查（提交后记录）。

## 备选

- **为每个弹窗补 `Dialog.Trigger` 或手写 trigger ref**：拒绝；这些弹窗由键盘快捷键、菜单、列表/空态等多入口与外部状态打开，逐处补 trigger 需改动 7 个组件并仍无法覆盖程序化/嵌套打开路径，集中在 `ModalContent` 处理更小且一致。
- **让焦点回退到 `body` 或仅依赖 Radix FocusScope 默认恢复**：拒绝；已实测外部状态弹窗无 trigger 时焦点丢失，必须显式归还并保留主内容区兜底。
- **仅在视觉/对比度审计中宣称键盘可达**：拒绝；对比度 token 审计和截图不能证明 Tab 顺序、焦点可见性、弹窗焦点陷阱与归还。
- **对所有弹窗与抽屉逐一新增 E2E 焦点归还断言**：本次仅对新建任务与待办窗预览强断言，其他弹窗已由既有 E2E 覆盖打开/关闭；如需更全覆盖可在后续补验中扩展，不改变共享修复。
