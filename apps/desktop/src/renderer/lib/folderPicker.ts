export async function pickFolder(title: string): Promise<string | null> {
  const bridge = typeof window !== 'undefined' ? window.api?.files : undefined;
  if (!bridge?.pick) {
    throw new Error('Folder picker unavailable');
  }
  const result = await bridge.pick({ mode: 'folder', multiple: false, title });
  return result.paths[0] ?? null;
}
