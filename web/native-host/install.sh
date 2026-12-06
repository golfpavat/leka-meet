#!/usr/bin/env sh
# Install the Leka_Meet helper (native messaging host) for Chrome, Chromium, Vivaldi, Edge, Brave.
# Usage: ./install.sh [extension-id ...]
#   The helper answers only the extension IDs listed in its manifest. The Chrome Web Store
#   copy has a different ID from an unpacked (developer) copy, so pass every ID you use:
#     ./install.sh                      # the store ID(s) below
#     ./install.sh abcdefghijklmnopabcdefghijklmnop   # plus your unpacked copy
#   Find an ID at chrome://extensions (turn on Developer mode).
set -eu

# Store-published IDs, always allowed. Fill in once the extension is published.
STORE_IDS="dihaladdklfbclecpaopffdgpoccjigi"  # Chrome Web Store

set -f  # Never expand an ID as a filesystem pattern.
ORIGINS=""
for ID in $STORE_IDS "$@"; do
  case "$ID" in
    *[!a-p]*|"") echo "Not an extension ID: '$ID' (32 letters a-p)" >&2; exit 1 ;;
  esac
  [ ${#ID} -eq 32 ] || { echo "Not an extension ID: '$ID' (32 letters a-p)" >&2; exit 1; }
  case "$ORIGINS" in *"$ID"*) continue ;; esac
  ORIGINS="${ORIGINS:+$ORIGINS, }\"chrome-extension://$ID/\""
done
if [ -z "$ORIGINS" ]; then
  echo "Usage: $0 <extension-id> [more ids...]" >&2
  echo "Find the ID at chrome://extensions (turn on Developer mode)." >&2
  exit 1
fi

HOST_NAME="com.meet_transcriber.native_host"
SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
HOST_JS="$SCRIPT_DIR/Leka_Meet-native-host.js"

NODE_BIN=$(command -v node || true)
if [ -z "$NODE_BIN" ]; then
  echo "node not found on PATH. Install Node.js >= 18." >&2
  exit 1
fi
chmod +x "$HOST_JS" || true

# A wrapper with absolute node + host paths: the browser may start the helper with a
# minimal PATH that lacks node, so '#!/usr/bin/env node' alone would fail.
WRAPPER="$SCRIPT_DIR/Leka_Meet-native-host.sh"
# Escape literal paths for the generated double-quoted shell strings and JSON.
escape_shell_path() { printf '%s' "$1" | sed 's/[\\"$`]/\\&/g'; }
NODE_DIR=$(escape_shell_path "$(dirname "$NODE_BIN")")
NODE_BIN_ESC=$(escape_shell_path "$NODE_BIN")
HOST_JS_ESC=$(escape_shell_path "$HOST_JS")
{
  echo '#!/bin/sh'
  printf '%s\n' "export PATH=\"\$HOME/.local/bin:$NODE_DIR:\$PATH\""
  printf '%s\n' "exec \"$NODE_BIN_ESC\" \"$HOST_JS_ESC\" \"\$@\""
} > "$WRAPPER"
chmod +x "$WRAPPER" || true

if [ "$(uname -s)" = "Darwin" ]; then
  APP="$HOME/Library/Application Support"
  DESTS="$APP/Google/Chrome/NativeMessagingHosts
$APP/Chromium/NativeMessagingHosts
$APP/Vivaldi/NativeMessagingHosts
$APP/Microsoft Edge/NativeMessagingHosts
$APP/BraveSoftware/Brave-Browser/NativeMessagingHosts"
else
  DESTS="$HOME/.config/google-chrome/NativeMessagingHosts
$HOME/.config/chromium/NativeMessagingHosts
$HOME/snap/chromium/common/chromium/NativeMessagingHosts
$HOME/.config/vivaldi/NativeMessagingHosts
$HOME/.config/microsoft-edge/NativeMessagingHosts
$HOME/.config/BraveSoftware/Brave-Browser/NativeMessagingHosts"
fi

printf '%s\n' "$DESTS" | while IFS= read -r DEST; do
  [ -n "$DEST" ] || continue
  mkdir -p "$DEST"
  cat > "$DEST/$HOST_NAME.json" <<EOF
{
  "name": "$HOST_NAME",
  "description": "Leka_Meet helper (open and trash saved folders, local AI CLIs)",
  "path": $("$NODE_BIN" -p 'JSON.stringify(process.argv[1])' -- "$WRAPPER"),
  "type": "stdio",
  "allowed_origins": [$ORIGINS]
}
EOF
  echo "wrote $DEST/$HOST_NAME.json"
done
echo "Allowed: $ORIGINS"
echo "Done. Restart the browser."
