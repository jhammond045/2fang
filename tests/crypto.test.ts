import { describe, expect, it } from 'vitest';
import {
  createEncryptedVault,
  decryptVaultWithDekBase64,
  encryptAccountsWithDekBase64,
  recoverVaultWithRecoveryKey,
  unlockVaultWithPasscode,
} from '../src/lib/crypto.ts';
import type { Account } from '../src/lib/types.ts';

const sampleAccounts: Account[] = [
  {
    id: 'acc-1',
    type: 'totp',
    issuer: 'GitHub',
    label: 'jhammond045',
    secret: 'JBSWY3DPEHPK3PXP',
    algorithm: 'SHA1',
    digits: 6,
    period: 30,
    counter: 0,
    domains: ['github.com'],
    bindings: [],
    createdAt: 1700000000000,
  },
];

// Use lower iterations strictly in unit tests for speed while verifying identical PBKDF2/AES-GCM flow
const TEST_ITERS = 10_000;

describe('AES-256-GCM Vault Encryption', () => {
  it('encrypts, unlocks with passcode, and decrypts cleanly with DEK', async () => {
    const { vault, dekBase64, recoveryKey } = await createEncryptedVault(
      sampleAccounts,
      'my-secret-pass',
      { generateRecovery: true, iterations: TEST_ITERS },
    );

    expect(vault.version).toBe(1);
    expect(vault.ciphertext).not.toContain('JBSWY3DPEHPK3PXP');
    expect(recoveryKey).toMatch(/^2FANG-[A-Z2-7-]+$/);

    const unlocked = await unlockVaultWithPasscode(vault, 'my-secret-pass');
    expect(unlocked.accounts).toEqual(sampleAccounts);
    expect(unlocked.dekBase64).toBe(dekBase64);

    // Re-encrypt updated account list using cached RAM DEK
    const updatedList: Account[] = [
      ...sampleAccounts,
      { ...sampleAccounts[0], id: 'acc-2', label: 'work' },
    ];
    const reEncrypted = await encryptAccountsWithDekBase64(updatedList, dekBase64);
    const decrypted = await decryptVaultWithDekBase64(
      { ...vault, iv: reEncrypted.iv, ciphertext: reEncrypted.ciphertext },
      dekBase64,
    );
    expect(decrypted).toHaveLength(2);
    expect(decrypted[1].label).toBe('work');
  });

  it('rejects incorrect passcode', async () => {
    const { vault } = await createEncryptedVault(sampleAccounts, 'correct-pass', {
      generateRecovery: false,
      iterations: TEST_ITERS,
    });
    await expect(unlockVaultWithPasscode(vault, 'wrong-pass')).rejects.toThrow(/Incorrect passcode/);
  });

  it('recovers vault using Recovery Key and resets passcode cleanly', async () => {
    const { vault, recoveryKey } = await createEncryptedVault(sampleAccounts, 'old-pass', {
      generateRecovery: true,
      iterations: TEST_ITERS,
    });
    expect(recoveryKey).toBeTruthy();

    // Recovery key works even with lowercase/spaces
    const recovered = await recoverVaultWithRecoveryKey(
      vault,
      recoveryKey!.toLowerCase().replace(/-/g, ' '),
      'brand-new-pass',
    );
    expect(recovered.accounts).toEqual(sampleAccounts);

    // Old passcode no longer works, new passcode unlocks!
    await expect(unlockVaultWithPasscode(recovered.vault, 'old-pass')).rejects.toThrow();
    const reopened = await unlockVaultWithPasscode(recovered.vault, 'brand-new-pass');
    expect(reopened.accounts).toEqual(sampleAccounts);
  });

  it('detects ciphertext tampering via AES-GCM auth tag', async () => {
    const { vault, dekBase64 } = await createEncryptedVault(sampleAccounts, 'pass1234', {
      iterations: TEST_ITERS,
    });
    const bytes = Buffer.from(vault.ciphertext, 'base64');
    bytes[0] ^= 0xff;
    const tampered = { ...vault, ciphertext: bytes.toString('base64') };
    await expect(decryptVaultWithDekBase64(tampered, dekBase64)).rejects.toThrow();
  });
});
