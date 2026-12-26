import type { AgentPermissionMode } from '@cotask/core';

export type ToolActionKind = 'read' | 'write' | 'terminal';
export type ToolActionLocation = 'workspace' | 'allowed_root' | 'outside';
export type ToolActionDecision = 'allow' | 'confirm' | 'deny';

/**
 * Permission matrix from the project spec (§4.2.3). `outside` is only reachable
 * after explicit user confirmation (read_only always denies it).
 */
export function decideToolAction(
  mode: AgentPermissionMode,
  kind: ToolActionKind,
  location: ToolActionLocation
): ToolActionDecision {
  if (location === 'outside') {
    return mode === 'read_only' ? 'deny' : 'confirm';
  }
  switch (mode) {
    case 'read_only':
      return kind === 'read' ? 'allow' : 'deny';
    case 'ask':
      return kind === 'read' ? 'allow' : 'confirm';
    case 'auto_edit':
      return kind === 'terminal' ? 'confirm' : 'allow';
    case 'full_access':
      return 'allow';
  }
}

export function isPermissionMode(value: unknown): value is AgentPermissionMode {
  return value === 'read_only' || value === 'ask' || value === 'auto_edit' || value === 'full_access';
}
