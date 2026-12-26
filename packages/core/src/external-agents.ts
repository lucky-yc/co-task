import { z } from 'zod';

export const EXTERNAL_AGENT_PROVIDER_IDS = ['qoder-cn'] as const;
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
