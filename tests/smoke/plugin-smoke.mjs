import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { startMockServices } from '../mock-services/src/index.js';
import { desktopDir, evidenceDir, launchElectronSmoke, makeChecker, sleep, writeEvidence } from './lib/common.mjs';

const checker = makeChecker();
const { check } = checker;
const startedAt = new Date().toISOString();
const sentinelPath = join(evidenceDir, 'plugin-smoke.json');
const errorLogPath = join(evidenceDir, 'plugin-smoke-error.log');

let service = null;
try {
  service = await startMockServices({ port: 0 });
  check('mock-services-started', typeof service.port === 'number' && service.url === `http://127.0.0.1:${service.port}`, { port: service.port });

  const result = await launchElectronSmoke({
    entry: join(desktopDir, 'out', 'main', 'smoke-plugin-host.js'),
    env: {
      COTASK_MOCK_SERVICES_URL: service.url,
      COTASK_EVIDENCE_DIR: evidenceDir
    },
    sentinelPath,
    timeoutMs: 90000
  });
  if (!result.found) {
    const { readFileSync } = await import('node:fs');
    const errorLog = existsSync(errorLogPath) ? readFileSync(errorLogPath, 'utf8').slice(-2000) : '';
    check('electron-plugin-host-smoke-completed', false, {
      exit: result.exitInfo,
      stdout: result.stdout.slice(-1000),
      stderr: result.stderr.slice(-1000),
      errorLog
    });
  } else if (!result.sentinel) {
    check('electron-plugin-host-smoke-sentinel-readable', false, { exists: true });
  } else {
    const sentinel = result.sentinel;
    check('electron-plugin-host-smoke-completed', sentinel.passed === true, {
      exit: result.exitInfo,
      total: sentinel.checks?.length,
      failed: (sentinel.checks ?? []).filter((c) => !c.passed).map((c) => ({ name: c.name, detail: c.detail, error: c.error }))
    });
    const names = new Set((sentinel.checks ?? []).map((c) => c.name));
    const required = [
      'worker-ping-plugin-host',
      'worker-ping-acp-host',
      'zentao-full-paginated',
      'feishu-full-cursor-paginated',
      'github-full-link-paginated-pr-excluded',
      'zentao-incremental',
      'feishu-incremental',
      'github-incremental',
      'zentao-401-auth_expired',
      'zentao-429-rate_limited',
      'zentao-schema_mismatch',
      'feishu-429-rate_limited',
      'github-401-auth_expired',
      'github-schema_mismatch',
      'loopback-blocked-without-test-flag'
    ];
    const missing = required.filter((name) => !names.has(name));
    check('plugin-smoke-required-scenarios-present', missing.length === 0, { missing });
    // wait for electron process to fully exit before the runner exits
    await sleep(300);
  }
} catch (error) {
  check('unexpected-error', false, { message: error instanceof Error ? error.message : String(error), stack: error instanceof Error ? error.stack : undefined });
} finally {
  if (service) await service.close();
}

const evidence = {
  passed: checker.passed,
  startedAt,
  finishedAt: new Date().toISOString(),
  runner: 'electron main out/main/smoke-plugin-host.js + utilityProcess workers (plugin-host, acp-host)',
  pluginWorkerResult: sentinelPath,
  notes: [
    'allowLoopbackForTests is only honored when the unpackaged smoke harness sets COTASK_PLUGIN_HOST_TEST_MODE=1 in the test worker env and sends the per-request field (app.isPackaged is rejected); a second worker without either gate proves loopback is blocked (error code network)',
    'ZenTao lastEditedDate has no timezone in the API and is assumed +08:00 by the M0 adapter'
  ],
  checks: checker.checks
};
const file = writeEvidence('plugin-worker-smoke.json', evidence);
console.log(`PLUGIN_SMOKE ${JSON.stringify({ passed: evidence.passed, total: checker.checks.length, failed: checker.failed(), evidence: file })}`);
process.exit(evidence.passed ? 0 : 1);
