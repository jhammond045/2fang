import { normalizeHost } from './domain.ts';
import { isValidBase32, normalizeBase32 } from './otp.ts';
import {
  exportOtpAuthTxt,
  parseAnyOtpAuthUri,
  parseOtpAuthTxt,
  serializeOtpAuthUri,
  type ParsedOtpAuth,
} from './otpauth.ts';
import type { Account } from './types.ts';

export interface ImportedEntry extends ParsedOtpAuth {
  domains: string[];
}

export type ImportFormat =
  | 'txt'
  | 'bitwarden-json'
  | 'aegis-json'
  | '2fas-json'
  | '1password-csv'
  | 'lastpass-csv'
  | 'generic-csv';

export interface MultiFormatImportResult {
  format: ImportFormat;
  entries: ImportedEntry[];
  errors: Array<{ line: number; text: string; error: string }>;
}

/**
 * Parse a totp value that may be either an otpauth:// URI or a raw Base32 secret.
 */
function parseTotpField(
  rawTotp: string,
  fallbackIssuer: string,
  fallbackLabel: string,
): ParsedOtpAuth[] {
  const trimmed = rawTotp.trim();
  if (!trimmed) return [];

  if (
    trimmed.toLowerCase().startsWith('otpauth://') ||
    trimmed.toLowerCase().startsWith('otpauth-migration://')
  ) {
    const parsed = parseAnyOtpAuthUri(trimmed);
    return parsed.map((p) => ({
      ...p,
      issuer: p.issuer || fallbackIssuer.trim(),
      label: p.label === 'Account' && fallbackLabel.trim() ? fallbackLabel.trim() : p.label,
    }));
  }

  // Handle Steam / raw Base32 secrets stored directly in Bitwarden or LastPass
  const cleaned = normalizeBase32(trimmed.replace(/^steam:\/\//i, ''));
  if (!isValidBase32(cleaned)) {
    throw new Error('Invalid TOTP secret');
  }

  return [
    {
      type: 'totp',
      issuer: fallbackIssuer.trim(),
      label: fallbackLabel.trim() || fallbackIssuer.trim() || 'Account',
      secret: cleaned,
      algorithm: 'SHA1',
      digits: 6,
      period: 30,
      counter: 0,
    },
  ];
}

function extractDomainsFromUrls(urls: Array<string | undefined | null>): string[] {
  const out = new Set<string>();
  for (const raw of urls) {
    if (!raw || typeof raw !== 'string') continue;
    const host = normalizeHost(raw);
    if (host && host.includes('.')) {
      out.add(host);
    } else if (host === 'localhost') {
      out.add(host);
    }
  }
  return Array.from(out);
}

/**
 * RFC 4180 compliant CSV parser supporting quoted fields, embedded commas, escaped quotes, and newlines.
 */
export function parseCsv(content: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < content.length; i++) {
    const ch = content[i];
    if (inQuotes) {
      if (ch === '"') {
        if (content[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        row.push(field);
        field = '';
      } else if (ch === '\r') {
        // ignore CR, handle on LF
      } else if (ch === '\n') {
        row.push(field);
        if (row.some((cell) => cell.trim() !== '')) {
          rows.push(row);
        }
        row = [];
        field = '';
      } else {
        field += ch;
      }
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    if (row.some((cell) => cell.trim() !== '')) {
      rows.push(row);
    }
  }

  return rows;
}

function parseJsonImport(json: any): MultiFormatImportResult {
  const entries: ImportedEntry[] = [];
  const errors: Array<{ line: number; text: string; error: string }> = [];

  // 1. Bitwarden unencrypted JSON export: { items: [ { type: 1, name, login: { username, totp, uris: [{ uri }] } } ] }
  if (json && Array.isArray(json.items)) {
    json.items.forEach((item: any, idx: number) => {
      const totp = item?.login?.totp;
      if (!totp || typeof totp !== 'string') return;
      const uris = Array.isArray(item?.login?.uris)
        ? item.login.uris.map((u: any) => (typeof u === 'string' ? u : u?.uri))
        : [];
      const domains = extractDomainsFromUrls(uris);
      const name = String(item?.name || '');
      const username = String(item?.login?.username || '');

      try {
        const parsed = parseTotpField(totp, name, username);
        for (const p of parsed) {
          entries.push({ ...p, domains });
        }
      } catch (err) {
        errors.push({
          line: idx + 1,
          text: name || 'Bitwarden item',
          error: err instanceof Error ? err.message : 'Invalid TOTP',
        });
      }
    });
    return { format: 'bitwarden-json', entries, errors };
  }

  // 2. Aegis Authenticator JSON export: { db: { entries: [ { type, name, issuer, info: { secret, algo, digits, period, counter } } ] } }
  if (json?.db && Array.isArray(json.db.entries)) {
    json.db.entries.forEach((item: any, idx: number) => {
      const secret = item?.info?.secret;
      if (!secret || typeof secret !== 'string') return;
      const cleaned = normalizeBase32(secret);
      if (!isValidBase32(cleaned)) {
        errors.push({ line: idx + 1, text: String(item.name || ''), error: 'Invalid Base32 secret' });
        return;
      }
      const type = String(item.type || 'totp').toLowerCase() === 'hotp' ? 'hotp' : 'totp';
      const algoRaw = String(item?.info?.algo || 'SHA1').toUpperCase();
      const algorithm = algoRaw === 'SHA256' || algoRaw === 'SHA512' ? algoRaw : 'SHA1';
      entries.push({
        type,
        issuer: String(item.issuer || '').trim(),
        label: String(item.name || item.issuer || 'Account').trim(),
        secret: cleaned,
        algorithm,
        digits: Number(item?.info?.digits) || 6,
        period: Number(item?.info?.period) || 30,
        counter: Number(item?.info?.counter) || 0,
        domains: [],
      });
    });
    return { format: 'aegis-json', entries, errors };
  }

  // 3. 2FAS JSON export: { services: [ { name, secret, otp: { account, issuer, digits, period, algorithm, tokenType, counter } } ] }
  if (json && Array.isArray(json.services)) {
    json.services.forEach((svc: any, idx: number) => {
      const secret = svc?.secret;
      if (!secret || typeof secret !== 'string') return;
      const cleaned = normalizeBase32(secret);
      if (!isValidBase32(cleaned)) {
        errors.push({ line: idx + 1, text: String(svc.name || ''), error: 'Invalid Base32 secret' });
        return;
      }
      const otp = svc.otp || {};
      const type = String(otp.tokenType || 'TOTP').toLowerCase() === 'hotp' ? 'hotp' : 'totp';
      const algoRaw = String(otp.algorithm || 'SHA1').toUpperCase();
      const algorithm = algoRaw === 'SHA256' || algoRaw === 'SHA512' ? algoRaw : 'SHA1';
      entries.push({
        type,
        issuer: String(otp.issuer || svc.name || '').trim(),
        label: String(otp.account || otp.label || svc.name || 'Account').trim(),
        secret: cleaned,
        algorithm,
        digits: Number(otp.digits) || 6,
        period: Number(otp.period) || 30,
        counter: Number(otp.counter) || 0,
        domains: [],
      });
    });
    return { format: '2fas-json', entries, errors };
  }

  throw new Error('Unrecognized JSON format. Supported: Bitwarden, Aegis, and 2FAS JSON exports.');
}

function parseCsvImport(content: string): MultiFormatImportResult {
  const rows = parseCsv(content);
  if (rows.length < 2) {
    return { format: 'generic-csv', entries: [], errors: [] };
  }

  const headers = rows[0].map((h) => h.trim().toLowerCase());
  const col = (...names: string[]): number => {
    for (const n of names) {
      const exact = headers.indexOf(n);
      if (exact !== -1) return exact;
    }
    for (const n of names) {
      const partial = headers.findIndex((h) => h.includes(n));
      if (partial !== -1) return partial;
    }
    return -1;
  };

  const isLastPass = headers.includes('totp') && headers.includes('extra') && headers.includes('grouping');
  const is1Password =
    headers.includes('title') &&
    (headers.includes('one-time password') || headers.includes('otpauth') || headers.includes('website'));

  const otpIdx = col('otpauth', 'one-time password', 'totp', 'otp', '2fa');
  const urlIdx = col('url', 'website', 'urls', 'login_uri', 'uri');
  const nameIdx = col('title', 'name', 'issuer', 'service');
  const userIdx = col('username', 'login_username', 'account', 'email', 'label');

  const entries: ImportedEntry[] = [];
  const errors: Array<{ line: number; text: string; error: string }> = [];

  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    // Find OTP cell either in dedicated column or any cell containing otpauth://
    let rawOtp = otpIdx !== -1 ? (r[otpIdx] || '').trim() : '';
    if (!rawOtp) {
      rawOtp = (r.find((cell) => /otpauth(-migration)?:\/\//i.test(cell)) || '').trim();
    }
    if (!rawOtp) continue;

    // Extract otpauth:// URI if embedded inside a longer notes/extra string
    const uriMatch = rawOtp.match(/otpauth(?:-migration)?:\/\/[^\s,"']+/i);
    const candidateOtp = uriMatch ? uriMatch[0] : rawOtp;

    const name = nameIdx !== -1 ? (r[nameIdx] || '').trim() : '';
    const user = userIdx !== -1 ? (r[userIdx] || '').trim() : '';
    const urlCell = urlIdx !== -1 ? (r[urlIdx] || '').trim() : '';
    const domains = extractDomainsFromUrls(urlCell.split(/[\s,;]+/));

    try {
      const parsed = parseTotpField(candidateOtp, name, user);
      for (const p of parsed) {
        entries.push({ ...p, domains });
      }
    } catch (err) {
      errors.push({
        line: i + 1,
        text: name || candidateOtp.slice(0, 60),
        error: err instanceof Error ? err.message : 'Invalid OTP entry',
      });
    }
  }

  return {
    format: isLastPass ? 'lastpass-csv' : is1Password ? '1password-csv' : 'generic-csv',
    entries,
    errors,
  };
}

/**
 * Auto-detect and parse any supported 2FA import format:
 * .txt (otpauth:// / otpauth-migration://), Bitwarden JSON, Aegis JSON, 2FAS JSON,
 * 1Password CSV, LastPass CSV, or generic CSV.
 */
export function parseAnyImportFile(content: string, fileName = ''): MultiFormatImportResult {
  const trimmed = content.trim();
  if (!trimmed) {
    return { format: 'txt', entries: [], errors: [] };
  }

  const lowerName = fileName.toLowerCase();

  // JSON detection
  if (lowerName.endsWith('.json') || trimmed.startsWith('{') || trimmed.startsWith('[')) {
    const parsedJson = JSON.parse(trimmed);
    return parseJsonImport(parsedJson);
  }

  // CSV detection (has header row with commas and does NOT start directly with otpauth://)
  const firstNonCommentLine =
    trimmed
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l && !l.startsWith('#')) ?? '';

  if (
    lowerName.endsWith('.csv') ||
    (!firstNonCommentLine.toLowerCase().startsWith('otpauth') &&
      firstNonCommentLine.includes(',') &&
      /(totp|otp|url|username|title|website|name)/i.test(firstNonCommentLine))
  ) {
    return parseCsvImport(content);
  }

  // Default: newline-separated otpauth:// / otpauth-migration:// text
  const txt = parseOtpAuthTxt(content);
  return {
    format: 'txt',
    entries: txt.parsed.map((p) => ({ ...p, domains: [] })),
    errors: txt.errors,
  };
}

/**
 * Export 2fang accounts as Bitwarden-compatible unencrypted JSON (preserves URIs & TOTP!).
 */
export function exportBitwardenJson(accounts: Account[]): string {
  const items = accounts
    .filter((a) => Boolean(a.secret))
    .map((a) => ({
      type: 1,
      name: a.issuer || a.label,
      login: {
        uris: a.domains.map((d) => ({ match: null, uri: `https://${d}` })),
        username: a.label,
        password: null,
        totp: serializeOtpAuthUri(a),
      },
    }));

  return JSON.stringify({ encrypted: false, items }, null, 2) + '\n';
}

function escapeCsvCell(val: string): string {
  if (/[",\r\n]/.test(val)) {
    return `"${val.replace(/"/g, '""')}"`;
  }
  return val;
}

/**
 * Export 2fang accounts as 1Password-compatible CSV (`title,website,username,one-time password`).
 */
export function exportOnePasswordCsv(accounts: Account[]): string {
  const rows = [['title', 'website', 'username', 'one-time password']];
  for (const a of accounts) {
    if (!a.secret) continue;
    rows.push([
      a.issuer || a.label,
      a.domains[0] ? `https://${a.domains[0]}` : '',
      a.label,
      serializeOtpAuthUri(a),
    ]);
  }
  return rows.map((r) => r.map(escapeCsvCell).join(',')).join('\n') + '\n';
}

export { exportOtpAuthTxt };
