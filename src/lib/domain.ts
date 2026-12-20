import type { Account, FieldBinding } from './types.ts';

// Common multi-part public suffixes for accurate registrable domain matching without a 100KB PSL bundle
const TWO_PART_SUFFIXES = new Set([
  'co.uk',
  'org.uk',
  'gov.uk',
  'ac.uk',
  'com.au',
  'net.au',
  'org.au',
  'co.nz',
  'co.jp',
  'ne.jp',
  'or.jp',
  'com.br',
  'com.mx',
  'com.cn',
  'com.sg',
  'com.hk',
  'com.tw',
  'co.kr',
  'co.in',
  'co.za',
  'co.il',
  'com.tr',
  'com.ar',
  'com.pl',
]);

/**
 * Normalize a raw hostname or URL string into a lowercase hostname without leading "www.".
 */
export function normalizeHost(input: string): string {
  let host = input.trim().toLowerCase();
  if (!host) return '';

  if (host.includes('://')) {
    try {
      host = new URL(host).hostname.toLowerCase();
    } catch {
      return '';
    }
  } else {
    // Strip path/port if someone typed "github.com/login" or "localhost:3000"
    host = host.split('/')[0].split(':')[0];
  }

  host = host.replace(/^\.+|\.+$/g, '');
  if (host.startsWith('www.')) {
    host = host.slice(4);
  }
  return host;
}

/**
 * Extract the registrable domain (eTLD+1) from a normalized hostname.
 * E.g. "auth.signin.github.com" -> "github.com", "app.example.co.uk" -> "example.co.uk".
 */
export function getRegistrableDomain(rawHost: string): string {
  const host = normalizeHost(rawHost);
  if (!host) return '';

  // IPv4, IPv6, or localhost
  if (
    host === 'localhost' ||
    /^\d{1,3}(\.\d{1,3}){3}$/.test(host) ||
    host.includes(':')
  ) {
    return host;
  }

  const parts = host.split('.');
  if (parts.length <= 2) return host;

  const lastTwo = parts.slice(-2).join('.');
  if (TWO_PART_SUFFIXES.has(lastTwo) && parts.length >= 3) {
    return parts.slice(-3).join('.');
  }
  return lastTwo;
}

/**
 * Extract normalized host and pathname from a URL string.
 * Returns null for non-http(s) URLs (like chrome:// or about:blank).
 */
export function parseWebUrl(url: string | undefined): { host: string; pathname: string } | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    const host = normalizeHost(parsed.hostname);
    if (!host) return null;
    return {
      host,
      pathname: normalizePathname(parsed.pathname),
    };
  } catch {
    return null;
  }
}

/**
 * Normalize a pathname for binding matching (strip trailing slashes, collapse numeric/UUID path segments).
 */
export function normalizePathname(pathname: string): string {
  const cleaned = pathname.replace(/\/+$/, '') || '/';
  return cleaned
    .split('/')
    .map((seg) => {
      if (!seg) return '';
      if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(seg)) {
        return ':uuid';
      }
      if (/^\d{4,}$/.test(seg)) {
        return ':id';
      }
      return seg;
    })
    .join('/') || '/';
}

/**
 * Check if two hostnames belong to the same site.
 */
export function hostsMatch(a: string, b: string): boolean {
  const hostA = normalizeHost(a);
  const hostB = normalizeHost(b);
  if (!hostA || !hostB) return false;
  if (hostA === hostB) return true;
  return getRegistrableDomain(hostA) === getRegistrableDomain(hostB);
}

/**
 * Score how well a binding matches the current host and pathname.
 */
export function scoreBindingForPage(
  binding: FieldBinding,
  pageHost: string,
  pagePathname: string,
): number {
  const normHost = normalizeHost(pageHost);
  const bindHost = normalizeHost(binding.host);
  if (!normHost || !bindHost) return 0;

  let score = 0;
  if (normHost === bindHost) {
    score += 100;
  } else if (getRegistrableDomain(normHost) === getRegistrableDomain(bindHost)) {
    score += 70;
  } else {
    return 0;
  }

  const normPath = normalizePathname(pagePathname);
  if (binding.pathPattern === normPath) {
    score += 35;
  } else if (
    binding.pathPattern !== '/' &&
    normPath.startsWith(binding.pathPattern)
  ) {
    score += 15;
  }

  return score;
}

/**
 * Score how well an account matches the current page URL.
 * Returns 0 if unrelated.
 */
export function scoreAccountForPage(
  account: Account,
  pageHost: string,
  pagePathname = '/',
): { score: number; bestBinding?: FieldBinding } {
  const normHost = normalizeHost(pageHost);
  if (!normHost) return { score: 0 };

  const pageDomain = getRegistrableDomain(normHost);
  let score = 0;
  let bestBinding: FieldBinding | undefined;
  let bestBindingScore = 0;

  // 1. Check learned DOM bindings first (strongest signal!)
  for (const binding of account.bindings) {
    const bScore = scoreBindingForPage(binding, normHost, pagePathname);
    if (bScore > bestBindingScore) {
      bestBindingScore = bScore;
      bestBinding = binding;
    }
  }
  if (bestBindingScore > 0) {
    score = Math.max(score, 200 + bestBindingScore);
  }

  // 2. Check remembered domains
  for (const rawDomain of account.domains) {
    const dHost = normalizeHost(rawDomain);
    if (!dHost) continue;
    if (dHost === normHost) {
      score = Math.max(score, 150);
    } else if (getRegistrableDomain(dHost) === pageDomain) {
      score = Math.max(score, 120);
    }
  }

  // 3. Soft fallback: issuer name matches the primary domain label (e.g., issuer "GitHub" on "github.com")
  if (score === 0 && account.issuer) {
    const cleanIssuer = account.issuer.toLowerCase().replace(/[^a-z0-9]/g, '');
    const domainBase = pageDomain.split('.')[0].replace(/[^a-z0-9]/g, '');
    if (cleanIssuer.length >= 3 && domainBase.length >= 3) {
      if (cleanIssuer === domainBase) {
        score = 60;
      } else if (
        (cleanIssuer.includes(domainBase) || domainBase.includes(cleanIssuer)) &&
        Math.min(cleanIssuer.length, domainBase.length) >= 4
      ) {
        score = 40;
      }
    }
  }

  return { score, bestBinding };
}
