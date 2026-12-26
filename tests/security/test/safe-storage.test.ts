import { describe, expect, it, vi } from 'vitest';
import { createSafeStorageCipher, type SafeStorageLike } from '../../../apps/desktop/src/main/services/inbox/safe-storage-cipher';

function fakeSafeStorage(overrides: Partial<SafeStorageLike> = {}): SafeStorageLike {
  return {
    isAsyncEncryptionAvailable: vi.fn(async () => true),
    encryptStringAsync: vi.fn(async (plain: string) => Buffer.from(`enc:${plain}`, 'utf8')),
    decryptStringAsync: vi.fn(async (encrypted: Buffer) => ({ result: encrypted.toString('utf8').replace(/^enc:/, '') })),
    getSelectedStorageBackend: vi.fn(() => 'gnome_libsecret'),
    ...overrides
  };
}

describe('security: safeStorage cipher fails closed on insecure Linux backends', () => {
  it('reports unavailable when Electron async encryption is unavailable', async () => {
    const cipher = createSafeStorageCipher(
      fakeSafeStorage({ isAsyncEncryptionAvailable: vi.fn(async () => false) }),
      'win32'
    );
    await expect(cipher.isEncryptionAvailable()).resolves.toBe(false);
    await expect(cipher.encryptString('secret')).rejects.toThrow(/安全存储不可用/);
  });

  it('round-trips through the async safeStorage APIs on non-Linux platforms', async () => {
    const backend = fakeSafeStorage();
    const cipher = createSafeStorageCipher(backend, 'win32');
    await expect(cipher.isEncryptionAvailable()).resolves.toBe(true);
    const encrypted = await cipher.encryptString('token-value');
    await expect(cipher.decryptString(encrypted)).resolves.toBe('token-value');
    expect(backend.getSelectedStorageBackend).not.toHaveBeenCalled();
  });

  it('refuses basic_text and unknown backends on Linux', async () => {
    for (const selected of ['basic_text', 'unknown']) {
      const backend = fakeSafeStorage({ getSelectedStorageBackend: vi.fn(() => selected) });
      const cipher = createSafeStorageCipher(backend, 'linux');
      await expect(cipher.isEncryptionAvailable(), selected).resolves.toBe(false);
      await expect(cipher.encryptString('secret'), selected).rejects.toThrow(/安全存储不可用/);
      await expect(cipher.decryptString(Buffer.from('enc:secret')), selected).rejects.toThrow(/安全存储不可用/);
      expect(backend.encryptStringAsync, selected).not.toHaveBeenCalled();
      expect(backend.decryptStringAsync, selected).not.toHaveBeenCalled();
    }
  });

  it('accepts real Linux keyring backends', async () => {
    for (const selected of ['gnome_libsecret', 'kwallet', 'kwallet5', 'kwallet6']) {
      const cipher = createSafeStorageCipher(
        fakeSafeStorage({ getSelectedStorageBackend: vi.fn(() => selected) }),
        'linux'
      );
      await expect(cipher.isEncryptionAvailable(), selected).resolves.toBe(true);
    }
  });

  it('fails closed when the Linux backend cannot be determined', async () => {
    const missing = createSafeStorageCipher(
      fakeSafeStorage({ getSelectedStorageBackend: undefined }),
      'linux'
    );
    await expect(missing.isEncryptionAvailable()).resolves.toBe(false);
    const throwing = createSafeStorageCipher(
      fakeSafeStorage({
        getSelectedStorageBackend: vi.fn(() => {
          throw new Error('backend probe failed');
        })
      }),
      'linux'
    );
    await expect(throwing.isEncryptionAvailable()).resolves.toBe(false);
  });
});
