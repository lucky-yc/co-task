import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const r = (p: string): string => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@cotask/core': r('../../packages/core/src/index.ts'),
      '@cotask/ui': r('../../packages/ui/src/index.ts'),
      '@cotask/acp-host': r('../../packages/acp-host/src/index.ts'),
      '@cotask/mcp-bridge': r('../../packages/mcp-bridge/src/index.ts'),
      '@cotask/plugin-sdk': r('../../packages/plugin-sdk/src/index.ts'),
      '@cotask/session-import': r('../../packages/session-import/src/index.ts'),
      '@cotask/plugin-zentao': r('../../packages/plugins/zentao/src/index.ts'),
      '@cotask/plugin-feishu-bitable': r('../../packages/plugins/feishu-bitable/src/index.ts'),
      '@cotask/plugin-github-issues': r('../../packages/plugins/github-issues/src/index.ts')
    }
  },
  test: {
    environment: 'node',
    include: ['**/*.perf.ts'],
    testTimeout: 120_000,
    hookTimeout: 120_000
  }
});
