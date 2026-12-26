# ADR-0015：打包应用 MCP bridge → 主进程 RPC 回环冒烟补验

- 状态：已接受（2026-12-26，M7 后补验；不改变带缺口里程碑结论）
- 相关：方案书 §8.4 #5/#11、ADR-0004、ADR-0006、ADR-0013、ADR-0014、`tests/smoke/release-smoke.mjs`、`docs/plan/status.md`

## 背景

M6/M7 发布冒烟已验证打包内置 Node `mcp-bridge` 可以独立完成 stdio 握手，但当时 RPC URL 指向 stub 端口，未验证**打包应用内** bridge 进程 → 主进程 loopback RPC → SQLite 审计的端到端链路。该缺口在 M6 审查（P2-2）与 M7 验收矩阵 #11 中如实披露为未验证项，属于不依赖外部输入、可在本机补齐的验证范围。

## 决策

### 1. 打包态专用 CLI 冒烟开关

- `apps/desktop/src/main/smoke-hooks.ts` 新增 `--cotast-smoke-bridge-out=<绝对路径>`，仅当 `app.isPackaged === true` 且路径为绝对路径时生效，解析为 `{ bridge: { outPath, dataDir: dirname(outPath)/bridge-data } }`；不读取任何环境变量，继续沿用「显式 CLI 开关」边界（ADR-0013）。
- `apps/desktop/src/main/index.ts` 在单实例锁前把 `userData` 指向隔离的 `bridge-data` 目录，使冒烟不触碰真实用户数据；仅在提供该开关时把 `smokeBridge.outPath` 传给协作运行时。
- 安全测试 `tests/security/test/smoke-hooks.test.ts` 新增 1 项（共 5 项）：打包态 + 绝对路径生效、未打包/缺省/相对路径/空值均忽略；原有「主进程源码不读取冒烟环境变量」扫描继续通过。

### 2. 运行时探针与瞬态令牌

- `apps/desktop/src/main/services/collaboration-runtime.ts` 在 RPC 启动后、仅当 `smokeBridge` 存在时：在隔离数据库中创建 `agent_smoke_bridge` 与一条冒烟任务/会话，用 `SessionTokenRegistry.generateToken()` 生成仅本次进程有效的会话令牌并注册到 `{ sessionId, workspaceId, agentId }` 作用域；原子写入探针 JSON `{ ok, rpcUrl, sessionToken, workspaceId, agentId, sessionId }`（临时文件 + rename，`mode: 0o600`）；数据库不可用或失败时写入 `{ ok: false, error }`。`dispose()` 尽力删除探针文件。
- 普通启动不创建任何探针令牌、不写探针文件；令牌不写入日志或证据。冒烟脚本读取探针后立即删除文件，并在输出前对令牌做脱敏。

### 3. 发布冒烟端到端检查

- `tests/smoke/release-smoke.mjs` 新增两项检查（release 总数 15 → 17）：
  - `packaged-mcp-bridge-rpc-loopback`：以 `--cotast-smoke-bridge-out=<临时目录>/bridge-probe.json` 启动重新打包的 `win-unpacked/CoTast.exe`，等待探针（最长 60s）；使用打包的 `resources/mcp-bridge/node.exe cli.mjs`，通过环境变量 `COTAST_RPC_URL` 与 `COTAST_SESSION_TOKEN`（仅 header 发送）完成 MCP `initialize` + `tools/call task_list`，断言返回 JSON 含 `auditId` 与至少 1 条任务；随后终止应用。
  - `packaged-mcp-bridge-rejects-invalid-token`：对同一 loopback RPC 端点携带无效 `x-cotast-session-token` 发送 `POST /rpc`，断言 HTTP 401。
- 验证结果（2026-12-26，审查 P3 修复后最终复跑）：先执行 `node tests/smoke/m0-smoke.mjs --only=release --rebuild-release` 重新打包得到 `release/v0.0.1-r8` 与 `release/v0.0.2-r7` 并通过 **17/17**（169.7s）；随后 `corepack pnpm m0:smoke` 全量复跑 **6/6**（widget 16/16、acp 64/64、mcp 20/20、plugins 17/17、session 34/34、release 17/17，复用 r8/r7 构建，8.0s）。证据 `docs/evidence/m0/release-smoke.json`（`packaged-mcp-bridge-rpc-loopback`：`taskCount: 1`、`auditIdPresent: true`、`unauthorizedStatus: 401`；`packaged-mcp-bridge-rejects-invalid-token`：401）、`m0-smoke-summary.json` 等已更新，探针令牌未写入证据。
- `unverifiedGaps` 与 `docs/plan/status.md`、`docs/plan/m7-acceptance-matrix.md`、`docs/release/release-checklist.md`、`docs/release/signing-runbook.md`、`docs/install.md`、`docs/user-guide.md`、`docs/plan/m0-mock-matrix.md` 同步更新：移除「打包应用内 bridge→主进程 RPC 回环未验证」，保留签名/公证/macOS/staging/升级安装等外部缺口。

## 后果

- 打包产物内的 MCP bridge、主进程 RPC 鉴权（含无效 token 401）、工作区作用域任务查询与 SQLite 审计写入已由真实打包应用端到端覆盖；该链路从「未验证」转为「已验证（Win32 未签名产物，打包态冒烟）」。
- 仍未验证且继续阻塞 `v1.0.0-rc.1`：§8.4 #3 真实 2 个 ACP Agent、真实三源账号兼容性、Windows Authenticode 签名、Apple Developer ID 签名/公证/macOS 13+、真实 staging 自动更新与 `quitAndInstall` 升级安装/卸载、Beta 崩溃自由会话率 ≥99.5% 及部分 §7.2 差距。本次补验不改变 M7 里程碑 `milestone-m7`（保持原位、不移动），不创建 `v1.0.0-rc.1`。
- 限制：仅 Windows x64 未签名产物；端到端只调用只读 `task_list`（写工具仍由 `mcp-smoke` 20/20、安全测试与单测覆盖）；探针文件依赖用户临时目录权限，仅在显式开关下生成且被立即清理，不构成正式发布接口。

## 审查与关闭

- 2026-12-26 独立代码审查（`feat/m7-bridge-loopback` vs `main`）：无 P0/P1/P2 阻断；P3 5 项全部关闭：
  1. `release-smoke.mjs` 未消费打包应用 stdout 可能导致管道背压 → `stdio: ['ignore', 'ignore', 'pipe']`；
  2. 子进程清理未包在 `try/finally` → 探针/回环流程整体包入 `try/finally`，异常/超时也会终止应用，非 Windows 平台补 `SIGKILL` 回退；
  3. 探针临时文件在 rename 失败时可能残留 → `writeBridgeSmokeProbe` 使用 `finally` 强制删除临时文件；
  4. 冒烟环境变量扫描未覆盖 `collaboration-runtime.ts` → 加入 `smoke-hooks.test.ts` 扫描列表（安全套件仍为 12 文件 80 项）；
  5. 历史 ADR-0013 未验证条目 → 加注「已由 M7 后补验 ADR-0015 关闭」。
- 复审：确认 5 项 P3 修复均正确、无新增 P0–P2 或正常启动行为回归；修复后重新打包并复验：`verify`（typecheck/lint/contrast/vitest 81 文件 648 项/契约 2 文件 8 项/递归构建）、安全 12 文件 80 项、release 17/17、全量 `m0:smoke` 6/6 通过；`docs/evidence/m0/` 同步更新，未写入令牌。`milestone-m7` 保持原位，不创建 `v1.0.0-rc.1`。

## 备选

- **通过环境变量启用打包回环冒烟**：拒绝；违反 ADR-0013 仅 CLI 开关的边界，且易被外部环境误触发。
- **在打包应用外启动独立 RPC 服务再跑 bridge**：无法覆盖打包应用主进程真实启动、数据库、令牌注册与隔离用户目录；仅作为补充回归（已有 `mcp-smoke` stub）。
- **扩展冒烟覆盖 `task_create`/`task_update` 写工具**：需要额外权限/撤销断言与更多测试数据，留待有真实 Agent 联调时补验，本次不扩大范围。
