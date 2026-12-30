import { describe, expect, it } from 'vitest';
import type { ExternalAgentDto, ExternalAgentQuotaDto } from '@cotask/core';
import {
  buildAgentQuotaDisplay,
  formatQuotaAmount,
  formatQuotaPercentCompact,
  formatQuotaPercentDetailed,
  formatQuotaUpdatedLabel,
  resolveQuotaTone,
  selectFooterQuotaAgents
} from '../src/renderer/lib/agentQuota';

function agent(overrides: Partial<ExternalAgentDto>): ExternalAgentDto {
  return {
    providerId: 'qoder-cn',
    name: 'Qoder CN',
    description: '',
    status: 'ready',
    enabled: true,
    executablePath: null,
    configuredPath: null,
    launchCommand: null,
    launchArgs: [],
    launcherKind: null,
    version: null,
    installChannel: 'native',
    loggedIn: true,
    accountLabel: null,
    latestVersion: null,
    updateStatus: 'unknown',
    updateCheckedAt: null,
    updateMessage: null,
    updateCommand: 'qodercn update',
    detectedAt: null,
    lastVerifiedAt: null,
    acpReady: null,
    lastError: null,
    acpSupported: true,
    loginMode: 'browser',
    loginCommand: 'qodercn login',
    logoutMode: 'delete_credentials',
    logoutCommand: null,
    installInstructions: {
      windowsCommand: 'install',
      macosLinuxCommand: 'install',
      npmCommand: 'install',
      docsUrl: 'https://docs.qoder.cn/cli/installation',
      acpDocsUrl: 'https://docs.qoder.cn/cli/acp'
    },
    updatedAt: '2026-12-30T05:00:00.000Z',
    ...overrides
  };
}

function quota(overrides: Partial<ExternalAgentQuotaDto> = {}): ExternalAgentQuotaDto {
  return {
    providerId: 'qoder-cn',
    unit: 'Credits',
    total: 950,
    remaining: 475.5,
    remainingPercent: 50.05,
    status: 'available',
    reason: null,
    updatedAt: '2026-12-30T05:00:00.000Z',
    ...overrides
  };
}

describe('renderer: footer agent quota helpers', () => {
  it('selects only enabled installed external agents', () => {
    const agents = [
      agent({ providerId: 'qoder-cn', enabled: true, status: 'ready' }),
      agent({ providerId: 'workbuddy', enabled: false, status: 'ready' }),
      agent({ providerId: 'doubao', enabled: true, status: 'not_installed' }),
      agent({
        providerId: 'workbuddy',
        name: 'WorkBuddy',
        enabled: true,
        status: 'needs_login',
        loggedIn: false
      })
    ];
    expect(selectFooterQuotaAgents(agents).map((item) => item.providerId)).toEqual([
      'qoder-cn',
      'workbuddy'
    ]);
    expect(selectFooterQuotaAgents([agent({ status: 'unsupported' })])).toEqual([]);
    expect(selectFooterQuotaAgents([agent({ status: 'installed', loggedIn: null })])).toHaveLength(1);
  });

  it('resolves urgency tones and formats percentages', () => {
    expect(resolveQuotaTone(100)).toBe('ok');
    expect(resolveQuotaTone(30)).toBe('ok');
    expect(resolveQuotaTone(29.9)).toBe('warn');
    expect(resolveQuotaTone(10)).toBe('warn');
    expect(resolveQuotaTone(9.9)).toBe('critical');
    expect(resolveQuotaTone(0)).toBe('critical');
    expect(resolveQuotaTone(null)).toBe('unknown');

    expect(formatQuotaPercentCompact(null)).toBe('—');
    expect(formatQuotaPercentCompact(99.99)).toBe('100%');
    expect(formatQuotaPercentCompact(0.4)).toBe('<1%');
    expect(formatQuotaPercentCompact(0)).toBe('0%');
    expect(formatQuotaPercentCompact(67.4)).toBe('67%');
    expect(formatQuotaPercentDetailed(99.99)).toBe('99.99%');
    expect(formatQuotaPercentDetailed(50)).toBe('50%');
    expect(formatQuotaPercentDetailed(0)).toBe('0%');
    expect(formatQuotaPercentDetailed(null)).toBe('—');
  });

  it('formats amounts and update times', () => {
    expect(formatQuotaAmount(2607.78)).toBe('2,607.78');
    expect(formatQuotaAmount(2608)).toBe('2,608');
    expect(formatQuotaAmount(null)).toBe('—');
    const label = formatQuotaUpdatedLabel('2026-12-30T05:06:00.000Z');
    expect(label).toMatch(/^\d{2}:\d{2}$/);
    expect(formatQuotaUpdatedLabel('not-a-date')).toBeNull();
    expect(formatQuotaUpdatedLabel(null)).toBeNull();
  });

  it('builds available and unavailable display models with vendor units', () => {
    const available = buildAgentQuotaDisplay(agent({}), quota());
    expect(available).toMatchObject({
      tone: 'ok',
      available: true,
      percentCompact: '50%',
      percentDetailed: '50.05%',
      totalText: '950 Credits',
      remainingText: '475.5 Credits',
      unit: 'Credits',
      reason: null,
      ratio: 50.05
    });

    const workbuddy = buildAgentQuotaDisplay(
      agent({ providerId: 'workbuddy', name: 'WorkBuddy' }),
      quota({
        providerId: 'workbuddy',
        unit: '积分',
        total: 2608,
        remaining: 2607.78,
        remainingPercent: 99.99
      })
    );
    expect(workbuddy.totalText).toBe('2,608 积分');
    expect(workbuddy.remainingText).toBe('2,607.78 积分');
    expect(workbuddy.percentCompact).toBe('100%');

    const unavailable = buildAgentQuotaDisplay(
      agent({ providerId: 'doubao', name: 'Doubao' }),
      quota({
        providerId: 'doubao',
        unit: '积分',
        total: null,
        remaining: null,
        remainingPercent: null,
        status: 'unavailable',
        reason: '豆包 CLI 暂未提供额度查询接口'
      })
    );
    expect(unavailable).toMatchObject({
      tone: 'unknown',
      available: false,
      percentCompact: '—',
      totalText: '—',
      remainingText: '—',
      unit: '积分',
      reason: '豆包 CLI 暂未提供额度查询接口',
      ratio: null
    });

    const missing = buildAgentQuotaDisplay(
      agent({ loggedIn: false }),
      undefined
    );
    expect(missing).toMatchObject({
      tone: 'unknown',
      reason: '请先登录后查看额度',
      unit: null
    });

    const pending = buildAgentQuotaDisplay(agent({}), undefined, true);
    expect(pending).toMatchObject({
      tone: 'unknown',
      available: false,
      percentCompact: '…',
      reason: '正在读取额度…'
    });
  });
});
