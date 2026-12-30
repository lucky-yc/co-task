# CoTask

本地优先、以任务为轴、厂商中立的 ACP 智能体工作台桌面端。

- 项目方案书：[docs/项目方案书.md](docs/项目方案书.md)（V1.2）
- 执行状态账本：[docs/plan/status.md](docs/plan/status.md)
- §8.4 验收矩阵与缺口：[docs/plan/m7-acceptance-matrix.md](docs/plan/m7-acceptance-matrix.md)
- M8 验证与验收矩阵：[docs/plan/m8-verification-matrix.md](docs/plan/m8-verification-matrix.md)
- 架构决策记录：[docs/adr/](docs/adr/)
- 用户指南：[docs/user-guide.md](docs/user-guide.md) · 安装与构建：[docs/install.md](docs/install.md) · 隐私说明：[docs/privacy.md](docs/privacy.md) · 插件 SDK：[docs/sdk.md](docs/sdk.md) · 发布检查表：[docs/release/release-checklist.md](docs/release/release-checklist.md) · 签名/更新 Runbook：[docs/release/signing-runbook.md](docs/release/signing-runbook.md)

## 快速开始

需要 Node.js 24（见 `.node-version`）与 corepack 管理的 pnpm：

```bash
corepack pnpm install
corepack pnpm build
corepack pnpm --filter @cotask/desktop dev
```

仅运行已构建产物：`corepack pnpm --filter @cotask/desktop preview`。开发/隔离测试可用 `COTASK_DATA_DIR=<绝对路径>` 指定数据目录（仅未打包构建生效，打包应用忽略）。更多安装、打包与故障排查见 [docs/install.md](docs/install.md)。

## 应用效果展示

> 以下截图除「多智能体协同会话」取自本机真实会话界面外，均由 [tests/e2e/scripts/capture-readme-screenshots.mjs](tests/e2e/scripts/capture-readme-screenshots.mjs) 在隔离的临时数据目录中自动生成：使用本地 mock ACP 智能体、mock 禅道 / GitHub Issues / LLM 服务、受控的外部智能体 CLI 夹具与演示数据，并对本地路径做了脱敏替换。截图只用于展示当前实现形态，不代表真实外部依赖的兼容性验收；真实依赖与发布缺口见文末说明。

### 总览与一句话创建

**总览工作台**：聚合“需要我处理”的权限请求 / 等你回复 / 待验收事项、关键指标卡、进行中的任务与桌面待办；点击“去处理 / 去回复 / 去验收”可直达对应任务或会话。

![总览工作台](docs/screenshots/overview.png)

**一句话创建任务**：用自然语言描述任务，经配置的模型服务解析为可修改的草稿（标题、优先级、项目、智能体、截止时间、描述），确认后才会写入任务列表。

![一句话创建任务草稿](docs/screenshots/quick-capture.png)

### 任务与实时会话

**任务看板**：以“待执行 → 执行中 → 待验收 → 已完成 / 已取消”五列呈现任务状态机，支持按项目、智能体与来源筛选，并可在看板 / 列表视图间切换。

![任务看板](docs/screenshots/tasks-board.png)

**实时会话与权限审批**：在 ACP 会话中查看智能体回复与工具执行；当智能体请求写入文件时，时间线停在待确认的权限卡片，选择“允许一次 / 本会话始终允许 / 拒绝”后才会继续执行。对话区支持 GFM Markdown、代码块语言标签与一键复制、发送与流式输出时自动跟随底部（手动上滚可暂停并点击回到底部）；连续的思考、工具调用与计划链路默认折叠为「已处理」。

![实时会话权限审批](docs/screenshots/session-permission.png)

**多智能体协同会话**：同一个会话可同时协作多个外部智能体——首条消息用 `@智能体` 指定本轮执行的根智能体，智能体之间也可用独立成行的 `@名称 任务` 互相委派，委派过程以卡片展示状态与结果摘要；多个智能体共享当前会话记录（经脱敏与长度截断），后续追问可由任一智能体汇总此前所有发言（如图中豆包汇总与 Qoder CN 的对话记录）。每条回复按智能体身份展示图标、名称、模型、思考强度与时间/耗时，工具链路归属到具体智能体。输入区为卡片式，支持 `@` 引用智能体 / 工作区文件 / 工作区 / 任务、`/` 命令面板、附件与图片、权限模式（只读 / 询问 / 自动接受编辑 / 全部放行）、模型与思考强度选择；底部显示「本地」与上下文用量，消息仅保存在本地会话记录。

![多智能体协同会话](docs/screenshots/session-collaboration.png)

**工作区与最近任务**：左侧导航栏将对话组织为「工作区」目录树与「最近任务」，支持搜索、按工作区目录 / 智能体分组、排序与折叠，以及新建工作区（仅登记本机已有目录，不修改磁盘文件）与新建会话；会话页与各弹窗、收件箱共用工作区选择器，智能体完成的工具调用输出在时间线汇总为可打开的「输出产物」。

### 收件箱、智能体与外部智能体

**收件箱**：禅道与 GitHub Issues 两个内置数据源经插件宿主同步到统一入口，列表展示来源、标题与处理操作；外部事项可转为任务并保留来源关联，或忽略处理。

![收件箱](docs/screenshots/inbox.png)

**智能体**：预置“周报整理 / 需求拆解 / 代码审阅”等工作方式，展示默认模型与调用说明，也可新建自定义智能体。

![智能体](docs/screenshots/agents.png)

**外部智能体**：检测本机 Qoder CN、WorkBuddy（CodeBuddy CLI 国内版）与 Doubao（豆包 CLI）的安装与登录状态，展示版本、环境就绪情况，并提供启停、重新检测、按提供方登录/退出登录与运行设置（默认模型、思考强度、启动超时）；其余外部智能体以静态可安装目录展示接入状态。

![外部智能体](docs/screenshots/external-agents.png)

### 桌面待办窗、外观、状态栏与用量统计

**底部状态栏与智能体额度**：首页与设置页共享底部状态栏，展示数据库真实状态与已启用外部智能体的图标、名称、剩余额度百分比和额度轨；悬浮或键盘聚焦时以小卡片展示总积分、剩余积分与厂商单位（Qoder CN 为 Credits、WorkBuddy 为积分；Doubao 暂未提供额度接口时如实显示 `—` 与原因），停用后即时隐藏；右侧显示当前主题与配色。

**桌面待办窗（展开视图 340×460）**：与总览“桌面待办”同源，展示待办标题、关联智能体、截止时间与等待回复 / 授权标记；预览中可切换折叠胶囊、隐私模式、点击穿透与不透明度。

![桌面待办窗预览](docs/screenshots/widget-todo.png)

**外观与主题**：支持浅色 / 深色 / 跟随系统与五种低饱和配色，切换即时生效并持久化，主窗口与待办窗同步更新。

![设置：外观与主题](docs/screenshots/settings-appearance.png)

**用量统计**：按最近 7 / 30 天或今日查看回合数、成功率、平均 / P95 耗时、Token 上报与覆盖率、已上报 / 估算费用、按日 Token 趋势、按智能体聚合，以及任务助手调用与草稿采纳情况。

![用量统计](docs/screenshots/usage-stats.png)

### 其他已实现能力

- **检查与更新**：设置页「检查与更新」以 GitHub Releases 为更新源，按版本与预发布过滤检测更新、流式下载安装包并校验 sha256，下载完成后由用户显式点击启动安装程序；可开启「接受 Beta 版本」接收预发布版本。
- **窗口关闭确认**：关闭主窗口时弹出确认（取消 / 最小化到托盘 / 退出），可记住非取消选择；托盘提供显示窗口、待办窗、快速捕获与退出等入口。
- **输出产物**：智能体完成的工具调用输出会在会话时间线汇总为「输出产物」列表，可安全打开（可执行文件被阻止）。

### 重新生成截图

截图脚本依赖已构建的桌面产物（`apps/desktop/out`），在仓库根目录执行：

```bash
pnpm install
pnpm build
node tests/e2e/scripts/capture-readme-screenshots.mjs
```

脚本会启动本地 mock 服务与隔离数据目录，自动预置演示任务、会话与用量数据，并将 10 张截图写入 `docs/screenshots/`；不会连接真实外部服务，也不会读写本机现有的 CoTask 数据。`docs/screenshots/session-collaboration.png` 为本机真实会话截图，不由该脚本生成。

## 目录结构

- `apps/desktop`：Electron 应用（主进程 / preload / renderer / workers）
- `packages/*`：领域与协议包（`@cotask/*`）
- `packages/plugins/*`：内置数据源插件（禅道 / GitHub Issues）与未接入桌面的独立飞书多维表格插件包
- `tests/*`：mock 设施、契约测试、E2E / 安全 / 性能
- `docs/`：方案书、ADR、执行计划、证据与应用截图（`docs/screenshots/`）

## 常用命令

| 命令 | 说明 |
|---|---|
| `pnpm verify` | 类型检查 + lint + 单测 + 契约测试 + 构建 |
| `pnpm m0:smoke` | M0 六项冒烟（mock / 最小原型） |
| `pnpm test:contract` | 契约测试 |
| `pnpm test:e2e` | Playwright E2E |
| `pnpm test:security` | 安全用例 |
| `pnpm test:visual` | 可视化回归 |
| `pnpm perf` | 性能基准 |
| `pnpm package:win` | Windows 打包冒烟 |
| `node tests/e2e/scripts/capture-readme-screenshots.mjs` | 重新生成 README 应用截图（需先构建桌面产物） |

> 当前处于带缺口阶段，不可发布：真实外部依赖（真实多厂商 CLI 多智能体联调、真实禅道 / GitHub 账号、Windows 签名证书、Apple Developer ID + 公证、macOS 13+、真实 staging）未补齐，§8.4 #3/#11 与部分 §7.2/崩溃率缺口未关闭，不得打 `v1.0.0-rc.1`。已接入 Qoder CN、WorkBuddy 国内版、Doubao CLI 三个外部智能体与禅道 v1 只读数据源，并实现同一会话内多智能体 `@` 委派与共享会话上下文、底部外部智能体额度，以及 GitHub Releases 检查与更新（未验证签名升级安装）；其中 WorkBuddy/Doubao 与多智能体协同为 mock/自动化范围，真实国内账号与真实多智能体 ACP 联调未验证。详见验收矩阵、M8 验证矩阵与发布检查表。
