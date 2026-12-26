#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const desktopDir = join(repoRoot, 'apps', 'desktop');
const desktopPkgPath = join(desktopDir, 'package.json');
const electronDistSrc = join(desktopDir, 'node_modules', 'electron', 'dist');
const stagedDist = join(repoRoot, '.tmp', 'electron-dist');

function parseVersionArg() {
  const arg = process.argv.find((value) => value.startsWith('--version='));
  const raw = arg ? arg.slice('--version='.length) : process.env['COTAST_BUILD_VERSION'];
  if (!raw) return null;
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(raw)) {
    throw new Error(`Invalid version: ${raw}`);
  }
  return raw;
}

async function stageElectronDist() {
  if (!existsSync(electronDistSrc)) {
    throw new Error(`Electron dist not found at ${electronDistSrc}; run pnpm install / electron first.`);
  }
  await rm(stagedDist, { recursive: true, force: true });
  await mkdir(stagedDist, { recursive: true });
  await cp(electronDistSrc, stagedDist, {
    recursive: true,
    filter: (source) => !source.endsWith(join('resources', 'default_app.asar'))
  });
  if (existsSync(join(stagedDist, 'resources', 'default_app.asar'))) {
    await rm(join(stagedDist, 'resources', 'default_app.asar'), { force: true });
  }
}

async function main() {
  const versionOverride = parseVersionArg();
  const originalPkg = await readFile(desktopPkgPath, 'utf8');
  const pkg = JSON.parse(originalPkg);
  const version = versionOverride ?? pkg.version;
  const releaseDir = join(repoRoot, 'release');
  let outputAbs = join(releaseDir, `v${version}`);
  if (existsSync(outputAbs)) {
    try {
      await rm(outputAbs, { recursive: true, force: true });
    } catch {
      // fall through to lock check
    }
    if (existsSync(outputAbs)) {
      const existing = await readdir(releaseDir).catch(() => []);
      let suffix = 2;
      while (existing.includes(`v${version}-r${suffix}`) || existsSync(join(releaseDir, `v${version}-r${suffix}`))) {
        suffix += 1;
      }
      outputAbs = join(releaseDir, `v${version}-r${suffix}`);
    }
  }
  const outputRel = `../../release/${outputAbs.split(/[\\/]/).pop()}`;

  await stageElectronDist();
  const bridgeStage = spawnSync(
    process.execPath,
    [join(repoRoot, 'scripts', 'stage-mcp-bridge-runtime.mjs')],
    { cwd: repoRoot, stdio: 'inherit', env: process.env }
  );
  if (bridgeStage.status !== 0) {
    throw new Error(`MCP bridge runtime staging failed with exit code ${bridgeStage.status ?? 'null'}`);
  }

  const previousEnv = process.env['COTAST_BUILD_VERSION'];
  if (versionOverride) {
    pkg.version = versionOverride;
    await writeFile(desktopPkgPath, `${JSON.stringify(pkg, null, 2)}\n`, 'utf8');
    process.env['COTAST_BUILD_VERSION'] = versionOverride;
  }

  try {
    const args = [
      '--filter',
      '@cotast/desktop',
      'exec',
      'electron-builder',
      '--win',
      '--x64',
      '--config',
      'electron-builder.yml',
      '--publish',
      'never',
      `--config.directories.output=${outputRel}`
    ];
    const command = process.platform === 'win32' ? 'corepack.cmd' : 'corepack';
    const result = spawnSync(
      process.platform === 'win32' ? 'cmd.exe' : command,
      process.platform === 'win32' ? ['/d', '/s', '/c', `corepack pnpm ${args.join(' ')}`] : ['pnpm', ...args],
      { cwd: repoRoot, stdio: 'inherit', env: process.env }
    );
    if (result.status !== 0) {
      throw new Error(`electron-builder failed with exit code ${result.status ?? 'null'}`);
    }
    console.log(`PACKAGE_WIN_OK version=${version} output=${relative(repoRoot, outputAbs)}`);
  } finally {
    if (versionOverride) {
      await writeFile(desktopPkgPath, originalPkg, 'utf8');
      if (previousEnv === undefined) delete process.env['COTAST_BUILD_VERSION'];
      else process.env['COTAST_BUILD_VERSION'] = previousEnv;
    }
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
