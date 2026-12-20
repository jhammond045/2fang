import { describe, expect, it } from 'vitest';
import { accountDedupeKey, type ParsedOtpAuth } from '../src/lib/otpauth.ts';
import { computeSafeFileSyncPlan } from '../src/lib/sync.ts';
import type { Account } from '../src/lib/types.ts';

function makeAcc(id: string, issuer: string, label: string, secret: string): Account {
  return {
    id,
    type: 'totp',
    issuer,
    label,
    secret,
    algorithm: 'SHA1',
    digits: 6,
    period: 30,
    counter: 0,
    domains: [],
    bindings: [],
    createdAt: 1,
  };
}

function makeEntry(issuer: string, label: string, secret: string): ParsedOtpAuth {
  return {
    type: 'totp',
    issuer,
    label,
    secret,
    algorithm: 'SHA1',
    digits: 6,
    period: 30,
    counter: 0,
  };
}

describe('Safe two-way file sync guardrails', () => {
  const a1 = makeAcc('1', 'GitHub', 'me', 'JBSWY3DPEHPK3PXP');
  const a2 = makeAcc('2', 'AWS', 'admin', 'MFRGGZDFMZTWQ2LK');
  const a3 = makeAcc('3', 'Stripe', 'ops', 'KRSXG5CTMVRXEZLU');

  it('refuses to delete local entries if the backup file is empty or 0-byte truncated', () => {
    const plan = computeSafeFileSyncPlan(
      [a1, a2, a3],
      [],
      [accountDedupeKey(a1), accountDedupeKey(a2), accountDedupeKey(a3)],
    );
    expect(plan.status).toBe('file_empty_or_truncated');
    expect(plan.missingFromFile).toHaveLength(3);
  });

  it('requires explicit confirmation if even ONE entry was deleted from the file', () => {
    const plan = computeSafeFileSyncPlan(
      [a1, a2, a3],
      [makeEntry('GitHub', 'me', 'JBSWY3DPEHPK3PXP'), makeEntry('AWS', 'admin', 'MFRGGZDFMZTWQ2LK')],
      [accountDedupeKey(a1), accountDedupeKey(a2), accountDedupeKey(a3)],
    );
    expect(plan.status).toBe('confirm_deletions');
    expect(plan.missingFromFile.map((a) => a.id)).toEqual(['3']);
  });

  it('flags severe truncation clearly when most entries disappear from the file', () => {
    const plan = computeSafeFileSyncPlan(
      [a1, a2, a3],
      [makeEntry('GitHub', 'me', 'JBSWY3DPEHPK3PXP')],
      [accountDedupeKey(a1), accountDedupeKey(a2), accountDedupeKey(a3)],
    );
    expect(plan.status).toBe('confirm_deletions');
    expect(plan.missingFromFile).toHaveLength(2);
    expect(plan.summary).toMatch(/truncated/i);
  });

  it('safely merges additive entries without prompting for deletion', () => {
    const plan = computeSafeFileSyncPlan(
      [a1, a2],
      [
        makeEntry('GitHub', 'me', 'JBSWY3DPEHPK3PXP'),
        makeEntry('AWS', 'admin', 'MFRGGZDFMZTWQ2LK'),
        makeEntry('Stripe', 'ops', 'KRSXG5CTMVRXEZLU'),
      ],
      [accountDedupeKey(a1), accountDedupeKey(a2)],
    );
    expect(plan.status).toBe('safe_merge');
    expect(plan.toAdd).toHaveLength(1);
    expect(plan.toAdd[0].issuer).toBe('Stripe');
    expect(plan.missingFromFile).toHaveLength(0);
  });

  it('does not treat brand-new local accounts as deletions when syncing an older file', () => {
    // Only a1 was previously synced; a2 was newly added locally; file still has a1 + new a3
    const plan = computeSafeFileSyncPlan(
      [a1, a2],
      [makeEntry('GitHub', 'me', 'JBSWY3DPEHPK3PXP'), makeEntry('Stripe', 'ops', 'KRSXG5CTMVRXEZLU')],
      [accountDedupeKey(a1)],
    );
    expect(plan.status).toBe('safe_merge');
    expect(plan.toAdd).toHaveLength(1);
    expect(plan.missingFromFile).toHaveLength(0);
  });
});
