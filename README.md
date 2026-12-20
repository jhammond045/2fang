<p align="center">
  <img src="assets/icon.svg" width="76" height="76" alt="2fang icon">
</p>

<h1 align="center">2fang</h1>

<p align="center">
  <strong>The preeminent simple, super low-friction 2FA Chrome extension.</strong><br/>
  Scan QR codes from any webpage or camera · Remember sites &amp; DOM fields · Auto-fill or 1-click · Optional AES-256-GCM vault · Plain-text <code>.txt</code> backup.
</p>

<p align="center">
  <a href="https://jhammond045.github.io/2fang/"><strong>Website</strong></a> ·
  <a href="PRIVACY.md"><strong>Privacy Policy</strong></a> ·
  <a href="SECURITY.md"><strong>Security</strong></a> ·
  <a href="CHROME_WEB_STORE.md"><strong>Chrome Web Store Guide</strong></a> ·
  <a href="LICENSE"><strong>Public Domain (Unlicense)</strong></a>
</p>

---

## Why 2fang?

Most 2FA workflows make you unlock your phone, scroll to find the site, squint at 6 digits, and type them in — over and over. **2fang** eliminates every bit of that friction while staying 100% local, auditable, and dedicated to the public domain.

### Highlights

- **One-Click Page QR Scanning** — Click **Scan** (or press `Alt+Shift+Q` / right-click → *Scan QR code with 2fang*). Works seamlessly on `<img>`, `<canvas>`, `<svg>`, shadow DOM, and cross-origin elements via multi-pass `BarcodeDetector` + `jsQR` decoding, with a drag-to-select fallback. Automatically associates the newly added account with the current site.
- **Device Camera QR Scanner** — Dedicated popup scanner window (so Chrome camera permission dialogs never dismiss the UI) with live scanning reticle, camera switcher, QR image upload fallback, and site linking.
- **Smart Site & DOM Element Memory** — Fill, pick, or paste a 2fang code once and 2fang remembers both the site and the exact DOM input (including 6-box segmented OTP widgets and dynamic SPA modals). Triggers `keydown`, `beforeinput`, `input`, `keyup`, `change`, and `blur` so React, Vue, Angular, Oracle JET, and vanilla JS validators detect the code immediately.
- **Vertical Multi-Account Picker** — Have multiple 2FA accounts on the same site (e.g., personal & work GitHub)? 2fang stacks every matching account vertically with its account label right beside the live code and countdown timer.
- **One-Click Field Exclusions ("Not 2FA")** — If 2fang ever pops up on a non-2FA input, click the ignore control on the floating pill to exclude that input permanently (with instant Undo and full restore controls in Settings).
- **Optional AES-256-GCM Vault Encryption** — Use Instant Mode for zero friction, or enable a passcode to encrypt all 2FA secrets on disk using **AES-256-GCM** + **PBKDF2-SHA256 (600,000 iterations)**, DEK key-wrapping, RAM-only session unlock (`chrome.storage.session`), configurable auto-lock timeout, and an optional 160-bit **Recovery Key**.
- **Guided First-Install Walkthrough** — Opens on first install to help you pin 2fang, drag-and-drop an existing `.txt` backup, choose instant or encrypted mode, and tune auto-fill preferences.
- **Plain-Text `.txt` Import & Export** — Standard newline-separated `otpauth://` URIs with smart deduplication.
- **100% Local, Offline & Public Domain** — Zero network calls, zero telemetry, released under [The Unlicense](LICENSE).

---

## Install in Chrome

### Load Unpacked (from source)

```bash
git clone https://github.com/jhammond045/2fang.git
cd 2fang
npm install
npm run build
```

1. Open `chrome://extensions` in Chrome.
2. Enable **Developer mode** (top right).
3. Click **Load unpacked** and choose the `dist/` directory.
4. Pin **2fang** from Chrome's puzzle icon so it's always one click away.

### Package for Chrome Web Store

```bash
npm run package
```

Runs typechecking, the full test suite, builds `dist/`, and outputs `release/2fang-v<version>.zip`. See [CHROME_WEB_STORE.md](CHROME_WEB_STORE.md) for store listing copy and permission justifications.

---

## Keyboard Shortcuts

| Shortcut | Action |
| --- | --- |
| `Alt+Shift+Q` | Scan a QR code on the current page |
| `Alt+Shift+F` | Fill matching 2FA code into the current page |

*(Customize shortcuts anytime at `chrome://extensions/shortcuts`.)*

---

## Plain-Text Import / Export Format

2fang imports and exports clean `.txt` files containing one standard `otpauth://` URI per line (blank lines and `#` comments are ignored during import):

```text
otpauth://totp/GitHub:jhammond045?secret=JBSWY3DPEHPK3PXP&issuer=GitHub
otpauth://totp/GitHub:work-admin?secret=MFRGGZDFMZTWQ2LK&issuer=GitHub
otpauth://hotp/Hardware:admin?secret=KRSXG5CTMVRXEZLU&issuer=Hardware&counter=4
```

---

## Security & Encryption Overview

All cryptography runs natively on Web Crypto (`crypto.subtle`):

- **RFC 6238 TOTP & RFC 4226 HOTP** (`HMAC-SHA1`, `SHA-256`, `SHA-512`), verified against official RFC test vectors.
- **Optional Vault Encryption:** Generates a random 256-bit DEK to encrypt accounts with AES-256-GCM (fresh 96-bit IV on every write). The DEK is wrapped by a PBKDF2-SHA256 (600k iterations) KEK derived from your passcode, and optionally also wrapped by a one-time 160-bit Base32 Recovery Key (`2FANG-...`). Unlocked keys live strictly in RAM (`chrome.storage.session`).

See [SECURITY.md](SECURITY.md) and [PRIVACY.md](PRIVACY.md) for full details.

---

## Development & Testing

```bash
npm run typecheck   # Strict TypeScript check
npm test            # Vitest unit suite (RFC OTP vectors, AES-GCM vault, otpauth://, domain & DOM selector tests)
npm run test:e2e    # Real-Chromium Playwright E2E suite testing the built MV3 extension across 11 2FA form flows
npm run build       # Build unpacked extension to dist/
npm run store-assets # Regenerate Chrome Web Store 24-bit RGB screenshots & promo tiles
npm run package     # Typecheck + test + build + zip for Chrome Web Store
```

Open `demo/playground.html` via a local web server to test single inputs, 6-box segmented OTP inputs, and dynamic SPA 2FA modals.

---

## GitHub & GitHub Pages Setup (`jhammond045/2fang`)

This repo includes `.github/workflows/ci.yml` and `.github/workflows/pages.yml`:

1. Create a public repo at `https://github.com/jhammond045/2fang` and push `main`.
2. In **Settings → Pages**, set **Source** to **GitHub Actions**.
3. The site in `docs/` deploys automatically to `https://jhammond045.github.io/2fang/` (including `https://jhammond045.github.io/2fang/privacy.html` for Chrome Web Store!).

---

## License

Dedicated to the public domain under **[The Unlicense](LICENSE)**. Use, fork, modify, or publish freely with zero restrictions.
