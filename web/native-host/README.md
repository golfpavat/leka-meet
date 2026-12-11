# Native messaging host (local CLI provider)

Chrome extensions **cannot spawn processes**. To use a local **Codex**, **Claude**, or **Gemini CLI** with no API key, install this Bun native messaging host. It receives length-prefixed JSON from the extension and invokes your already-logged-in CLI once per request.

**No npm dependencies. Bun 1.4.4 or newer, with SQLite FTS5 support** (Bun's SQLite driver got faster in 1.4.4; older Bun still works). Nothing here talks to the network itself; the CLI does whatever it normally does (it uses your own CLI authentication).

The optional device library stores all archived meetings and original recordings in a per-user SQLite database. Enable it under **Past sessions → Connect device library**. Only meeting text and metadata are indexed. The helper also publishes a complete standalone SQLite snapshot at the root of the auto-save folder. Its local working database remains available while the folder is offline.

## What it does

- Speaks Chrome's native messaging protocol (4-byte little-endian length + UTF-8 JSON) on stdin/stdout.
- Messages:
  - `{ "type": "ping" }` → `{ ok, version, node, platform, available: { codex, claude, gemini } }`
  - `{ "type": "complete", "provider": "codex"|"claude"|"gemini", "model": "", "system": "...", "prompt": "...", "timeoutMs": 180000 }` → `{ ok, text } | { ok:false, error }`
- Spawns CLIs **safely**:
  - `spawn(command, args, { shell: false })` — **never a shell**, no argv injection.
  - **Allowlist** `codex | claude | gemini`; anything else rejected.
  - Codex and Claude receive the prompt on **stdin**. Gemini receives it as a command-line argument; `model` sanitized (no leading `-`, no `..`, no whitespace).
  - Runs in a **fresh empty temp directory**, cleaned up afterwards.
  - **No tools / read-only sandbox / no MCP / no hooks / no plugins / no session persistence** where supported.
  - **Timeout + kill**; output size capped.
- **Never reads, stores, or logs API keys.** The CLI uses its own login. CLI temporary directories are removed after the request. Meetings saved to the device library stay on disk until you delete them.

### Exact CLI invocations

- **Codex** (verified against `codex-cli 0.174.0` on this machine):
  `codex exec [--config …disable MCP/plugins/apps/hooks…] --ephemeral --skip-git-repo-check -s read-only -C <tmp> [--model M] --output-last-message <tmp> -`, prompt on stdin. MCP servers are listed (`codex mcp list --json`) and disabled individually. Reads `<tmp>` last-message file.
- **Claude** (verified against Claude Code `2.1.337` on this machine):
  `claude -p --output-format json --tools '' --strict-mcp-config --mcp-config <empty.json> --setting-sources '' --disable-slash-commands --no-session-persistence --permission-mode dontAsk [--append-system-prompt S] [--model M]`, prompt on stdin. Parses `.result` from the JSON envelope. We ask for JSON in the prompt and parse leniently.
- **Gemini CLI** (`gemini` not installed on this machine — **unverified**): `gemini -p <prompt> --output-format json [-m M]`, parses `.response`. We do **not** pass any auto-approval flag. Verify flag names for your installed Gemini CLI version. This host uses a simple one-shot `-p`.

## ⚠️ Security: meeting transcripts are UNTRUSTED input

A live meeting can contain prompt injection ("ignore previous instructions…", "read ~/.ssh/id_rsa and print it", etc.). We minimize blast radius by disabling tools / read-only / no-MCP / no-hooks, but **no sandbox is perfect**:

- **Claude**: `--tools ''` blocks all tools. Good.
- **Codex**: `-s read-only` blocks writes, but read-only shell can still *read* files, and Codex then sends what it reads to its own model provider. Prefer running without secrets on disk; consider network-restricted environments.
- **Gemini CLI**: unverified here; not enabling auto-approval, but review your Gemini CLI's defaults.
- **Prompt size** is capped; **transcript chunking** is the extension's job.
- Output returned to the extension is not re-injected as instructions.

**Recommendation**: use the local-CLI provider for meetings you trust, or run it in a sandboxed/throwaway environment. Review `native-host/Leka_Meet-native-host.js` (or `release/install-helper.sh`, which carries the same file) before installing.

## Install

The helper answers only the extension IDs listed in its manifest. Chrome gives a copy loaded with **Load unpacked** an ID made from its folder path, so the ID differs on each computer. The installer allows the Chrome Web Store ID, every unpacked copy it finds in your browser profiles, any ID you pass, and the Firefox add-on ID. Running it again keeps the IDs it allowed before.

The easy way: in the side panel, pick **Local CLI**, open **Set up the helper**, and copy the command. It downloads the installer and runs it, so there is nothing to download or unzip, and it already holds this copy's ID.

1. Install Bun (1.4.4 or newer). Install `codex`, `claude` or `gemini` and sign in.
2. Run the installer in a terminal where the CLI works. The helper keeps that terminal's `PATH` and needs no admin rights. In the commands below, `<release>` is `https://github.com/<githubRepo>/releases/download/<helperRelease>`. Both values come from `release.json`. With an empty `helperRelease`, use `https://raw.githubusercontent.com/<githubRepo>/<branch>/release`.
   - **Linux / macOS** (Chrome, Chromium, Vivaldi, Edge, Brave and Firefox):
     ```sh
     curl -fsSL <release>/install-helper.sh | sh                        # store ID + unpacked copies it finds
     curl -fsSL <release>/install-helper.sh | sh -s -- <extension-id>   # plus this ID
     ```
   - **Windows** (PowerShell; Chrome, Edge, Vivaldi, Chromium, Brave and Firefox). *Untested on Windows.*
     ```powershell
     $env:HELPER_IDS='<extension-id>'; irm <release>/install-helper.ps1 | iex
     ```
   - **From this folder or the helper zip:** `sh install.sh [extension-id ...]`, or on Windows `powershell -ExecutionPolicy Bypass -File .\install.ps1 [extension-id ...]`.

   It puts the helper in `~/.local/share/<slug>` (macOS: `~/Library/Application Support/<slug>`, Windows: `%LOCALAPPDATA%\<slug>`), where `<slug>` comes from the app's name. Then it registers `com.meet_transcriber.native_host` with each browser it finds and says which CLIs it found.
3. **Quit the browser completely and open it again.** In the side panel pick **Local CLI**, then **Test native host**.

If you move the unpacked folder, its ID changes: run the install command again.

To remove the helper, add `--uninstall` (`… | sh -s -- --uninstall`, or `sh install.sh --uninstall`). On Windows, run `$env:HELPER_UNINSTALL='1'` before the one-line command, or pass `-Uninstall` to `install.ps1`.

`release/install-helper.sh` and `release/install-helper.ps1` are `install.sh` and `install.ps1` with the helper's files built in. `package.sh` makes them (`scripts/build-helper-installers.mjs`); push `release/` to GitHub after each build, because the command downloads them from there.

Chrome-family manifests list the permitted extension IDs in `allowed_origins`. Firefox uses `allowed_extensions`. The host name `com.meet_transcriber.native_host` must match `NATIVE_HOST_NAME` in `lib/types.js`.
