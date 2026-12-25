import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { isPathInside, PathGuard, sliceLines } from '../src/index.js';

const tempDirs: string[] = [];

async function makeWorkspace(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'cotast-acp-guard-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

describe('PathGuard', () => {
  it('reads and writes inside workspaceRoot with line/limit support', async () => {
    const workspaceRoot = await makeWorkspace();
    const guard = new PathGuard({ workspaceRoot });

    await guard.writeTextFile({
      sessionId: 's',
      path: 'nested/notes.txt',
      content: 'one\ntwo\nthree\nfour'
    });
    expect(await readFile(path.join(workspaceRoot, 'nested', 'notes.txt'), 'utf8')).toBe(
      'one\ntwo\nthree\nfour'
    );

    const full = await guard.readTextFile({ sessionId: 's', path: 'nested/notes.txt' });
    expect(full.content).toBe('one\ntwo\nthree\nfour');

    const sliced = await guard.readTextFile({
      sessionId: 's',
      path: 'nested/notes.txt',
      line: 2,
      limit: 2
    });
    expect(sliced.content).toBe('two\nthree');

    const fromLine = await guard.readTextFile({
      sessionId: 's',
      path: 'nested/notes.txt',
      line: 3
    });
    expect(fromLine.content).toBe('three\nfour');
  });

  it('rejects lexical escapes, absolute escapes and oversized writes with fs_denied', async () => {
    const workspaceRoot = await makeWorkspace();
    const guard = new PathGuard({ workspaceRoot });

    await expect(
      guard.readTextFile({ sessionId: 's', path: '../outside.txt' })
    ).rejects.toMatchObject({ name: 'AcpHostError', code: 'fs_denied' });
    await expect(
      guard.writeTextFile({ sessionId: 's', path: '../evil.txt', content: 'x' })
    ).rejects.toMatchObject({ name: 'AcpHostError', code: 'fs_denied' });

    const absoluteOutside = path.join(path.dirname(workspaceRoot), 'abs-outside.txt');
    await expect(
      guard.readTextFile({ sessionId: 's', path: absoluteOutside })
    ).rejects.toMatchObject({ name: 'AcpHostError', code: 'fs_denied' });
    await expect(
      guard.writeTextFile({ sessionId: 's', path: absoluteOutside, content: 'x' })
    ).rejects.toMatchObject({ name: 'AcpHostError', code: 'fs_denied' });

    const oversized = 'a'.repeat(5 * 1024 * 1024 + 1);
    await expect(
      guard.writeTextFile({ sessionId: 's', path: 'big.txt', content: oversized })
    ).rejects.toMatchObject({ name: 'AcpHostError', code: 'fs_denied' });
    await expect(access(path.join(workspaceRoot, 'big.txt'))).rejects.toThrow();
  });

  it('rejects sibling directories sharing a name prefix with workspaceRoot', async () => {
    const workspaceRoot = await makeWorkspace();
    const guard = new PathGuard({ workspaceRoot });
    const siblingName = `${path.basename(workspaceRoot)}-sibling`;

    await expect(
      guard.writeTextFile({
        sessionId: 's',
        path: `../${siblingName}/file.txt`,
        content: 'x'
      })
    ).rejects.toMatchObject({ name: 'AcpHostError', code: 'fs_denied' });
  });

  it('validates terminal cwd directories inside the workspace', async () => {
    const workspaceRoot = await makeWorkspace();
    const guard = new PathGuard({ workspaceRoot });
    await writeFile(path.join(workspaceRoot, 'file.txt'), 'x', 'utf8');

    const rootDir = await guard.resolveDirectory();
    expect(isPathInside(workspaceRoot, rootDir)).toBe(true);
    await expect(guard.resolveDirectory('..')).rejects.toMatchObject({
      name: 'AcpHostError',
      code: 'fs_denied'
    });
    await expect(guard.resolveDirectory('file.txt')).rejects.toMatchObject({
      name: 'AcpHostError',
      code: 'fs_denied'
    });
    await expect(guard.resolveDirectory('does-not-exist')).rejects.toMatchObject({
      name: 'AcpHostError',
      code: 'fs_denied'
    });
  });
});

describe('sliceLines', () => {
  it('returns original content without line/limit and slices 1-based', () => {
    expect(sliceLines('a\nb\nc')).toBe('a\nb\nc');
    expect(sliceLines('a\nb\nc', 2, 1)).toBe('b');
    expect(sliceLines('a\nb\nc', 3)).toBe('c');
    expect(sliceLines('a\nb\nc', 1, 0)).toBe('');
    expect(sliceLines('a\nb\nc', null, null)).toBe('a\nb\nc');
  });
});

describe('isPathInside', () => {
  it('handles exact root, descendants and prefix siblings', () => {
    const root = path.resolve('/tmp/ws');
    expect(isPathInside(root, root)).toBe(true);
    expect(isPathInside(root, path.join(root, 'a', 'b.txt'))).toBe(true);
    expect(isPathInside(root, path.join(root, '..', 'outside.txt'))).toBe(false);
    expect(isPathInside(root, `${root}-evil`)).toBe(false);
    expect(
      isPathInside(root, path.join(root, '..', `${path.basename(root)}-evil`, 'x'))
    ).toBe(false);
  });
});

describe('PathGuard allowedRoots', () => {
  it('permits explicit allowed roots while still rejecting other outside paths', async () => {
    const workspaceRoot = await makeWorkspace();
    const extraRoot = await makeWorkspace();
    const forbiddenRoot = await makeWorkspace();
    const guard = new PathGuard({ workspaceRoot, allowedRoots: [extraRoot] });

    const write = await guard.writeTextFile({
      sessionId: 's',
      path: path.join(extraRoot, 'nested', 'ok.txt'),
      content: 'allowed'
    });
    expect(write).toEqual({});
    expect(await readFile(path.join(extraRoot, 'nested', 'ok.txt'), 'utf8')).toBe('allowed');
    expect((await guard.readTextFile({ sessionId: 's', path: path.join(extraRoot, 'nested', 'ok.txt') })).content).toBe('allowed');
    expect(await guard.resolveDirectory(extraRoot)).toBeTruthy();

    await expect(
      guard.readTextFile({ sessionId: 's', path: path.join(forbiddenRoot, 'no.txt') })
    ).rejects.toMatchObject({ code: 'fs_denied' });
    await expect(
      guard.writeTextFile({ sessionId: 's', path: path.join(workspaceRoot, '..', 'escape.txt'), content: 'x' })
    ).rejects.toMatchObject({ code: 'fs_denied' });
  });

  it('still denies symlink escapes inside an allowed root', async () => {
    const workspaceRoot = await makeWorkspace();
    const extraRoot = await makeWorkspace();
    const outside = await makeWorkspace();
    await writeFile(path.join(outside, 'secret.txt'), 'top');
    const { symlink } = await import('node:fs/promises');
    try {
      await symlink(outside, path.join(extraRoot, 'link'), 'junction');
    } catch {
      return;
    }
    const guard = new PathGuard({ workspaceRoot, allowedRoots: [extraRoot] });
    await expect(
      guard.readTextFile({ sessionId: 's', path: path.join(extraRoot, 'link', 'secret.txt') })
    ).rejects.toMatchObject({ code: 'fs_denied' });
  });
});
