import { describe, expect, it } from 'vitest';
import type { Session } from '../src/renderer/fixtures/types';
import {
  externalAgentProviderIdFromAgentId,
  groupSessionsByWorkspace,
  hasWorkspaceDirectory,
  isAgentScratchWorkspaceCwd,
  sortSessions,
  workspaceNameFromCwd
} from '../src/renderer/lib/sessionWorkspace';

function session(id: string, title: string, cwd: string): Session {
  return {
    id,
    title,
    agentId: 'agent_mock',
    origin: 'local',
    status: 'idle',
    permissionMode: 'ask',
    cwd,
    summary: '',
    updatedLabel: '刚刚',
    usage: {}
  };
}

describe('renderer: session workspace helpers', () => {
  it('derives workspace names from Windows and POSIX paths', () => {
    expect(workspaceNameFromCwd('D:\\Code\\co-task\\')).toBe('co-task');
    expect(workspaceNameFromCwd('/home/user/project')).toBe('project');
    expect(workspaceNameFromCwd('   ')).toBe('');
  });

  it('resolves external agent provider ids only from known external agent ids', () => {
    expect(externalAgentProviderIdFromAgentId('external:qoder-cn')).toBe('qoder-cn');
    expect(externalAgentProviderIdFromAgentId('external:workbuddy')).toBe('workbuddy');
    expect(externalAgentProviderIdFromAgentId('external:doubao')).toBe('doubao');
    expect(externalAgentProviderIdFromAgentId('external:unknown')).toBeNull();
    expect(externalAgentProviderIdFromAgentId('agent_mock')).toBeNull();
    expect(externalAgentProviderIdFromAgentId(undefined)).toBeNull();
  });

  it('decodes encoded external agent workspace directories and maps provider labels', () => {
    expect(workspaceNameFromCwd('C:\\cotask\\agents\\external%3aqoder-cn')).toBe('Qoder CN');
    expect(workspaceNameFromCwd('/data/workspaces/external%3aworkbuddy')).toBe('WorkBuddy');
    expect(workspaceNameFromCwd('/data/workspaces/external%3adoubao')).toBe('豆包');
    expect(workspaceNameFromCwd('/data/workspaces/%E4%B8%AD%E6%96%87')).toBe('中文');
    expect(workspaceNameFromCwd('/data/workspaces/%E0%A4%A')).toBe('%E0%A4%A');
  });

  it('separates recent tasks (empty cwd) from workspace groups', () => {
    const sessions = [
      session('a', '整理会议纪要', 'D:\\Code\\co-task'),
      session('b', '近期任务', ''),
      session('c', '修复登录', 'D:\\Code\\co-task'),
      session('d', '另一个项目', 'D:\\Code\\agent-acp')
    ];
    const groups = groupSessionsByWorkspace(sessions);
    expect(groups.map((group) => group.name)).toEqual(['co-task', 'agent-acp']);
    expect(groups[0]?.sessions.map((item) => item.id)).toEqual(['a', 'c']);
    expect(hasWorkspaceDirectory(sessions[0]!)).toBe(true);
    expect(hasWorkspaceDirectory(sessions[1]!)).toBe(false);
  });

  it('sorts groups and sessions by name when requested', () => {
    const sessions = [
      session('a', 'Zeta 任务', 'D:\\Code\\beta'),
      session('b', 'Alpha 任务', 'D:\\Code\\alpha'),
      session('c', 'Beta 任务', 'D:\\Code\\beta')
    ];
    const groups = groupSessionsByWorkspace(sessions, 'name');
    expect(groups.map((group) => group.name)).toEqual(['alpha', 'beta']);
    expect(groups[1]?.sessions.map((item) => item.title)).toEqual(['Beta 任务', 'Zeta 任务']);
    expect(sortSessions(sessions, 'name').map((item) => item.title)).toEqual([
      'Alpha 任务',
      'Beta 任务',
      'Zeta 任务'
    ]);
    expect(sortSessions(sessions, 'recent').map((item) => item.id)).toEqual(['a', 'b', 'c']);
  });

  it('sorts sessions by updatedAt instead of the initial order', () => {
    const base = session('a', '旧会话', 'D:\\Code\\co-task');
    const sessions: Session[] = [
      { ...base, id: 'a', updatedAt: 1000 },
      { ...base, id: 'b', updatedAt: 3000 },
      { ...base, id: 'c', updatedAt: 2000 },
      { ...base, id: 'd', updatedLabel: '1 分钟前' }
    ];
    expect(sortSessions(sessions, 'recent').map((item) => item.id)).toEqual(['b', 'c', 'a', 'd']);
  });

  it('excludes agent scratch directories from workspace groups and flags them as scratch', () => {
    expect(isAgentScratchWorkspaceCwd('C:\\cotask\\agents\\external%3aqoder-cn')).toBe(true);
    expect(isAgentScratchWorkspaceCwd('/data/agents/agent_mock')).toBe(true);
    expect(isAgentScratchWorkspaceCwd('D:\\Code\\co-task')).toBe(false);
    const sessions = [
      session('a', '外部对话', 'C:\\cotask\\agents\\external%3aworkbuddy'),
      session('b', '真实项目', 'D:\\Code\\co-task')
    ];
    const groups = groupSessionsByWorkspace(sessions, 'recent');
    expect(groups.map((group) => group.name)).toEqual(['co-task']);
  });
});
