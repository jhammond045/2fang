import { describe, expect, it } from 'vitest';
import { isOtpAuthMigrationUri, parseOtpAuthMigrationUri } from '../src/lib/migration.ts';
import { decodeBase32 } from '../src/lib/otp.ts';
import { parseAnyOtpAuthUri, parseOtpAuthTxt } from '../src/lib/otpauth.ts';

function encodeVarint(value: number): number[] {
  const out: number[] = [];
  let v = value >>> 0;
  while (v >= 0x80) {
    out.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  out.push(v);
  return out;
}

function encodeBytesField(fieldNum: number, bytes: Uint8Array): number[] {
  return [...encodeVarint((fieldNum << 3) | 2), ...encodeVarint(bytes.length), ...bytes];
}

function encodeStringField(fieldNum: number, str: string): number[] {
  return encodeBytesField(fieldNum, new TextEncoder().encode(str));
}

function encodeVarintField(fieldNum: number, val: number): number[] {
  return [...encodeVarint((fieldNum << 3) | 0), ...encodeVarint(val)];
}

function buildMigrationUri(
  entries: Array<{
    secretB32: string;
    name: string;
    issuer?: string;
    algorithm?: number;
    digits?: number;
    type?: number;
    counter?: number;
  }>,
): string {
  const payload: number[] = [];
  for (const e of entries) {
    const param: number[] = [];
    param.push(...encodeBytesField(1, decodeBase32(e.secretB32)));
    param.push(...encodeStringField(2, e.name));
    if (e.issuer) param.push(...encodeStringField(3, e.issuer));
    if (e.algorithm !== undefined) param.push(...encodeVarintField(4, e.algorithm));
    if (e.digits !== undefined) param.push(...encodeVarintField(5, e.digits));
    if (e.type !== undefined) param.push(...encodeVarintField(6, e.type));
    if (e.counter !== undefined) param.push(...encodeVarintField(7, e.counter));
    payload.push(...encodeBytesField(1, new Uint8Array(param)));
  }
  // version = 1
  payload.push(...encodeVarintField(2, 1));
  const b64 = Buffer.from(payload).toString('base64');
  return `otpauth-migration://offline?data=${encodeURIComponent(b64)}`;
}

describe('Google Authenticator otpauth-migration:// decoder', () => {
  it('decodes multi-account TOTP & HOTP migration payload cleanly', () => {
    const uri = buildMigrationUri([
      {
        secretB32: 'JBSWY3DPEHPK3PXP',
        name: 'GitHub:jhammond045',
        issuer: 'GitHub',
        algorithm: 1, // SHA1
        digits: 1, // 6
        type: 2, // TOTP
      },
      {
        secretB32: 'MFRGGZDFMZTWQ2LK',
        name: 'Acme:admin@acme.io',
        algorithm: 2, // SHA256
        digits: 2, // 8
        type: 1, // HOTP
        counter: 17,
      },
    ]);

    expect(isOtpAuthMigrationUri(uri)).toBe(true);
    const parsed = parseOtpAuthMigrationUri(uri);
    expect(parsed).toHaveLength(2);

    expect(parsed[0]).toEqual({
      type: 'totp',
      issuer: 'GitHub',
      label: 'jhammond045',
      secret: 'JBSWY3DPEHPK3PXP',
      algorithm: 'SHA1',
      digits: 6,
      period: 30,
      counter: 0,
    });

    expect(parsed[1]).toEqual({
      type: 'hotp',
      issuer: 'Acme',
      label: 'admin@acme.io',
      secret: 'MFRGGZDFMZTWQ2LK',
      algorithm: 'SHA256',
      digits: 8,
      period: 30,
      counter: 17,
    });

    // Also works seamlessly via parseAnyOtpAuthUri & parseOtpAuthTxt
    expect(parseAnyOtpAuthUri(uri)).toHaveLength(2);
    const txtRes = parseOtpAuthTxt(`${uri}\n`);
    expect(txtRes.parsed).toHaveLength(2);
    expect(txtRes.errors).toHaveLength(0);
  });

  it('rejects malformed migration URIs cleanly', () => {
    expect(() => parseOtpAuthMigrationUri('otpauth-migration://offline')).toThrow(/Missing data/);
    expect(() => parseOtpAuthMigrationUri('otpauth://totp/x?secret=JBSWY3DPEHPK3PXP')).toThrow(
      /otpauth-migration/,
    );
  });
});
