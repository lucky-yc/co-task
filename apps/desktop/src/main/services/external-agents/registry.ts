import type {
  ExternalAgentInstallInstructions,
  ExternalAgentLoginMode,
  ExternalAgentLogoutMode,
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
  versionHelpPattern: RegExp;
  installChannelLabel: string;
  updateCommand: string;
  loginCommand: string | null;
  loginMode: ExternalAgentLoginMode;
  logoutMode: ExternalAgentLogoutMode;
  logoutCommand: string | null;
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
  versionHelpPattern: /qoder/i,
  installChannelLabel: 'Qoder CN CLI',
  updateCommand: 'qodercn update',
  loginCommand: 'qodercn login',
  loginMode: 'browser',
  logoutMode: 'delete_credentials',
  logoutCommand: null,
  npmEntryRelativePath: 'node_modules/@qodercn-ai/qoderclicn/bundle/qodercn-npm-dispatcher.cjs',
  installInstructions: {
    windowsCommand: 'irm https://static.qoder.com.cn/qoder-cli-cn/install.ps1 | iex',
    macosLinuxCommand: 'curl -fsSL https://static.qoder.com.cn/qoder-cli-cn/install.sh | bash',
    npmCommand: 'npm install -g @qodercn-ai/qoderclicn',
    docsUrl: 'https://docs.qoder.cn/cli/installation',
    acpDocsUrl: 'https://docs.qoder.cn/cli/acp'
  }
};

const WORKBUDDY_PROVIDER: ExternalAgentProviderDefinition = {
  id: 'workbuddy',
  name: 'WorkBuddy',
  description: '腾讯 WorkBuddy（CodeBuddy CLI 国内版）支持 ACP v1，可由 CoTask 检测、登录并按会话启动。',
  npmPackageName: '@tencent-ai/codebuddy-code',
  npmShimNames: ['codebuddy', 'codebuddy-code', 'cbc'],
  nativeBinaryNames: ['codebuddy', 'codebuddy-code'],
  defaultConfigDirName: '.codebuddy',
  envBinVar: 'CODEBUDDY_CLI_BIN',
  versionHelpPattern: /codebuddy|workbuddy/i,
  installChannelLabel: 'CodeBuddy CLI',
  updateCommand: 'codebuddy update',
  loginCommand: null,
  loginMode: 'browser',
  logoutMode: 'cli',
  logoutCommand: null,
  npmEntryRelativePath: 'bin/codebuddy',
  installInstructions: {
    windowsCommand: 'npm install -g @tencent-ai/codebuddy-code',
    macosLinuxCommand: 'npm install -g @tencent-ai/codebuddy-code',
    npmCommand: 'npm install -g @tencent-ai/codebuddy-code',
    docsUrl: 'https://cnb.cool/codebuddy/codebuddy-code',
    acpDocsUrl: 'https://cnb.cool/codebuddy/codebuddy-code/-/blob/main/docs'
  }
};

const DOUBAO_PROVIDER: ExternalAgentProviderDefinition = {
  id: 'doubao',
  name: 'Doubao',
  description: '豆包 CLI（Doubao CLI）支持 ACP v1，可由 CoTask 检测、终端登录并按会话启动。',
  npmPackageName: '@bytedance/doubao-cli',
  npmShimNames: ['doubao'],
  nativeBinaryNames: ['doubao'],
  defaultConfigDirName: '.doubao',
  envBinVar: 'DOUBAO_CLI_BIN',
  versionHelpPattern: /doubao/i,
  installChannelLabel: 'Doubao CLI',
  updateCommand: 'doubao update',
  loginCommand: 'doubao login',
  loginMode: 'terminal',
  logoutMode: 'cli',
  logoutCommand: 'doubao logout',
  npmEntryRelativePath: 'scripts/run.cjs',
  installInstructions: {
    windowsCommand: 'npm install -g @bytedance/doubao-cli --foreground-scripts',
    macosLinuxCommand: 'npm install -g @bytedance/doubao-cli --foreground-scripts',
    npmCommand: 'npm install -g @bytedance/doubao-cli --foreground-scripts',
    docsUrl: 'https://www.npmjs.com/package/@bytedance/doubao-cli',
    acpDocsUrl: 'https://www.npmjs.com/package/@bytedance/doubao-cli'
  }
};

const PROVIDERS: Record<ExternalAgentProviderId, ExternalAgentProviderDefinition> = {
  'qoder-cn': QODERCN_PROVIDER,
  workbuddy: WORKBUDDY_PROVIDER,
  doubao: DOUBAO_PROVIDER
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

export function externalAgentProviderEnv(
  providerId: ExternalAgentProviderId
): Record<string, string> {
  if (providerId === 'workbuddy') {
    return {
      CODEBUDDY_INTERNET_ENVIRONMENT: 'internal',
      CODEBUDDY_INTERNET_ENVIROMENT: 'internal',
      CODEBUDDY_COPILOT_INTERNET_ENVIRONMENT: 'internal',
      CODEBUDDY_ACP_SERVER_BIN: '',
      CODEBUDDY_IS_SANDBOX: '',
      // WorkBuddy CLI defaults its internal endpoint to copilot.tencent.com, whose login
      // redirects to www.codebuddy.cn and leaves stored tokens pinned to a different site
      // than the refresh/chat endpoint, causing "Authentication required" in sessions.
      ACC_PRODUCT_CONFIG_V3: JSON.stringify({ endpoint: 'https://www.workbuddy.cn' })
    };
  }
  // DOUBAO_CLI_ACP_LOGIN switches Doubao CLI into terminal QR login mode, which makes
  // `--acp` exit 3 with auth_unavailable even for signed-in accounts.
  return {};
}

export function findExternalAgentProviderByAgentId(
  agentId: string
): ExternalAgentProviderDefinition | null {
  const prefix = 'external:';
  if (!agentId.startsWith(prefix)) return null;
  const providerId = agentId.slice(prefix.length) as ExternalAgentProviderId;
  return Object.prototype.hasOwnProperty.call(PROVIDERS, providerId) ? PROVIDERS[providerId] : null;
}
