#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { chmod, copyFile, mkdir, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const cliDist = join(repoRoot, 'packages', 'mcp-bridge', 'dist', 'cli.js');
const outDir = join(repoRoot, '.tmp', 'mcp-bridge-runtime');
const nodeBinaryName = process.platform === 'win32' ? 'node.exe' : 'node';
const cliBundleName = 'cli.mjs';

async function main() {
  if (!existsSync(cliDist)) {
    throw new Error(`mcp-bridge build output not found: ${cliDist}; run pnpm build first`);
  }
  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });

  await build({
    entryPoints: [cliDist],
    outfile: join(outDir, cliBundleName),
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    legalComments: 'none',
    logLevel: 'warning'
  });

  const nodeSource = process.execPath;
  const nodeTarget = join(outDir, nodeBinaryName);
  await copyFile(nodeSource, nodeTarget);
  if (process.platform !== 'win32') {
    await chmod(nodeTarget, 0o755);
  }

  const licenseCandidates = [
    join(dirname(nodeSource), 'LICENSE'),
    join(dirname(nodeSource), '..', 'LICENSE'),
    join(repoRoot, 'scripts', 'third-party', 'Node-LICENSE.txt')
  ];
  const licenseSource = licenseCandidates.find((candidate) => existsSync(candidate));
  if (licenseSource) {
    await copyFile(licenseSource, join(outDir, 'Node-LICENSE.txt'));
  } else {
    await writeFile(
      join(outDir, 'Node-LICENSE.txt'),
      `Bundled Node.js runtime: ${process.version} (${process.arch}, ${process.platform})\n` +
        'Unmodified Node.js binary. License: MIT and third-party licenses.\n' +
        'See https://github.com/nodejs/node/blob/main/LICENSE for the full text.\n',
      'utf8'
    );
  }

  const smoke = spawnSync(nodeTarget, [join(outDir, cliBundleName)], {
    encoding: 'utf8',
    env: { ...process.env, COTASK_RPC_URL: '', COTASK_SESSION_TOKEN: '' }
  });
  if (smoke.status !== 1 || !String(smoke.stderr).includes('COTASK_RPC_URL')) {
    throw new Error(
      `staged bridge entrypoint smoke failed (status=${smoke.status ?? 'null'}): ${
        smoke.stderr || smoke.error?.message || smoke.stdout || 'no output'
      }`
    );
  }

  console.log(
    `STAGE_MCP_BRIDGE_OK node=${process.version}/${process.arch} out=${relative(repoRoot, outDir)} cli=${cliBundleName}`
  );
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
