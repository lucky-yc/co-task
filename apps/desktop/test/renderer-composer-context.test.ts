import { afterEach, describe, expect, it } from 'vitest';
import type { Session } from '../src/renderer/fixtures/types';
import { buildWorkspaceRefs, loadCustomWorkspaces } from '../src/renderer/lib/composer-context';

const originalLocalStorage = (globalThis as { localStorage?: unknown }).localStorage;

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

function setStoredPrefs(value: unknown): void {
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (key: string) => (key === 'cotask.sidebar.workspacePrefs.v1' ? JSON.stringify(value) : null)
  };
}

afterEach(() => {
  if (originalLocalStorage === undefined) {
    delete (globalThis as { localStorage?: unknown }).localStorage;
  } else {
    (globalThis as { localStorage?: unknown }).localStorage = originalLocalStorage;
  }
});

describe('renderer: composer workspace references', () => {
  it('returns no custom workspaces without storage or with invalid payloads', () => {
    expect(loadCustomWorkspaces()).toEqual([]);
    setStoredPrefs({ customWorkspaces: 'bad' });
    expect(loadCustomWorkspaces()).toEqual([]);
    setStoredPrefs({
      customWorkspaces: [
        null,
        { cwd: '   ', name: '空路径' },
        { cwd: 'D:\\Code\\demo', name: ' 演示项目 ' },
        { cwd: '/repo/app' }
      ]
    });
    expect(loadCustomWorkspaces()).toEqual([
      { cwd: 'D:\\Code\\demo', name: '演示项目' },
      { cwd: '/repo/app', name: '' }
    ]);
  });

  it('merges custom workspaces, recent sessions and the current cwd with stable dedupe', () => {
    setStoredPrefs({
      customWorkspaces: [
        { cwd: 'D:\\Code\\CoTask', name: 'CoTask 主仓库' },
        { cwd: 'D:\\Code\\docs', name: '文档库' }
      ]
    });
    const sessions = [
      session('a', '整理会议纪要', 'd:\\code\\cotask'),
      session('b', '近期任务', ''),
      session('c', '修复登录', 'D:\\Code\\CoTask'),
      session('d', '另一个项目', 'D:\\Code\\agent-acp')
    ];
    const refs = buildWorkspaceRefs(sessions, 'D:\\Code\\agent-acp');
    expect(refs).toEqual([
      { cwd: 'D:\\Code\\CoTask', name: 'CoTask 主仓库', custom: true, sessionCount: 2 },
      { cwd: 'D:\\Code\\docs', name: '文档库', custom: true, sessionCount: 0 },
      { cwd: 'D:\\Code\\agent-acp', name: 'agent-acp', custom: false, sessionCount: 1 }
    ]);
  });

  it('derives workspace names for session groups and adds a workspace without sessions', () => {
    const sessions = [
      session('a', '任务一', 'C:\\work\\alpha'),
      session('b', '任务二', 'C:\\work\\alpha'),
      session('c', '任务三', '')
    ];
    const refs = buildWorkspaceRefs(sessions, 'D:\\Code\\co-task');
    expect(refs).toEqual([
      { cwd: 'C:\\work\\alpha', name: 'alpha', custom: false, sessionCount: 2 },
      { cwd: 'D:\\Code\\co-task', name: 'co-task', custom: false, sessionCount: 0 }
    ]);
    expect(buildWorkspaceRefs([], null)).toEqual([]);
  });
});
