import { readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import {
  AppError,
  WORKSPACE_FILES_MAX_ENTRIES,
  type FilesListWorkspaceInput,
  type FilesListWorkspaceOutput,
  type WorkspaceFileEntry
} from '@cotask/core';

const MAX_SCAN_DEPTH = 4;
const MAX_VISITED_ENTRIES = 800;
const EXCLUDED_DIRECTORIES = new Set([
  'node_modules',
  '.git',
  'dist',
  'out',
  'build',
  'coverage',
  '.next',
  '.nuxt',
  '.cache',
  '.turbo',
  '.parcel-cache',
  'target',
  '__pycache__',
  '.venv',
  'venv',
  '.idea',
  '.gradle'
]);

function compareEntries(left: WorkspaceFileEntry, right: WorkspaceFileEntry): number {
  if (left.kind !== right.kind) return left.kind === 'directory' ? -1 : 1;
  return left.relativePath.localeCompare(right.relativePath, 'zh-Hans-CN', {
    numeric: true,
    sensitivity: 'base'
  });
}

/**
 * Lists files and directories under a workspace root (bounded breadth-first
 * walk, heavy build/vendor folders skipped, symlinks ignored).
 */
export function listWorkspaceFiles(input: FilesListWorkspaceInput): FilesListWorkspaceOutput {
  const rawRoot = input.root.trim();
  if (!rawRoot || !path.isAbsolute(rawRoot)) {
    throw new AppError('VALIDATION_FAILED', '工作区目录必须是绝对路径', {
      details: { field: 'root' }
    });
  }
  const root = path.resolve(rawRoot);
  let rootIsDirectory: boolean;
  try {
    rootIsDirectory = statSync(root).isDirectory();
  } catch {
    rootIsDirectory = false;
  }
  if (!rootIsDirectory) {
    throw new AppError('VALIDATION_FAILED', '工作区目录不存在或不是目录', {
      details: { field: 'root' }
    });
  }
  const query = (input.query ?? '').trim().toLowerCase();
  const entries: WorkspaceFileEntry[] = [];
  const queue: Array<{ directory: string; relative: string; depth: number }> = [
    { directory: root, relative: '', depth: 0 }
  ];
  let visited = 0;
  let truncated = false;

  while (queue.length > 0) {
    const current = queue.shift();
    if (!current) break;
    let dirents;
    try {
      dirents = readdirSync(current.directory, { withFileTypes: true });
    } catch {
      continue;
    }
    dirents.sort((left, right) =>
      left.name.localeCompare(right.name, 'zh-Hans-CN', { numeric: true, sensitivity: 'base' })
    );
    for (const dirent of dirents) {
      if (visited >= MAX_VISITED_ENTRIES) {
        truncated = true;
        break;
      }
      if (dirent.isSymbolicLink()) continue;
      const isDirectory = dirent.isDirectory();
      const isFile = dirent.isFile();
      if (!isDirectory && !isFile) continue;
      if (isDirectory && EXCLUDED_DIRECTORIES.has(dirent.name)) continue;
      visited += 1;
      const relative = current.relative ? `${current.relative}/${dirent.name}` : dirent.name;
      if (entries.length >= WORKSPACE_FILES_MAX_ENTRIES) {
        truncated = true;
        break;
      }
      const entry: WorkspaceFileEntry = {
        name: dirent.name,
        relativePath: relative,
        kind: isDirectory ? 'directory' : 'file'
      };
      const matches =
        query.length === 0 ||
        dirent.name.toLowerCase().includes(query) ||
        relative.toLowerCase().includes(query);
      if (matches) entries.push(entry);
      if (isDirectory && current.depth + 1 < MAX_SCAN_DEPTH) {
        queue.push({
          directory: path.join(current.directory, dirent.name),
          relative,
          depth: current.depth + 1
        });
      }
    }
    if (truncated) break;
  }

  entries.sort(compareEntries);
  return { root, entries, truncated };
}
