import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join, relative } from 'node:path';
import {
  desktopDir,
  evidenceDir,
  launchElectronSmoke,
  repoRoot,
  runNodeWithTimeout,
  writeEvidence
} from './lib/common.mjs';

const TEST_IDS = ['widget', 'acp', 'mcp', 'plugins', 'session', 'release'];

function parseArgs(argv) {
  const options = { only: [...TEST_IDS], rebuildRelease: false, help: false };
  for (const arg of argv) {
    if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--rebuild-release') options.rebuildRelease = true;
    else if (arg.startsWith('--only=')) {
      const requested = arg
        .slice('--only='.length)
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean);
      const unknown = requested.filter((item) => !TEST_IDS.includes(item));
      if (unknown.length > 0 || requested.length === 0) {
        throw new Error(`Invalid --only list. Valid ids: ${TEST_IDS.join(', ')}`);
      }
      options.only = TEST_IDS.filter((id) => requested.includes(id));
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return options;
}

function usage() {
  return [
    'Usage: node tests/smoke/m0-smoke.mjs [--only=widget,acp,mcp,plugins,session,release] [--rebuild-release]',
    '',
    'Runs the six M0 smoke areas against mocks and the local update feed, writing evidence to docs/evidence/m0/.',
    'The release area reuses existing release/v<version>-rN artifacts by default; pass --rebuild-release',
    '(or COTASK_SMOKE_REUSE_RELEASE=0) to package v0.0.1 and v0.0.2 from the current source first.',
    'Run `corepack pnpm verify` (or at least `corepack pnpm build`) before this script.'
  ].join('\n');
}

function removeIfExists(file) {
  try {
    rmSync(file, { force: true });
  } catch {
    // best-effort: a missing stale file must not block the run
  }
}

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function summarizeEvidence(evidence, file) {
  const checks = Array.isArray(evidence.checks) ? evidence.checks : [];
  const failedChecks = checks.filter((item) => item && item.passed === false).map((item) => item.name ?? '(unnamed)');
  return {
    evidence: relative(repoRoot, file).replace(/\\/g, '/'),
    passed: evidence.passed === true,
    checks: { total: checks.length, failed: failedChecks.length },
    failedChecks
  };
}

function tail(text, limit = 600) {
  return String(text ?? '').trim().slice(-limit);
}

async function runWidget() {
  const evidenceFile = join(evidenceDir, 'widget-smoke.json');
  removeIfExists(evidenceFile);
  const launched = await launchElectronSmoke({
    entry: join(desktopDir, 'out', 'main', 'smoke-widget.js'),
    env: { COTASK_EVIDENCE_DIR: evidenceDir },
    sentinelPath: evidenceFile,
    timeoutMs: 90000
  });
  const evidence = launched.sentinel ?? readJson(evidenceFile);
  if (!evidence) {
    return {
      passed: false,
      failReason: `no widget evidence (found=${launched.found}, killed=${launched.killed}, exit=${JSON.stringify(launched.exitInfo)})`,
      detail: { stderr: tail(launched.stderr) }
    };
  }
  const summary = summarizeEvidence(evidence, evidenceFile);
  if (launched.exitInfo && launched.exitInfo.code !== 0) {
    summary.passed = false;
    summary.failReason = `widget smoke exited with ${JSON.stringify(launched.exitInfo)}`;
  }
  if (launched.killed) {
    summary.passed = false;
    summary.failReason = 'widget smoke process had to be killed after writing evidence';
  }
  return summary;
}

function makeNodeRunner(scripts, timeoutMs) {
  return async () => {
    let lastSummary = { passed: false, failReason: 'no scripts executed' };
    for (const script of scripts) {
      // Each script rewrites its own evidence file(s); drop stale files first so a crash cannot look green.
      const scriptPath = join(repoRoot, script.path);
      for (const evidenceName of script.evidence) removeIfExists(join(evidenceDir, evidenceName));
      const started = Date.now();
      const result = await runNodeWithTimeout([scriptPath], {
        cwd: repoRoot,
        timeoutMs,
        env: { ...process.env }
      });
      const evidenceFile = join(evidenceDir, script.evidence[0]);
      const evidence = readJson(evidenceFile);
      const durationMs = Date.now() - started;
      if (!evidence) {
        return {
          passed: false,
          durationMs,
          failReason: `no evidence written by ${script.path} (exit=${result.code}, signal=${result.signal})`,
          detail: { stdout: tail(result.stdout), stderr: tail(result.stderr) }
        };
      }
      const summary = summarizeEvidence(evidence, evidenceFile);
      summary.durationMs = durationMs;
      if (result.code !== 0) {
        summary.passed = false;
        summary.failReason = `${script.path} exited with code ${result.code} signal ${result.signal}`;
        summary.detail = { stdout: tail(result.stdout), stderr: tail(result.stderr) };
      }
      if (script.extraEvidence) {
        const extraFile = join(evidenceDir, script.extraEvidence);
        const extra = readJson(extraFile);
        if (!extra || extra.passed !== true) {
          summary.passed = false;
          summary.failReason = summary.failReason ?? `auxiliary evidence ${script.extraEvidence} did not pass`;
        } else {
          const extraChecks = Array.isArray(extra.checks) ? extra.checks : [];
          summary.auxiliary = {
            evidence: relative(repoRoot, extraFile).replace(/\\/g, '/'),
            checks: extraChecks.length
          };
        }
      }
      lastSummary = summary;
      if (!summary.passed) return summary;
    }
    return lastSummary;
  };
}

function makeReleaseRunner(rebuildRelease) {
  return async () => {
    const evidenceFile = join(evidenceDir, 'release-smoke.json');
    for (const name of ['release-smoke.json', 'packaged-sqlite.json', 'update-up-to-date.json', 'update-downloaded.json']) {
      removeIfExists(join(evidenceDir, name));
    }
    const env = { ...process.env };
    if (rebuildRelease) env.COTASK_SMOKE_REUSE_RELEASE = '0';
    else if (env.COTASK_SMOKE_REUSE_RELEASE === undefined) env.COTASK_SMOKE_REUSE_RELEASE = '1';
    const reuse = env.COTASK_SMOKE_REUSE_RELEASE === '1';
    const started = Date.now();
    const result = await runNodeWithTimeout([join(repoRoot, 'tests', 'smoke', 'release-smoke.mjs')], {
      cwd: repoRoot,
      timeoutMs: reuse ? 420000 : 1500000,
      env
    });
    const durationMs = Date.now() - started;
    const evidence = readJson(evidenceFile);
    if (!evidence) {
      return {
        passed: false,
        durationMs,
        failReason: `no release evidence (exit=${result.code}, signal=${result.signal})`,
        detail: { stdout: tail(result.stdout), stderr: tail(result.stderr) }
      };
    }
    const summary = summarizeEvidence(evidence, evidenceFile);
    summary.durationMs = durationMs;
    summary.reusedReleaseBuilds = reuse;
    if (result.code !== 0) {
      summary.passed = false;
      summary.failReason = `release-smoke.mjs exited with code ${result.code} signal ${result.signal}`;
      summary.detail = { stdout: tail(result.stdout), stderr: tail(result.stderr) };
    }
    return summary;
  };
}

const M0_GAPS = [
  'ACP compatibility verified against tests/mock-acp-agent only; no real external ACP agents were exercised in M0 (2 real agents pending user input)',
  'Data sources verified against tests/mock-services (ZenTao / Feishu Bitable / GitHub Issues); real accounts and endpoints were not exercised in M0',
  'Windows installer is unsigned (no Authenticode certificate); signing is NOT verified',
  'macOS 13+ build, signing, notarization and transparent widget behavior are NOT verified',
  'Updater verified against a local generic feed through download + sha512; install/quitAndInstall upgrade, NSIS delta updates and a real update CDN are NOT verified',
  'Smoke results are mock-level evidence per ADR-0006 and must not be reported as real-vendor compatibility'
];

async function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(String(error instanceof Error ? error.message : error));
    console.error(usage());
    process.exit(2);
  }
  if (options.help) {
    console.log(usage());
    return;
  }

  const buildMarkers = [
    join(desktopDir, 'out', 'main', 'index.js'),
    join(desktopDir, 'out', 'main', 'smoke-widget.js'),
    join(desktopDir, 'out', 'main', 'smoke-plugin-host.js'),
    join(desktopDir, 'out', 'renderer', 'widget.html'),
    join(repoRoot, 'packages', 'acp-host', 'dist', 'index.js'),
    join(repoRoot, 'packages', 'mcp-bridge', 'dist', 'cli.js'),
    join(repoRoot, 'packages', 'session-import', 'dist', 'index.js')
  ];
  const missing = buildMarkers.filter((file) => !existsSync(file));
  if (missing.length > 0) {
    console.error('Build outputs are missing. Run `corepack pnpm build` (or `corepack pnpm verify`) first.');
    for (const file of missing) console.error(`  missing: ${relative(repoRoot, file)}`);
    process.exit(1);
  }

  const runners = {
    widget: runWidget,
    acp: makeNodeRunner([{ path: 'tests/smoke/acp-smoke.mjs', evidence: ['acp-smoke.json'] }], 180000),
    mcp: makeNodeRunner([{ path: 'tests/smoke/mcp-smoke.mjs', evidence: ['mcp-smoke.json'] }], 120000),
    plugins: makeNodeRunner(
      [
        {
          path: 'tests/smoke/plugin-smoke.mjs',
          evidence: ['plugin-smoke.json'],
          extraEvidence: 'plugin-worker-smoke.json'
        }
      ],
      240000
    ),
    session: makeNodeRunner([{ path: 'tests/smoke/session-smoke.mjs', evidence: ['session-smoke.json'] }], 180000),
    release: makeReleaseRunner(options.rebuildRelease)
  };

  const names = {
    widget: '透明待办窗（Windows 11，真实 Electron 窗口 + IPC 桥）',
    acp: 'ACP 宿主最小闭环（mock-acp-agent + 官方 SDK 客户端）',
    mcp: 'MCP task_create 与本地 RPC 范围隔离（mcp-bridge stdio）',
    plugins: 'plugin-host utilityProcess + 禅道/GitHub 适配器（mock-services）',
    session: '会话回放导入（SQLite 暂存 / 原子切换 / 幂等刷新）',
    release: '未签名 NSIS 构建 + 本地更新源（v0.0.1 → v0.0.2）'
  };

  const startedAt = new Date().toISOString();
  const results = [];
  for (const id of options.only) {
    const started = Date.now();
    process.stdout.write(`[run] ${id} — ${names[id]} ... `);
    let outcome;
    try {
      outcome = await runners[id]({});
    } catch (error) {
      outcome = {
        passed: false,
        failReason: error instanceof Error ? (error.stack ?? error.message) : String(error)
      };
    }
    const durationMs = outcome.durationMs ?? Date.now() - started;
    const result = { id, name: names[id], ...outcome, durationMs };
    results.push(result);
    const counts = result.checks ? `${result.checks.total - result.checks.failed}/${result.checks.total}` : 'n/a';
    console.log(`${result.passed ? 'PASS' : 'FAIL'} (${counts} checks, ${(durationMs / 1000).toFixed(1)}s)`);
    if (!result.passed) {
      if (result.failReason) console.log(`      reason: ${result.failReason}`);
      if (result.failedChecks?.length) console.log(`      failed: ${result.failedChecks.join(', ')}`);
    }
  }

  const passed = results.length > 0 && results.every((result) => result.passed);
  const summary = {
    name: 'm0-smoke',
    passed,
    startedAt,
    finishedAt: new Date().toISOString(),
    platform: process.platform === 'win32' ? 'win32 (Windows 11)' : process.platform,
    node: process.version,
    scope: options.only,
    mockLevelOnly: true,
    realAgentsVerified: false,
    realDataSourcesVerified: false,
    signedInstallerVerified: false,
    macOSVerified: false,
    results,
    gaps: M0_GAPS
  };
  const file = writeEvidence('m0-smoke-summary.json', summary);
  console.log(
    `M0_SMOKE ${JSON.stringify({
      passed,
      scope: options.only,
      passedCount: results.filter((result) => result.passed).length,
      total: results.length,
      failed: results.filter((result) => !result.passed).map((result) => result.id),
      evidence: file
    })}`
  );
  process.exitCode = passed ? 0 : 1;
}

await main();
