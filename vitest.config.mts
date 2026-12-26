import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const r = (p: string): string => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@cotast/core/date-format': r('./packages/core/src/date-format.ts'),
      '@cotast/core': r('./packages/core/src/index.ts'),
      '@cotast/ui': r('./packages/ui/src/index.ts'),
      '@cotast/acp-host': r('./packages/acp-host/src/index.ts'),
      '@cotast/mcp-bridge': r('./packages/mcp-bridge/src/index.ts'),
      '@cotast/plugin-sdk': r('./packages/plugin-sdk/src/index.ts'),
      '@cotast/session-import': r('./packages/session-import/src/index.ts'),
      '@cotast/plugin-zentao': r('./packages/plugins/zentao/src/index.ts'),
      '@cotast/plugin-feishu-bitable': r('./packages/plugins/feishu-bitable/src/index.ts'),
      '@cotast/plugin-github-issues': r('./packages/plugins/github-issues/src/index.ts')
    }
  },
  test: {
    environment: 'node',
    include: ['**/*.test.{ts,tsx,mjs,js}'],
    exclude: [
      '**/node_modules/**',
      '**/dist/**',
      '**/out/**',
      '**/release/**',
      '**/tests/e2e/**',
      '**/playwright-report/**',
      '**/test-results/**'
    ],
    passWithNoTests: true
  }
});
