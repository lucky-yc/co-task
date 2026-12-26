import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, externalizeDepsPlugin } from 'electron-vite';

const r = (p: string): string => fileURLToPath(new URL(p, import.meta.url));

const workspacePackages = [
  '@cotask/core',
  '@cotask/ui',
  '@cotask/acp-host',
  '@cotask/mcp-bridge',
  '@cotask/plugin-sdk',
  '@cotask/session-import',
  '@cotask/plugin-zentao',
  '@cotask/plugin-feishu-bitable',
  '@cotask/plugin-github-issues'
];

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin({ exclude: workspacePackages })],
    build: {
      rollupOptions: {
        input: {
          index: r('./src/main/index.ts'),
          'smoke-widget': r('./src/main/smoke-widget.ts'),
          'smoke-plugin-host': r('./src/main/smoke-plugin-host.ts'),
          'workers/acp-host': r('./src/workers/acp-host.ts'),
          'workers/plugin-host': r('./src/workers/plugin-host.ts')
        }
      }
    }
  },
  preload: {
    build: {
      rollupOptions: {
        input: {
          index: r('./src/preload/index.ts')
        }
      }
    }
  },
  renderer: {
    root: r('./src/renderer'),
    plugins: [react(), tailwindcss()],
    build: {
      rollupOptions: {
        input: {
          index: r('./src/renderer/index.html'),
          widget: r('./src/renderer/widget.html')
        }
      }
    }
  }
});
