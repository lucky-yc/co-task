import path from 'node:path';
import type { AgentPermissionMode } from '@cotask/core';
import type { ExternalAgentLauncher } from './qodercn-detector';

export interface QoderCnSpawnSpec {
  command: string;
  args: string[];
  env: Record<string, string>;
}

export function buildQoderCnCommandSpec(
  launcher: ExternalAgentLauncher,
  args: string[]
): QoderCnSpawnSpec {
  if (launcher.kind === 'unsupported') {
    throw new Error('Qoder CN 启动器不受支持');
  }
  const env: Record<string, string> = {};
  if (launcher.kind === 'node' && path.resolve(launcher.command) === path.resolve(process.execPath)) {
    env['ELECTRON_RUN_AS_NODE'] = '1';
  }
  return {
    command: launcher.command,
    args: [...launcher.args, ...args],
    env
  };
}

export function buildQoderCnSpawnSpec(launcher: ExternalAgentLauncher): QoderCnSpawnSpec {
  return buildQoderCnCommandSpec(launcher, ['--acp']);
}

export function buildQoderCnLoginSpec(launcher: ExternalAgentLauncher): QoderCnSpawnSpec {
  return buildQoderCnCommandSpec(launcher, ['login']);
}

const ALLOWED_LOGIN_URL_HOSTS = ['qoder.cn', 'qoder.com.cn'] as const;

export function isAllowedQoderCnLoginUrl(raw: string): boolean {
  return normalizeAllowedQoderCnLoginUrl(raw) !== null;
}

export function normalizeAllowedQoderCnLoginUrl(raw: string): string | null {
  try {
    const url = new URL(raw.trim());
    if (url.protocol !== 'https:') return null;
    if (url.username !== '' || url.password !== '') return null;
    if (url.port !== '') return null;
    const host = url.hostname.toLowerCase();
    const allowed = ALLOWED_LOGIN_URL_HOSTS.some(
      (domain) => host === domain || host.endsWith(`.${domain}`)
    );
    if (!allowed) return null;
    const normalized = url.toString();
    if (normalized.length > 4096) return null;
    return normalized;
  } catch {
    return null;
  }
}

export function extractQoderCnLoginUrl(output: string): string | null {
  const candidates = output.match(/https:\/\/[^\s"'`<>]+/gi) ?? [];
  for (const candidate of candidates) {
    const trimmed = candidate.replace(/[),.;:!?\]]+$/g, '');
    const normalized = normalizeAllowedQoderCnLoginUrl(trimmed);
    if (normalized) return normalized;
  }
  return null;
}

export interface QoderCnPermissionPlan {
  mode: AgentPermissionMode;
  qoderPermissionMode: string | null;
  warning: string | null;
}

/**
 * Qoder CN has no native read-only sandbox. CoTask never passes `--yolo` or
 * `--dangerously-skip-permissions`; permission prompts remain owned by CoTask.
 */
export function qoderCnPermissionPlan(mode: AgentPermissionMode): QoderCnPermissionPlan {
  if (mode === 'read_only') {
    return {
      mode,
      qoderPermissionMode: null,
      warning: 'Qoder CN CLI 无原生只读沙箱，只读会话仍需人工拒绝写入请求'
    };
  }
  return {
    mode,
    qoderPermissionMode: 'default',
    warning: mode === 'full_access' ? '完整访问模式仅应在受信任项目中使用' : null
  };
}

const AUTH_ERROR_PATTERN =
  /(?:not\s+logged\s+in|please\s+log\s*in|qodercn\s+login|login\s+required|unauthorized|http\s*401|authentication\s+(?:failed|required)|未登录|请先登录|登录已过期)/i;

export function isQoderCnAuthError(message: string): boolean {
  return AUTH_ERROR_PATTERN.test(message);
}

export function withQoderCnAuthHint(message: string): string {
  if (!isQoderCnAuthError(message)) return message;
  if (message.includes('qodercn login')) return message;
  return `${message}。请先在终端运行 qodercn login 完成登录后重试。`;
}
