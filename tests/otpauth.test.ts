import { describe, expect, it } from 'vitest';
import {
  accountDedupeKey,
  exportOtpAuthTxt,
  parseOtpAuthTxt,
  parseOtpAuthUri,
  serializeOtpAuthUri,
} from '../src/lib/otpauth.ts';
import type { Account } from '../src/lib/types.ts';

describe('otpauth:// URI parser & serializer', () => {
  it('parses standard TOTP URI with Issuer:Label and query params', () => {
    const uri =
      'otpauth://totp/GitHub:alice%40example.com?secret=jbsw-y3dp-ehpk-3pxp&issuer=GitHub&algorithm=SHA256&digits=8&period=60';
    const parsed = parseOtpAuthUri(uri);
    expect(parsed).toEqual({
      type: 'totp',
      issuer: 'GitHub',
      label: 'alice@example.com',
      secret: 'JBSWY3DPEHPK3PXP',
      algorithm: 'SHA256',
      digits: 8,
      period: 60,
      counter: 0,
    });
  });

  it('parses HOTP URI with counter and infers issuer from label prefix', () => {
    const uri = 'otpauth://hotp/Acme%20Corp:ops@acme.io?secret=MFRGGZDFMZTWQ2LK&counter=42';
    const parsed = parseOtpAuthUri(uri);
    expect(parsed.type).toBe('hotp');
    expect(parsed.issuer).toBe('Acme Corp');
    expect(parsed.label).toBe('ops@acme.io');
    expect(parsed.counter).toBe(42);
    expect(parsed.digits).toBe(6);
    expect(parsed.algorithm).toBe('SHA1');
  });

  it('rejects malformed URIs and invalid Base32 secrets', () => {
    expect(() => parseOtpAuthUri('https://example.com')).toThrow(/otpauth:\/\//);
    expect(() => parseOtpAuthUri('otpauth://totp/Test?secret=NOTVALID189')).toThrow(/Base32/);
    expect(() => parseOtpAuthUri('otpauth://totp/Test')).toThrow(/secret/i);
  });

  it('round-trips accounts cleanly through .txt export & import', () => {
    const accounts: Account[] = [
      {
        id: '1',
        type: 'totp',
        issuer: 'GitHub',
        label: 'dev@example.com',
        secret: 'JBSWY3DPEHPK3PXP',
        algorithm: 'SHA1',
        digits: 6,
        period: 30,
        counter: 0,
        domains: ['github.com'],
        bindings: [],
        createdAt: 1000,
      },
      {
        id: '2',
        type: 'hotp',
        issuer: 'Hardware Token',
        label: 'admin',
        secret: 'MFRGGZDFMZTWQ2LK',
        algorithm: 'SHA256',
        digits: 8,
        period: 30,
        counter: 7,
        domains: [],
        bindings: [],
        createdAt: 2000,
      },
    ];

    const txt = exportOtpAuthTxt(accounts);
    const lines = txt.trim().split('\n');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^otpauth:\/\/totp\//);
    expect(lines[1]).toMatch(/^otpauth:\/\/hotp\//);

    const imported = parseOtpAuthTxt(`# 2fang backup\n\n${txt}\ninvalid-line-here\n`);
    expect(imported.parsed).toHaveLength(2);
    expect(imported.errors).toHaveLength(1);
    expect(imported.parsed[0].issuer).toBe('GitHub');
    expect(imported.parsed[0].label).toBe('dev@example.com');
    expect(imported.parsed[1].counter).toBe(7);
    expect(imported.parsed[1].algorithm).toBe('SHA256');
    expect(imported.parsed[1].digits).toBe(8);
  });

  it('generates consistent dedupe keys regardless of secret spacing or casing', () => {
    const k1 = accountDedupeKey({
      type: 'totp',
      issuer: 'GitHub',
      label: 'Alice',
      secret: 'jbsw y3dp ehpk 3pxp',
    });
    const k2 = accountDedupeKey({
      type: 'totp',
      issuer: 'github',
      label: 'alice',
      secret: 'JBSWY3DPEHPK3PXP',
    });
    expect(k1).toBe(k2);
  });

  it('omits default SHA1/6/30 params for crisp canonical URIs', () => {
    const uri = serializeOtpAuthUri({
      type: 'totp',
      issuer: 'Linear',
      label: 'me@co.com',
      secret: 'JBSWY3DPEHPK3PXP',
      algorithm: 'SHA1',
      digits: 6,
      period: 30,
      counter: 0,
    });
    expect(uri).toBe('otpauth://totp/Linear:me%40co.com?secret=JBSWY3DPEHPK3PXP&issuer=Linear');
  });
});
