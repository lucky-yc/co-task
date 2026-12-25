import { mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type {
  ReadTextFileRequest,
  ReadTextFileResponse,
  WriteTextFileRequest,
  WriteTextFileResponse
} from '@agentclientprotocol/sdk';
import { DEFAULT_MAX_READ_BYTES, DEFAULT_MAX_WRITE_BYTES } from './constants.js';
import { AcpHostError, errorMessage } from './errors.js';

function normalizeForCompare(target: string): string {
  const resolved = path.resolve(target);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/** Returns true when `candidate` is the same as or lexically inside `root`. */
export function isPathInside(root: string, candidate: string): boolean {
  const rootKey = normalizeForCompare(root);
  const candidateKey = normalizeForCompare(candidate);
  const relative = path.relative(rootKey, candidateKey);
  if (relative === '') return true;
  if (path.isAbsolute(relative)) return false;
  return relative !== '..' && !relative.startsWith(`..${path.sep}`);
}

function isErrno(error: unknown, code: string): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === code
  );
}

/**
 * Resolves the nearest existing ancestor of `target` through symlinks so a
 * not-yet-existing path can still be checked against the real workspace root.
 */
async function realpathOfNearestExisting(target: string): Promise<string> {
  let current = target;
  for (;;) {
    try {
      return await realpath(current);
    } catch (error) {
      if (!isErrno(error, 'ENOENT')) throw error;
      const parent = path.dirname(current);
      if (parent === current) throw error;
      current = parent;
    }
  }
}

function wrapFsError(error: unknown, operation: string, requestedPath: string): AcpHostError {
  if (error instanceof AcpHostError) return error;
  return new AcpHostError('fs_denied', `Cannot ${operation} '${requestedPath}': ${errorMessage(error)}`, {
    cause: error
  });
}

export interface PathGuardOptions {
  /** Root directory that fs reads/writes and terminal cwd must stay inside. */
  workspaceRoot: string;
  /**
   * Explicit additional roots (e.g. user-approved project folders) that are
   * also treated as inside. Symlink escapes out of every root are still denied.
   */
  allowedRoots?: string[];
  /** Maximum UTF-8 byte length accepted by `writeTextFile`. Defaults to 5 MB. */
  maxWriteBytes?: number;
  /** Maximum file size accepted by `readTextFile`. Defaults to 5 MB. */
  maxReadBytes?: number;
}

/**
 * M0 minimal PathGuard: lexical containment + realpath containment, 5 MB write
 * cap, UTF-8 reads with optional 1-based line/limit slicing. This is not an OS
 * sandbox (see ADR-0004); it prevents accidental or naive path escapes only.
 */
interface ResolvedRoot {
  root: string;
  realRoot: string;
}

export class PathGuard {
  readonly root: string;
  readonly allowedRoots: string[];
  private readonly maxWriteBytes: number;
  private readonly maxReadBytes: number;

  constructor(options: PathGuardOptions) {
    this.root = path.resolve(options.workspaceRoot);
    const extras = (options.allowedRoots ?? [])
      .filter((entry) => typeof entry === 'string' && entry.trim().length > 0)
      .map((entry) => path.resolve(entry));
    this.allowedRoots = extras.filter((entry) => normalizeForCompare(entry) !== normalizeForCompare(this.root));
    this.maxWriteBytes = options.maxWriteBytes ?? DEFAULT_MAX_WRITE_BYTES;
    this.maxReadBytes = options.maxReadBytes ?? DEFAULT_MAX_READ_BYTES;
  }

  private async resolvedRoots(): Promise<ResolvedRoot[]> {
    let realRoot: string;
    try {
      realRoot = await realpath(this.root);
    } catch (error) {
      throw new AcpHostError('fs_denied', `Workspace root is not accessible: ${this.root}`, {
        cause: error
      });
    }
    const roots: ResolvedRoot[] = [{ root: this.root, realRoot }];
    for (const extra of this.allowedRoots) {
      try {
        roots.push({ root: extra, realRoot: await realpath(extra) });
      } catch {
        // An allowed root that cannot be resolved cannot contain a safe target.
      }
    }
    return roots;
  }

  private static isInsideAnyLexical(roots: ResolvedRoot[], candidate: string): boolean {
    return roots.some(
      (entry) => isPathInside(entry.root, candidate) || isPathInside(entry.realRoot, candidate)
    );
  }

  private static isInsideAnyReal(roots: ResolvedRoot[], realTarget: string): boolean {
    return roots.some((entry) => isPathInside(entry.realRoot, realTarget));
  }

  private resolveCandidate(target: string, label: string): string {
    if (typeof target !== 'string' || target.length === 0 || target.includes('\0')) {
      throw new AcpHostError('fs_denied', `${label} path is invalid`);
    }
    return path.resolve(this.root, target);
  }

  private async resolveInside(
    target: string,
    label: string
  ): Promise<{ candidate: string; roots: ResolvedRoot[] }> {
    const roots = await this.resolvedRoots();
    const candidate = this.resolveCandidate(target, label);
    if (!PathGuard.isInsideAnyLexical(roots, candidate)) {
      throw new AcpHostError('fs_denied', `${label} path escapes workspace root: ${target}`, {
        details: { workspaceRoot: this.root, path: target }
      });
    }
    return { candidate, roots };
  }

  async readTextFile(request: ReadTextFileRequest): Promise<ReadTextFileResponse> {
    try {
      const { candidate, roots } = await this.resolveInside(request.path, 'Read');
      const realTarget = await realpath(candidate);
      if (!PathGuard.isInsideAnyReal(roots, realTarget)) {
        throw new AcpHostError(
          'fs_denied',
          `Read path escapes workspace root after resolving links: ${request.path}`
        );
      }
      const info = await stat(realTarget);
      if (!info.isFile()) {
        throw new AcpHostError('fs_denied', `Read path is not a regular file: ${request.path}`);
      }
      if (info.size > this.maxReadBytes) {
        throw new AcpHostError(
          'fs_denied',
          `Read exceeds the ${this.maxReadBytes} byte limit (${info.size} bytes)`,
          { details: { maxReadBytes: this.maxReadBytes, bytes: info.size } }
        );
      }
      const content = await readFile(realTarget, 'utf8');
      return { content: sliceLines(content, request.line, request.limit) };
    } catch (error) {
      throw wrapFsError(error, 'read', request.path);
    }
  }

  async writeTextFile(request: WriteTextFileRequest): Promise<WriteTextFileResponse> {
    try {
      const content = typeof request.content === 'string' ? request.content : '';
      const bytes = Buffer.byteLength(content, 'utf8');
      if (bytes > this.maxWriteBytes) {
        throw new AcpHostError(
          'fs_denied',
          `Write exceeds the ${this.maxWriteBytes} byte limit (${bytes} bytes)`,
          { details: { maxWriteBytes: this.maxWriteBytes, bytes } }
        );
      }
      const { candidate, roots } = await this.resolveInside(request.path, 'Write');

      // If the target already exists (including as a symlink), its real path must stay inside.
      try {
        const existingReal = await realpath(candidate);
        if (!PathGuard.isInsideAnyReal(roots, existingReal)) {
          throw new AcpHostError(
            'fs_denied',
            `Write path escapes workspace root after resolving links: ${request.path}`
          );
        }
      } catch (error) {
        if (!isErrno(error, 'ENOENT')) throw error;
      }

      const parent = path.dirname(candidate);
      const nearestReal = await realpathOfNearestExisting(parent);
      if (!PathGuard.isInsideAnyReal(roots, nearestReal)) {
        throw new AcpHostError(
          'fs_denied',
          `Write parent directory escapes workspace root after resolving links: ${request.path}`
        );
      }

      await mkdir(parent, { recursive: true });
      await writeFile(candidate, content, { encoding: 'utf8' });
      return {};
    } catch (error) {
      throw wrapFsError(error, 'write', request.path);
    }
  }

  /**
   * Resolves a terminal working directory and verifies it is a directory inside
   * the workspace root. Throws `fs_denied`; terminal manager remaps to
   * `terminal_failed`.
   */
  async resolveDirectory(cwd?: string | null): Promise<string> {
    const requested = cwd === undefined || cwd === null || cwd === '' ? this.root : cwd;
    try {
      const { candidate, roots } = await this.resolveInside(requested, 'Directory');
      const realTarget = await realpath(candidate);
      if (!PathGuard.isInsideAnyReal(roots, realTarget)) {
        throw new AcpHostError(
          'fs_denied',
          `Directory escapes workspace root after resolving links: ${requested}`
        );
      }
      const info = await stat(realTarget);
      if (!info.isDirectory()) {
        throw new AcpHostError('fs_denied', `Path is not a directory: ${requested}`);
      }
      return realTarget;
    } catch (error) {
      throw wrapFsError(error, 'access directory', requested);
    }
  }
}

/**
 * Applies ACP's optional 1-based `line` and `limit` slicing to file content,
 * preserving the original content when neither is provided.
 */
export function sliceLines(
  content: string,
  line?: number | null,
  limit?: number | null
): string {
  if ((line === undefined || line === null) && (limit === undefined || limit === null)) {
    return content;
  }
  const lines = content.split('\n');
  const startIndex = Math.max(0, (line ?? 1) - 1);
  const count =
    limit === undefined || limit === null ? undefined : Math.max(0, Math.floor(limit));
  const selected =
    count === undefined ? lines.slice(startIndex) : lines.slice(startIndex, startIndex + count);
  return selected.join('\n');
}
