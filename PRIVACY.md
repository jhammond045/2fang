# 2fang Privacy Policy

**Effective Date:** December 2026  
**Summary:** 2fang collects **zero** user data. Everything stays 100% locally in your browser.

## What Data 2fang Stores (Locally Only)

All data created or imported in 2fang is stored exclusively on your local device using Chrome's `chrome.storage.local` API:

- Your 2FA accounts (issuer, account label, OTP parameters, and Base32 secrets — optionally encrypted with AES-256-GCM using your passcode).
- Site hostnames and DOM CSS selectors for input fields you explicitly filled, picked, or excluded ("Not 2FA").
- Your local extension preferences (auto-fill default, inline badge toggle, auto-lock timeout).

When vault encryption is enabled, the unlocked decryption key is stored strictly in volatile memory (`chrome.storage.session`) and is cleared automatically on lock, inactivity timeout, or browser shutdown.

## What 2fang Does NOT Do

- **No network requests:** 2fang makes zero outbound network requests to any server, analytics provider, or third party.
- **No tracking or telemetry:** 2fang does not collect analytics, crash reports, usage metrics, browsing history, or identifiers.
- **No cloud sync:** Your 2FA secrets are never uploaded anywhere. Backups happen only when you explicitly click **Export `.txt`**.
- **Camera & screenshot access:**
  - When you click **Scan** (Page QR), Chrome captures a single in-memory screenshot of your visible tab to decode a QR code locally in your browser and immediately discards the image.
  - When you open **Camera QR**, video frames are processed locally in real time to decode `otpauth://` QR codes and are never saved or transmitted.

## Open Source & Public Domain

2fang is released into the public domain under [The Unlicense](LICENSE). You can inspect the complete source code at [github.com/jhammond045/2fang](https://github.com/jhammond045/2fang).

## Contact

Questions or privacy inquiries can be opened as an issue at [github.com/jhammond045/2fang/issues](https://github.com/jhammond045/2fang/issues).
