import { accountDedupeKey, type ParsedOtpAuth } from './otpauth.ts';
import type { Account } from './types.ts';

export type FileSyncPlanStatus =
  | 'file_empty_or_truncated'
  | 'in_sync'
  | 'safe_merge'
  | 'confirm_deletions';

export interface SafeFileSyncPlan {
  status: FileSyncPlanStatus;
  /** Entries present in file that do not yet exist locally */
  toAdd: ParsedOtpAuth[];
  /** Local accounts that are missing from the file — NEVER auto-deleted without explicit confirmation! */
  missingFromFile: Account[];
  /** Human-readable explanation for UI banner / notification */
  summary: string;
}

/**
 * Compute a safe two-way sync plan between local accounts and an external synced backup file.
 *
 * Safety guarantees:
 * 1. If the file is completely empty/unreadable while local accounts exist, NEVER delete local accounts.
 * 2. If ONE OR MORE local accounts (especially previously synced ones) are missing from the file,
 *    return `confirm_deletions` so the UI MUST ask the user to confirm before deleting anything.
 * 3. Additive entries from the file can always be merged safely.
 */
export function computeSafeFileSyncPlan(
  localAccounts: Account[],
  fileEntries: ParsedOtpAuth[],
  lastSyncedFileKeys: string[] = [],
): SafeFileSyncPlan {
  const localWithSecrets = localAccounts.filter((a) => Boolean(a.secret));
  const localByKey = new Map<string, Account>();
  for (const acc of localWithSecrets) {
    localByKey.set(accountDedupeKey(acc), acc);
  }

  const fileByKey = new Map<string, ParsedOtpAuth>();
  for (const entry of fileEntries) {
    fileByKey.set(accountDedupeKey(entry), entry);
  }

  // Guard 1: File disappeared, emptied, or truncated to 0 valid entries while local vault is non-empty!
  if (fileByKey.size === 0 && localWithSecrets.length > 0) {
    return {
      status: 'file_empty_or_truncated',
      toAdd: [],
      missingFromFile: localWithSecrets,
      summary: `Backup file is empty or unreadable, while 2fang has ${localWithSecrets.length} saved account${localWithSecrets.length === 1 ? '' : 's'}. No local entries were deleted.`,
    };
  }

  // New entries present in the file that aren't in local 2fang yet
  const toAdd: ParsedOtpAuth[] = [];
  for (const [key, entry] of fileByKey.entries()) {
    if (!localByKey.has(key)) {
      toAdd.push(entry);
    }
  }

  // Local accounts missing from the file
  const lastSyncedSet = new Set(lastSyncedFileKeys);
  const missingFromFile: Account[] = [];
  for (const [key, acc] of localByKey.entries()) {
    if (!fileByKey.has(key)) {
      // Flag if it was previously in the synced file OR if we have no sync baseline yet
      if (lastSyncedSet.size === 0 || lastSyncedSet.has(key)) {
        missingFromFile.push(acc);
      }
    }
  }

  // Guard 2: Any deletion detected in the file -> MUST ask user to confirm!
  if (missingFromFile.length > 0) {
    const looksTruncated =
      localWithSecrets.length >= 3 && missingFromFile.length >= Math.ceil(localWithSecrets.length * 0.5);
    const prefix = looksTruncated
      ? `Warning: Most entries (${missingFromFile.length} of ${localWithSecrets.length}) are missing from the backup file — it may have been truncated.`
      : `${missingFromFile.length} account${missingFromFile.length === 1 ? ' was' : 's were'} removed from the backup file.`;
    return {
      status: 'confirm_deletions',
      toAdd,
      missingFromFile,
      summary: `${prefix} Confirm whether to delete them locally or keep them and rewrite the file.`,
    };
  }

  if (toAdd.length === 0 && localWithSecrets.length === fileByKey.size) {
    return {
      status: 'in_sync',
      toAdd: [],
      missingFromFile: [],
      summary: 'All accounts are already in sync with the backup file.',
    };
  }

  return {
    status: 'safe_merge',
    toAdd,
    missingFromFile: [],
    summary:
      toAdd.length > 0
        ? `Ready to import ${toAdd.length} new account${toAdd.length === 1 ? '' : 's'} from backup file.`
        : 'Ready to write local additions to backup file.',
  };
}
