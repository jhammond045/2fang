import type { Account, OtpAlgorithm } from './types.ts';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const BASE32_LOOKUP = new Map<string, number>();
for (let i = 0; i < BASE32_ALPHABET.length; i++) {
  BASE32_LOOKUP.set(BASE32_ALPHABET[i], i);
}

/**
 * Normalize a Base32 secret: strip whitespace, dashes, padding, and uppercase.
 */
export function normalizeBase32(input: string): string {
  return input.trim().toUpperCase().replace(/[\s\-=]+/g, '');
}

/**
 * Validate whether a string is a valid non-empty Base32 secret.
 */
export function isValidBase32(input: string): boolean {
  const cleaned = normalizeBase32(input);
  if (cleaned.length < 8) return false;
  for (let i = 0; i < cleaned.length; i++) {
    if (!BASE32_LOOKUP.has(cleaned[i])) return false;
  }
  return true;
}

/**
 * Decode an RFC 4648 Base32 string into raw bytes.
 */
export function decodeBase32(input: string): Uint8Array {
  const cleaned = normalizeBase32(input);
  if (!cleaned.length) {
    throw new Error('Secret cannot be empty');
  }

  let bits = 0;
  let value = 0;
  const output: number[] = [];

  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    const idx = BASE32_LOOKUP.get(ch);
    if (idx === undefined) {
      throw new Error(`Invalid Base32 character: "${ch}"`);
    }
    value = (value << 5) | idx;
    bits += 5;

    if (bits >= 8) {
      output.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }

  return new Uint8Array(output);
}

/**
 * Encode raw bytes to uppercase RFC 4648 Base32 without padding.
 */
export function encodeBase32(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = '';

  for (let i = 0; i < bytes.length; i++) {
    value = (value << 8) | bytes[i];
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return out;
}

function toWebCryptoHash(algorithm: OtpAlgorithm): 'SHA-1' | 'SHA-256' | 'SHA-512' {
  switch (algorithm) {
    case 'SHA256':
      return 'SHA-256';
    case 'SHA512':
      return 'SHA-512';
    case 'SHA1':
    default:
      return 'SHA-1';
  }
}

/**
 * Generate an RFC 4226 HOTP code using Web Crypto HMAC.
 */
export async function generateHOTP(
  secret: string,
  counter: number,
  digits = 6,
  algorithm: OtpAlgorithm = 'SHA1',
): Promise<string> {
  const keyBytes = decodeBase32(secret);
  const counterBuffer = new ArrayBuffer(8);
  const view = new DataView(counterBuffer);

  // Write 64-bit big-endian unsigned integer
  const high = Math.floor(counter / 0x100000000);
  const low = counter >>> 0;
  view.setUint32(0, high, false);
  view.setUint32(4, low, false);

  const cryptoKey = await globalThis.crypto.subtle.importKey(
    'raw',
    keyBytes.buffer as ArrayBuffer,
    { name: 'HMAC', hash: { name: toWebCryptoHash(algorithm) } },
    false,
    ['sign'],
  );

  const signature = await globalThis.crypto.subtle.sign('HMAC', cryptoKey, counterBuffer);
  const hmac = new Uint8Array(signature);

  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);

  const mod = 10 ** digits;
  return (binary % mod).toString().padStart(digits, '0');
}

/**
 * Generate an RFC 6238 TOTP code using Web Crypto HMAC.
 */
export async function generateTOTP(
  secret: string,
  options: {
    digits?: number;
    period?: number;
    algorithm?: OtpAlgorithm;
    timestampMs?: number;
  } = {},
): Promise<{ code: string; remaining: number; period: number; step: number }> {
  const digits = options.digits ?? 6;
  const period = options.period ?? 30;
  const algorithm = options.algorithm ?? 'SHA1';
  const nowSec = Math.floor((options.timestampMs ?? Date.now()) / 1000);
  const step = Math.floor(nowSec / period);
  const remaining = period - (nowSec % period);
  const code = await generateHOTP(secret, step, digits, algorithm);
  return { code, remaining, period, step };
}

/**
 * Generate the current OTP code for an Account.
 */
export async function generateAccountCode(
  account: Pick<Account, 'type' | 'secret' | 'digits' | 'period' | 'algorithm' | 'counter'>,
  timestampMs = Date.now(),
): Promise<{ code: string; remaining: number; period: number }> {
  if (account.type === 'hotp') {
    const code = await generateHOTP(
      account.secret,
      account.counter,
      account.digits,
      account.algorithm,
    );
    return { code, remaining: 0, period: 0 };
  }

  const { code, remaining, period } = await generateTOTP(account.secret, {
    digits: account.digits,
    period: account.period,
    algorithm: account.algorithm,
    timestampMs,
  });
  return { code, remaining, period };
}

/**
 * Format an OTP code nicely for display (e.g. "123 456" for 6 digits, "1234 5678" for 8 digits).
 */
export function formatCodeForDisplay(code: string): string {
  if (code.length === 6) {
    return `${code.slice(0, 3)} ${code.slice(3)}`;
  }
  if (code.length === 8) {
    return `${code.slice(0, 4)} ${code.slice(4)}`;
  }
  return code;
}
