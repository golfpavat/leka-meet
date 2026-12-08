#!/bin/sh
# Installs the helper (a native messaging host) for Chrome, Chromium, Vivaldi, Edge, Brave and
# Firefox, on Linux and macOS. No admin rights needed: everything goes into your home folder.
#
#   curl -fsSL <repo>/release/install-helper.sh | sh -s -- [extension-id ...]   one line, nothing to unzip
#   sh install.sh [extension-id ...]                                           from the zip or the repo
#   add --uninstall to remove the helper again
#
# The helper answers only the extensions listed in its manifests:
#   Chrome family: the Chrome Web Store ID below, every unpacked copy found in your browser
#     profiles (an unpacked copy's ID comes from its folder path, so it differs on each
#     computer), and the IDs you pass. Find an ID at chrome://extensions (Developer mode).
#   Firefox: the add-on ID below.
# Run it in a terminal where codex / claude / gemini work: the helper keeps that terminal's
# PATH, so the browser finds the same commands.
# Nothing runs until main() at the very end, so a download that stops halfway does nothing.

APP_NAME="Ai Leka"   # from release.json (scripts/apply-release.mjs)
SLUG="ai-leka"   # from release.json: the helper's folder name
HOST_NAME="com.meet_transcriber.native_host"   # must match NATIVE_HOST_NAME in lib/types.js
STORE_IDS="dihaladdklfbclecpaopffdgpoccjigi"   # Chrome Web Store
FIREFOX_IDS="leka-meet@leka.local"   # browser_specific_settings.gecko.id in web-firefox/manifest.json
EMBEDDED=0   # package.sh sets 1 in the one-file installer and adds write_payload below

# @@PAYLOAD@@

say() { printf '%s\n' "$*"; }
die() { printf '%s\n' "$*" >&2; exit 1; }

# Escapes a value for a double-quoted shell string.
shell_quote() { printf '%s' "$1" | sed 's/[\\"$`]/\\&/g'; }

# Where things go on this system.
locate() {
  CONFIG="${XDG_CONFIG_HOME:-$HOME/.config}"
  case "$(uname -s)" in
    Darwin)
      SUPPORT="$HOME/Library/Application Support"
      DIR="$SUPPORT/$SLUG"
      CHROME_ROOTS="$SUPPORT/Google/Chrome
$SUPPORT/Google/Chrome Beta
$SUPPORT/Chromium
$SUPPORT/Vivaldi
$SUPPORT/Microsoft Edge
$SUPPORT/BraveSoftware/Brave-Browser"
      FIREFOX_ROOT="$SUPPORT/Firefox"
      FIREFOX_HOSTS="$SUPPORT/Mozilla/NativeMessagingHosts"
      ;;
    *)
      DIR="${XDG_DATA_HOME:-$HOME/.local/share}/$SLUG"
      CHROME_ROOTS="$CONFIG/google-chrome
$CONFIG/google-chrome-beta
$CONFIG/chromium
$HOME/snap/chromium/common/chromium
$CONFIG/vivaldi
$CONFIG/microsoft-edge
$CONFIG/BraveSoftware/Brave-Browser"
      FIREFOX_ROOT="$HOME/.mozilla"
      FIREFOX_HOSTS="$HOME/.mozilla/native-messaging-hosts"
      ;;
  esac
}

# The browsers on this computer: their folders, one per line.
installed_roots() {
  printf '%s\n' "$CHROME_ROOTS" | while IFS= read -r root; do
    if [ -n "$root" ] && [ -d "$root" ]; then printf '%s\n' "$root"; fi
  done
}

# Sorts the arguments into Chrome IDs and Firefox add-on IDs.
classify() {
  case "$1" in
    *[!a-p]*|"") ;;
    *) if [ ${#1} -eq 32 ]; then CHROME_ARGS="$CHROME_ARGS $1"; return 0; fi ;;
  esac
  case "$1" in
    *@*|\{*\}) FIREFOX_ARGS="$FIREFOX_ARGS $1"; return 0 ;;
  esac
  die "Not an extension ID: '$1'. A Chrome ID is 32 letters a-p (chrome://extensions, Developer mode)."
}

# write_manifest <file> <allowed_origins|allowed_extensions> <ids separated by spaces>
write_manifest() {
  mkdir -p "$(dirname "$1")"
  "$NODE_BIN" -e '
    const fs = require("fs");
    const [file, name, description, path, key, list] = process.argv.slice(1);
    // keep the IDs a previous install allowed, so running it again never locks a copy out
    let before = [];
    try { before = (JSON.parse(fs.readFileSync(file, "utf8"))[key] || []).map((v) => String(v).replace(/^chrome-extension:\/\/|\/$/g, "")); } catch {}
    const ids = [...new Set([...list.split(/\s+/), ...before].filter(Boolean))];
    const chrome = /^[a-p]{32}$/, firefox = /^([a-z0-9._-]*@[a-z0-9._-]+|\{[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\})$/i;
    const bad = ids.find((id) => !(key === "allowed_origins" ? chrome : firefox).test(id) || id.length > 80);
    if (bad) { console.error(`Not an extension ID: ${bad}`); process.exit(1); }
    const allowed = key === "allowed_origins" ? ids.map((id) => `chrome-extension://${id}/`) : ids;
    fs.writeFileSync(file, JSON.stringify({ name, description, path, type: "stdio", [key]: allowed }, null, 2) + "\n");
  ' -- "$1" "$HOST_NAME" "$APP_NAME helper (opens and trashes saved folders, runs local AI CLIs)" "$WRAPPER" "$2" "$3"
}

uninstall() {
  locate
  printf '%s\n' "$CHROME_ROOTS" | while IFS= read -r root; do
    if [ -n "$root" ] && [ -f "$root/NativeMessagingHosts/$HOST_NAME.json" ]; then
      rm -f "$root/NativeMessagingHosts/$HOST_NAME.json"; say "removed $root/NativeMessagingHosts/$HOST_NAME.json"
    fi
  done
  if [ -f "$FIREFOX_HOSTS/$HOST_NAME.json" ]; then rm -f "$FIREFOX_HOSTS/$HOST_NAME.json"; say "removed $FIREFOX_HOSTS/$HOST_NAME.json"; fi
  rm -f "$DIR/native-host.js" "$DIR/find-extension-ids.js" "$DIR/run.sh"
  rmdir "$DIR" 2>/dev/null || true
  say "The $APP_NAME helper is removed. Quit the browser completely and open it again."
}

main() {
  set -eu
  CHROME_ARGS=""; FIREFOX_ARGS=""; REMOVE=0
  for arg in "$@"; do
    case "$arg" in
      --uninstall) REMOVE=1 ;;
      -h|--help) sed -n '2,16p' "$0" 2>/dev/null || say "Usage: sh install.sh [extension-id ...] [--uninstall]"; exit 0 ;;
      *) classify "$arg" ;;
    esac
  done
  if [ "$REMOVE" = 1 ]; then uninstall; return 0; fi

  NODE_BIN=$(command -v node 2>/dev/null || true)
  [ -n "$NODE_BIN" ] || die "Node.js was not found. Install Node.js 18 or newer (https://nodejs.org), then run this again.
  Install it with: curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash && . \"\$HOME/.nvm/nvm.sh\" && nvm install --lts"
  NODE_VER=$("$NODE_BIN" -v 2>/dev/null || true)
  case "$NODE_VER" in
    v[0-9]*) ;;
    *) die "Node.js ($NODE_BIN) didn't start. Install Node.js 18 or newer again, then run this again.
  Install it with: curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash && . \"\$HOME/.nvm/nvm.sh\" && nvm install --lts" ;;
  esac
  "$NODE_BIN" -e 'process.exit(+process.versions.node.split(".")[0] >= 18 ? 0 : 1)' \
    || die "Node.js $NODE_VER is too old. Install Node.js 18 or newer, then run this again.
  Install it with: curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash && . \"\$HOME/.nvm/nvm.sh\" && nvm install --lts"
  locate

  # the helper's files: built into this script, or next to it (zip / repo)
  mkdir -p "$DIR"
  if [ "$EMBEDDED" = 1 ]; then
    write_payload "$DIR"
  else
    case "$0" in */*) HERE=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd) ;; *) HERE=$(pwd) ;; esac
    [ -f "$HERE/Leka_Meet-native-host.js" ] || die "Run this from the unzipped helper folder, or use the one-line installer."
    cp "$HERE/Leka_Meet-native-host.js" "$DIR/native-host.js"
    cp "$HERE/find-extension-ids.js" "$DIR/find-extension-ids.js"
  fi

  # The browser may start the helper with a short PATH (no node, no CLIs), so the wrapper
  # names node by its full path and keeps this terminal's PATH.
  WRAPPER="$DIR/run.sh"
  {
    say '#!/bin/sh'
    say "export PATH=\"\$HOME/.local/bin:$(shell_quote "$(dirname "$NODE_BIN")"):$(shell_quote "$PATH"):\$PATH\""
    say "exec \"$(shell_quote "$NODE_BIN")\" \"$(shell_quote "$DIR/native-host.js")\" \"\$@\""
  } > "$WRAPPER"
  chmod 755 "$WRAPPER" "$DIR/native-host.js"

  ROOTS=$(installed_roots)
  BROWSERS=0
  if [ -n "$ROOTS" ]; then
    # unpacked copies, found in the profiles of every Chrome-family browser here
    FOUND=$(printf '%s\n' "$ROOTS" | (IFS='
'; set -f; set -- $(cat); "$NODE_BIN" "$DIR/find-extension-ids.js" --host "$HOST_NAME" "$@")) || FOUND=""
    if [ -n "$FOUND" ]; then say "Found $APP_NAME loaded unpacked: $FOUND"; fi
    IDS="$STORE_IDS $FOUND $CHROME_ARGS"
    printf '%s\n' "$ROOTS" | while IFS= read -r root; do
      write_manifest "$root/NativeMessagingHosts/$HOST_NAME.json" allowed_origins "$IDS"
      say "Set up for $(basename "$root")"
    done
    BROWSERS=1
  fi
  if [ -d "$FIREFOX_ROOT" ]; then
    write_manifest "$FIREFOX_HOSTS/$HOST_NAME.json" allowed_extensions "$FIREFOX_IDS $FIREFOX_ARGS"
    say "Set up for Firefox"
    BROWSERS=1
  fi
  [ "$BROWSERS" = 1 ] || die "No supported browser was found (Chrome, Chromium, Vivaldi, Edge, Brave, Firefox). Open your browser once, then run this again."

  for cli in codex claude gemini; do
    if command -v "$cli" >/dev/null 2>&1; then say "$cli: found"; else say "$cli: not found (install it and sign in to use it)"; fi
  done
  say "The $APP_NAME helper is installed in $DIR"
  say "Done. Quit the browser completely and open it again."
}

main "$@"
