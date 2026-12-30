import { z } from 'zod';

export const EXTERNAL_AGENT_PROVIDER_IDS = ['qoder-cn', 'workbuddy', 'doubao'] as const;
export type ExternalAgentProviderId = (typeof EXTERNAL_AGENT_PROVIDER_IDS)[number];

export const externalAgentProviderIdSchema = z.enum(EXTERNAL_AGENT_PROVIDER_IDS);

export const EXTERNAL_AGENT_STATUSES = [
  'not_installed',
  'installed',
  'needs_login',
  'ready',
  'unsupported'
] as const;
export type ExternalAgentStatus = (typeof EXTERNAL_AGENT_STATUSES)[number];

export const EXTERNAL_AGENT_LAUNCHER_KINDS = ['native', 'node', 'unsupported'] as const;
export type ExternalAgentLauncherKind = (typeof EXTERNAL_AGENT_LAUNCHER_KINDS)[number];

export const EXTERNAL_AGENT_INSTALL_CHANNELS = ['native', 'npm', 'manual', 'unknown'] as const;
export type ExternalAgentInstallChannel = (typeof EXTERNAL_AGENT_INSTALL_CHANNELS)[number];

export const EXTERNAL_AGENT_LOGIN_MODES = ['browser', 'terminal'] as const;
export type ExternalAgentLoginMode = (typeof EXTERNAL_AGENT_LOGIN_MODES)[number];

export const EXTERNAL_AGENT_LOGOUT_MODES = ['delete_credentials', 'cli'] as const;
export type ExternalAgentLogoutMode = (typeof EXTERNAL_AGENT_LOGOUT_MODES)[number];

export const EXTERNAL_AGENT_UPDATE_STATUSES = [
  'unknown',
  'up_to_date',
  'update_available',
  'check_failed'
] as const;
export type ExternalAgentUpdateStatus = (typeof EXTERNAL_AGENT_UPDATE_STATUSES)[number];

export const externalAgentInstallInstructionsSchema = z
  .object({
    windowsCommand: z.string().min(1),
    macosLinuxCommand: z.string().min(1),
    npmCommand: z.string().min(1),
    docsUrl: z.string().url(),
    acpDocsUrl: z.string().url()
  })
  .strict();
export type ExternalAgentInstallInstructions = z.infer<typeof externalAgentInstallInstructionsSchema>;

export const externalAgentDtoSchema = z
  .object({
    providerId: externalAgentProviderIdSchema,
    name: z.string().min(1),
    description: z.string(),
    status: z.enum(EXTERNAL_AGENT_STATUSES),
    enabled: z.boolean(),
    executablePath: z.string().nullable(),
    configuredPath: z.string().nullable(),
    launchCommand: z.string().nullable(),
    launchArgs: z.array(z.string()),
    launcherKind: z.enum(EXTERNAL_AGENT_LAUNCHER_KINDS).nullable(),
    version: z.string().nullable(),
    installChannel: z.enum(EXTERNAL_AGENT_INSTALL_CHANNELS),
    loggedIn: z.boolean().nullable(),
    accountLabel: z.string().nullable(),
    latestVersion: z.string().nullable(),
    updateStatus: z.enum(EXTERNAL_AGENT_UPDATE_STATUSES),
    updateCheckedAt: z.string().nullable(),
    updateMessage: z.string().nullable(),
    updateCommand: z.string().min(1),
    detectedAt: z.string().nullable(),
    lastVerifiedAt: z.string().nullable(),
    acpReady: z.boolean().nullable(),
    lastError: z.string().nullable(),
    acpSupported: z.boolean(),
    loginMode: z.enum(EXTERNAL_AGENT_LOGIN_MODES),
    loginCommand: z.string().min(1).nullable(),
    logoutMode: z.enum(EXTERNAL_AGENT_LOGOUT_MODES),
    logoutCommand: z.string().min(1).nullable(),
    installInstructions: externalAgentInstallInstructionsSchema,
    updatedAt: z.string().min(1)
  })
  .strict();
export type ExternalAgentDto = z.infer<typeof externalAgentDtoSchema>;

export const externalAgentListOutputSchema = z
  .object({ agents: z.array(externalAgentDtoSchema) })
  .strict();
export type ExternalAgentListOutput = z.infer<typeof externalAgentListOutputSchema>;

export const externalAgentOutputSchema = z
  .object({ agent: externalAgentDtoSchema })
  .strict();
export type ExternalAgentOutput = z.infer<typeof externalAgentOutputSchema>;

export const EXTERNAL_AGENT_LOGIN_STATES = [
  'idle',
  'starting',
  'waiting',
  'succeeded',
  'failed',
  'cancelled'
] as const;
export type ExternalAgentLoginStatus = (typeof EXTERNAL_AGENT_LOGIN_STATES)[number];

const externalAgentLoginUrlSchema = z
  .string()
  .url()
  .max(4096)
  .refine((value) => value.startsWith('https://'), {
    message: '登录链接必须使用 HTTPS'
  });

export const externalAgentLoginStateSchema = z
  .object({
    providerId: externalAgentProviderIdSchema,
    state: z.enum(EXTERNAL_AGENT_LOGIN_STATES),
    loginUrl: externalAgentLoginUrlSchema.nullable(),
    message: z.string().max(500).nullable()
  })
  .strict();
export type ExternalAgentLoginState = z.infer<typeof externalAgentLoginStateSchema>;

export const externalAgentLoginOutputSchema = z
  .object({ login: externalAgentLoginStateSchema })
  .strict();
export type ExternalAgentLoginOutput = z.infer<typeof externalAgentLoginOutputSchema>;

export const externalAgentOpenLoginUrlOutputSchema = z
  .object({ opened: z.literal(true) })
  .strict();
export type ExternalAgentOpenLoginUrlOutput = z.infer<
  typeof externalAgentOpenLoginUrlOutputSchema
>;

export const externalAgentInputSchema = z
  .object({ providerId: externalAgentProviderIdSchema })
  .strict();
export type ExternalAgentInput = z.infer<typeof externalAgentInputSchema>;

export const externalAgentSetEnabledInputSchema = z
  .object({
    providerId: externalAgentProviderIdSchema,
    enabled: z.boolean()
  })
  .strict();
export type ExternalAgentSetEnabledInput = z.infer<typeof externalAgentSetEnabledInputSchema>;

export const externalAgentSetExecutablePathInputSchema = z
  .object({
    providerId: externalAgentProviderIdSchema,
    executablePath: z.string().trim().min(1).max(1024).nullable()
  })
  .strict();
export type ExternalAgentSetExecutablePathInput = z.infer<
  typeof externalAgentSetExecutablePathInputSchema
>;

export const EXTERNAL_AGENT_EFFORT_IDS = ['high', 'max', 'low', 'none'] as const;
export type ExternalAgentEffort = (typeof EXTERNAL_AGENT_EFFORT_IDS)[number];
export const externalAgentEffortSchema = z.enum(EXTERNAL_AGENT_EFFORT_IDS);

export const EXTERNAL_AGENT_MODEL_VALUE_MAX_LENGTH = 128;
function hasControlCharacters(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

const externalAgentModelValueSchema = z
  .string()
  .trim()
  .min(1)
  .max(EXTERNAL_AGENT_MODEL_VALUE_MAX_LENGTH)
  .refine((value) => !hasControlCharacters(value), {
    message: '模型标识不能包含控制字符'
  });

export const externalAgentModelOptionSchema = z
  .object({
    value: externalAgentModelValueSchema,
    name: z.string().trim().min(1).max(200),
    description: z.string().max(500).nullable()
  })
  .strict();
export type ExternalAgentModelOption = z.infer<typeof externalAgentModelOptionSchema>;

export const externalAgentModelListOutputSchema = z
  .object({
    models: z.array(externalAgentModelOptionSchema).max(200)
  })
  .strict();
export type ExternalAgentModelListOutput = z.infer<typeof externalAgentModelListOutputSchema>;

export const externalAgentRuntimeSettingsSchema = z
  .object({
    providerId: externalAgentProviderIdSchema,
    defaultModel: externalAgentModelValueSchema.nullable(),
    effort: externalAgentEffortSchema,
    startupTimeoutSeconds: z.number().int().min(1).max(600).nullable()
  })
  .strict();
export type ExternalAgentRuntimeSettings = z.infer<typeof externalAgentRuntimeSettingsSchema>;
export type ExternalAgentDefaultModel = NonNullable<ExternalAgentRuntimeSettings['defaultModel']>;

export const externalAgentRuntimeSettingsOutputSchema = z
  .object({ settings: externalAgentRuntimeSettingsSchema })
  .strict();
export type ExternalAgentRuntimeSettingsOutput = z.infer<
  typeof externalAgentRuntimeSettingsOutputSchema
>;

export const externalAgentRuntimeSettingsInputSchema = externalAgentRuntimeSettingsSchema;
export type ExternalAgentRuntimeSettingsInput = ExternalAgentRuntimeSettings;

export const EXTERNAL_AGENT_QUOTA_STATUSES = ['available', 'unavailable'] as const;
export type ExternalAgentQuotaStatus = (typeof EXTERNAL_AGENT_QUOTA_STATUSES)[number];

export const EXTERNAL_AGENT_QUOTA_UNIT_MAX_LENGTH = 32;

export const externalAgentQuotaDtoSchema = z
  .object({
    providerId: externalAgentProviderIdSchema,
    unit: z.string().trim().min(1).max(EXTERNAL_AGENT_QUOTA_UNIT_MAX_LENGTH),
    total: z.number().finite().nonnegative().nullable(),
    remaining: z.number().finite().nonnegative().nullable(),
    remainingPercent: z.number().finite().min(0).max(100).nullable(),
    status: z.enum(EXTERNAL_AGENT_QUOTA_STATUSES),
    reason: z.string().max(200).nullable(),
    updatedAt: z.string().min(1)
  })
  .strict();
export type ExternalAgentQuotaDto = z.infer<typeof externalAgentQuotaDtoSchema>;

export const externalAgentQuotaListOutputSchema = z
  .object({ quotas: z.array(externalAgentQuotaDtoSchema) })
  .strict();
export type ExternalAgentQuotaListOutput = z.infer<typeof externalAgentQuotaListOutputSchema>;
