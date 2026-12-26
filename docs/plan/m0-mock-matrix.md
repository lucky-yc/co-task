# M0 Mock 能力矩阵与风险 / 待补清单

- 日期：2026-12-25（M7 后补验更新：2026-12-26）
- 依据：ADR-0006（mock 先行口径）、ADR-0015、`docs/plan/status.md`、`docs/evidence/m0/`
- 口径：下列「通过」均为 **mock 级或最小原型级证据**，不代表真实厂商/Agent 兼容性；真实待补项见 §3。

## 1. 六项冒烟能力矩阵

| # | 冒烟区域 | 已验证能力 | 替身 / 环境 | 结果与证据 | 保真假设 / 边界 | 真实待补 |
|---|---|---|---|---|---|---|
| 1 | 透明待办窗 | 无边框/透明/置顶/不进任务栏；alpha 20–100 钳制；折叠 180×48（M3 起；M0 初版 220×44）；点击穿透 + 全局快捷键恢复；位置记忆与多屏钳制；`window.api.widget` IPC 桥（getState/setFolded/onState + DOM 状态同步）；CSP 阻断内联脚本 | 真实 Electron 45.8.2 窗口，Windows 11 桌面会话 | 16/16（M0 初版 14/14，M3 起 16/16）；`widget-smoke.json`、`widget-expanded.png`、`widget-folded.png` | 快捷键恢复以程序化调用验证，非物理按键；`capturePage` 截图为不透明背景；单显示器/主屏场景 | macOS 13+；物理按键；异常显卡降级；多屏混合 DPI |
| 2 | ACP 宿主 | 握手；流式消息/思考/工具调用/计划；权限请求；fs 读/写（PathGuard 限制工作区）；terminal；取消；`session/list|load|resume|close`；`usage_update`；Draft `token_usage`；未知 `sessionUpdate` 透传；4 种能力 profile 与 unsupported 报错 | 独立实现 `tests/mock-acp-agent`（JSON-RPC over stdio，非官方 SDK 服务端）+ 官方 `@agentclientprotocol/sdk` 客户端 | 64/64；`acp-smoke.json` | mock 按 ACP v1 协议与官方 SDK 类型实现，非真实 Agent 行为；无真实模型延迟/配额/中断；用量数值为固定夹具 | 2 个真实 ACP Agent 能力矩阵与用量（8.4 #3）；压缩重连；权限真实交互 |
| 3 | MCP 建任务与作用域 | `mcp-bridge` stdio JSON-RPC；工具清单 6 工具；默认关闭 → pending/deny；开启 → `task_create` 在 `ws-b` 创建；`session_token` 仅经环境变量、仅放 header 不入 RPC body 且不写日志；工具参数伪造 token/workspace 字段被 zod 拒绝且不触发 RPC；401/500 映射；未知工具 JSON-RPC error；token→session/workspace 注册表隔离 | 本地 HTTP RPC stub（`tests/smoke/mcp-smoke.mjs` 内置）+ 真实 `packages/mcp-bridge` CLI + `tests/mock-acp-agent/src/mcp-client.js`（mock Agent MCP stdio 客户端）；打包应用内回环由 release 冒烟覆盖（ADR-0015） | 20/20；`mcp-smoke.json`；release 冒烟 `packaged-mcp-bridge-rpc-loopback` 与 `packaged-mcp-bridge-rejects-invalid-token` 通过（17/17） | RPC stub 模拟主进程接口，token 注册表由 stub 维护；未接真实 Agent；`@modelcontextprotocol/server` 2.6.0 协议 `2025-11-25`；打包应用内 bridge→主进程 RPC 回环仅覆盖只读 `task_list` 与无效 token 401（写工具由 mcp-smoke/单测/安全测试覆盖） | 真实 Agent 调 MCP 的兼容性（stdio 启动/参数/认证） |
| 4 | 插件宿主 + 三源 | utilityProcess 托管；出网白名单（`$config.baseUrl`）；回环/链路本地默认拦截，仅未打包冒烟宿主按请求字段 `allowLoopbackForTests` 放行本地 mock（`app.isPackaged` 直接拒绝、worker 不读 loopback 环境变量、worker 环境变量白名单）；DNS 钉选与每跳重定向重校验；禅道/飞书多维表格/GitHub Issues 首次、增量、分页、去重、401/429（含 retryAfterMs）、结构异常 → `schema_mismatch`；飞书 tenant token 跨运行缓存并过期重取；GitHub 默认排除 PR | `tests/mock-services` 本地 mock + `apps/desktop/src/workers/plugin-host.ts`（真实 utilityProcess，Electron 45.8.2 / Node 24.24.0） | 17/17 + `plugin-worker-smoke.json` 3/3；`plugin-smoke.json`；当前安全套件 12 文件 80 项 | mock 按官方 API 形状编写并记录假设；无真实限流速率/分页令牌过期；GitHub ETag/304 已处理但未持久化 | 真实禅道/飞书/GitHub 账号与端点；禅道目标版本 REST 与鉴权；飞书多维表格字段映射；真实限流；ETag 持久化随 M4 同步引擎补 |
| 5 | 会话回放导入 | mock Agent `session/list` → 选择 → `load` 回放（11 条 update，含重复 eventId、未知类型、工具历史、plan、usage_update、Draft token_usage）；临时 SQLite 暂存表 + `BEGIN IMMEDIATE` 原子替换；幂等刷新不覆盖元数据；重复 id 保留首条；未知类型计数；`maxEvents`/`maxBytes` 截断；单飞锁冲突；提交前故障注入回滚 | `tests/mock-acp-agent` + `packages/session-import` + `node:sqlite` 临时数据库文件 | 34/34；`session-smoke.json` | 回放数据为固定 11 条 update；未测超长会话回放耗时与内存；`node:sqlite` 与打包 `better-sqlite3` 是两套驱动（M1 统一 schema/仓储时对齐） | 真实 Agent 回放时长/上限/续聊；超大会话截断体验；导入后事件投影 |
| 6 | 未签名 NSIS + 本地更新源 | v0.0.1/v0.0.2 未签名 NSIS 产物与 `latest.yml` sha512/size 校验；Electron Fuses 前 8 字节与配置一致；打包内置 Node `mcp-bridge`（`node.exe`/`cli.mjs`/许可证）独立握手；打包应用内 bridge→主进程 loopback RPC 完成 `task_list`（含 `auditId`）且无效 token 返回 401；打包后 `better-sqlite3` 从 `app.asar.unpacked` 加载（WAL 日志模式、FTS5 可查询）；v0.0.1 对 v0.0.1 feed 判定 up-to-date；v0.0.1 从本地 feed 检测并下载 v0.0.2，sha512 与 `latest.yml` 一致；下载前清理 updater 缓存 | `scripts/package-win.mjs` + electron-builder 26.18.0 + `electron-updater` 6.8.11 + 本地静态服务器（127.0.0.1）；v0.0.1-r8 / v0.0.2-r7（M7 后补验重打） | 17/17（M7 后补验，ADR-0015）；`release-smoke.json`、`packaged-sqlite.json`、`update-up-to-date.json`、`update-downloaded.json` | **未签名**；generic provider 本地静态源；未执行 `quitAndInstall` 安装升级；仅 win32-x64；回环冒烟仅覆盖只读 `task_list` + 无效 token 401，探针依赖显式 CLI 开关并即时清理 | Windows 代码签名证书；Apple Developer ID + 公证 + stapling；macOS 13+ 构建与透明窗；`quitAndInstall` 升级安装/卸载（本机卸载器曾挂起）；NSIS 差分更新；真实 staging/CDN |

### 1.1 ACP mock 能力 profile

| profile | `session/list` | `session/load` | `session/resume` | 用途 |
|---|---|---|---|---|
| `full` | 支持 | 支持 | 支持 | 全流程、取消、权限/fs/terminal、用量变体 |
| `list-only` | 支持 | -32601 `capability_not_advertised` | -32601 | 能力提示与降级路径 |
| `load-only` | -32601 | 支持 | -32601 | 仅导入历史、不可续聊 |
| `resume-only` | -32601 | -32601 | 支持 | 会话续聊能力探测 |
| `unsupported` | -32601 | -32601 | -32601 | 不支持提示，不显示伪造入口 |

## 2. Mock 保真假设与偏差风险

| 来源 | 假设 | 偏差风险 | 处置 |
|---|---|---|---|
| 禅道 | `lastEditedDate` 按本地墙钟 `+08:00` 解释后与 `since` 严格大于比较；Token 头鉴权；分页参数 `pageSize` | 目标禅道版本时区/字段格式/鉴权可能不同 | 真实账号到位后先做只读联调并更新适配器测试夹具（M4 后补验） |
| 飞书多维表格 | 内部应用 `tenant_access_token` 接口、`records/search` 分页与 `last_modified_time` 毫秒时间戳 | 字段类型/视图筛选/限流与真实租户差异 | 真实账号联调；字段映射在收件箱页可配置（M4） |
| GitHub Issues | `Link` 分页、`since` 查询、默认排除 PR、ETag/304 | 未持久化 ETag，刷新会重复拉取；GitHub Enterprise 基址需配置 | 持久化 ETag 留给同步引擎（M4）；真实 token 联调 |
| ACP | 基于官方 SDK 类型与协议版本 1；mock 独立实现服务端；固定 3 个 fixture 会话 | 真实 Agent 能力差异、进度/权限/终端变体、流式取消时机 | 真实 2 Agent 能力矩阵为 M6/M7 硬门槛（8.4 #3） |
| MCP | 协议 `2025-11-25`；RPC 为本地 stub，按 `x-cotast-session-token` 查 session/workspace 注册表；工具 `task_create/task_update/task_list/todo_add/inbox_list/inbox_link_task`；mock Agent 通过 `mcp-client.js` 走 stdio | 真实 Agent 的 MCP 客户端配置方式各异；真实 Agent 调 MCP 的认证/启动参数差异 | 真实 Agent 兼容性补验；打包应用内 bridge → 主进程 RPC 回环已由 release 冒烟 17/17 补验（ADR-0015，仅只读 `task_list` + 无效 token 401） |
| 更新 | generic provider + 本地 127.0.0.1 静态源；缓存清理后可稳定复现下载 | 真实 CDN/staging 的 HTTPS、重定向、鉴权与差分更新未验证（M6 仅本地 feed） | 真实 staging 待补验；签名后重跑 |

## 3. 风险与待补清单

| 风险 / 缺口 | 影响 | 触发 / 截止里程碑 | 责任与动作 |
|---|---|---|---|
| 2 个真实 ACP Agent 未实测 | 8.4 #3 硬门槛未通过；能力矩阵与用量可能偏差 | 8.4 #3；M6/M7 前必须补 | 用户提供 Agent；测试工程师建能力矩阵并补验 |
| 三源测试账号未联调 | 真实鉴权/字段/限流可能不匹配 mock | M4 后真实联调 | 用户提供账号；全栈 C 修正适配器 |
| 无 Windows 签名证书 | 安装包未签名；8.4 #11 未通过 | M6 入口 | 用户提供证书；全栈 A 按 `docs/release/signing-runbook.md` 执行 |
| 无 Apple 证书与 macOS 13+ 机器 | macOS 构建/签名/公证与透明窗未验证 | M6/M7 | 用户提供；CI 预留 macOS 矩阵并标明未执行 |
| `quitAndInstall` 升级安装未验证；卸载器挂起 | 升级/卸载体验可能不可用 | M6 打包加固 | 全栈 A 在干净 Windows 11 VM 验证安装→升级→卸载，定位 `Un_A.exe` 挂起 |
| 插件 SDK 许可证与仓库归属未定 | 影响 SDK 发布与外部插件生态 | M0 汇报时确认 | 项目经理请用户确认（建议 Apache-2.0、V1 暂留 monorepo） |
| 视觉基线仅 win32 | macOS/Linux 渲染差异无基线 | M6 CI 矩阵 | 各平台分别生成基线，不跨平台复用 |
| `better-sqlite3` 依赖预编译 ABI 150（`npmRebuild: false`） | 升级 Electron 或换平台可能加载失败 | 每次工具链升级 / 打包 | 升级时核对 prebuild ABI 并跑 `packaged-sqlite` 冒烟；必要时引入可重建环境 |
| 打包 renderer 包体较大（`TodoWidget` 635 kB / `index` 981 kB） | 冷启动与内存开销待测 | M6 性能基准 | 全栈 B/A 分析 shiki 等重依赖按需加载；纳入 M5/M6 性能基准 |
| 性能指标与崩溃自由会话 ≥ 99.5% 未测量 | M6/M7 退出条件未满足 | M6/M7 | 测试工程师建 `tests/perf` 基准与崩溃统计口径，样本不足如实标注；`pnpm perf` 脚本延期至 M5/M6 建立 |
| 打包应用保留 smoke 环境变量钩子（`COTAST_SMOKE_SQLITE_OUT` / `COTAST_UPDATE_SMOKE_FEED`） | 理论上外部环境变量可让打包应用执行冒烟路径并提前退出 | M3/M6 加固 | 已关闭（M6 安全加固）：移除全部 smoke/update 环境变量入口，改为显式 CLI 开关（`--cotast-smoke-*`）；更新冒烟仅接受回环 feed + 绝对输出目录，见 ADR-0013 |
| 真实会话回放规模未测（超长、内存、耗时） | 导入大历史可能卡顿/超限截断体验 | M5 会话同步 | 用大 fixture 压测回放与暂存替换；记录上限提示 |

## 4. 复现命令

```bash
corepack pnpm verify                  # typecheck + lint + contrast + 单测（81 文件 648 项）+ 契约（2 文件 8 项）+ 构建
corepack pnpm test:security           # 安全基线/契约测试（12 文件 80 项）
corepack pnpm test:db                 # Electron 内 better-sqlite3 WAL/FTS5 冒烟（需先 build）
corepack pnpm test:e2e                # Playwright E2E（29 项）
corepack pnpm test:visual             # 视觉基线（11 张，win32 基线）
corepack pnpm m0:smoke                # 六项冒烟（默认复用 release 产物；release 17 项）
corepack pnpm m0:smoke --rebuild-release   # 重新打包 v0.0.1 / v0.0.2 后冒烟
corepack pnpm m0:smoke --only=widget,acp   # 只跑指定区域
```

证据位于 `docs/evidence/m0/`：`m0-smoke-summary.json`、`widget-smoke.json`、`acp-smoke.json`、`mcp-smoke.json`、`plugin-smoke.json`、`plugin-worker-smoke.json`、`session-smoke.json`、`release-smoke.json`、`packaged-sqlite.json`、`update-up-to-date.json`、`update-downloaded.json` 及截图。
