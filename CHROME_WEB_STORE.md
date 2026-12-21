# Chrome Web Store Submission Guide

Use this checklist and ready-to-paste metadata when publishing **2fang** to the Chrome Web Store Developer Dashboard.

## 1. Build the Release ZIP

```bash
npm run package
```

This runs typechecking, unit tests, builds `dist/`, and outputs `release/2fang-v<version>.zip` ready for upload.

## 2. Store Listing Copy

- **Name:** `2fang`
- **Short Summary (≤ 132 chars):**  
  `Zero-friction 2FA authenticator. Scan QR codes from any page or camera, auto-fill remembered inputs, and import/export .txt.`
- **Category:** `Productivity` (or `Make Chrome Yours` / `Tools`)
- **Language:** `English`
- **Homepage URL:** `https://jhammond045.github.io/2fang/`
- **Support URL:** `https://github.com/jhammond045/2fang/issues`
- **Privacy Policy URL:** `https://jhammond045.github.io/2fang/privacy.html`

### Detailed Description

```text
2fang is the preeminent simple, super low-friction 2FA authenticator built directly for Chrome.

• Scan QR codes anywhere — Click Scan (or Alt+Shift+Q) to read a 2FA QR code straight off the current webpage (works on <img>, <canvas>, <svg>, or drag-to-select), or scan via your device camera.
• Remembers your sites & input fields — Once you fill, pick, or paste a code on a site, 2fang remembers both the site and the exact DOM input (including 6-box segmented OTP inputs and React/Vue/Angular/Oracle JET forms) and fills it automatically next time — or lists multiple accounts vertically for one-click selection.
• Full control over fields — Mark any non-2FA input as "Not 2FA" in one click so 2fang never pops up on it again.
• Optional AES-256-GCM vault encryption — Protect your local 2FA secrets on disk with a passcode (PBKDF2-SHA256) and an optional one-time Recovery Key.
• Plain-text .txt Import & Export — Back up or migrate anytime using standard newline-separated otpauth:// URIs.
• 100% local, offline, and public domain — Zero servers, zero tracking, open source under The Unlicense.
```

## 3. Permission Justifications (for Chrome Web Store Review)

- **`storage`:** Stores the user's 2FA accounts (optionally AES-256-GCM encrypted), remembered/excluded input selectors, and preferences locally on-device (`chrome.storage.local`), plus the temporary RAM-only unlocked key (`chrome.storage.session`).
- **`activeTab`:** Captures a single visible screenshot of the active tab only when the user explicitly triggers "Scan QR code on page", and interacts with the active tab when filling a code.
- **`scripting`:** Injects the content script on demand into tabs that were already open prior to extension installation when the user clicks Scan or Fill.
- **`contextMenus`:** Adds convenient right-click actions ("Scan QR code with 2fang" and "Fill 2FA code with 2fang").
- **`tabs`:** Reads the active tab's hostname to match saved 2FA accounts for the current site, show the matching-account badge count, and pass the originating site to the camera scanner window.
- **`host_permissions` (`<all_urls>`):** Required so the content script can detect and auto-fill user-remembered 2FA input fields on any website the user configures 2FA for, and capture QR codes from the active tab on demand.
- **`nativeMessaging` (optional permission):** Declared as an optional permission and never requested unless the user explicitly enables Password Manager Sync (Bitwarden or 1Password). When granted, it communicates solely with a user-installed local companion script (`2fang-bridge`) over local stdin/stdout so the user can import/merge OTP entries or fetch live 2FA codes from their local Bitwarden CLI (`bw`) or 1Password CLI (`op`) without sending any data over the network.

## 4. Privacy Practices Declarations

- **Single purpose:** Generating, storing, scanning, and auto-filling two-factor authentication (TOTP/HOTP) codes.
- **Data usage:** 2fang does NOT collect, transmit, or sell any user data. All checkboxes under "What user data do you plan to collect?" should remain unchecked.
- **Remote code:** No remote code is used; all code is bundled inside the extension package.
