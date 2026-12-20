import { exportOtpAuthTxt } from './otpauth.ts';
import type { Account } from './types.ts';

const DB_NAME = 'twofang_backup_handles_v1';
const STORE_NAME = 'handles';
const HANDLE_KEY = 'auto_backup_file';

interface FileSystemWritableLike {
  write(data: string): Promise<void>;
  close(): Promise<void>;
}

export interface FileSystemFileHandleLike {
  name: string;
  queryPermission?(opts?: { mode?: 'read' | 'readwrite' }): Promise<'granted' | 'denied' | 'prompt'>;
  requestPermission?(opts?: { mode?: 'read' | 'readwrite' }): Promise<'granted' | 'denied' | 'prompt'>;
  getFile(): Promise<File>;
  createWritable(): Promise<FileSystemWritableLike>;
}

function openHandleDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE_NAME)) {
        req.result.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function getSavedBackupHandle(): Promise<FileSystemFileHandleLike | null> {
  if (typeof indexedDB === 'undefined') return null;
  try {
    const db = await openHandleDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(HANDLE_KEY);
      req.onsuccess = () => resolve((req.result as FileSystemFileHandleLike) ?? null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

export async function saveBackupHandle(handle: FileSystemFileHandleLike): Promise<void> {
  const db = await openHandleDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(handle, HANDLE_KEY);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function clearBackupHandle(): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  const db = await openHandleDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).delete(HANDLE_KEY);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export function supportsFileSystemBackup(): boolean {
  return typeof window !== 'undefined' && typeof (window as unknown as Record<string, unknown>).showSaveFilePicker === 'function';
}

/**
 * Ask the user to pick a backup file (for example inside their Google Drive, iCloud Drive,
 * Dropbox, or local folder), persist the handle, and write the initial .txt backup.
 */
export async function pickAndSyncAutoBackupFile(
  accounts: Account[],
): Promise<{ fileName: string; writtenCount: number }> {
  const picker = (
    window as unknown as {
      showSaveFilePicker?: (opts: unknown) => Promise<FileSystemFileHandleLike>;
    }
  ).showSaveFilePicker;

  if (typeof picker !== 'function') {
    throw new Error('File System Access API is not supported in this browser');
  }

  const handle = await picker({
    suggestedName: '2fang-backup.txt',
    types: [
      {
        description: '2fang Plain-Text Backup (otpauth://)',
        accept: { 'text/plain': ['.txt'] },
      },
    ],
  });

  await writeAccountsToHandle(handle, accounts, true);
  await saveBackupHandle(handle);
  return { fileName: handle.name, writtenCount: accounts.length };
}

/**
 * Read the text content of a saved FileSystemFileHandle safely (for two-way sync).
 * Returns null if the file disappeared, was moved, or permission was denied.
 */
export async function readTextFromHandle(
  handle: FileSystemFileHandleLike,
  promptIfNeeded: boolean,
): Promise<{ text: string } | { error: string }> {
  try {
    if (handle.queryPermission) {
      let perm = await handle.queryPermission({ mode: 'read' });
      if (perm !== 'granted') {
        if (!promptIfNeeded || !handle.requestPermission) {
          return { error: 'Permission required to read backup file' };
        }
        perm = await handle.requestPermission({ mode: 'read' });
        if (perm !== 'granted') return { error: 'Read permission denied' };
      }
    }
    const file = await handle.getFile();
    const text = await file.text();
    return { text };
  } catch (err) {
    return {
      error:
        err instanceof Error
          ? err.message
          : 'Backup file could not be read (it may have been moved or deleted)',
    };
  }
}

/**
 * Write current accounts to a FileSystemFileHandle.
 * When `promptIfNeeded` is false, silently skips if browser requires user gesture to re-grant permission.
 */
export async function writeAccountsToHandle(
  handle: FileSystemFileHandleLike,
  accounts: Account[],
  promptIfNeeded: boolean,
): Promise<boolean> {
  if (handle.queryPermission) {
    let perm = await handle.queryPermission({ mode: 'readwrite' });
    if (perm !== 'granted') {
      if (!promptIfNeeded || !handle.requestPermission) {
        return false;
      }
      perm = await handle.requestPermission({ mode: 'readwrite' });
      if (perm !== 'granted') return false;
    }
  }

  const content = exportOtpAuthTxt(accounts);
  const writable = await handle.createWritable();
  await writable.write(content);
  await writable.close();
  return true;
}

/**
 * Silently sync to the user's chosen Auto-Backup file (e.g. inside Google Drive for Desktop)
 * if configured and write permission is already granted.
 */
export async function trySilentAutoBackupSync(
  accounts: Account[],
): Promise<{ synced: boolean; fileName?: string; needsPermission?: boolean }> {
  const handle = await getSavedBackupHandle();
  if (!handle) return { synced: false };

  try {
    const ok = await writeAccountsToHandle(handle, accounts, false);
    if (ok) {
      return { synced: true, fileName: handle.name };
    }
    return { synced: false, fileName: handle.name, needsPermission: true };
  } catch {
    return { synced: false, fileName: handle.name, needsPermission: true };
  }
}
