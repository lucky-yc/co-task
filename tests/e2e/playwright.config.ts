import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './specs',
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    trace: 'retain-on-failure'
  },
  projects: [
    { name: 'e2e', grepInvert: /@visual|@perf/ },
    { name: 'visual', grep: /@visual/ },
    { name: 'perf', grep: /@perf/ }
  ]
});
