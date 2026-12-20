import { isOtpAuthMigrationUri, parseOtpAuthMigrationUri } from './migration.ts';
import { isValidBase32, normalizeBase32 } from './otp.ts';
import type { Account, OtpAlgorithm, OtpType } from './types.ts';

export interface ParsedOtpAuth {
  type: OtpType;
  issuer: string;
  label: string;
  secret: string;
  algorithm: OtpAlgorithm;
  digits: number;
  period: number;
  counter: number;
}

const VALID_ALGORITHMS = new Set<OtpAlgorithm>(['SHA1', 'SHA256', 'SHA512']);

function normalizeAlgorithm(raw: string | null): OtpAlgorithm {
  if (!raw) return 'SHA1';
  const cleaned = raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (VALID_ALGORITHMS.has(cleaned as OtpAlgorithm)) {
    return cleaned as OtpAlgorithm;
  }
  return 'SHA1';
}

/**
 * Parse a standard otpauth://totp/... or otpauth://hotp/... URI.
 * Handles URL-encoded labels, "Issuer:account" format, and common non-standard quirks.
 */
export function parseOtpAuthUri(rawUri: string): ParsedOtpAuth {
  const trimmed = rawUri.trim();
  if (!trimmed.toLowerCase().startsWith('otpauth://')) {
    throw new Error('URI must start with otpauth://');
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(trimmed);
  } catch {
    throw new Error('Malformed otpauth:// URI');
  }

  const typeRaw = (parsedUrl.hostname || parsedUrl.host).toLowerCase();
  if (typeRaw !== 'totp' && typeRaw !== 'hotp') {
    throw new Error(`Unsupported OTP type "${typeRaw}" (expected totp or hotp)`);
  }
  const type: OtpType = typeRaw;

  const rawSecret = parsedUrl.searchParams.get('secret');
  if (!rawSecret) {
    throw new Error('Missing secret parameter');
  }
  const secret = normalizeBase32(rawSecret);
  if (!isValidBase32(secret)) {
    throw new Error('Invalid Base32 secret');
  }

  // Extract label path (strip leading slash)
  let rawPath = parsedUrl.pathname.replace(/^\/+/, '');
  try {
    rawPath = decodeURIComponent(rawPath);
  } catch {
    // Keep rawPath if partially malformed percent-encoding
  }

  let issuerFromLabel = '';
  let label = rawPath.trim();
  const colonIdx = label.indexOf(':');
  if (colonIdx !== -1) {
    issuerFromLabel = label.slice(0, colonIdx).trim();
    label = label.slice(colonIdx + 1).trim();
  }

  const issuerParam = (parsedUrl.searchParams.get('issuer') ?? '').trim();
  const issuer = issuerParam || issuerFromLabel || '';

  // If no label remained, fall back to issuer or "Account"
  if (!label && issuer) {
    label = issuer;
  } else if (!label) {
    label = 'Account';
  }

  const algorithm = normalizeAlgorithm(parsedUrl.searchParams.get('algorithm'));

  const digitsRaw = Number.parseInt(parsedUrl.searchParams.get('digits') ?? '6', 10);
  const digits = Number.isFinite(digitsRaw) && digitsRaw >= 4 && digitsRaw <= 10 ? digitsRaw : 6;

  const periodRaw = Number.parseInt(parsedUrl.searchParams.get('period') ?? '30', 10);
  const period = Number.isFinite(periodRaw) && periodRaw > 0 && periodRaw <= 3600 ? periodRaw : 30;

  const counterRaw = Number.parseInt(parsedUrl.searchParams.get('counter') ?? '0', 10);
  const counter = Number.isFinite(counterRaw) && counterRaw >= 0 ? counterRaw : 0;

  return {
    type,
    issuer,
    label,
    secret,
    algorithm,
    digits,
    period,
    counter,
  };
}

/**
 * Serialize an account back into a canonical, widely compatible otpauth:// URI.
 */
export function serializeOtpAuthUri(
  account: Pick<Account, 'type' | 'issuer' | 'label' | 'secret' | 'algorithm' | 'digits' | 'period' | 'counter'>,
): string {
  const issuer = account.issuer.trim();
  const label = account.label.trim() || 'Account';

  const encodedPath = issuer
    ? `${encodeURIComponent(issuer)}:${encodeURIComponent(label)}`
    : encodeURIComponent(label);

  const params = new URLSearchParams();
  params.set('secret', normalizeBase32(account.secret));
  if (issuer) {
    params.set('issuer', issuer);
  }
  if (account.algorithm && account.algorithm !== 'SHA1') {
    params.set('algorithm', account.algorithm);
  }
  if (account.digits && account.digits !== 6) {
    params.set('digits', String(account.digits));
  }
  if (account.type === 'hotp') {
    params.set('counter', String(account.counter ?? 0));
  } else if (account.period && account.period !== 30) {
    params.set('period', String(account.period));
  }

  return `otpauth://${account.type}/${encodedPath}?${params.toString()}`;
}

export interface BulkImportResult {
  parsed: ParsedOtpAuth[];
  errors: Array<{ line: number; text: string; error: string }>;
}

/**
 * Parse either a single otpauth:// URI OR a Google Authenticator otpauth-migration:// URI
 * into one or more ParsedOtpAuth items.
 */
export function parseAnyOtpAuthUri(rawUri: string): ParsedOtpAuth[] {
  const trimmed = rawUri.trim();
  if (isOtpAuthMigrationUri(trimmed)) {
    return parseOtpAuthMigrationUri(trimmed);
  }
  return [parseOtpAuthUri(trimmed)];
}

/**
 * Parse a .txt file containing one otpauth:// (or otpauth-migration://) URI per line.
 * Blank lines and `#` comments are ignored cleanly.
 */
export function parseOtpAuthTxt(content: string): BulkImportResult {
  const lines = content.split(/\r?\n/);
  const parsed: ParsedOtpAuth[] = [];
  const errors: Array<{ line: number; text: string; error: string }> = [];

  lines.forEach((rawLine, index) => {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) {
      return;
    }

    try {
      parsed.push(...parseAnyOtpAuthUri(line));
    } catch (err) {
      errors.push({
        line: index + 1,
        text: line.slice(0, 80),
        error: err instanceof Error ? err.message : 'Invalid URI',
      });
    }
  });

  return { parsed, errors };
}

/**
 * Export accounts to a clean newline-separated .txt string of otpauth:// URIs.
 */
export function exportOtpAuthTxt(accounts: Account[]): string {
  return accounts.map((acc) => serializeOtpAuthUri(acc)).join('\n') + (accounts.length ? '\n' : '');
}

/**
 * Deterministic deduplication key for an OTP entry so re-importing never duplicates.
 */
export function accountDedupeKey(
  item: Pick<ParsedOtpAuth, 'type' | 'secret' | 'issuer' | 'label'>,
): string {
  return [
    item.type,
    normalizeBase32(item.secret),
    item.issuer.trim().toLowerCase(),
    item.label.trim().toLowerCase(),
  ].join('|');
}
