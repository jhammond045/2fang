import { describe, expect, it } from 'vitest';
import {
  getRegistrableDomain,
  hostsMatch,
  normalizeHost,
  normalizePathname,
  scoreAccountForPage,
} from '../src/lib/domain.ts';
import type { Account } from '../src/lib/types.ts';

const baseAccount: Account = {
  id: 'acc-1',
  type: 'totp',
  issuer: 'GitHub',
  label: 'octocat',
  secret: 'JBSWY3DPEHPK3PXP',
  algorithm: 'SHA1',
  digits: 6,
  period: 30,
  counter: 0,
  domains: ['github.com'],
  bindings: [
    {
      id: 'b-1',
      host: 'github.com',
      pathPattern: '/sessions/two-factor/app',
      selector: '#app_totp',
      inputKind: 'single',
      attributes: { tagName: 'input', id: 'app_totp', name: 'app_otp' },
      autoFill: true,
      createdAt: 1,
      lastUsedAt: 1,
    },
  ],
  createdAt: 1,
};

describe('Domain normalization and matching', () => {
  it('normalizes URLs, ports, and www prefix', () => {
    expect(normalizeHost('https://WWW.GitHub.com:443/login')).toBe('github.com');
    expect(normalizeHost('auth.example.co.uk/2fa')).toBe('auth.example.co.uk');
    expect(normalizeHost('localhost:5173')).toBe('localhost');
  });

  it('extracts registrable domains including two-part TLDs', () => {
    expect(getRegistrableDomain('signin.aws.amazon.com')).toBe('amazon.com');
    expect(getRegistrableDomain('login.bank.co.uk')).toBe('bank.co.uk');
    expect(getRegistrableDomain('127.0.0.1')).toBe('127.0.0.1');
  });

  it('matches subdomains under the same registrable domain', () => {
    expect(hostsMatch('auth.github.com', 'github.com')).toBe(true);
    expect(hostsMatch('github.com', 'gitlab.com')).toBe(false);
  });

  it('normalizes UUID and numeric IDs out of path patterns', () => {
    expect(
      normalizePathname('/users/123456/verify/550e8400-e29b-41d4-a716-446655440000/'),
    ).toBe('/users/:id/verify/:uuid');
  });

  it('ranks exact bound host+path higher than generic subdomain or issuer match', () => {
    const exact = scoreAccountForPage(baseAccount, 'github.com', '/sessions/two-factor/app');
    const otherPath = scoreAccountForPage(baseAccount, 'github.com', '/login');
    const subDomain = scoreAccountForPage(baseAccount, 'gist.github.com', '/login');
    const unrelated = scoreAccountForPage(baseAccount, 'stripe.com', '/login');

    expect(exact.score).toBeGreaterThan(otherPath.score);
    expect(otherPath.score).toBeGreaterThan(subDomain.score);
    expect(exact.bestBinding?.id).toBe('b-1');
    expect(unrelated.score).toBe(0);
  });
});
