export interface ParsedVersion {
  major: number;
  minor: number;
  patch: number;
  prerelease: ReadonlyArray<string | number>;
  version: string;
}

const VERSION_PATTERN = /^[vV]?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

export function parseVersion(raw: string): ParsedVersion | null {
  const trimmed = raw.trim();
  const match = VERSION_PATTERN.exec(trimmed);
  if (!match) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (![major, minor, patch].every((value) => Number.isSafeInteger(value))) return null;
  const prereleaseRaw = match[4];
  let prerelease: Array<string | number> = [];
  if (prereleaseRaw) {
    if (prereleaseRaw.includes('..') || prereleaseRaw.startsWith('.') || prereleaseRaw.endsWith('.')) {
      return null;
    }
    prerelease = prereleaseRaw.split('.').map((part) => {
      if (!/^\d+$/.test(part)) return part;
      const numeric = Number(part);
      return Number.isSafeInteger(numeric) ? numeric : part;
    });
  }
  const version = `${major}.${minor}.${patch}${prereleaseRaw ? `-${prereleaseRaw}` : ''}`;
  return { major, minor, patch, prerelease, version };
}

export function compareVersions(a: ParsedVersion, b: ParsedVersion): number {
  for (const key of ['major', 'minor', 'patch'] as const) {
    if (a[key] !== b[key]) return a[key] < b[key] ? -1 : 1;
  }
  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0;
  if (a.prerelease.length === 0) return 1;
  if (b.prerelease.length === 0) return -1;
  const length = Math.max(a.prerelease.length, b.prerelease.length);
  for (let index = 0; index < length; index += 1) {
    const left = a.prerelease[index];
    const right = b.prerelease[index];
    if (left === undefined) return -1;
    if (right === undefined) return 1;
    if (left === right) continue;
    if (typeof left === 'number' && typeof right === 'number') return left < right ? -1 : 1;
    if (typeof left === 'number') return -1;
    if (typeof right === 'number') return 1;
    return left < right ? -1 : 1;
  }
  return 0;
}
