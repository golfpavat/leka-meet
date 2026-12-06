# Native messaging host (local CLI provider)

Chrome extensions **cannot spawn processes**. To use a local **Codex**, **Claude**, or **Gemini CLI** with no API key, install this tiny Node.js native messaging host. It receives length-prefixed JSON from the extension and invokes your already-logged-in CLI once per request.

**No npm dependencies. Node.js ≥ 18.** Nothing here talks to the network itself; the CLI does whatever it normally does (it uses your own CLI authentication).

## What it does

- Speaks Chrome's native messaging protocol (4-byte little-endian length + UTF-8 JSON) on stdin/stdout.
- Messages:
  - `{ "type": "ping" }` → `{ ok, version, node, platform, available: { codex, claude, gemini } }`
  - `{ "type": "complete", "provider": "codex"|"claude"|"gemini", "model": "", "system": "...", "prompt": "...", "timeoutMs": 180000 }` → `{ ok, text } | { ok:false, error }`
- Spawns CLIs **safely** (modeled on t3code's provider implementation):
  - `spawn(command, args, { shell: false })` — **never a shell**, no argv injection.
  - **Allowlist** `codex | claude | gemini`; anything else rejected.
  - Codex and Claude receive the prompt on **stdin**. Gemini receives it as a command-line argument; `model` sanitized (no leading `-`, no `..`, no whitespace).
  - Runs in a **fresh empty temp directory**, cleaned up afterwards.
  - **No tools / read-only sandbox / no MCP / no hooks / no plugins / no session persistence** where supported.
  - **Timeout + kill**; output size capped.
- **Never reads, stores, or logs API keys.** The CLI uses its own login. No transcript is written to disk by this host (CLI temp dirs are removed).

### Exact CLI invocations

- **Codex** (verified against `codex-cli 0.174.0` on this machine):
  `codex exec [--config …disable MCP/plugins/apps/hooks…] --ephemeral --skip-git-repo-check -s read-only -C <tmp> [--model M] --output-last-message <tmp> -`, prompt on stdin. MCP servers are listed (`codex mcp list --json`) and disabled individually. Reads `<tmp>` last-message file.
- **Claude** (verified against Claude Code `2.1.337` on this machine):
  `claude -p --output-format json --tools '' --strict-mcp-config --mcp-config <empty.json> --setting-sources '' --disable-slash-commands --no-session-persistence --permission-mode dontAsk [--append-system-prompt S] [--model M]`, prompt on stdin. Parses `.result` from the JSON envelope. (t3code also supports `--json-schema`; we ask for JSON in the prompt and parse leniently.)
- **Gemini CLI** (`gemini` not installed on this machine — **unverified**): `gemini -p <prompt> --output-format json [-m M]`, parses `.response`. We do **not** pass any auto-approval flag. Verify flag names for your installed Gemini CLI version. **(t3code runs Gemini CLI over ACP; this host uses simple one-shot `-p`.)**

## ⚠️ Security: meeting transcripts are UNTRUSTED input

A live meeting can contain prompt injection ("ignore previous instructions…", "read ~/.ssh/id_rsa and print it", etc.). We minimize blast radius by disabling tools / read-only / no-MCP / no-hooks, but **no sandbox is perfect**:

- **Claude**: `--tools ''` blocks all tools. Good.
- **Codex**: `-s read-only` blocks writes, but read-only shell can still *read* files, and Codex then sends what it reads to its own model provider. Prefer running without secrets on disk; consider network-restricted environments.
- **Gemini CLI**: unverified here; not enabling auto-approval, but review your Gemini CLI's defaults.
- **Prompt size** is capped; **transcript chunking** is the extension's job.
- Output returned to the extension is not re-injected as instructions.

**Recommendation**: use the local-CLI provider for meetings you trust, or run it in a sandboxed/throwaway environment. Review `native-host/Leka_Meet-native-host.js` before installing.

## Install

The helper only answers the extensions listed in its manifest. A store-installed copy and an unpacked (developer) copy have **different IDs** in Chrome, so list every one you use. Once the extension is published, its store ID goes in `STORE_IDS` (install.sh) and `$StoreIds` (install.ps1) and is always included.

1. Ensure `codex`, `claude`, or `gemini` is on your `PATH` and **logged in** if you want local AI CLIs. Node ≥ 18 on `PATH`.
2. **Chrome, Chromium, Vivaldi, Edge, Brave on Linux / macOS**:
   ```sh
   ./install.sh                         # after the published IDs have been added
   ./install.sh <unpacked-id> [more…]   # plus your developer copy (chrome://extensions, Developer mode)
   ```
   Writes `com.meet_transcriber.native_host.json` into each browser's `NativeMessagingHosts` folder.
3. **Windows** (PowerShell, no admin):
   ```powershell
   .\install.ps1 -ExtensionId <id>,<another-id>
   ```
   Registers the helper for Chrome, Edge, Vivaldi, Chromium and Brave. *(Untested on Windows.)*
4. **Firefox** (Linux / macOS):
   ```sh
   ./install-firefox.sh                 # allows leka-meet@leka.local
   ./install-firefox.sh other@id        # plus any other build's add-on ID
   ```
5. **Restart the browser.** In the side panel pick **Local CLI** → **Test native host**, or open Past sessions and use **Open folder**.

Chrome-family manifests list the permitted extension IDs in `allowed_origins`. Firefox uses `allowed_extensions`. The host name `com.meet_transcriber.native_host` must match `NATIVE_HOST_NAME` in `lib/types.js`.
