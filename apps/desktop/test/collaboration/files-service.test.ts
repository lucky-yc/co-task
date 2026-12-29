import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { WORKSPACE_FILES_MAX_ENTRIES } from '@cotask/core';
import { listWorkspaceFiles } from '../../src/main/services/collaboration/files-service';

const roots: string[] = [];

function tempDir(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), 'cotask-files-'));
  roots.push(root);
  return root;
}

afterEach(() => {
  while (roots.length > 0) {
    const root = roots.pop();
    if (root) rmSync(root, { recursive: true, force: true });
  }
});

describe('files-service: listWorkspaceFiles', () => {
  it('rejects relative, missing and non-directory roots', () => {
    expect(() => listWorkspaceFiles({ root: 'relative/dir' })).toThrowError(
      '工作区目录必须是绝对路径'
    );
    const root = tempDir();
    expect(() => listWorkspaceFiles({ root: path.join(root, 'missing') })).toThrowError(
      '工作区目录不存在或不是目录'
    );
    writeFileSync(path.join(root, 'file.txt'), 'content', 'utf8');
    expect(() => listWorkspaceFiles({ root: path.join(root, 'file.txt') })).toThrowError(
      '工作区目录不存在或不是目录'
    );
  });

  it('lists directories before files, skips excluded folders and filters by name or path', () => {
    const root = tempDir();
    mkdirSync(path.join(root, 'src', 'nested'), { recursive: true });
    mkdirSync(path.join(root, 'node_modules', 'pkg'), { recursive: true });
    mkdirSync(path.join(root, '.git'), { recursive: true });
    writeFileSync(path.join(root, 'src', 'index.ts'), 'export {}', 'utf8');
    writeFileSync(path.join(root, 'src', 'nested', 'helper.ts'), 'export {}', 'utf8');
    writeFileSync(path.join(root, 'README.md'), '# readme', 'utf8');
    writeFileSync(path.join(root, 'node_modules', 'pkg', 'index.js'), '', 'utf8');
    writeFileSync(path.join(root, '.git', 'HEAD'), 'ref', 'utf8');

    const all = listWorkspaceFiles({ root });
    expect(all.root).toBe(path.resolve(root));
    expect(all.truncated).toBe(false);
    expect(all.entries.map((entry) => entry.relativePath)).toEqual([
      'src',
      'src/nested',
      'README.md',
      'src/index.ts',
      'src/nested/helper.ts'
    ]);
    expect(all.entries.filter((entry) => entry.kind === 'directory').map((entry) => entry.name)).toEqual([
      'src',
      'nested'
    ]);
    expect(all.entries.some((entry) => entry.relativePath.includes('node_modules'))).toBe(false);
    expect(all.entries.some((entry) => entry.relativePath.includes('.git'))).toBe(false);

    const matched = listWorkspaceFiles({ root, query: 'INDEX' });
    expect(matched.entries.map((entry) => entry.relativePath)).toEqual(['src/index.ts']);
    const byDir = listWorkspaceFiles({ root, query: 'nested' });
    expect(byDir.entries.map((entry) => entry.relativePath)).toEqual([
      'src/nested',
      'src/nested/helper.ts'
    ]);
    const empty = listWorkspaceFiles({ root, query: 'no-such-entry' });
    expect(empty.entries).toEqual([]);
    expect(empty.truncated).toBe(false);
  });

  it('caps results and marks truncation for large workspaces', () => {
    const root = tempDir();
    const total = WORKSPACE_FILES_MAX_ENTRIES + 20;
    for (let index = 0; index < total; index += 1) {
      writeFileSync(path.join(root, `file-${String(index).padStart(3, '0')}.txt`), 'x', 'utf8');
    }
    const result = listWorkspaceFiles({ root });
    expect(result.entries).toHaveLength(WORKSPACE_FILES_MAX_ENTRIES);
    expect(result.truncated).toBe(true);
  });
});
