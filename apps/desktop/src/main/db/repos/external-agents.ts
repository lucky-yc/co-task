import { eq } from 'drizzle-orm';
import { requireDb, type AppDatabase } from '../database';
import { externalAgents } from '../schema';

export type ExternalAgentRecord = typeof externalAgents.$inferSelect;

export function getExternalAgentRecord(
  appDb: AppDatabase,
  providerId: string
): ExternalAgentRecord | undefined {
  if (!appDb.db) return undefined;
  return requireDb(appDb)
    .select()
    .from(externalAgents)
    .where(eq(externalAgents.providerId, providerId))
    .get();
}

export function saveExternalAgentRecord(
  appDb: AppDatabase,
  record: ExternalAgentRecord
): ExternalAgentRecord {
  appDb.assertWritable();
  const db = requireDb(appDb);
  db.insert(externalAgents)
    .values(record)
    .onConflictDoUpdate({
      target: externalAgents.providerId,
      set: {
        enabled: record.enabled,
        configuredPath: record.configuredPath,
        status: record.status,
        executablePath: record.executablePath,
        launcherJson: record.launcherJson,
        version: record.version,
        installChannel: record.installChannel,
        loggedIn: record.loggedIn,
        accountLabel: record.accountLabel,
        latestVersion: record.latestVersion,
        updateStatus: record.updateStatus,
        updateCheckedAt: record.updateCheckedAt,
        updateMessage: record.updateMessage,
        detectedAt: record.detectedAt,
        lastVerifiedAt: record.lastVerifiedAt,
        acpReady: record.acpReady,
        lastError: record.lastError,
        updatedAt: record.updatedAt
      }
    })
    .run();
  return record;
}
