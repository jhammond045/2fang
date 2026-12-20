import { getRegistrableDomain, normalizeHost } from './domain.ts';
import { normalizeBase32 } from './otp.ts';
import { parseAnyOtpAuthUri } from './otpauth.ts';
import type { Account, ExternalProvider } from './types.ts';

export interface ExternalLoginItem {
  provider: ExternalProvider;
  id: string;
  name: string;
  username: string;
  uris: string[];
  hasTotp: boolean;
  /** Optional totp string (otpauth:// or Base32) when provider returns it */
  totp?: string;
  /** ISO date string of last revision/use (used as tie-breaker: most recent wins!) */
  revisionDate?: string;
}

export interface CorrelationCandidate {
  item: ExternalLoginItem;
  score: number;
  reason: string;
  sameSecretAlready: boolean;
  hasDifferentTotp: boolean;
}

export interface AccountCorrelation {
  account: Account;
  candidates: CorrelationCandidate[];
  recommendedItemId: string | 'create_new' | 'skip';
  alreadySynced: boolean;
}

function extractSecretFromTotp(totp?: string): string | null {
  if (!totp) return null;
  try {
    if (totp.toLowerCase().startsWith('otpauth://')) {
      const [parsed] = parseAnyOtpAuthUri(totp);
      return normalizeBase32(parsed.secret);
    }
    return normalizeBase32(totp);
  } catch {
    return null;
  }
}

function normalizeToken(str: string): string {
  return str.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/**
 * Correlate each local 2fang account to the best-matching external password manager login item
 * (e.g. Bitwarden or 1Password).
 *
 * Scoring prioritizes:
 * 1. Exact matching secret already stored (marks alreadySynced!)
 * 2. Exact hostname match + matching username/label
 * 3. Registrable domain match (eTLD+1)
 * 4. Issuer / login name similarity
 * 5. Most recently updated/used login item tie-breaker (revisionDate)!
 */
export function correlateAccountsToExternalLogins(
  localAccounts: Account[],
  externalLogins: ExternalLoginItem[],
): AccountCorrelation[] {
  return localAccounts.map((account) => {
    const accSecret = account.secret ? normalizeBase32(account.secret) : '';
    const accHosts = new Set(account.domains.map((d) => normalizeHost(d)).filter(Boolean));
    const accRegDomains = new Set(Array.from(accHosts).map((h) => getRegistrableDomain(h)));
    const accLabelNorm = account.label.trim().toLowerCase();
    const accIssuerNorm = normalizeToken(account.issuer);

    const candidates: CorrelationCandidate[] = [];

    for (const item of externalLogins) {
      const itemSecret = extractSecretFromTotp(item.totp);
      const sameSecretAlready = Boolean(accSecret && itemSecret && accSecret === itemSecret);
      const hasDifferentTotp = Boolean(item.hasTotp && !sameSecretAlready);

      // If explicitly linked via externalRef, instant top match
      if (account.externalRef?.itemId === item.id) {
        candidates.push({
          item,
          score: 1000,
          reason: 'Linked item',
          sameSecretAlready: sameSecretAlready || !accSecret,
          hasDifferentTotp: false,
        });
        continue;
      }

      if (sameSecretAlready) {
        candidates.push({
          item,
          score: 950,
          reason: 'Identical OTP already stored',
          sameSecretAlready: true,
          hasDifferentTotp: false,
        });
        continue;
      }

      let score = 0;
      const reasons: string[] = [];

      const itemHosts = item.uris.map((u) => normalizeHost(u)).filter(Boolean);
      const itemRegDomains = itemHosts.map((h) => getRegistrableDomain(h));

      // 1. Domain matching
      const exactHostHit = itemHosts.some((h) => accHosts.has(h));
      const regDomainHit = itemRegDomains.some((d) => accRegDomains.has(d));
      if (exactHostHit) {
        score += 140;
        reasons.push('Exact site match');
      } else if (regDomainHit) {
        score += 100;
        reasons.push('Domain match');
      }

      // 2. Username / label matching
      const itemUser = item.username.trim().toLowerCase();
      if (accLabelNorm && itemUser) {
        if (accLabelNorm === itemUser) {
          score += 90;
          reasons.push('Exact username');
        } else if (
          accLabelNorm.includes(itemUser) ||
          itemUser.includes(accLabelNorm) ||
          accLabelNorm.split('@')[0] === itemUser.split('@')[0]
        ) {
          score += 45;
          reasons.push('Similar username');
        }
      }

      // 3. Issuer / Item Name matching
      const itemNameNorm = normalizeToken(item.name);
      if (accIssuerNorm.length >= 3 && itemNameNorm.length >= 3) {
        if (accIssuerNorm === itemNameNorm) {
          score += 75;
          reasons.push('Exact name');
        } else if (itemNameNorm.includes(accIssuerNorm) || accIssuerNorm.includes(itemNameNorm)) {
          score += 40;
          reasons.push('Name match');
        }
      }

      // Also check issuer matching external login's domain label (e.g. issuer "GitHub" vs uri "github.com")
      if (!exactHostHit && !regDomainHit && accIssuerNorm.length >= 3) {
        const domainBaseHit = itemRegDomains.some(
          (d) => normalizeToken(d.split('.')[0]) === accIssuerNorm,
        );
        if (domainBaseHit) {
          score += 80;
          reasons.push('Issuer matches site');
        }
      }

      if (score > 0) {
        candidates.push({
          item,
          score,
          reason: reasons.join(' · '),
          sameSecretAlready: false,
          hasDifferentTotp,
        });
      }
    }

    // Sort by score descending, then MOST RECENT revisionDate descending as tie-breaker!
    candidates.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      const timeA = a.item.revisionDate ? Date.parse(a.item.revisionDate) || 0 : 0;
      const timeB = b.item.revisionDate ? Date.parse(b.item.revisionDate) || 0 : 0;
      return timeB - timeA;
    });

    const top = candidates[0];
    const alreadySynced = Boolean(top?.sameSecretAlready);
    let recommendedItemId: string | 'create_new' | 'skip' = 'create_new';

    if (alreadySynced) {
      recommendedItemId = 'skip';
    } else if (top && top.score >= 70 && !top.hasDifferentTotp) {
      recommendedItemId = top.item.id;
    } else if (top && top.score >= 120) {
      // Strong match even if it has an existing TOTP — pre-select it, UI will warn before overwrite
      recommendedItemId = top.item.id;
    }

    return {
      account,
      candidates: candidates.slice(0, 8),
      recommendedItemId,
      alreadySynced,
    };
  });
}
