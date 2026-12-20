import { describe, expect, it } from 'vitest';
import {
  decodeBase32,
  encodeBase32,
  formatCodeForDisplay,
  generateHOTP,
  generateTOTP,
  isValidBase32,
  normalizeBase32,
} from '../src/lib/otp.ts';

// RFC 4226 secret: ASCII "12345678901234567890"
const RFC4226_SECRET_B32 = encodeBase32(new TextEncoder().encode('12345678901234567890'));

// RFC 6238 Appendix B secrets
const RFC6238_SHA1_B32 = encodeBase32(new TextEncoder().encode('12345678901234567890'));
const RFC6238_SHA256_B32 = encodeBase32(
  new TextEncoder().encode('12345678901234567890123456789012'),
);
const RFC6238_SHA512_B32 = encodeBase32(
  new TextEncoder().encode('1234567890123456789012345678901234567890123456789012345678901234'),
);

describe('Base32 utilities', () => {
  it('normalizes spaces, dashes, padding, and casing', () => {
    expect(normalizeBase32(' jbsw-y3dp ehpk 3pxp==== ')).toBe('JBSWY3DPEHPK3PXP');
  });

  it('validates Base32 strings accurately', () => {
    expect(isValidBase32('JBSWY3DPEHPK3PXP')).toBe(true);
    expect(isValidBase32('jbsw y3dp ehpk 3pxp')).toBe(true);
    expect(isValidBase32('INVALID1890')).toBe(false);
    expect(isValidBase32('SHORT')).toBe(false);
  });

  it('round-trips arbitrary bytes cleanly', () => {
    const raw = new TextEncoder().encode('2fang-test-secret-bytes!');
    const encoded = encodeBase32(raw);
    const decoded = decodeBase32(encoded);
    expect(decoded).toEqual(raw);
  });
});

describe('RFC 4226 HOTP official test vectors', () => {
  const expected = [
    '755224',
    '287082',
    '359152',
    '969429',
    '338314',
    '254676',
    '287922',
    '162583',
    '399871',
    '520489',
  ];

  it('matches all 10 RFC 4226 counters (0..9)', async () => {
    for (let counter = 0; counter < expected.length; counter++) {
      const code = await generateHOTP(RFC4226_SECRET_B32, counter, 6, 'SHA1');
      expect(code).toBe(expected[counter]);
    }
  });
});

describe('RFC 6238 TOTP official test vectors (8-digit)', () => {
  const vectors: Array<{
    timeSec: number;
    sha1: string;
    sha256: string;
    sha512: string;
  }> = [
    { timeSec: 59, sha1: '94287082', sha256: '46119246', sha512: '90693936' },
    { timeSec: 1111111109, sha1: '07081804', sha256: '68084774', sha512: '25091201' },
    { timeSec: 1111111111, sha1: '14050471', sha256: '67062674', sha512: '99943326' },
    { timeSec: 1234567890, sha1: '89005924', sha256: '91819424', sha512: '93441116' },
    { timeSec: 2000000000, sha1: '69279037', sha256: '90698825', sha512: '38618901' },
    { timeSec: 20000000000, sha1: '65353130', sha256: '77737706', sha512: '47863826' },
  ];

  it('matches SHA1, SHA256, and SHA512 vectors', async () => {
    for (const v of vectors) {
      const ts = v.timeSec * 1000;
      const r1 = await generateTOTP(RFC6238_SHA1_B32, {
        digits: 8,
        period: 30,
        algorithm: 'SHA1',
        timestampMs: ts,
      });
      expect(r1.code).toBe(v.sha1);

      const r256 = await generateTOTP(RFC6238_SHA256_B32, {
        digits: 8,
        period: 30,
        algorithm: 'SHA256',
        timestampMs: ts,
      });
      expect(r256.code).toBe(v.sha256);

      const r512 = await generateTOTP(RFC6238_SHA512_B32, {
        digits: 8,
        period: 30,
        algorithm: 'SHA512',
        timestampMs: ts,
      });
      expect(r512.code).toBe(v.sha512);
    }
  });

  it('computes accurate remaining seconds in TOTP window', async () => {
    const res = await generateTOTP('JBSWY3DPEHPK3PXP', {
      period: 30,
      timestampMs: 59_000,
    });
    expect(res.remaining).toBe(1);
    expect(res.period).toBe(30);
  });
});

describe('Code formatting', () => {
  it('formats 6 and 8 digit codes with clean midpoint space', () => {
    expect(formatCodeForDisplay('123456')).toBe('123 456');
    expect(formatCodeForDisplay('12345678')).toBe('1234 5678');
    expect(formatCodeForDisplay('12345')).toBe('12345');
  });
});
