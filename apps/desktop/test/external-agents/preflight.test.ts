import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ExternalAgentRecord } from '../../src/main/db/repos/external-agents';
import { makeAgent } from '../collaboration/fake-store';
import {
  EXTERNAL_AGENT_SETTINGS_HINT,
  isExternalAgentId,
  preflightExternalAgent
} from '../../src/main/services/external-agents/preflight';

function makeRecord(overrides: Partial<ExternalAgentRecord> = {}): ExternalAgentRecord {
  return {
    providerId: 'qoder-cn',
    enabled: true,
    configuredPath: null,
    status: 'ready',
    executablePath: 'C:\\Program Files\\Qoder CN\\qoderclicn.exe',
    launcherJson: {
      kind: 'native',
      command: process.execPath,
      args: [],
      installChannel: 'native'
    },
    version: '1.2.6',
    installChannel: 'native',
    loggedIn: true,
    accountLabel: null,
    latestVersion: null,
    updateStatus: 'unknown',
    updateCheckedAt: null,
    updateMessage: null,
    detectedAt: '2026-12-26T09:00:00.000Z',
    lastVerifiedAt: null,
    acpReady: true,
    lastError: null,
    updatedAt: '2026-12-26T09:00:00.000Z',
    ...overrides
  };
}

const agent = makeAgent({
  id: 'external:qoder-cn',
  name: 'Qoder CN',
  command: process.execPath,
  args: []
});

describe('external agent preflight', () => {
  it('returns actionable Chinese guidance pointing to external agent settings', () => {
    expect(isExternalAgentId('external:qoder-cn')).toBe(true);
    expect(isExternalAgentId('agent-1')).toBe(false);

    const missing = preflightExternalAgent(agent, undefined);
    expect(missing).toMatchObject({ ok: false, code: 'CONFLICT' });
    expect(missing.message).toContain(EXTERNAL_AGENT_SETTINGS_HINT);
    expect(missing.message).toContain('重新检测');

    const disabled = preflightExternalAgent(agent, makeRecord({ enabled: false }));
    expect(disabled).toMatchObject({ ok: false, code: 'CONFLICT' });
    expect(disabled.message).toContain('已停用');
    expect(disabled.message).toContain(EXTERNAL_AGENT_SETTINGS_HINT);

    const unsupported = preflightExternalAgent(agent, makeRecord({ status: 'unsupported', launcherJson: null }));
    expect(unsupported).toMatchObject({ ok: false, code: 'CONFLICT' });
    expect(unsupported.message).toContain('启动器不受支持');
    expect(unsupported.message).toContain(EXTERNAL_AGENT_SETTINGS_HINT);

    const notInstalled = preflightExternalAgent(
      agent,
      makeRecord({ status: 'not_installed', launcherJson: null })
    );
    expect(notInstalled).toMatchObject({ ok: false, code: 'CONFLICT' });
    expect(notInstalled.message).toContain('安装指引');

    const needsLogin = preflightExternalAgent(
      agent,
      makeRecord({ status: 'needs_login', loggedIn: false })
    );
    expect(needsLogin).toMatchObject({ ok: false, code: 'VALIDATION_FAILED' });
    expect(needsLogin.message).toContain('qodercn login');
    expect(needsLogin.message).toContain(EXTERNAL_AGENT_SETTINGS_HINT);

    const workbuddyAgent = makeAgent({
      id: 'external:workbuddy',
      name: 'WorkBuddy',
      command: process.execPath,
      args: []
    });
    const workbuddyNeedsLogin = preflightExternalAgent(
      workbuddyAgent,
      makeRecord({ providerId: 'workbuddy', status: 'needs_login', loggedIn: false })
    );
    expect(workbuddyNeedsLogin).toMatchObject({ ok: false, code: 'VALIDATION_FAILED' });
    expect(workbuddyNeedsLogin.message).toContain('尚未登录');
    expect(workbuddyNeedsLogin.message).toContain('点击登录');
    expect(workbuddyNeedsLogin.message).toContain(EXTERNAL_AGENT_SETTINGS_HINT);
    expect(workbuddyNeedsLogin.message).not.toContain('qodercn login');

    const doubaoAgent = makeAgent({
      id: 'external:doubao',
      name: 'Doubao',
      command: process.execPath,
      args: []
    });
    const doubaoNeedsLogin = preflightExternalAgent(
      doubaoAgent,
      makeRecord({ providerId: 'doubao', status: 'needs_login', loggedIn: false })
    );
    expect(doubaoNeedsLogin).toMatchObject({ ok: false, code: 'VALIDATION_FAILED' });
    expect(doubaoNeedsLogin.message).toContain('终端运行 doubao login');
    expect(doubaoNeedsLogin.message).toContain(EXTERNAL_AGENT_SETTINGS_HINT);
    expect(doubaoNeedsLogin.message).not.toContain('qodercn login');

    const unknownAgent = makeAgent({
      id: 'external:unknown-agent',
      name: 'Other Agent',
      command: process.execPath,
      args: []
    });
    const unknownNeedsLogin = preflightExternalAgent(
      unknownAgent,
      makeRecord({ status: 'needs_login', loggedIn: false })
    );
    expect(unknownNeedsLogin).toMatchObject({ ok: false, code: 'VALIDATION_FAILED' });
    expect(unknownNeedsLogin.message).toContain('尚未登录');
    expect(unknownNeedsLogin.message).not.toContain('qodercn login');
    expect(unknownNeedsLogin.message).toContain(EXTERNAL_AGENT_SETTINGS_HINT);

    const missingCommand = preflightExternalAgent(
      agent,
      makeRecord({
        launcherJson: { kind: 'native', command: path.join(process.cwd(), 'missing-qoder-cli'), args: [] }
      })
    );
    expect(missingCommand).toMatchObject({ ok: false, code: 'CONFLICT' });
    expect(missingCommand.message).toContain('启动文件');
    expect(missingCommand.message).toContain(EXTERNAL_AGENT_SETTINGS_HINT);

    const missingEntry = preflightExternalAgent(
      agent,
      makeRecord({
        launcherJson: {
          kind: 'node',
          command: process.execPath,
          args: [path.join(process.cwd(), 'missing-entry.cjs')],
          entryPath: path.join(process.cwd(), 'missing-entry.cjs'),
          installChannel: 'npm'
        }
      })
    );
    expect(missingEntry).toMatchObject({ ok: false, code: 'CONFLICT' });
    expect(missingEntry.message).toContain('入口文件');
    expect(missingEntry.message).toContain(EXTERNAL_AGENT_SETTINGS_HINT);

    const malformed = preflightExternalAgent(
      agent,
      makeRecord({ launcherJson: { kind: 'unsupported', command: process.execPath } })
    );
    expect(malformed).toMatchObject({ ok: false, code: 'CONFLICT' });
  });

  it('accepts a ready native or node launcher whose files exist', () => {
    expect(preflightExternalAgent(agent, makeRecord())).toEqual({ ok: true });
    const entryPath = path.join(process.cwd(), 'package.json');
    expect(
      preflightExternalAgent(
        agent,
        makeRecord({
          launcherJson: {
            kind: 'node',
            command: process.execPath,
            args: [entryPath],
            entryPath,
            installChannel: 'npm'
          }
        })
      )
    ).toEqual({ ok: true });
    expect(
      preflightExternalAgent(agent, makeRecord({ status: 'installed', loggedIn: null }))
    ).toEqual({ ok: true });
    const tempDir = mkdtempSync(path.join(os.tmpdir(), 'cotask-preflight-'));
    try {
      const probeFile = path.join(tempDir, 'entry.cjs');
      writeFileSync(probeFile, '// fixture\n', 'utf8');
      expect(
        preflightExternalAgent(
          agent,
          makeRecord({
            launcherJson: {
              kind: 'node',
              command: process.execPath,
              args: [probeFile],
              entryPath: probeFile,
              installChannel: 'manual'
            }
          })
        )
      ).toEqual({ ok: true });
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
