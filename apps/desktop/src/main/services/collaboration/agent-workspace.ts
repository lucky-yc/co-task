/**
 * Maps an agent id to a portable directory name. Windows rejects `:` in file
 * names, so ids like `external:qoder-cn` cannot be used verbatim as folders.
 */
export function agentWorkspaceDirName(agentId: string): string {
  const encoded = agentId.replace(/[^A-Za-z0-9_-]/g, (char) => {
    const point = char.codePointAt(0) ?? 0;
    return `%${point.toString(16)}`;
  });
  return encoded === '' ? '_' : encoded;
}
