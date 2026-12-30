import type { ExternalAgentDto, ExternalAgentQuotaDto } from '@cotask/core';

export type QuotaTone = 'ok' | 'warn' | 'critical' | 'unknown';

export interface AgentQuotaDisplay {
  tone: QuotaTone;
  available: boolean;
  percentCompact: string;
  percentDetailed: string;
  totalText: string;
  remainingText: string;
  unit: string | null;
  reason: string | null;
  ratio: number | null;
}

export function isFooterQuotaAgent(agent: ExternalAgentDto): boolean {
  if (!agent.enabled) return false;
  return agent.status !== 'not_installed' && agent.status !== 'unsupported';
}

export function selectFooterQuotaAgents(agents: ExternalAgentDto[]): ExternalAgentDto[] {
  return agents.filter(isFooterQuotaAgent);
}

export function resolveQuotaTone(percent: number | null): QuotaTone {
  if (percent === null) return 'unknown';
  if (percent >= 30) return 'ok';
  if (percent >= 10) return 'warn';
  return 'critical';
}

function trimPercent(value: number): string {
  if (!Number.isFinite(value)) return '—';
  const clamped = Math.min(100, Math.max(0, value));
  const rounded = Math.round(clamped * 100) / 100;
  return Number.isInteger(rounded) ? String(rounded) : String(rounded).replace(/0+$/, '').replace(/\.$/, '');
}

export function formatQuotaPercentCompact(percent: number | null): string {
  if (percent === null) return '—';
  if (percent > 0 && percent < 1) return '<1%';
  return `${Math.round(Math.min(100, Math.max(0, percent)))}%`;
}

export function formatQuotaPercentDetailed(percent: number | null): string {
  if (percent === null) return '—';
  return `${trimPercent(percent)}%`;
}

const amountFormatter = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });

export function formatQuotaAmount(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '—';
  return amountFormatter.format(value);
}

export function buildAgentQuotaDisplay(
  agent: ExternalAgentDto,
  quota?: ExternalAgentQuotaDto,
  pending = false
): AgentQuotaDisplay {
  if (!quota) {
    const reason = pending
      ? '正在读取额度…'
      : agent.loggedIn === false
        ? '请先登录后查看额度'
        : '暂未获取到额度数据';
    return {
      tone: 'unknown',
      available: false,
      percentCompact: pending ? '…' : '—',
      percentDetailed: '—',
      totalText: '—',
      remainingText: '—',
      unit: null,
      reason,
      ratio: null
    };
  }
  if (quota.status !== 'available') {
    return {
      tone: 'unknown',
      available: false,
      percentCompact: '—',
      percentDetailed: '—',
      totalText: '—',
      remainingText: '—',
      unit: quota.unit || null,
      reason: quota.reason?.trim() || '暂未获取到额度数据',
      ratio: null
    };
  }
  const unit = quota.unit;
  const totalText =
    quota.total === null ? '—' : `${formatQuotaAmount(quota.total)} ${unit}`;
  const remainingText =
    quota.remaining === null ? '—' : `${formatQuotaAmount(quota.remaining)} ${unit}`;
  const ratio =
    quota.remainingPercent === null
      ? null
      : Math.min(100, Math.max(0, quota.remainingPercent));
  return {
    tone: resolveQuotaTone(quota.remainingPercent),
    available: true,
    percentCompact: formatQuotaPercentCompact(quota.remainingPercent),
    percentDetailed: formatQuotaPercentDetailed(quota.remainingPercent),
    totalText,
    remainingText,
    unit,
    reason: null,
    ratio
  };
}

export function formatQuotaUpdatedLabel(updatedAt: string | null | undefined): string | null {
  if (!updatedAt) return null;
  const date = new Date(updatedAt);
  if (Number.isNaN(date.getTime())) return null;
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
