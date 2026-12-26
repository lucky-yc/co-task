import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const here = path.dirname(fileURLToPath(import.meta.url));
const CLI_PATH = path.resolve(here, '../src/index.js');

/** @type {import('node:child_process').ChildProcess[]} */
const children = [];

function spawnCli(args) {
  const child = spawn(process.execPath, [CLI_PATH, ...args], {
    stdio: ['ignore', 'pipe', 'pipe']
  });
  children.push(child);
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  return child;
}

function waitForExit(child, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve({ code: child.exitCode, signal: child.signalCode });
      return;
    }
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('CLI did not exit in time'));
    }, timeoutMs);
    timer.unref?.();
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal });
    });
  });
}

function waitForReadyLine(child, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`CLI did not print ready line in time; stderr:\n${stderr}`));
    }, timeoutMs);
    timer.unref?.();
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
      const newline = stdout.indexOf('\n');
      if (newline !== -1) {
        clearTimeout(timer);
        resolve({ line: stdout.slice(0, newline), stderr });
      }
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      reject(new Error(`CLI exited before becoming ready (code=${code}, signal=${signal}); stderr:\n${stderr}`));
    });
  });
}

afterEach(async () => {
  while (children.length > 0) {
    const child = children.pop();
    if (child.exitCode === null && child.signalCode === null) {
      child.kill();
      await waitForExit(child).catch(() => {});
    }
  }
});

describe('mock-services CLI', () => {
  it('prints exactly one MOCK_SERVICES_READY line, serves requests and keeps stdout clean', async () => {
    const child = spawnCli(['--port', '0']);
    let allStdout = '';
    let exitSeen = false;
    child.stdout.on('data', (chunk) => {
      allStdout += chunk;
    });
    child.once('exit', () => {
      exitSeen = true;
    });
    const { line } = await waitForReadyLine(child);
    expect(line.startsWith('MOCK_SERVICES_READY ')).toBe(true);

    const payload = JSON.parse(line.slice('MOCK_SERVICES_READY '.length));
    expect(payload.port).toBeGreaterThan(0);
    expect(payload.url).toBe(`http://127.0.0.1:${payload.port}`);
    expect(line).toBe(`MOCK_SERVICES_READY ${JSON.stringify(payload)}`);

    const response = await fetch(`${payload.url}/zentao/api.php/v1/executions/1/tasks`, {
      headers: { Token: 'zt-valid-token' }
    });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.tasks).toHaveLength(7);

    child.kill();
    await waitForExit(child);
    // Give the stdout pipe a moment to flush the final chunk.
    await new Promise((resolve) => {
      setTimeout(resolve, 100);
    });
    expect(exitSeen).toBe(true);

    // Nothing besides the single ready line was written to stdout.
    expect(allStdout).toBe(`${line}\n`);
  });

  it('exits with code 2 and empty stdout for an invalid --port', async () => {
    let stdout = '';
    const child = spawnCli(['--port', 'not-a-port']);
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    const { code } = await waitForExit(child);
    expect(code).toBe(2);
    expect(stdout).toBe('');
  });
});
