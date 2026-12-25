import type { AuthMethod, InitializeResponse } from '@agentclientprotocol/sdk';
import type {
  AcpAgentCapabilitySnapshot,
  AcpAgentInfo,
  AcpAuthMethodInfo
} from './types.js';

function isSupported(value: unknown): boolean {
  return value !== undefined && value !== null;
}

function normalizeAgentInfo(info: InitializeResponse['agentInfo']): AcpAgentInfo | null {
  if (!info) return null;
  return {
    name: info.name,
    title: info.title ?? null,
    version: info.version
  };
}

function normalizeAuthMethod(method: AuthMethod): AcpAuthMethodInfo {
  const record = method as unknown as Record<string, unknown>;
  const type = typeof record.type === 'string' ? record.type : 'agent';
  return {
    id: method.id,
    name: method.name,
    description: method.description ?? null,
    type,
    raw: method
  };
}

/**
 * Normalizes the Agent's `initialize` response into a stable snapshot.
 */
export function normalizeInitializeResponse(response: InitializeResponse): AcpAgentCapabilitySnapshot {
  const capabilities = response.agentCapabilities;
  const prompt = capabilities?.promptCapabilities;
  const mcp = capabilities?.mcpCapabilities;
  const sessions = capabilities?.sessionCapabilities;

  return {
    protocolVersion: response.protocolVersion,
    agentInfo: normalizeAgentInfo(response.agentInfo),
    loadSession: capabilities?.loadSession === true,
    promptCapabilities: {
      image: prompt?.image === true,
      audio: prompt?.audio === true,
      embeddedContext: prompt?.embeddedContext === true
    },
    mcpCapabilities: {
      http: mcp?.http === true,
      sse: mcp?.sse === true
    },
    sessionCapabilities: {
      list: isSupported(sessions?.list),
      resume: isSupported(sessions?.resume),
      close: isSupported(sessions?.close),
      delete: isSupported(sessions?.delete),
      additionalDirectories: isSupported(sessions?.additionalDirectories),
      systemPrompt: isSupported(sessions?.systemPrompt),
      options: isSupported(sessions?.options),
      title: isSupported(sessions?.title)
    },
    authMethods: (response.authMethods ?? []).map(normalizeAuthMethod),
    raw: response
  };
}
