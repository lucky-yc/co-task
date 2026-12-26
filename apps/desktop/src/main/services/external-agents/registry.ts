import type {
  ExternalAgentInstallInstructions,
  ExternalAgentProviderId
} from '@cotask/core';

export interface ExternalAgentProviderDefinition {
  id: ExternalAgentProviderId;
  name: string;
  description: string;
  npmPackageName: string;
  npmShimNames: readonly string[];
  nativeBinaryNames: readonly string[];
  defaultConfigDirName: string;
  envBinVar: string;
  installChannelLabel: string;
  updateCommand: string;
  loginCommand: string;
  npmEntryRelativePath: string;
  installInstructions: ExternalAgentInstallInstructions;
}

const QODERCN_PROVIDER: ExternalAgentProviderDefinition = {
  id: 'qoder-cn',
  name: 'Qoder CN',
  description: 'Qoder CN CLI 支持 ACP v1，可由 CoTask 检测、验证并按会话启动。',
  npmPackageName: '@qodercn-ai/qoderclicn',
  npmShimNames: ['qodercn', 'qoderclicn'],
  nativeBinaryNames: ['qoderclicn', 'qodercn'],
  defaultConfigDirName: '.qoder-cn',
  envBinVar: 'QODERCN_CLI_BIN',
  installChannelLabel: 'Qoder CN CLI',
  updateCommand: 'qodercn update',
  loginCommand: 'qodercn login',
  npmEntryRelativePath: 'node_modules/@qodercn-ai/qoderclicn/bundle/qodercn-npm-dispatcher.cjs',
  installInstructions: {
    windowsCommand: 'irm https://static.qoder.com.cn/qoder-cli-cn/install.ps1 | iex',
    macosLinuxCommand: 'curl -fsSL https://static.qoder.com.cn/qoder-cli-cn/install.sh | bash',
    npmCommand: 'npm install -g @qodercn-ai/qoderclicn',
    docsUrl: 'https://docs.qoder.cn/cli/installation',
    acpDocsUrl: 'https://docs.qoder.cn/cli/acp'
  }
};

const PROVIDERS: Record<ExternalAgentProviderId, ExternalAgentProviderDefinition> = {
  'qoder-cn': QODERCN_PROVIDER
};

export const EXTERNAL_AGENT_REGISTRY: Readonly<
  Record<ExternalAgentProviderId, ExternalAgentProviderDefinition>
> = PROVIDERS;

export function getExternalAgentProvider(
  providerId: ExternalAgentProviderId
): ExternalAgentProviderDefinition {
  return PROVIDERS[providerId];
}

export function listExternalAgentProviders(): ExternalAgentProviderDefinition[] {
  return Object.values(PROVIDERS);
}

export function externalAgentsAgentId(providerId: ExternalAgentProviderId): string {
  return `external:${providerId}`;
}

export function findExternalAgentProviderByAgentId(
  agentId: string
): ExternalAgentProviderDefinition | null {
  const prefix = 'external:';
  if (!agentId.startsWith(prefix)) return null;
  const providerId = agentId.slice(prefix.length) as ExternalAgentProviderId;
  return Object.prototype.hasOwnProperty.call(PROVIDERS, providerId) ? PROVIDERS[providerId] : null;
}
