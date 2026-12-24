export type OtpType = 'totp' | 'hotp';
export type OtpAlgorithm = 'SHA1' | 'SHA256' | 'SHA512';

export interface FieldSnapshot {
  tagName: string;
  id?: string;
  name?: string;
  type?: string;
  autocomplete?: string;
  placeholder?: string;
  ariaLabel?: string;
  inputMode?: string;
  maxLength?: number;
  dataTestId?: string;
}

export interface FieldBinding {
  id: string;
  /** Normalized hostname where this field was learned, e.g. "github.com" */
  host: string;
  /** Normalized pathname for stronger matching, e.g. "/sessions/two-factor/app" */
  pathPattern: string;
  /** Primary CSS selector for the single input or first input of a segmented OTP group */
  selector: string;
  /** Whether the OTP input is a single text field or multiple 1-char boxes */
  inputKind: 'single' | 'segmented';
  /** Selectors for all boxes if inputKind === 'segmented' */
  segmentedSelectors?: string[];
  /** Selector for parent container of segmented boxes */
  containerSelector?: string;
  /** Expected number of boxes if segmented */
  segmentCount?: number;
  /** Resilient attribute snapshot for fallback resolution when DOM structure shifts */
  attributes: FieldSnapshot;
  /** Auto-fill immediately when this field appears on page (true) or show click-to-fill pill (false) */
  autoFill: boolean;
  createdAt: number;
  lastUsedAt: number;
}

export interface ExcludedField {
  id: string;
  host: string;
  pathPattern: string;
  selector: string;
  attributes: FieldSnapshot;
  createdAt: number;
}

export type ExternalProvider = 'bitwarden' | 'onepassword';

export interface ExternalVaultRef {
  provider: ExternalProvider;
  itemId: string;
  itemName?: string;
}

export interface Account {
  id: string;
  type: OtpType;
  issuer: string;
  label: string;
  /** Uppercase Base32 without padding/spaces. May be empty when backed strictly by externalRef live source-of-truth! */
  secret: string;
  algorithm: OtpAlgorithm;
  digits: number;
  period: number; // Seconds, for TOTP (default 30)
  counter: number; // Counter, for HOTP (default 0)
  /** Normalized hostnames / domains associated with this account */
  domains: string[];
  /** Remembered DOM element bindings for auto-fill & click-to-fill */
  bindings: FieldBinding[];
  /** Optional link to an external password manager item (Bitwarden / 1Password) */
  externalRef?: ExternalVaultRef;
  createdAt: number;
  lastUsedAt?: number;
}

export interface Settings {
  /** Default auto-fill behavior for newly remembered fields */
  autoFillByDefault: boolean;
  /** Show inline click-to-fill pill next to matching/detected OTP fields */
  showInlineBadge: boolean;
  /** Hide the inline pill once its OTP field holds a complete code */
  hidePillWhenFilled: boolean;
  /** Automatically learn DOM element when user pastes a recently copied 2fang code */
  autoLearnOnPaste: boolean;
  /** Opt-in mode for Playwright / Chrome DevTools MCP browser-driving agents */
  agentMode: boolean;
  /** Auto-lock timeout in minutes when vault encryption is enabled (0 = until browser closes) */
  autoLockMinutes: number;
  /** Whether the first-run setup walkthrough has been completed */
  onboardingCompleted: boolean;
  /** Timestamp of the user's most recent backup export or auto-backup sync */
  lastBackupAt?: number;
  /** Number of account changes since the last backup */
  changesSinceBackup?: number;
  /** Dedupe keys present at the last successful two-way file sync (used to detect deletions safely) */
  lastSyncedFileKeys?: string[];
  /** Preferred external vault provider when using 2fang-bridge */
  externalProvider?: ExternalProvider;
}

export interface WrappedKeyBlob {
  salt: string; // Base64 16-byte PBKDF2 salt
  iv: string; // Base64 12-byte AES-GCM IV
  wrappedDek: string; // Base64 AES-GCM ciphertext of 32-byte raw DEK
  iterations: number;
}

export interface EncryptedVault {
  version: 1;
  iv: string; // Base64 12-byte AES-GCM IV
  ciphertext: string; // Base64 AES-GCM ciphertext of JSON-serialized Account[]
  passcodeWrap: WrappedKeyBlob;
  recoveryWrap?: WrappedKeyBlob;
  updatedAt: number;
}

export interface RecentCopy {
  accountId: string;
  code: string;
  copiedAt: number;
}

export interface StorageSchema {
  /** Plaintext accounts when vault encryption is disabled; empty when encryptedVault is active */
  accounts: Account[];
  /** Present when the user enables passcode encryption */
  encryptedVault?: EncryptedVault;
  /** Fields explicitly excluded by the user from auto-fill and inline pill */
  excludedFields: ExcludedField[];
  settings: Settings;
  recentCopy?: RecentCopy;
}

export interface VaultStatus {
  encrypted: boolean;
  locked: boolean;
  hasRecoveryKey: boolean;
  autoLockMinutes: number;
}

export interface GeneratedCode {
  accountId: string;
  code: string;
  remaining: number; // Seconds remaining in period (0 for HOTP)
  period: number;
  counter?: number;
}

export interface SiteAccountMatch {
  account: Account;
  code: string;
  remaining: number;
  period: number;
  score: number;
  binding?: FieldBinding;
}

export interface PageQrCandidate {
  x: number;
  y: number;
  width: number;
  height: number;
  dpr: number;
}

export interface CropRect {
  x: number;
  y: number;
  width: number;
  height: number;
  dpr: number;
}
