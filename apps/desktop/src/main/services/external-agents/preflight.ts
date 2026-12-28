import { existsSync } from 'node:fs';
import path from 'node:path';
import type { AgentDto } from '@cotask/core';
import type { ExternalAgentRecord } from '../../db/repos/external-agents';
import { findExternalAgentProviderByAgentId } from './registry';

export interface ExternalAgentPreflightResult {
  ok: boolean;
  code?: 'CONFLICT' | 'VALIDATION_FAILED';
  message?: string;
}

export const EXTERNAL_AGENT_SETTINGS_HINT = '请前往「设置 → 外部智能体」';

interface LauncherSummary {
  kind: string;
  command: string;
  args: string[];
  entryPath?: string;
}

export function isExternalAgentId(agentId: string): boolean {
  return agentId.startsWith('external:');
}

function parseLauncher(raw: unknown): LauncherSummary | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  if (typeof record.command !== 'string' || record.command.trim() === '') return null;
  if (record.kind !== 'native' && record.kind !== 'node') return null;
  return {
    kind: record.kind,
    command: record.command,
    args: Array.isArray(record.args)
      ? record.args.filter((item): item is string => typeof item === 'string')
      : [],
    ...(typeof record.entryPath === 'string' ? { entryPath: record.entryPath } : {})
  };
}

export function preflightExternalAgent(
  agent: AgentDto,
  record: ExternalAgentRecord | null | undefined
): ExternalAgentPreflightResult {
  const name = agent.name.trim() || '外部智能体';
  const hint = EXTERNAL_AGENT_SETTINGS_HINT;
  if (!record) {
    return {
      ok: false,
      code: 'CONFLICT',
      message: `尚未检测到外部智能体「${name}」，${hint}重新检测后再试。`
    };
  }
  if (!record.enabled) {
    return {
      ok: false,
      code: 'CONFLICT',
      message: `外部智能体「${name}」已停用，${hint}启用后重试。`
    };
  }
  const launcher = parseLauncher(record.launcherJson);
  const installed =
    record.status === 'ready' || record.status === 'installed' || record.status === 'needs_login';
  if (!installed || !launcher) {
    return {
      ok: false,
      code: 'CONFLICT',
      message:
        record.status === 'unsupported'
          ? `外部智能体「${name}」的启动器不受支持，${hint}查看安装指引或覆盖路径后重新检测。`
          : `未检测到可用的外部智能体「${name}」，${hint}查看安装指引并重新检测。`
    };
  }
  if (record.status === 'needs_login') {
    const provider = findExternalAgentProviderByAgentId(agent.id);
    const loginCommand = provider?.loginCommand ?? null;
    const message = loginCommand
      ? `外部智能体「${name}」尚未登录，请先在终端运行 ${loginCommand}，再${hint}重新验证。`
      : provider?.loginMode === 'browser'
        ? `外部智能体「${name}」尚未登录，请${hint}点击登录，完成后重新验证。`
        : `外部智能体「${name}」尚未登录，请先完成登录，再${hint}重新验证。`;
    return {
      ok: false,
      code: 'VALIDATION_FAILED',
      message
    };
  }
  if (!path.isAbsolute(launcher.command) || !existsSync(launcher.command)) {
    return {
      ok: false,
      code: 'CONFLICT',
      message: `找不到外部智能体「${name}」的启动文件，${hint}检查路径覆盖或重新检测。`
    };
  }
  if (launcher.kind === 'node') {
    const entry = launcher.entryPath ?? launcher.args[0];
    if (!entry || !path.isAbsolute(entry) || !existsSync(entry)) {
      return {
        ok: false,
        code: 'CONFLICT',
        message: `找不到外部智能体「${name}」的入口文件，${hint}重新检测或检查路径覆盖。`
      };
    }
  }
  return { ok: true };
}
