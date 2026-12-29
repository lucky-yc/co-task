import type { TimelineItem } from '../fixtures/types';

export interface OutputArtifact {
  path: string;
  name: string;
}

export function artifactFileName(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

function pathsFromToolCall(item: Extract<TimelineItem, { kind: 'tool_call' }>): string[] {
  if (item.status !== 'completed') return [];
  if (item.artifactPaths && item.artifactPaths.length > 0) return item.artifactPaths;
  if (item.tool !== 'write_file' && item.tool !== 'fs_write' && item.tool !== 'terminal_exec') return [];
  if (!item.params) return [];
  try {
    const parsed = JSON.parse(item.params) as Record<string, unknown>;
    const candidates = [parsed['path'], parsed['file_path'], parsed['filePath']];
    return candidates.filter((value): value is string => typeof value === 'string' && value.trim().length > 0);
  } catch {
    return [];
  }
}

export function collectOutputArtifacts(timeline: TimelineItem[]): OutputArtifact[] {
  const seen = new Set<string>();
  const artifacts: OutputArtifact[] = [];
  for (const item of timeline) {
    if (item.kind !== 'tool_call') continue;
    for (const raw of pathsFromToolCall(item)) {
      const path = raw.trim();
      const key = path.toLowerCase();
      if (!path || seen.has(key)) continue;
      seen.add(key);
      artifacts.push({ path, name: artifactFileName(path) });
    }
  }
  return artifacts;
}
