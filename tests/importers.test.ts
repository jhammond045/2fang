import { describe, expect, it } from 'vitest';
import {
  exportBitwardenJson,
  exportOnePasswordCsv,
  parseAnyImportFile,
} from '../src/lib/importers.ts';
import type { Account } from '../src/lib/types.ts';

describe('Multi-manager import & export', () => {
  it('imports Bitwarden JSON with both otpauth:// and raw Base32 secrets + extracts domains', () => {
    const bwJson = JSON.stringify({
      encrypted: false,
      items: [
        {
          type: 1,
          name: 'GitHub',
          login: {
            username: 'jhammond045',
            password: 'super-secret-ignored',
            totp: 'otpauth://totp/GitHub:jhammond045?secret=JBSWY3DPEHPK3PXP&issuer=GitHub',
            uris: [{ uri: 'https://github.com/login' }, { uri: 'https://gist.github.com' }],
          },
        },
        {
          type: 1,
          name: 'AWS Console',
          login: {
            username: 'prod-admin',
            totp: 'mfrg gzdf mztw q2lk',
            uris: [{ uri: 'https://signin.aws.amazon.com' }],
          },
        },
        {
          type: 2, // Secure Note (no login)
          name: 'Note',
        },
      ],
    });

    const res = parseAnyImportFile(bwJson, 'bitwarden-export.json');
    expect(res.format).toBe('bitwarden-json');
    expect(res.errors).toHaveLength(0);
    expect(res.entries).toHaveLength(2);
    expect(res.entries[0].issuer).toBe('GitHub');
    expect(res.entries[0].domains).toEqual(['github.com', 'gist.github.com']);
    expect(res.entries[1].issuer).toBe('AWS Console');
    expect(res.entries[1].secret).toBe('MFRGGZDFMZTWQ2LK');
    expect(res.entries[1].domains).toEqual(['signin.aws.amazon.com']);
  });

  it('imports 1Password CSV & LastPass CSV preserving domains', () => {
    const onePassCsv = [
      'title,website,username,one-time password',
      '"Linear, Inc.",https://linear.app/login,me@co.com,"otpauth://totp/Linear:me%40co.com?secret=JBSWY3DPEHPK3PXP&issuer=Linear"',
      'NoOTP,https://example.com,user,',
    ].join('\n');

    const r1 = parseAnyImportFile(onePassCsv, '1password.csv');
    expect(r1.format).toBe('1password-csv');
    expect(r1.entries).toHaveLength(1);
    expect(r1.entries[0].issuer).toBe('Linear');
    expect(r1.entries[0].domains).toEqual(['linear.app']);

    const lastPassCsv = [
      'url,username,password,totp,extra,name,grouping,fav',
      'https://cloudflare.com/login,ops@co.io,pw,MFRGGZDFMZTWQ2LK,,Cloudflare,Work,0',
    ].join('\n');

    const r2 = parseAnyImportFile(lastPassCsv, 'lastpass.csv');
    expect(r2.format).toBe('lastpass-csv');
    expect(r2.entries).toHaveLength(1);
    expect(r2.entries[0].issuer).toBe('Cloudflare');
    expect(r2.entries[0].label).toBe('ops@co.io');
    expect(r2.entries[0].domains).toEqual(['cloudflare.com']);
  });

  it('imports Aegis & 2FAS JSON formats cleanly', () => {
    const aegis = JSON.stringify({
      db: {
        entries: [
          {
            type: 'totp',
            name: 'alice@dev.io',
            issuer: 'Stripe',
            info: { secret: 'JBSWY3DPEHPK3PXP', algo: 'SHA256', digits: 8, period: 30 },
          },
        ],
      },
    });
    const rAegis = parseAnyImportFile(aegis, 'aegis.json');
    expect(rAegis.format).toBe('aegis-json');
    expect(rAegis.entries[0].algorithm).toBe('SHA256');
    expect(rAegis.entries[0].digits).toBe(8);

    const twoFas = JSON.stringify({
      services: [
        {
          name: 'Discord',
          secret: 'MFRGGZDFMZTWQ2LK',
          otp: { account: 'gamer#1', issuer: 'Discord', digits: 6, period: 30, algorithm: 'SHA1' },
        },
      ],
    });
    const r2fas = parseAnyImportFile(twoFas, '2fas.json');
    expect(r2fas.format).toBe('2fas-json');
    expect(r2fas.entries[0].issuer).toBe('Discord');
    expect(r2fas.entries[0].label).toBe('gamer#1');
  });

  it('round-trips exports cleanly into Bitwarden JSON and 1Password CSV', () => {
    const accounts: Account[] = [
      {
        id: '1',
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
        createdAt: 1,
      },
    ];

    const bwOut = exportBitwardenJson(accounts);
    const reBw = parseAnyImportFile(bwOut, 'out.json');
    expect(reBw.entries).toHaveLength(1);
    expect(reBw.entries[0].secret).toBe('JBSWY3DPEHPK3PXP');
    expect(reBw.entries[0].domains).toEqual(['github.com']);

    const opOut = exportOnePasswordCsv(accounts);
    const reOp = parseAnyImportFile(opOut, 'out.csv');
    expect(reOp.entries).toHaveLength(1);
    expect(reOp.entries[0].secret).toBe('JBSWY3DPEHPK3PXP');
    expect(reOp.entries[0].domains).toEqual(['github.com']);
  });
});
