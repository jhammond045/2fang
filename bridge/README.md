# 2fang-bridge (Bitwarden & 1Password Local Companion)

`2fang-bridge` is a tiny, zero-dependency local Node.js helper that lets **2fang** talk securely to your local **Bitwarden CLI (`bw`)** or **1Password CLI (`op`)** over Chrome's built-in Native Messaging protocol.

- **100% local:** Communicates exclusively over local stdin/stdout — no open ports, no cloud relay.
- **No passwords exposed:** `2fang-bridge` strips passwords, notes, cards, and identities; it only reads login metadata (`name`, `username`, `uris`, `revisionDate`) and OTP codes/URIs.
- **Two workflows supported:**
  1. **Bitwarden / 1Password → 2fang:** Import OTPs or use Bitwarden/1Password as your live source of truth while 2fang handles DOM field memory and auto-fill.
  2. **2fang → Bitwarden Merge:** Correlates your existing 2fang OTP entries to matching Bitwarden logins (preferring the most recently used login per site) with an interactive confirmation UI before updating Bitwarden.

---

## macOS Setup (Recommended)

### 1. Install Bitwarden CLI (or 1Password CLI)

```bash
# For Bitwarden:
brew install bitwarden-cli
bw login

# Or for 1Password (uses Touch ID via 1Password Desktop app integration):
brew install --cask 1password-cli
```

### 2. Install `2fang-bridge`

Open **2fang → Settings → Password Manager Sync** to copy your exact 32-character Extension ID, then run:

```bash
chmod +x bridge/install-macos.sh
./bridge/install-macos.sh <YOUR_EXTENSION_ID>
```

### 3. Connect in 2fang

Return to **2fang → Settings → Password Manager Sync**, click **Connect Bridge**, unlock Bitwarden (either paste `bw unlock --raw` or unlock right inside the Sync page), and choose whether to:
- **Pull / Link from Bitwarden → 2fang** (or Live Source-of-Truth mode), or
- **Merge your existing 2fang OTPs → Bitwarden** using the guided mapping table.

---

## Windows Setup *(Untested)*

> **Note:** Windows support is included for convenience and has not yet been tested end-to-end on Windows hardware. Feedback and PRs welcome!

1. Install [Node.js](https://nodejs.org/) and Bitwarden CLI (`winget install Bitwarden.CLI`), then run `bw login`.
2. In PowerShell, run:
   ```powershell
   .\bridge\install-windows.ps1 -ExtensionId <YOUR_EXTENSION_ID>
   ```
3. Open **2fang → Settings → Password Manager Sync** and click **Connect Bridge**.

---

## Uninstall

- **macOS:**
  ```bash
  rm -rf ~/.local/share/2fang-bridge ~/.local/bin/2fang-bridge \
    "$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts/dev.twofang.bridge.json"
  ```
- **Windows (PowerShell):**
  ```powershell
  Remove-Item -Recurse -Force "$env:LOCALAPPDATA\2fang-bridge"
  Remove-Item -Recurse -Force "HKCU:\Software\Google\Chrome\NativeMessagingHosts\dev.twofang.bridge"
  ```
