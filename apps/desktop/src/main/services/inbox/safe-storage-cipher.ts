import type { SecretCipher } from './secret-store';

export interface SafeStorageLike {
  isAsyncEncryptionAvailable(): Promise<boolean>;
  encryptStringAsync(plainText: string): Promise<Buffer>;
  decryptStringAsync(encrypted: Buffer): Promise<{ result: string }>;
  getSelectedStorageBackend?: () => string;
}

const SECURE_LINUX_BACKENDS = new Set(['gnome_libsecret', 'kwallet', 'kwallet5', 'kwallet6']);

export function createSafeStorageCipher(
  safeStorage: SafeStorageLike,
  platform: NodeJS.Platform = process.platform
): SecretCipher {
  const isEncryptionAvailable = async (): Promise<boolean> => {
    if (!(await safeStorage.isAsyncEncryptionAvailable())) return false;
    if (platform === 'linux') {
      try {
        if (typeof safeStorage.getSelectedStorageBackend !== 'function') return false;
        if (!SECURE_LINUX_BACKENDS.has(safeStorage.getSelectedStorageBackend())) return false;
      } catch {
        return false;
      }
    }
    return true;
  };

  return {
    isEncryptionAvailable,
    async encryptString(plainText: string): Promise<Buffer> {
      if (!(await isEncryptionAvailable())) {
        throw new Error('系统安全存储不可用，拒绝加密凭据');
      }
      return safeStorage.encryptStringAsync(plainText);
    },
    async decryptString(encrypted: Buffer): Promise<string> {
      if (!(await isEncryptionAvailable())) {
        throw new Error('系统安全存储不可用，拒绝解密凭据');
      }
      return (await safeStorage.decryptStringAsync(encrypted)).result;
    }
  };
}
