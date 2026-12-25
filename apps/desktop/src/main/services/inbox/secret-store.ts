import { eq } from 'drizzle-orm';
import { AppError } from '@cotast/core';
import { requireDb, type AppDatabase } from '../../db/database';
import { secrets } from '../../db/schema';

export const SECRET_KEY_VERSION = 1;

/** Async-only wrapper so the main process uses Electron's non-deprecated safeStorage API. */
export interface SecretCipher {
  isEncryptionAvailable(): Promise<boolean>;
  encryptString(plainText: string): Promise<Buffer>;
  decryptString(encrypted: Buffer): Promise<string>;
}

export interface SecretStore {
  isAvailable(): Promise<boolean>;
  setSecret(ref: string, scope: string, value: string, now?: Date): Promise<void>;
  getSecret(ref: string): Promise<string | null>;
  deleteSecret(ref: string): Promise<void>;
  hasSecret(ref: string): Promise<boolean>;
}

export function sourceSecretRef(sourceId: string, key: string): string {
  return `source:${sourceId}:${key}`;
}

export function createDbSecretStore(appDb: AppDatabase, cipher: SecretCipher): SecretStore {
  return {
    async isAvailable(): Promise<boolean> {
      try {
        return await cipher.isEncryptionAvailable();
      } catch {
        return false;
      }
    },
    async setSecret(ref: string, scope: string, value: string, now: Date = new Date()): Promise<void> {
      appDb.assertWritable();
      if (!(await cipher.isEncryptionAvailable())) {
        throw new AppError('INTERNAL', '系统安全存储不可用，无法保存凭据');
      }
      const db = requireDb(appDb);
      const ciphertext = (await cipher.encryptString(value)).toString('base64');
      const updatedAt = now.toISOString();
      db.insert(secrets)
        .values({ ref, scope, ciphertext, keyVersion: SECRET_KEY_VERSION, updatedAt })
        .onConflictDoUpdate({
          target: secrets.ref,
          set: { scope, ciphertext, keyVersion: SECRET_KEY_VERSION, updatedAt }
        })
        .run();
    },
    async getSecret(ref: string): Promise<string | null> {
      if (!appDb.db || !(await cipher.isEncryptionAvailable())) return null;
      const row = requireDb(appDb).select().from(secrets).where(eq(secrets.ref, ref)).get();
      if (!row) return null;
      try {
        return await cipher.decryptString(Buffer.from(row.ciphertext, 'base64'));
      } catch {
        return null;
      }
    },
    async deleteSecret(ref: string): Promise<void> {
      appDb.assertWritable();
      requireDb(appDb).delete(secrets).where(eq(secrets.ref, ref)).run();
    },
    async hasSecret(ref: string): Promise<boolean> {
      if (!appDb.db) return false;
      return requireDb(appDb).select({ ref: secrets.ref }).from(secrets).where(eq(secrets.ref, ref)).get() !== undefined;
    }
  };
}
