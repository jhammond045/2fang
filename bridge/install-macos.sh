#!/usr/bin/env bash
set -euo pipefail

# 2fang-bridge installer for macOS (Chrome, Chromium, Brave, Arc, Edge)
# Usage: ./bridge/install-macos.sh <CHROME_EXTENSION_ID>

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BRIDGE_SRC="$SCRIPT_DIR/2fang-bridge.mjs"
INSTALL_DIR="$HOME/.local/share/2fang-bridge"
BIN_DIR="$HOME/.local/bin"
LAUNCHER="$BIN_DIR/2fang-bridge"
HOST_NAME="dev.twofang.bridge"

EXT_ID="${1:-}"
if [[ -z "$EXT_ID" ]]; then
  echo "Enter your 2fang Chrome Extension ID (find it in chrome://extensions or 2fang Settings → Password Manager Sync):"
  read -r EXT_ID
fi

EXT_ID="$(echo "$EXT_ID" | tr -d '[:space:]')"
if [[ ! "$EXT_ID" =~ ^[a-p]{32}$ ]]; then
  echo "Error: '$EXT_ID' does not look like a valid 32-character Chrome extension ID (a-p)." >&2
  exit 1
fi

NODE_BIN="$(command -v node || true)"
if [[ -z "$NODE_BIN" ]]; then
  for cand in /opt/homebrew/bin/node /usr/local/bin/node; do
    if [[ -x "$cand" ]]; then NODE_BIN="$cand"; break; fi
  done
fi

if [[ -z "$NODE_BIN" ]]; then
  echo "Error: Node.js not found. Install Node.js first (e.g. 'brew install node')." >&2
  exit 1
fi

BW_BIN="$(command -v bw || true)"
OP_BIN="$(command -v op || true)"

mkdir -p "$INSTALL_DIR" "$BIN_DIR"
cp "$BRIDGE_SRC" "$INSTALL_DIR/2fang-bridge.mjs"
chmod +x "$INSTALL_DIR/2fang-bridge.mjs"

# Create launcher with explicit Node/Homebrew paths so Chrome's minimal macOS GUI PATH always works
cat > "$LAUNCHER" <<EOF
#!/usr/bin/env bash
export PATH="/opt/homebrew/bin:/usr/local/bin:\$HOME/.local/bin:\$PATH"
${BW_BIN:+export TWOFANG_BW_BIN="$BW_BIN"}
${OP_BIN:+export TWOFANG_OP_BIN="$OP_BIN"}
exec "$NODE_BIN" "$INSTALL_DIR/2fang-bridge.mjs" "\$@"
EOF
chmod +x "$LAUNCHER"

MANIFEST_JSON=$(cat <<EOF
{
  "name": "$HOST_NAME",
  "description": "2fang local bridge for Bitwarden and 1Password CLI",
  "path": "$LAUNCHER",
  "type": "stdio",
  "allowed_origins": [
    "chrome-extension://$EXT_ID/"
  ]
}
EOF
)

INSTALLED_BROWSERS=()
declare -a TARGET_DIRS=(
  "$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts"
  "$HOME/Library/Application Support/Chromium/NativeMessagingHosts"
  "$HOME/Library/Application Support/BraveSoftware/Brave-Browser/NativeMessagingHosts"
  "$HOME/Library/Application Support/Microsoft Edge/NativeMessagingHosts"
  "$HOME/Library/Application Support/Arc/User Data/NativeMessagingHosts"
)

# Always install for Google Chrome; also install for any other Chromium browser present
mkdir -p "${TARGET_DIRS[0]}"
echo "$MANIFEST_JSON" > "${TARGET_DIRS[0]}/$HOST_NAME.json"
INSTALLED_BROWSERS+=("Google Chrome")

for dir in "${TARGET_DIRS[@]:1}"; do
  parent="$(dirname "$dir")"
  if [[ -d "$parent" ]]; then
    mkdir -p "$dir"
    echo "$MANIFEST_JSON" > "$dir/$HOST_NAME.json"
    INSTALLED_BROWSERS+=("$(basename "$parent")")
  fi
done

echo ""
echo "✓ Installed 2fang-bridge to $LAUNCHER"
echo "✓ Registered native messaging host ($HOST_NAME) for: ${INSTALLED_BROWSERS[*]}"
echo "✓ Allowed Chrome extension: chrome-extension://$EXT_ID/"
echo ""
if [[ -n "$BW_BIN" ]]; then
  echo "  • Bitwarden CLI found: $BW_BIN"
else
  echo "  • Bitwarden CLI not found yet — install with: brew install bitwarden-cli"
fi
if [[ -n "$OP_BIN" ]]; then
  echo "  • 1Password CLI found: $OP_BIN"
else
  echo "  • 1Password CLI optional — install with: brew install --cask 1password-cli"
fi
echo ""
echo "Next: Open 2fang → Settings → Password Manager Sync and click 'Connect Bridge'!"
