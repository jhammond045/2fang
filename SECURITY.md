# Security Policy

## Cryptographic Design

2fang implements all cryptographic operations using the browser's native **Web Crypto API** (`crypto.subtle`) with zero third-party crypto dependencies:

- **OTP Generation:** RFC 6238 TOTP and RFC 4226 HOTP using `HMAC-SHA-1`, `HMAC-SHA-256`, and `HMAC-SHA-512`.
- **Optional Vault Encryption (AES-256-GCM):**
  - A random 256-bit **Data Encryption Key (DEK)** encrypts the entire accounts vault using **AES-256-GCM** with a fresh random 96-bit IV on every write.
  - The DEK is wrapped (AES-256-GCM) by a **Key Encryption Key (KEK)** derived from the user's passcode via **PBKDF2-HMAC-SHA-256** (`600,000` iterations, random 128-bit salt).
  - If the user opts in to a **Recovery Key**, a random 160-bit Base32 recovery key (`2FANG-XXXX-...`) independently wraps the same DEK so the user can reset a forgotten passcode without weakening the vault.
  - While unlocked, the raw DEK resides exclusively in `chrome.storage.session` (RAM-only, cleared on lock, auto-lock timeout, or browser exit). Plaintext accounts are wiped from `chrome.storage.local` as soon as encryption is enabled.
- **Zero Network Footprint:** 2fang operates 100% offline. No secrets ever leave the local browser profile.
- **Content Script Isolation:** All injected page UI (inline floating pill, toasts, field picker, QR region selector) is rendered inside an isolated Shadow DOM container. Secrets are never sent to content scripts — only the current short-lived 6–8 digit OTP code is sent on demand.

## Reporting a Vulnerability

If you discover a security issue in 2fang, please open a private security advisory on GitHub at [github.com/jhammond045/2fang/security/advisories](https://github.com/jhammond045/2fang/security/advisories) or contact `@jhammond045`.
