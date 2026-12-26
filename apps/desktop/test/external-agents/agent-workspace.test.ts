import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { agentWorkspaceDirName } from '../../src/main/services/collaboration/agent-workspace';

describe('agentWorkspaceDirName', () => {
  it('keeps existing safe ids unchanged and makes provider ids portable', () => {
    expect(agentWorkspaceDirName('agent_mock')).toBe('agent_mock');
    expect(agentWorkspaceDirName('external:qoder-cn')).toBe('external%3aqoder-cn');
    expect(agentWorkspaceDirName('external:qoder-cn')).not.toContain(':');
  });

  it('encodes path separators and dot segments inside a single folder name', () => {
    expect(agentWorkspaceDirName('../../escape')).toBe('%2e%2e%2f%2e%2e%2fescape');
    expect(agentWorkspaceDirName('a/b\\c')).toBe('a%2fb%5cc');
    expect(agentWorkspaceDirName('external:qoder-cn')).not.toBe(agentWorkspaceDirName('external%3aqoder-cn'));
    const base = path.join('/data', 'agents');
    expect(path.dirname(path.join(base, agentWorkspaceDirName('../evil')))).toBe(base);
    expect(agentWorkspaceDirName('')).toBe('_');
  });
});
