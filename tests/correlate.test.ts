import { describe, expect, it } from 'vitest';
import {
  correlateAccountsToExternalLogins,
  type ExternalLoginItem,
} from '../src/lib/correlate.ts';
import type { Account } from '../src/lib/types.ts';

describe('Bitwarden / 1Password login correlation', () => {
  const localAccounts: Account[] = [
    {
      id: 'loc-1',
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
    {
      id: 'loc-2',
      type: 'totp',
      issuer: 'Oracle',
      label: 'admin@corp.com',
      secret: 'MFRGGZDFMZTWQ2LK',
      algorithm: 'SHA1',
      digits: 6,
      period: 30,
      counter: 0,
      domains: ['idcs-abc.identity.oraclecloud.com'],
      bindings: [],
      createdAt: 2,
    },
    {
      id: 'loc-3',
      type: 'totp',
      issuer: 'AlreadySynced',
      label: 'me',
      secret: 'KRSXG5CTMVRXEZLU',
      algorithm: 'SHA1',
      digits: 6,
      period: 30,
      counter: 0,
      domains: ['synced.example.com'],
      bindings: [],
      createdAt: 3,
    },
  ];

  const bwLogins: ExternalLoginItem[] = [
    {
      provider: 'bitwarden',
      id: 'bw-gh-old',
      name: 'GitHub',
      username: 'jhammond045',
      uris: ['https://github.com/login'],
      hasTotp: false,
      revisionDate: '2024-01-10T12:00:00Z',
    },
    {
      provider: 'bitwarden',
      id: 'bw-gh-recent',
      name: 'GitHub',
      username: 'jhammond045',
      uris: ['https://github.com/login'],
      hasTotp: false,
      revisionDate: '2026-11-15T12:00:00Z',
    },
    {
      provider: 'bitwarden',
      id: 'bw-ora',
      name: 'Oracle Cloud',
      username: 'admin@corp.com',
      uris: ['https://login.oraclecloud.com'],
      hasTotp: true,
      totp: 'DIFFERENTSECRET2',
      revisionDate: '2026-09-01T00:00:00Z',
    },
    {
      provider: 'bitwarden',
      id: 'bw-synced',
      name: 'AlreadySynced',
      username: 'me',
      uris: ['https://synced.example.com'],
      hasTotp: true,
      totp: 'otpauth://totp/AlreadySynced:me?secret=KRSXG5CTMVRXEZLU',
      revisionDate: '2026-10-01T00:00:00Z',
    },
  ];

  it('prefers the most recently revised login on ties, flags existing different OTPs, and skips identical secrets', () => {
    const results = correlateAccountsToExternalLogins(localAccounts, bwLogins);

    // 1. GitHub: tie between old and recent -> MOST RECENT wins!
    expect(results[0].recommendedItemId).toBe('bw-gh-recent');
    expect(results[0].candidates[0].item.id).toBe('bw-gh-recent');
    expect(results[0].candidates[1].item.id).toBe('bw-gh-old');

    // 2. Oracle: registrable domain + exact username match, flags existing different OTP for overwrite check
    expect(results[1].recommendedItemId).toBe('bw-ora');
    expect(results[1].candidates[0].hasDifferentTotp).toBe(true);

    // 3. AlreadySynced: identical secret already in Bitwarden -> alreadySynced = true & skip
    expect(results[2].alreadySynced).toBe(true);
    expect(results[2].recommendedItemId).toBe('skip');
  });
});
