<p align="center">
  <img src="assets/icon.svg" width="76" height="76" alt="2fang icon">
</p>

<h1 align="center">2fang</h1>

<p align="center">
  <strong>Two-factor codes in Chrome, without reaching for your phone.</strong><br/>
  Scan QR codes from any webpage or camera · Transfer from Google Authenticator in 1 scan · Auto-fill remembered fields · Auto-backup to your Google Drive / local folder · Optional AES-256-GCM lock.
</p>

<p align="center">
  <a href="https://jhammond045.github.io/2fang/"><strong>Website</strong></a> ·
  <a href="https://github.com/jhammond045/2fang/releases/latest"><strong>Download</strong></a> ·
  <a href="https://jhammond045.github.io/2fang/agents.html"><strong>Browser Agent Mode</strong></a> ·
  <a href="PRIVACY.md"><strong>Privacy</strong></a> ·
  <a href="LICENSE"><strong>Public Domain</strong></a>
</p>

---

## Features

- **One-Click Page & Camera QR Scanning** — Click **Scan** (or `Alt+Shift+Q`) to read QR codes right off `<img>`, `<canvas>`, `<svg>`, or drag-to-select regions, or scan via your device camera. Automatically links each account to the current website.
- **1-Scan Google Authenticator Migration** — Supports `otpauth-migration://` transfer QR codes so you can move all your accounts from Google Authenticator in a single scan.
- **Smart Site & DOM Field Memory** — Remembers single inputs and 6-box segmented OTP inputs (including dynamic SPA modals and iframes), firing full `keydown`, `input`, `keyup`, `change`, and `blur` events for React, Vue, Angular, Oracle JET, and custom JS validators.
- **Vertical Multi-Account Picker** — Stacks multiple accounts for the same site vertically with clear account labels next to live codes and countdown timers.
- **One-Click "Not 2FA" Field Exclusions** — Permanently ignore any non-2FA input right from the floating pill (with instant Undo & Settings restore).
- **Auto-Backup to Google Drive / iCloud / Local Folder** — Pick a `.txt` file inside your synced Google Drive, iCloud Drive, Dropbox, or local folder once and 2fang keeps it synced automatically whenever accounts change — plus standard 1-click `.txt` import/export of `otpauth://` URIs.
- **Optional AES-256-GCM Vault Encryption** — Keep Instant Mode for zero friction, or encrypt secrets on disk with PBKDF2-SHA256 (600k iterations), RAM-only session unlock, auto-lock timeout, and an optional 160-bit Recovery Key.
- **Browser Agent Mode (Playwright & Chrome DevTools MCP)** — Always-on ARIA snapshot labels + `data-twofang-status="filled"` markers, plus an opt-in same-origin `postMessage` bridge for browser-driving AI agents (never exposes secrets). See [docs/agents.html](https://jhammond045.github.io/2fang/agents.html).

---

## Install in Chrome

1. Download the latest release ZIP from [Releases](https://github.com/jhammond045/2fang/releases/latest) and unzip it.
2. Open `chrome://extensions` in Chrome and enable **Developer mode** (top right).
3. Click **Load unpacked** and select the unzipped folder.
4. Pin **2fang** from Chrome's toolbar puzzle icon.

### Shortcuts

| Shortcut | Action |
| --- | --- |
| `Alt+Shift+Q` | Scan a QR code on the current page |
| `Alt+Shift+F` | Fill matching 2FA code into the current page |

---

## Privacy & Security

2fang runs **100% locally and offline** using Chrome's native Web Crypto API (`crypto.subtle`) — zero servers, zero tracking, zero network requests. See [PRIVACY.md](PRIVACY.md) and [SECURITY.md](SECURITY.md).

---

## For Developers & Contributors

```bash
git clone https://github.com/jhammond045/2fang.git
cd 2fang
npm install
npm run typecheck    # Strict TypeScript check
npm test             # Unit tests (RFC OTP vectors, AES-GCM vault, Google migration, otpauth://, selectors)
npm run test:e2e     # Real-Chromium Playwright E2E suite across 13+ 2FA form flows
npm run build        # Build unpacked extension to dist/
```

- Want to contribute? Read [CONTRIBUTING.md](CONTRIBUTING.md).
- Forking and publishing your own build to the Chrome Web Store? See [CHROME_WEB_STORE.md](CHROME_WEB_STORE.md) (`npm run store-assets` & `npm run package`).

---

## License

Dedicated to the public domain under **[The Unlicense](LICENSE)**.
