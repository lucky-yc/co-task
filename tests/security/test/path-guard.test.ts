import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isPathInside, PathGuard } from '@cotask/acp-host';

let baseDir: string;
let workspace: string;
let outside: string;
let outsideSecret: string;
let linkedDir: string;

beforeAll(async () => {
  baseDir = await mkdtemp(path.join(tmpdir(), 'cotask-security-path-'));
  workspace = path.join(baseDir, 'workspace');
  outside = path.join(baseDir, 'outside');
  outsideSecret = path.join(outside, 'secret.txt');
  await mkdir(path.join(workspace, 'nested'), { recursive: true });
  await mkdir(outside, { recursive: true });
  await writeFile(outsideSecret, 'top-secret', 'utf8');
  await writeFile(path.join(workspace, 'ok.txt'), 'inside', 'utf8');
  await writeFile(path.join(workspace, 'nested', 'deep.txt'), 'deep', 'utf8');
  linkedDir = path.join(workspace, 'linked-outside');
  await symlink(outside, linkedDir, process.platform === 'win32' ? 'junction' : 'dir');
});

afterAll(async () => {
  await rm(baseDir, { recursive: true, force: true });
});

describe('security: path containment', () => {
  it('distinguishes inside paths from sibling prefixes and parent escapes', () => {
    const root = path.join(baseDir, 'workspace');
    expect(isPathInside(root, path.join(root, 'a.txt'))).toBe(true);
    expect(isPathInside(root, path.join(root, 'nested', 'b.txt'))).toBe(true);
    expect(isPathInside(root, root)).toBe(true);
    expect(isPathInside(root, path.join(baseDir, 'workspace-evil', 'a.txt'))).toBe(false);
    expect(isPathInside(root, path.join(baseDir, 'a.txt'))).toBe(false);
    expect(isPathInside(root, path.join(root, '..', 'a.txt'))).toBe(false);
  });
});

describe('security: PathGuard read/write limits and escapes', () => {
  it('reads files inside the workspace and rejects lexical or symlink escapes', async () => {
    const guard = new PathGuard({ workspaceRoot: workspace });
    await expect(guard.readTextFile({ sessionId: 's', path: 'ok.txt' })).resolves.toMatchObject({
      content: 'inside'
    });
    await expect(
      guard.readTextFile({ sessionId: 's', path: path.join('..', 'outside', 'secret.txt') })
    ).rejects.toMatchObject({ code: 'fs_denied' });
    await expect(guard.readTextFile({ sessionId: 's', path: outsideSecret })).rejects.toMatchObject({
      code: 'fs_denied'
    });
    await expect(
      guard.readTextFile({ sessionId: 's', path: 'linked-outside/secret.txt' })
    ).rejects.toMatchObject({ code: 'fs_denied' });
  });

  it('rejects empty, null-byte and symlinked-directory write targets', async () => {
    const guard = new PathGuard({ workspaceRoot: workspace });
    await expect(guard.writeTextFile({ sessionId: 's', path: '', content: 'x' })).rejects.toMatchObject({
      code: 'fs_denied'
    });
    await expect(
      guard.writeTextFile({ sessionId: 's', path: `ok\u0000.txt`, content: 'x' })
    ).rejects.toMatchObject({ code: 'fs_denied' });
    await expect(
      guard.writeTextFile({ sessionId: 's', path: path.join('..', 'outside', 'escape.txt'), content: 'x' })
    ).rejects.toMatchObject({ code: 'fs_denied' });
    await expect(
      guard.writeTextFile({ sessionId: 's', path: 'linked-outside/escape.txt', content: 'x' })
    ).rejects.toMatchObject({ code: 'fs_denied' });
  });

  it('enforces read and write byte caps (defaults and overrides)', async () => {
    const files = path.join(workspace, 'limits');
    await mkdir(files, { recursive: true });
    await writeFile(path.join(files, 'exact.txt'), '0123456789abcdef', 'utf8');
    await writeFile(path.join(files, 'over.txt'), '0123456789abcdef!', 'utf8');

    const guard = new PathGuard({ workspaceRoot: workspace, maxReadBytes: 16, maxWriteBytes: 16 });
    await expect(guard.readTextFile({ sessionId: 's', path: 'limits/exact.txt' })).resolves.toMatchObject({
      content: '0123456789abcdef'
    });
    await expect(guard.readTextFile({ sessionId: 's', path: 'limits/over.txt' })).rejects.toMatchObject({
      code: 'fs_denied',
      details: { maxReadBytes: 16, bytes: 17 }
    });
    await expect(
      guard.writeTextFile({ sessionId: 's', path: 'limits/new.txt', content: '0123456789abcdef!' })
    ).rejects.toMatchObject({ code: 'fs_denied', details: { maxWriteBytes: 16, bytes: 17 } });

    const defaults = new PathGuard({ workspaceRoot: workspace });
    expect((defaults as unknown as { maxReadBytes: number }).maxReadBytes).toBe(5 * 1024 * 1024);
  });

  it('resolves terminal directories only inside the workspace', async () => {
    const guard = new PathGuard({ workspaceRoot: workspace });
    await expect(guard.resolveDirectory('nested')).resolves.toContain('nested');
    await expect(guard.resolveDirectory(outside)).rejects.toMatchObject({ code: 'fs_denied' });
    await expect(guard.resolveDirectory('linked-outside')).rejects.toMatchObject({ code: 'fs_denied' });
    await expect(guard.resolveDirectory('ok.txt')).rejects.toMatchObject({ code: 'fs_denied' });
  });
});
