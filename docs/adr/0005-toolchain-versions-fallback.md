# ADR-0005: 工具链、版本锁定与回退策略

- 状态：Accepted（C3 实测结果待补记）
- 日期：2026-12-25
- 相关：方案书 §2.2、§7.3；ADR-0001；WBS E0

## 背景

方案书 §2.2 的基线版本来自 2026-12-25 npm registry 查询；立项当天需锁定精确版本并写入 lockfile，同时验证与 electron-vite、ESLint、Drizzle 等工具链的兼容性；如遇工具链问题回退到上一个稳定大版本，不阻塞主线。

## 决策

1. Node 锁定 24.16.0（`.node-version`）。pnpm 目标 12.30.1（根 `package.json` `packageManager`）；已验证 `corepack pnpm@12.30.1 --version` 可下载并运行；若后续环境无法使用 12.30.1，则统一回退 12.18.0 并记录，禁止混跑。
2. 2026-12-25 用 `npm view` 核对基线版本全部存在：electron 45.8.2、electron-vite 6.0.0、electron-builder 26.18.0、electron-updater 6.8.11、react 19.3.1、vite 8.4.6、tailwindcss 4.3.5、zod 4.6.7、better-sqlite3 13.2.0、drizzle-orm 0.45.4、drizzle-kit 0.31.11、@agentclientprotocol/sdk 2.16.1、@modelcontextprotocol/server 2.6.0、ai 7.1.20、@ai-sdk/openai-compatible 3.0.112、zustand 5.1.1、@tanstack/react-query 5.108.9、react-router-dom 7.18.8、vitest 5.1.2、@playwright/test 1.66.1、lucide-react 1.96.0。
3. Peer 兼容性核对结论（2026-12-25）：
   - electron-vite 6.0.0：peer `vite ^6||^7||^8`（兼容 vite 8.4.6）；`@swc/core` 为 optional peer；engines node ^20.19||>=22.12。
   - @vitejs/plugin-react：5.1.1 仅支持 vite ≤7，**改用 6.4.0**（peer `vite ^8.0.0`，其余 peer 为 optional）；@tailwindcss/vite 4.3.5（peer vite ^5.2||^6||^7||^8）兼容 vite 8。
   - **TypeScript 回退**：typescript-eslint 8.77.0 / @typescript-eslint/parser 8.77.0 的 peer 为 `typescript >=4.8.4 <6.1.0`，不支持 TypeScript 7.1.2。按回退规则，TypeScript 锁定 **6.0.3**（6.x 最新稳定版），待 typescript-eslint 支持 TS 7 后再评估升级；业务代码仍按严格类型编写。
   - @agentclientprotocol/sdk 2.16.1：peer zod `^3.25.76||^4.0.0`、@modelcontextprotocol/server `^2.4.0`（与 zod 4.6.7、MCP server 2.6.0 兼容）。
   - ai 7.1.20：peer zod `^3.25.76||^4.1.8`、engines node >=22（兼容）。
   - better-sqlite3 13.2.0：engines node >=22（兼容）；Electron ABI 重建方式见 E1/E0 实测。
   - vitest 5.1.2：peer vite `^6.4||^7||^8`、@types/node `^22||>=24`（兼容）；engines node ^22.12||^24||>=26。
   - ESLint 10.17.0（engines node ^20.19||^22.13||>=24）、typescript-eslint 8.77.0（peer eslint ^8.57||^9||^10）、eslint-plugin-react-hooks 7.1.1（peer eslint ^3..^10）、@eslint/js 10.0.1、globals 17.15.1；@types/node 24.19.5、@types/react 19.3.4、@types/react-dom 19.3.0、jsdom 31.3.0、@testing-library/react 16.3.3。
   - 其余：@radix-ui/react-dialog 1.3.6、@radix-ui/react-tabs 1.2.6、react-markdown 10.1.0、shiki 4.8.2、@tanstack/react-virtual 3.15.4、electron-log 5.4.4。
4. 分组回退：electron-vite / vite / electron / React 构建插件为一组；TypeScript 单独判断；ESLint 工具链随 TypeScript 兼容范围联动。better-sqlite3 遇 Electron ABI/prebuild 问题先查 `electron-builder install-app-deps`、构建工具与 prebuild，再回退上一稳定大版本，不改数据库选型。
5. 所有依赖使用精确版本（无 `^`/`~`），提交 `pnpm-lock.yaml`；CI 使用同一 Node/pnpm/依赖；写代码前用 Context7 核对所用库的当前 API。
6. C3 实测完成后，在本 ADR 追加「C3 实测结果」小节，记录最终锁定版本、安装/typecheck/build/launch 结果及任何偏差。

## 后果

- 版本升级集中处理，禁止在模块分支中顺手升级共享依赖（共享文件单 owner：全栈 A）。
- TypeScript 6.0.3 与 TS 7.1.2 的差异（如新语法/行为）以实际类型检查为准；如未来升级，先验证 typescript-eslint peer 范围。

## 备选

- 使用 latest/caret 范围：不可复现，否决。
- 坚持 TS 7.1.2 并放弃 typescript-eslint：lint 能力下降且工具链风险大，暂不采用；若 TS 7 生态成熟再评估。
- npm / yarn：与方案书 pnpm workspace 决策不一致，否决。
