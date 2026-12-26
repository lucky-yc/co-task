#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import {
  BridgeConfigError,
  createCotaskMcpServer,
  resolveBridgeConfig,
  type BridgeConfig
} from './server.js';

const CLI_PREFIX = 'cotask-mcp-bridge';

/** Reads and validates the bridge configuration from environment variables. */
export function parseBridgeEnv(env: NodeJS.ProcessEnv): BridgeConfig {
  return resolveBridgeConfig({
    rpcUrl: env.COTASK_RPC_URL ?? '',
    sessionToken: env.COTASK_SESSION_TOKEN ?? ''
  });
}

function writeStderr(message: string): void {
  process.stderr.write(`${CLI_PREFIX}: ${message}\n`);
}

function isEntrypoint(): boolean {
  const invoked = process.argv[1];
  if (invoked === undefined || invoked.length === 0) {
    return false;
  }
  const self = fileURLToPath(import.meta.url);
  try {
    return realpathSync(resolvePath(invoked)) === realpathSync(resolvePath(self));
  } catch {
    return resolvePath(invoked) === resolvePath(self);
  }
}

/**
 * Starts the stdio MCP server. Returns the process exit code (0 on startup,
 * 1 on invalid/missing configuration). Protocol traffic is written to stdout
 * by the SDK transport; diagnostics go to stderr only.
 */
export function main(): number {
  let config: BridgeConfig;
  try {
    config = parseBridgeEnv(process.env);
  } catch (error) {
    const message = error instanceof BridgeConfigError || error instanceof Error
      ? error.message
      : String(error);
    writeStderr(message);
    return 1;
  }

  try {
    serveStdio(() => createCotaskMcpServer(config), {
      onerror: (error) => {
        writeStderr(`MCP transport error: ${error.message}`);
      }
    });
  } catch (error) {
    writeStderr(`failed to start: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
  return 0;
}

if (isEntrypoint()) {
  const exitCode = main();
  if (exitCode !== 0) {
    process.exitCode = exitCode;
  }
}
