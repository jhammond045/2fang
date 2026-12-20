import { encodeBase32 } from './otp.ts';
import type { Account, EncryptedVault, WrappedKeyBlob } from './types.ts';

export const PBKDF2_ITERATIONS = 600_000;

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function randomBytes(length: number): Uint8Array {
  const buf = new Uint8Array(length);
  globalThis.crypto.getRandomValues(buf);
  return buf;
}

async function deriveKek(
  secretText: string,
  salt: Uint8Array,
  iterations: number,
): Promise<CryptoKey> {
  const keyMaterial = await globalThis.crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secretText),
    { name: 'PBKDF2' },
    false,
    ['deriveKey'],
  );

  return globalThis.crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: salt.buffer as ArrayBuffer,
      iterations,
      hash: 'SHA-256',
    },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

async function importRawDek(rawDek: Uint8Array): Promise<CryptoKey> {
  return globalThis.crypto.subtle.importKey(
    'raw',
    rawDek.buffer as ArrayBuffer,
    { name: 'AES-GCM' },
    false,
    ['encrypt', 'decrypt'],
  );
}

async function wrapDekWithSecret(
  rawDek: Uint8Array,
  secretText: string,
  iterations = PBKDF2_ITERATIONS,
): Promise<WrappedKeyBlob> {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const kek = await deriveKek(secretText, salt, iterations);
  const wrapped = await globalThis.crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: iv.buffer as ArrayBuffer },
    kek,
    rawDek.buffer as ArrayBuffer,
  );
  return {
    salt: bytesToBase64(salt),
    iv: bytesToBase64(iv),
    wrappedDek: bytesToBase64(new Uint8Array(wrapped)),
    iterations,
  };
}

async function unwrapDekWithSecret(
  blob: WrappedKeyBlob,
  secretText: string,
): Promise<Uint8Array> {
  const salt = base64ToBytes(blob.salt);
  const iv = base64ToBytes(blob.iv);
  const ciphertext = base64ToBytes(blob.wrappedDek);
  const kek = await deriveKek(secretText, salt, blob.iterations);
  const plain = await globalThis.crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: iv.buffer as ArrayBuffer },
    kek,
    ciphertext.buffer as ArrayBuffer,
  );
  return new Uint8Array(plain);
}

/**
 * Generate a human-readable 160-bit recovery key: 2FANG-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX
 */
export function generateRecoveryKey(): string {
  const raw = randomBytes(20);
  const b32 = encodeBase32(raw); // 32 Base32 chars
  const groups = b32.match(/.{1,4}/g) ?? [b32];
  return `2FANG-${groups.join('-')}`;
}

export function normalizeRecoveryKey(input: string): string {
  return input.trim().toUpperCase().replace(/[^A-Z2-7]/g, '').replace(/^2FANG/, '');
}

function canonicalRecoverySecret(input: string): string {
  return `2FANG:${normalizeRecoveryKey(input)}`;
}

/**
 * Create a brand new AES-256-GCM encrypted vault wrapping a random 256-bit DEK.
 */
export async function createEncryptedVault(
  accounts: Account[],
  passcode: string,
  options: { generateRecovery?: boolean; iterations?: number } = {},
): Promise<{ vault: EncryptedVault; dekBase64: string; recoveryKey?: string }> {
  if (!passcode || passcode.length < 4) {
    throw new Error('Passcode must be at least 4 characters');
  }

  const iterations = options.iterations ?? PBKDF2_ITERATIONS;
  const rawDek = randomBytes(32);
  const passcodeWrap = await wrapDekWithSecret(rawDek, passcode, iterations);

  let recoveryKey: string | undefined;
  let recoveryWrap: WrappedKeyBlob | undefined;
  if (options.generateRecovery) {
    recoveryKey = generateRecoveryKey();
    recoveryWrap = await wrapDekWithSecret(
      rawDek,
      canonicalRecoverySecret(recoveryKey),
      iterations,
    );
  }

  const { iv, ciphertext } = await encryptAccountsWithRawDek(accounts, rawDek);

  return {
    vault: {
      version: 1,
      iv,
      ciphertext,
      passcodeWrap,
      recoveryWrap,
      updatedAt: Date.now(),
    },
    dekBase64: bytesToBase64(rawDek),
    recoveryKey,
  };
}

/**
 * Encrypt accounts using an already-unwrapped raw DEK.
 */
export async function encryptAccountsWithRawDek(
  accounts: Account[],
  rawDek: Uint8Array,
): Promise<{ iv: string; ciphertext: string }> {
  const iv = randomBytes(12);
  const dekKey = await importRawDek(rawDek);
  const plaintext = new TextEncoder().encode(JSON.stringify(accounts));
  const encrypted = await globalThis.crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: iv.buffer as ArrayBuffer },
    dekKey,
    plaintext,
  );
  return {
    iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(new Uint8Array(encrypted)),
  };
}

export async function encryptAccountsWithDekBase64(
  accounts: Account[],
  dekBase64: string,
): Promise<{ iv: string; ciphertext: string }> {
  return encryptAccountsWithRawDek(accounts, base64ToBytes(dekBase64));
}

/**
 * Decrypt accounts from an EncryptedVault using an unwrapped DEK (from session RAM).
 */
export async function decryptVaultWithDekBase64(
  vault: EncryptedVault,
  dekBase64: string,
): Promise<Account[]> {
  const rawDek = base64ToBytes(dekBase64);
  const dekKey = await importRawDek(rawDek);
  const iv = base64ToBytes(vault.iv);
  const ciphertext = base64ToBytes(vault.ciphertext);

  const decrypted = await globalThis.crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: iv.buffer as ArrayBuffer },
    dekKey,
    ciphertext.buffer as ArrayBuffer,
  );

  const parsed = JSON.parse(new TextDecoder().decode(decrypted));
  if (!Array.isArray(parsed)) {
    throw new Error('Corrupted vault payload');
  }
  return parsed as Account[];
}

/**
 * Unlock an encrypted vault using the user's passcode.
 */
export async function unlockVaultWithPasscode(
  vault: EncryptedVault,
  passcode: string,
): Promise<{ accounts: Account[]; dekBase64: string }> {
  try {
    const rawDek = await unwrapDekWithSecret(vault.passcodeWrap, passcode);
    const dekBase64 = bytesToBase64(rawDek);
    const accounts = await decryptVaultWithDekBase64(vault, dekBase64);
    return { accounts, dekBase64 };
  } catch {
    throw new Error('Incorrect passcode');
  }
}

/**
 * Recover an encrypted vault using the Recovery Key and immediately set a new passcode.
 */
export async function recoverVaultWithRecoveryKey(
  vault: EncryptedVault,
  recoveryKeyInput: string,
  newPasscode: string,
): Promise<{ vault: EncryptedVault; accounts: Account[]; dekBase64: string }> {
  if (!vault.recoveryWrap) {
    throw new Error('No recovery key was configured for this vault');
  }
  if (!newPasscode || newPasscode.length < 4) {
    throw new Error('New passcode must be at least 4 characters');
  }

  let rawDek: Uint8Array;
  try {
    rawDek = await unwrapDekWithSecret(
      vault.recoveryWrap,
      canonicalRecoverySecret(recoveryKeyInput),
    );
  } catch {
    throw new Error('Invalid recovery key');
  }

  const dekBase64 = bytesToBase64(rawDek);
  const accounts = await decryptVaultWithDekBase64(vault, dekBase64);
  const newPasscodeWrap = await wrapDekWithSecret(
    rawDek,
    newPasscode,
    vault.passcodeWrap.iterations,
  );

  return {
    vault: {
      ...vault,
      passcodeWrap: newPasscodeWrap,
      updatedAt: Date.now(),
    },
    accounts,
    dekBase64,
  };
}
