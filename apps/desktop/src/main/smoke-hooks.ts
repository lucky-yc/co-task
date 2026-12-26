import { dirname, isAbsolute, join } from 'node:path';

export interface UpdateSmokeConfig {
  feedUrl: string;
  outDir: string;
  exitWhenDone: boolean;
  install: boolean;
}

export interface BridgeSmokeConfig {
  outPath: string;
  dataDir: string;
}

export interface SmokeHookConfig {
  dbOutPath?: string;
  sqliteOutPath?: string;
  update?: UpdateSmokeConfig;
  bridge?: BridgeSmokeConfig;
}

export interface SmokeHookOptions {
  packaged?: boolean;
}

const DB_OUT_FLAG = '--cotast-smoke-db-out=';
const SQLITE_OUT_FLAG = '--cotast-smoke-sqlite-out=';
const UPDATE_FEED_FLAG = '--cotast-smoke-update-feed=';
const UPDATE_OUT_FLAG = '--cotast-smoke-update-out=';
const UPDATE_EXIT_FLAG = '--cotast-smoke-update-exit';
const UPDATE_INSTALL_FLAG = '--cotast-smoke-update-install';
const BRIDGE_OUT_FLAG = '--cotast-smoke-bridge-out=';

function readFlagValue(argv: readonly string[], prefix: string): string | undefined {
  for (const arg of argv) {
    if (arg.startsWith(prefix)) {
      const value = arg.slice(prefix.length).trim();
      if (value !== '') return value;
    }
  }
  return undefined;
}

function hasFlag(argv: readonly string[], flag: string): boolean {
  return argv.includes(flag);
}

export function isLoopbackUpdateFeed(rawUrl: string): boolean {
  try {
    const url = new URL(rawUrl);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    if (url.username !== '' || url.password !== '') return false;
    const host = url.hostname.toLowerCase();
    return host === '127.0.0.1' || host === 'localhost' || host === '[::1]' || host === '::1';
  } catch {
    return false;
  }
}

/**
 * Smoke/update test hooks are opt-in through explicit command-line switches only.
 * Ambient environment variables never activate them, and the update feed must be
 * a loopback HTTP(S) origin so a stray switch cannot point production at arbitrary feeds.
 * The bridge smoke hook is packaged-only and isolates its data directory beside the
 * absolute output path, where a fresh transient session token is written for the smoke run.
 */
export function resolveSmokeHooks(
  argv: readonly string[],
  options: SmokeHookOptions = {}
): SmokeHookConfig {
  const config: SmokeHookConfig = {};
  const dbOutPath = readFlagValue(argv, DB_OUT_FLAG);
  if (dbOutPath !== undefined) config.dbOutPath = dbOutPath;
  const sqliteOutPath = readFlagValue(argv, SQLITE_OUT_FLAG);
  if (sqliteOutPath !== undefined) config.sqliteOutPath = sqliteOutPath;

  const feedUrl = readFlagValue(argv, UPDATE_FEED_FLAG);
  const outDir = readFlagValue(argv, UPDATE_OUT_FLAG);
  if (feedUrl !== undefined && outDir !== undefined && isLoopbackUpdateFeed(feedUrl) && isAbsolute(outDir)) {
    config.update = {
      feedUrl,
      outDir,
      exitWhenDone: hasFlag(argv, UPDATE_EXIT_FLAG),
      install: hasFlag(argv, UPDATE_INSTALL_FLAG)
    };
  }

  const bridgeOutPath = readFlagValue(argv, BRIDGE_OUT_FLAG);
  if (options.packaged === true && bridgeOutPath !== undefined && isAbsolute(bridgeOutPath)) {
    config.bridge = {
      outPath: bridgeOutPath,
      dataDir: join(dirname(bridgeOutPath), 'bridge-data')
    };
  }
  return config;
}
