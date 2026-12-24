import {
  createEncryptedVault,
  decryptVaultWithDekBase64,
  encryptAccountsWithDekBase64,
  recoverVaultWithRecoveryKey,
  unlockVaultWithPasscode,
} from './crypto.ts';
import { parseAnyImportFile, type ImportFormat } from './importers.ts';
import { normalizeHost, scoreAccountForPage } from './domain.ts';
import { normalizeBase32 } from './otp.ts';
import { accountDedupeKey, parseOtpAuthTxt, type ParsedOtpAuth } from './otpauth.ts';
import type {
  Account,
  ExcludedField,
  ExternalVaultRef,
  FieldBinding,
  RecentCopy,
  Settings,
  StorageSchema,
  VaultStatus,
} from './types.ts';

const STORAGE_KEY = 'twofang_v1';
const SESSION_DEK_KEY = 'twofang_session_dek_v1';

interface SessionKeyState {
  dekBase64: string;
  unlockedAt: number;
  lastActivityAt: number;
}

export const DEFAULT_SETTINGS: Settings = {
  autoFillByDefault: true,
  showInlineBadge: true,
  hidePillWhenFilled: true,
  autoLearnOnPaste: true,
  agentMode: false,
  autoLockMinutes: 60,
  onboardingCompleted: false,
  changesSinceBackup: 0,
};

function generateId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `id_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

async function loadRawStorage(): Promise<StorageSchema> {
  const result = await chrome.storage.local.get(STORAGE_KEY);
  const raw = result[STORAGE_KEY] as Partial<StorageSchema> | undefined;
  if (!raw) {
    return {
      accounts: [],
      excludedFields: [],
      settings: { ...DEFAULT_SETTINGS },
    };
  }
  return {
    accounts: Array.isArray(raw.accounts) ? raw.accounts : [],
    encryptedVault: raw.encryptedVault,
    excludedFields: Array.isArray(raw.excludedFields) ? raw.excludedFields : [],
    settings: {
      ...DEFAULT_SETTINGS,
      ...(raw.settings ?? {}),
    },
    recentCopy: raw.recentCopy,
  };
}

async function saveRawStorage(data: StorageSchema): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_KEY]: data });
}

async function getSessionDek(autoLockMinutes: number): Promise<string | null> {
  if (!chrome.storage?.session) return null;
  const res = await chrome.storage.session.get(SESSION_DEK_KEY);
  const state = res[SESSION_DEK_KEY] as SessionKeyState | undefined;
  if (!state?.dekBase64) return null;

  if (autoLockMinutes > 0) {
    const elapsedMs = Date.now() - state.lastActivityAt;
    if (elapsedMs > autoLockMinutes * 60_000) {
      await chrome.storage.session.remove(SESSION_DEK_KEY);
      return null;
    }
  }

  // Refresh activity timestamp quietly
  await chrome.storage.session.set({
    [SESSION_DEK_KEY]: { ...state, lastActivityAt: Date.now() },
  });
  return state.dekBase64;
}

async function setSessionDek(dekBase64: string): Promise<void> {
  if (!chrome.storage?.session) return;
  const now = Date.now();
  await chrome.storage.session.set({
    [SESSION_DEK_KEY]: {
      dekBase64,
      unlockedAt: now,
      lastActivityAt: now,
    } satisfies SessionKeyState,
  });
}

export async function lockVault(): Promise<void> {
  if (chrome.storage?.session) {
    await chrome.storage.session.remove(SESSION_DEK_KEY);
  }
}

export async function getVaultStatus(): Promise<VaultStatus> {
  const raw = await loadRawStorage();
  if (!raw.encryptedVault) {
    return {
      encrypted: false,
      locked: false,
      hasRecoveryKey: false,
      autoLockMinutes: raw.settings.autoLockMinutes,
    };
  }
  const dek = await getSessionDek(raw.settings.autoLockMinutes);
  return {
    encrypted: true,
    locked: !dek,
    hasRecoveryKey: Boolean(raw.encryptedVault.recoveryWrap),
    autoLockMinutes: raw.settings.autoLockMinutes,
  };
}

/**
 * Enable AES-256-GCM passcode encryption on the vault.
 */
export async function enableVaultPasscode(
  passcode: string,
  generateRecovery = true,
): Promise<{ recoveryKey?: string }> {
  const raw = await loadRawStorage();
  if (raw.encryptedVault) {
    throw new Error('Vault is already encrypted');
  }
  const { vault, dekBase64, recoveryKey } = await createEncryptedVault(
    raw.accounts,
    passcode,
    { generateRecovery },
  );
  raw.encryptedVault = vault;
  raw.accounts = []; // Wipe plaintext accounts from disk!
  await saveRawStorage(raw);
  await setSessionDek(dekBase64);
  return { recoveryKey };
}

/**
 * Unlock an encrypted vault using passcode; caches DEK in chrome.storage.session (RAM only).
 */
export async function unlockVault(passcode: string): Promise<Account[]> {
  const raw = await loadRawStorage();
  if (!raw.encryptedVault) {
    return raw.accounts;
  }
  const { accounts, dekBase64 } = await unlockVaultWithPasscode(raw.encryptedVault, passcode);
  await setSessionDek(dekBase64);
  return accounts;
}

/**
 * Recover an encrypted vault using the Recovery Key and set a new passcode.
 */
export async function recoverVault(
  recoveryKey: string,
  newPasscode: string,
): Promise<Account[]> {
  const raw = await loadRawStorage();
  if (!raw.encryptedVault) {
    throw new Error('Vault is not encrypted');
  }
  const { vault, accounts, dekBase64 } = await recoverVaultWithRecoveryKey(
    raw.encryptedVault,
    recoveryKey,
    newPasscode,
  );
  raw.encryptedVault = vault;
  await saveRawStorage(raw);
  await setSessionDek(dekBase64);
  return accounts;
}

/**
 * Disable vault encryption (requires current passcode for confirmation) and return to instant mode.
 */
export async function disableVaultPasscode(currentPasscode: string): Promise<void> {
  const raw = await loadRawStorage();
  if (!raw.encryptedVault) return;
  const { accounts } = await unlockVaultWithPasscode(raw.encryptedVault, currentPasscode);
  raw.accounts = accounts;
  delete raw.encryptedVault;
  await saveRawStorage(raw);
  await lockVault();
}

/**
 * Internal helper: read unlocked accounts (returns null if locked).
 */
async function readAccountsContext(): Promise<{
  raw: StorageSchema;
  accounts: Account[];
  dekBase64?: string;
  locked: boolean;
}> {
  const raw = await loadRawStorage();
  if (!raw.encryptedVault) {
    return { raw, accounts: raw.accounts, locked: false };
  }
  const dekBase64 = await getSessionDek(raw.settings.autoLockMinutes);
  if (!dekBase64) {
    return { raw, accounts: [], locked: true };
  }
  try {
    const accounts = await decryptVaultWithDekBase64(raw.encryptedVault, dekBase64);
    return { raw, accounts, dekBase64, locked: false };
  } catch {
    await lockVault();
    return { raw, accounts: [], locked: true };
  }
}

async function persistAccountsContext(
  raw: StorageSchema,
  accounts: Account[],
  dekBase64?: string,
): Promise<void> {
  if (raw.encryptedVault) {
    if (!dekBase64) throw new Error('Vault is locked');
    const { iv, ciphertext } = await encryptAccountsWithDekBase64(accounts, dekBase64);
    raw.encryptedVault = {
      ...raw.encryptedVault,
      iv,
      ciphertext,
      updatedAt: Date.now(),
    };
    raw.accounts = [];
  } else {
    raw.accounts = accounts;
  }
  await saveRawStorage(raw);
}

export async function getAccounts(): Promise<Account[]> {
  const ctx = await readAccountsContext();
  if (ctx.locked) return [];
  return ctx.accounts;
}

export async function getSettings(): Promise<Settings> {
  const raw = await loadRawStorage();
  return raw.settings;
}

export async function updateSettings(patch: Partial<Settings>): Promise<Settings> {
  const raw = await loadRawStorage();
  raw.settings = { ...raw.settings, ...patch };
  await saveRawStorage(raw);
  return raw.settings;
}

export interface AddAccountInput {
  type: Account['type'];
  issuer: string;
  label: string;
  secret: string;
  algorithm?: Account['algorithm'];
  digits?: number;
  period?: number;
  counter?: number;
  domain?: string;
  domains?: string[];
  externalRef?: ExternalVaultRef;
}

export async function addAccount(
  input: AddAccountInput,
): Promise<{ account: Account; duplicate: boolean }> {
  const ctx = await readAccountsContext();
  if (ctx.locked) throw new Error('Unlock 2fang vault first');

  const normalizedSecret = input.secret ? normalizeBase32(input.secret) : '';
  const allDomains = Array.from(
    new Set(
      [...(input.domains ?? []), ...(input.domain ? [input.domain] : [])]
        .map((d) => normalizeHost(d))
        .filter(Boolean),
    ),
  );

  const existing = input.externalRef
    ? ctx.accounts.find(
        (acc) =>
          acc.externalRef?.provider === input.externalRef?.provider &&
          acc.externalRef?.itemId === input.externalRef?.itemId,
      )
    : undefined;

  const key = normalizedSecret
    ? accountDedupeKey({
        type: input.type,
        secret: normalizedSecret,
        issuer: input.issuer,
        label: input.label,
      })
    : '';

  const dup = existing ?? (key ? ctx.accounts.find((acc) => acc.secret && accountDedupeKey(acc) === key) : undefined);

  if (dup) {
    let changed = false;
    for (const d of allDomains) {
      if (!dup.domains.includes(d)) {
        dup.domains.push(d);
        changed = true;
      }
    }
    if (input.externalRef && !dup.externalRef) {
      dup.externalRef = input.externalRef;
      changed = true;
    }
    if (changed) {
      await persistAccountsContext(ctx.raw, ctx.accounts, ctx.dekBase64);
    }
    return { account: dup, duplicate: true };
  }

  const account: Account = {
    id: generateId(),
    type: input.type,
    issuer: input.issuer.trim(),
    label: input.label.trim() || input.issuer.trim() || 'Account',
    secret: normalizedSecret,
    algorithm: input.algorithm ?? 'SHA1',
    digits: input.digits ?? 6,
    period: input.period ?? 30,
    counter: input.counter ?? 0,
    domains: allDomains,
    bindings: [],
    externalRef: input.externalRef,
    createdAt: Date.now(),
  };

  ctx.accounts.unshift(account);
  ctx.raw.settings.changesSinceBackup = (ctx.raw.settings.changesSinceBackup ?? 0) + 1;
  await persistAccountsContext(ctx.raw, ctx.accounts, ctx.dekBase64);
  return { account, duplicate: false };
}

export async function addAccountsBatch(
  items: AddAccountInput[],
): Promise<{ imported: Account[]; skippedDuplicates: number }> {
  const ctx = await readAccountsContext();
  if (ctx.locked) throw new Error('Unlock 2fang vault first');

  const existingKeys = new Set(ctx.accounts.map((acc) => accountDedupeKey(acc)));
  const imported: Account[] = [];
  let skippedDuplicates = 0;

  for (const input of items) {
    const normalizedSecret = input.secret ? normalizeBase32(input.secret) : '';
    const extDup = input.externalRef
      ? ctx.accounts.find(
          (acc) =>
            acc.externalRef?.provider === input.externalRef?.provider &&
            acc.externalRef?.itemId === input.externalRef?.itemId,
        )
      : undefined;
    if (extDup) {
      skippedDuplicates += 1;
      continue;
    }
    const key = normalizedSecret
      ? accountDedupeKey({
          type: input.type,
          secret: normalizedSecret,
          issuer: input.issuer,
          label: input.label,
        })
      : '';
    if (key && existingKeys.has(key)) {
      skippedDuplicates += 1;
      continue;
    }
    if (key) existingKeys.add(key);
    const allDomains = Array.from(
      new Set(
        [...(input.domains ?? []), ...(input.domain ? [input.domain] : [])]
          .map((d) => normalizeHost(d))
          .filter(Boolean),
      ),
    );
    const account: Account = {
      id: generateId(),
      type: input.type,
      issuer: input.issuer.trim(),
      label: input.label.trim() || input.issuer.trim() || 'Account',
      secret: normalizedSecret,
      algorithm: input.algorithm ?? 'SHA1',
      digits: input.digits ?? 6,
      period: input.period ?? 30,
      counter: input.counter ?? 0,
      domains: allDomains,
      bindings: [],
      externalRef: input.externalRef,
      createdAt: Date.now(),
    };
    imported.push(account);
  }

  if (imported.length > 0) {
    ctx.accounts = [...imported, ...ctx.accounts];
    ctx.raw.settings.changesSinceBackup =
      (ctx.raw.settings.changesSinceBackup ?? 0) + imported.length;
    await persistAccountsContext(ctx.raw, ctx.accounts, ctx.dekBase64);
  }

  return { imported, skippedDuplicates };
}

export async function recordBackupCompleted(syncedKeys?: string[]): Promise<Settings> {
  return updateSettings({
    lastBackupAt: Date.now(),
    changesSinceBackup: 0,
    ...(syncedKeys ? { lastSyncedFileKeys: syncedKeys } : {}),
  });
}

export async function linkAccountToExternalRef(
  accountId: string,
  externalRef: ExternalVaultRef,
): Promise<Account | null> {
  const ctx = await readAccountsContext();
  if (ctx.locked) return null;
  const account = ctx.accounts.find((a) => a.id === accountId);
  if (!account) return null;
  account.externalRef = externalRef;
  await persistAccountsContext(ctx.raw, ctx.accounts, ctx.dekBase64);
  return account;
}

export async function deleteAccountsByIds(accountIds: string[]): Promise<number> {
  const ctx = await readAccountsContext();
  if (ctx.locked) throw new Error('Unlock 2fang vault first');
  const idSet = new Set(accountIds);
  const before = ctx.accounts.length;
  ctx.accounts = ctx.accounts.filter((a) => !idSet.has(a.id));
  const removed = before - ctx.accounts.length;
  if (removed > 0) {
    await persistAccountsContext(ctx.raw, ctx.accounts, ctx.dekBase64);
  }
  return removed;
}

export async function updateAccount(
  accountId: string,
  patch: Partial<Pick<Account, 'issuer' | 'label' | 'domains' | 'counter'>>,
): Promise<Account | null> {
  const ctx = await readAccountsContext();
  if (ctx.locked) throw new Error('Unlock 2fang vault first');

  const account = ctx.accounts.find((a) => a.id === accountId);
  if (!account) return null;

  if (patch.issuer !== undefined) account.issuer = patch.issuer.trim();
  if (patch.label !== undefined) account.label = patch.label.trim() || 'Account';
  if (patch.counter !== undefined) account.counter = patch.counter;
  if (patch.domains !== undefined) {
    account.domains = Array.from(
      new Set(patch.domains.map((d) => normalizeHost(d)).filter(Boolean)),
    );
  }

  await persistAccountsContext(ctx.raw, ctx.accounts, ctx.dekBase64);
  return account;
}

export async function deleteAccount(accountId: string): Promise<boolean> {
  const ctx = await readAccountsContext();
  if (ctx.locked) throw new Error('Unlock 2fang vault first');

  const before = ctx.accounts.length;
  ctx.accounts = ctx.accounts.filter((a) => a.id !== accountId);
  if (ctx.accounts.length === before) return false;
  await persistAccountsContext(ctx.raw, ctx.accounts, ctx.dekBase64);
  return true;
}

export async function incrementHotpCounter(accountId: string): Promise<Account | null> {
  const ctx = await readAccountsContext();
  if (ctx.locked) return null;

  const account = ctx.accounts.find((a) => a.id === accountId);
  if (!account || account.type !== 'hotp') return null;
  account.counter += 1;
  account.lastUsedAt = Date.now();
  await persistAccountsContext(ctx.raw, ctx.accounts, ctx.dekBase64);
  return account;
}

export async function markAccountUsed(accountId: string, host?: string): Promise<void> {
  const ctx = await readAccountsContext();
  if (ctx.locked) return;

  const account = ctx.accounts.find((a) => a.id === accountId);
  if (!account) return;
  account.lastUsedAt = Date.now();
  if (host) {
    const norm = normalizeHost(host);
    if (norm && !account.domains.includes(norm)) {
      account.domains.push(norm);
    }
  }
  await persistAccountsContext(ctx.raw, ctx.accounts, ctx.dekBase64);
}

/**
 * Remember a DOM element binding for an account on a site.
 * Also removes any matching exclusion if the user explicitly picked this field.
 */
export async function saveFieldBinding(
  accountId: string,
  binding: FieldBinding,
): Promise<Account | null> {
  const ctx = await readAccountsContext();
  if (ctx.locked) return null;

  const account = ctx.accounts.find((a) => a.id === accountId);
  if (!account) return null;

  const normHost = normalizeHost(binding.host);
  if (normHost && !account.domains.includes(normHost)) {
    account.domains.push(normHost);
  }

  // If user explicitly bound this field, remove matching exclusion on this host+selector
  ctx.raw.excludedFields = ctx.raw.excludedFields.filter(
    (ex) => !(normalizeHost(ex.host) === normHost && ex.selector === binding.selector),
  );

  const existingIdx = account.bindings.findIndex(
    (b) => normalizeHost(b.host) === normHost && b.selector === binding.selector,
  );

  if (existingIdx !== -1) {
    account.bindings[existingIdx] = {
      ...account.bindings[existingIdx],
      ...binding,
      id: account.bindings[existingIdx].id,
      createdAt: account.bindings[existingIdx].createdAt,
      lastUsedAt: Date.now(),
    };
  } else {
    account.bindings.unshift({
      ...binding,
      host: normHost,
      lastUsedAt: Date.now(),
    });
  }

  account.lastUsedAt = Date.now();
  await persistAccountsContext(ctx.raw, ctx.accounts, ctx.dekBase64);
  return account;
}

export async function setBindingAutoFill(
  accountId: string,
  bindingId: string,
  autoFill: boolean,
): Promise<boolean> {
  const ctx = await readAccountsContext();
  if (ctx.locked) return false;

  const account = ctx.accounts.find((a) => a.id === accountId);
  if (!account) return false;
  const binding = account.bindings.find((b) => b.id === bindingId);
  if (!binding) return false;
  binding.autoFill = autoFill;
  await persistAccountsContext(ctx.raw, ctx.accounts, ctx.dekBase64);
  return true;
}

export async function removeFieldBinding(accountId: string, bindingId: string): Promise<boolean> {
  const ctx = await readAccountsContext();
  if (ctx.locked) return false;

  const account = ctx.accounts.find((a) => a.id === accountId);
  if (!account) return false;
  const before = account.bindings.length;
  account.bindings = account.bindings.filter((b) => b.id !== bindingId);
  if (account.bindings.length === before) return false;
  await persistAccountsContext(ctx.raw, ctx.accounts, ctx.dekBase64);
  return true;
}

// --- Excluded Fields Management ---

export async function getExcludedFields(host?: string): Promise<ExcludedField[]> {
  const raw = await loadRawStorage();
  if (!host) return raw.excludedFields;
  const norm = normalizeHost(host);
  return raw.excludedFields.filter((f) => normalizeHost(f.host) === norm);
}

export async function addExcludedField(
  input: Omit<ExcludedField, 'id' | 'createdAt'>,
): Promise<ExcludedField> {
  const raw = await loadRawStorage();
  const normHost = normalizeHost(input.host);

  const existing = raw.excludedFields.find(
    (f) => normalizeHost(f.host) === normHost && f.selector === input.selector,
  );
  if (existing) return existing;

  const created: ExcludedField = {
    ...input,
    id: generateId(),
    host: normHost,
    createdAt: Date.now(),
  };

  raw.excludedFields.unshift(created);
  await saveRawStorage(raw);
  return created;
}

export async function removeExcludedField(excludedId: string): Promise<boolean> {
  const raw = await loadRawStorage();
  const before = raw.excludedFields.length;
  raw.excludedFields = raw.excludedFields.filter((f) => f.id !== excludedId);
  if (raw.excludedFields.length === before) return false;
  await saveRawStorage(raw);
  return true;
}

export async function recordRecentCopy(accountId: string, code: string): Promise<void> {
  const raw = await loadRawStorage();
  raw.recentCopy = {
    accountId,
    code: code.replace(/\s+/g, ''),
    copiedAt: Date.now(),
  };
  await saveRawStorage(raw);
}

export async function getRecentCopy(maxAgeMs = 120_000): Promise<RecentCopy | null> {
  const raw = await loadRawStorage();
  if (!raw.recentCopy) return null;
  if (Date.now() - raw.recentCopy.copiedAt > maxAgeMs) {
    return null;
  }
  return raw.recentCopy;
}

export interface ImportSummary {
  format?: ImportFormat;
  imported: number;
  skippedDuplicates: number;
  errors: Array<{ line: number; text: string; error: string }>;
}

/**
 * Bulk-import accounts from .txt, Bitwarden JSON, Aegis/2FAS JSON, 1Password CSV, or LastPass CSV.
 */
export async function importMultiFormatFile(
  content: string,
  fileName = '',
): Promise<ImportSummary> {
  const ctx = await readAccountsContext();
  if (ctx.locked) throw new Error('Unlock 2fang vault first');

  const { format, entries, errors } = parseAnyImportFile(content, fileName);
  const existingKeys = new Set(
    ctx.accounts.filter((a) => a.secret).map((acc) => accountDedupeKey(acc)),
  );
  let imported = 0;
  let skippedDuplicates = 0;

  const newAccounts: Account[] = [];
  for (const item of entries) {
    const key = accountDedupeKey(item);
    if (existingKeys.has(key)) {
      // Even if secret already exists, enrich domains from password manager export!
      const existing = ctx.accounts.find((a) => a.secret && accountDedupeKey(a) === key);
      if (existing && item.domains.length > 0) {
        for (const d of item.domains) {
          if (!existing.domains.includes(d)) existing.domains.push(d);
        }
      }
      skippedDuplicates += 1;
      continue;
    }
    existingKeys.add(key);
    newAccounts.push({
      ...parsedToAccount(item),
      domains: item.domains,
    });
    imported += 1;
  }

  if (newAccounts.length > 0 || skippedDuplicates > 0) {
    ctx.accounts = [...newAccounts, ...ctx.accounts];
    if (newAccounts.length > 0) {
      ctx.raw.settings.changesSinceBackup =
        (ctx.raw.settings.changesSinceBackup ?? 0) + newAccounts.length;
    }
    await persistAccountsContext(ctx.raw, ctx.accounts, ctx.dekBase64);
  }

  return { format, imported, skippedDuplicates, errors };
}

/**
 * Bulk-import accounts from a .txt file of otpauth:// URIs.
 */
export async function importOtpAuthTxt(content: string): Promise<ImportSummary> {
  const ctx = await readAccountsContext();
  if (ctx.locked) throw new Error('Unlock 2fang vault first');

  const { parsed, errors } = parseOtpAuthTxt(content);
  const existingKeys = new Set(ctx.accounts.map((acc) => accountDedupeKey(acc)));
  let imported = 0;
  let skippedDuplicates = 0;

  const newAccounts: Account[] = [];
  for (const item of parsed) {
    const key = accountDedupeKey(item);
    if (existingKeys.has(key)) {
      skippedDuplicates += 1;
      continue;
    }
    existingKeys.add(key);
    newAccounts.push(parsedToAccount(item));
    imported += 1;
  }

  if (newAccounts.length > 0) {
    ctx.accounts = [...newAccounts, ...ctx.accounts];
    ctx.raw.settings.changesSinceBackup =
      (ctx.raw.settings.changesSinceBackup ?? 0) + newAccounts.length;
    await persistAccountsContext(ctx.raw, ctx.accounts, ctx.dekBase64);
  }

  return { imported, skippedDuplicates, errors };
}

function parsedToAccount(item: ParsedOtpAuth): Account {
  return {
    id: generateId(),
    type: item.type,
    issuer: item.issuer,
    label: item.label,
    secret: item.secret,
    algorithm: item.algorithm,
    digits: item.digits,
    period: item.period,
    counter: item.counter,
    domains: [],
    bindings: [],
    createdAt: Date.now(),
  };
}

/**
 * Find accounts matching a page host & pathname, ordered by relevance.
 */
export async function findAccountsForPage(
  host: string,
  pathname = '/',
): Promise<Array<{ account: Account; score: number; bestBinding?: FieldBinding }>> {
  const accounts = await getAccounts();
  const scored: Array<{ account: Account; score: number; bestBinding?: FieldBinding }> = [];

  for (const account of accounts) {
    const { score, bestBinding } = scoreAccountForPage(account, host, pathname);
    if (score > 0) {
      scored.push({ account, score, bestBinding });
    }
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return (b.account.lastUsedAt ?? 0) - (a.account.lastUsedAt ?? 0);
  });

  return scored;
}
