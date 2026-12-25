import { eq } from 'drizzle-orm';
import { AppError } from '@cotast/core';
import { requireDb, type AppDatabase } from '../../db/database';
import { secrets } from '../../db/schema';

export const SECRET_KEY_VERSION = 1;

export interface SecretCipher {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

export interface SecretStore {
  isAvailable(): boolean;
  setSecret(ref: string, scope: string, value: string, now?: Date): void;
  getSecret(ref: string): string | null;
  deleteSecret(ref: string): void;
  hasSecret(ref: string): boolean;
}

export function sourceSecretRef(sourceId: string, key: string): string {
  return `source:${sourceId}:${key}`;
}

export function createDbSecretStore(appDb: AppDatabase, cipher: SecretCipher): SecretStore {
  return {
    isAvailable(): boolean {
      try {
        return cipher.isEncryptionAvailable();
      } catch {
        return false;
      }
    },
    setSecret(ref: string, scope: string, value: string, now: Date = new Date()): void {
      appDb.assertWritable();
      if (!cipher.isEncryptionAvailable()) {
        throw new AppError('INTERNAL', '系统安全存储不可用，无法保存凭据');
      }
      const db = requireDb(appDb);
      const ciphertext = cipher.encryptString(value).toString('base64');
      const updatedAt = now.toISOString();
      db.insert(secrets)
        .values({ ref, scope, ciphertext, keyVersion: SECRET_KEY_VERSION, updatedAt })
        .onConflictDoUpdate({
          target: secrets.ref,
          set: { scope, ciphertext, keyVersion: SECRET_KEY_VERSION, updatedAt }
        })
        .run();
    },
    getSecret(ref: string): string | null {
      if (!appDb.db || !cipher.isEncryptionAvailable()) return null;
      const row = requireDb(appDb).select().from(secrets).where(eq(secrets.ref, ref)).get();
      if (!row) return null;
      try {
        return cipher.decryptString(Buffer.from(row.ciphertext, 'base64'));
      } catch {
        return null;
      }
    },
    deleteSecret(ref: string): void {
      appDb.assertWritable();
      requireDb(appDb).delete(secrets).where(eq(secrets.ref, ref)).run();
    },
    hasSecret(ref: string): boolean {
      if (!appDb.db) return false;
      return requireDb(appDb).select({ ref: secrets.ref }).from(secrets).where(eq(secrets.ref, ref)).get() !== undefined;
    }
  };
}
