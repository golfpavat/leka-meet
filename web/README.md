# Leka Meet

Microsoft Teams web meetings are supported on `https://teams.cloud.microsoft/` and `https://teams.microsoft.com/v2/`. Open the extension from the call tab and press **Start transcribing**. If captions are off, choose **More → Language and speech → Show live captions** in Teams. Speaker names come from the live captions. The optional chat capture is specific to Google Meet.

You can press **Start transcribing** during a Google Meet or Teams call. The extension attaches to the open tab, saves caption rows still on the page and follows new speech. In Teams, open **Transcript** to fill gaps from the meeting history. Leka Meet matches history against live speech and keeps the speaker names. If Teams closes captions when you return from picture-in-picture, keep the same Leka Meet session running and open **Show transcript** if needed. Recovery requires a transcript available to you in Teams.

A Manifest V3 Chrome extension that **transcribes Google Meet and Microsoft Teams with speaker differentiation**, bringing **your own** AI (BYOK) — or a **local CLI** — for cleanup, speaker reconciliation, and notes.

No build step. No bundled frameworks. No telemetry. Everything runs locally; audio/text leaves your machine only toward **your** chosen endpoint.

---

## Features

- **Speaker differentiation.** Three transcript sources:
  1. **Live captions** (default): read the meeting’s live captions, which include **speaker names**. No API key, fully local. The extension can auto-turn-on captions.
  2. **Tab audio + speech-to-text** (optional): capture the meeting tab's audio in an offscreen document, chunk it into 16 kHz WAV, and transcribe with an STT provider, then attribute speakers.
  3. **Microphone only** (optional, Chrome build): for an in-person meeting in the same room. Records your microphone (the one picked in Settings) with no meeting tab open, and transcribes it with your STT provider. Only the user ends the session.
- **Recording never needs an AI key.** Without one (or with a model you cannot reach), the meeting is still recorded and kept in Past sessions: clean it up, transcribe the audio or summarize it later, once a provider is set up.
- **BYOK AI provider** (one select; keys stored only on your device, only sent to your chosen endpoint):
  - **OpenAI-compatible** (OpenAI, OpenRouter, LiteLLM, Ollama, vLLM, LM Studio, …): `baseURL + /chat/completions`, `/audio/transcriptions`.
  - **Anthropic Claude**: `/v1/messages`. (**No audio transcription API** — Claude is used for cleanup/reconciliation/notes; pair it with Meet captions.)
  - **GLM** (Zhipu / z.ai): OpenAI-compatible `/chat/completions`; optional `/audio/transcriptions`. (STT model name verify against your GLM account.)
  - **Google Gemini**: `generateContent`; **audio input** for transcription + speaker labeling.
  - **Local CLI — Codex / Claude / Gemini CLI**: **no API key**; uses your existing CLI login via a **native messaging host** (see `native-host/README.md`). LLM-only.
- **AI cleanup + speaker reconciliation**: normalize speaker labels across the transcript, fix obvious caption errors, without inventing content.
- **Summarize**: summary + key points + decisions + action items.
- **Copy / download**: `.txt`, `.vtt`, `.srt`, `.json`, speaker-labeled + `.wav` recording.
- **AI progress**: Clean/Summarize show a `progress` indicator + `aria-busy` + `aria-live`, not silent.
- **Test provider**: verify any provider (incl. GLM / z.ai / local LLM / local CLI) with a one-token call. **Native host is NOT auto-installed** — see `native-host/README.md`.
- **Auto-save to a named-meeting folder**: choose an output directory once (**File System Access API**, handle in IndexedDB); on Stop, outputs (`transcript.txt/.vtt/.srt/.json`, `recording.wav`, `cleaned.txt`, `summary.md`) are written to `<dir>/<meeting-name>-<date>/`. **Manual “Save outputs now”** for permission. **A Chrome extension can't write an arbitrary OS path**; it's your picked folder. Fallback download = `<Downloads>/`. *(FS Access + persisted permission not fully verified here.)*
- The extension keeps the active session in browser storage and all archived meetings in IndexedDB.

## Honest limitations

- **Google Meet's DOM is not a public API.** Caption scraping uses known selectors + a generic structure heuristic + `Unknown`-speaker fallback. Class names rotate; if speakers show as `Unknown`, see **Calibration**. Meet's own caption accuracy bounds quality.
- **Captions must be on.** Leka Meet clicks Meet's own "Turn on captions" button (multiple selectors + `aria-pressed` + re-scan + wait; **no keyboard `c` toggle**, so it never turns captions off), but Meet may ignore a click that isn't real input; if a "Turn on captions" button is still visible, **press CC yourself** (or `c`). No `debugger` permission is used. Organizer can disable captions. **Captions off → use tab-audio + STT.** Captions language/accuracy depend on Meet.
- **Your microphone IS recorded in tab-audio mode** (you can turn it off). We capture **both** the meeting tab (`chrome.tabCapture`; remote participants + page audio; output re-routed so **you still hear the meeting**) **and your microphone**, and **mix** them. Your mic is **tap-only — NOT routed back to output** (no self-echo/feedback). Google Meet does not play your own voice into the tab, so mic capture is what adds your speech. In **captions** mode no audio is captured at all.
- **Source = same as Google Meet has selected.** No Chrome API exposes Meet's internally-selected microphone. We capture the **system default mic**, or `micDeviceId` if you pick the same device Meet uses (side-panel picker lists `enumerateDevices()`). Best-effort; verify which device was used (`track.getSettings().deviceId` + label are reported). 
- **Local model is optional, NOT the default.** Default provider is a cloud OpenAI-compatible endpoint; local CLI + local speech-to-text are opt-in. (Slow machines: keep local off.)
- **Record small WAV + providers transcribe.** Tab-audio always produces **small 16-bit mono WAV chunks** for live transcription **and** a **full-session WAV**; `record-only` mode records WAV without live transcription; **Transcribe recording** re-chunks it and runs your STT provider; **Download .wav**. **Nothing is streamed to any provider except what you send to your own STT.**
- **Speaker differentiation isn't perfect.** Meet caption names > provider diarization. AI reconciliation improves consistency but can err; it must not invent content, but verify names.
- **Claude has no speech-to-text API.** In tab-audio mode pick an STT-capable provider (OpenAI-compatible / GLM / Gemini), or use Meet captions. Local CLIs are LLM-only.
- **Local CLI security.** Tools/read-only/no-MCP/no-hooks where supported, but **meeting content is untrusted** and no sandbox is perfect. See `native-host/README.md`. Requires Node + native messaging host + your CLI logged in. Gemini CLI support is best-effort/unverified. **Codex read-only can read local files it then sends to its provider; consider a sandbox.**
- **API keys** are stored in `chrome.storage.local` (or `.session` if "remember" is off), never synced, never in logs; but **not encrypted at rest**. Use a scoped key; clear it from settings. Revocation is on your provider. Keys are sent only to your configured endpoint.
- **Service worker is ephemeral (MV3).** Transcript is persisted; in-flight audio chunks during a worker restart may be dropped.
- **Untested against a live Google Meet session in this environment.** Selectors + flow need verification on a real meeting.

## Calibration (if speakers show as `Unknown`)

1. Join a meeting, turn on captions, open DevTools console on the Meet tab.
2. `__meetTranscriber.findCaptionRegion()` → the caption element; `__meetTranscriber.scrapeRows(__meetTranscriber.findCaptionRegion())` → scraped `{speaker,text}`.
3. Adjust `REGION_SELECTORS` / `SPEAKER_SELECTORS` / `TEXT_SELECTORS` in `content/meet-captions.js`. PRs welcome.
4. `__meetTranscriber.snapshot()` shows last scrape.

## Install (unpacked, development)

1. `chrome://extensions` → enable **Developer mode** → **Load unpacked** → select the app root `Leka Meet/` folder.
2. Open a **Google Meet or Microsoft Teams** tab; click the extension icon → side panel opens.
3. **AI provider** section → pick provider → enter key (BYOK) or set up local CLI (`native-host/README.md`) → **Save**.
   - Chrome will ask for permission to reach your chosen endpoint origin (optional host permission).
4. Pick **Transcript source** → **Start transcribing**.
   - Meet captions source: ensure captions on; speaker names from the page.
   - Tab-audio source: `tabCapture` (tab) + mic via `getUserMedia` (no `audioCapture` manifest perm; user-granted from visible panel); tab + mic mixed; no self-echo; only sent to your STT.
5. **Clean + normalize speakers**, **Summarize**, **Copy**, **Download**.

No icons are bundled (extension loads with Chrome's default icon); add real 16/48/128 PNGs before publishing.

## Architecture (Manifest V3, correct)

```
manifest.json                 MV3, module service worker, side panel, offscreen, permissions
service-worker.js             source of truth; ALL state in chrome.storage; no globals; sync listeners;
                              chrome.alarms keepalive; keepalive ports; tabCapture->offscreen;
                              provider routing; session merge; export
content/meet-captions.js      isolated-world content script; MutationObserver; caption scrape;
                              utterance tracking; speaker extraction; meeting info; keepalive
offscreen/offscreen.html      offscreen doc (chrome.runtime only)
offscreen/offscreen.js        getUserMedia tab capture; re-route to output; AudioWorklet PCM;
                              chunking; keeps tab audible
offscreen/pcm-worklet.js      AudioWorklet: mono Float32 forwarding
offscreen/wav.js              Float32 -> 16-bit WAV; base64
lib/types.js                  constants; defaults; Segment
lib/captions.js               pure caption merge/coalesce/dedupe
lib/providers.js              BYOK LLM + STT adapters; native messaging; Claude browser-access header; etc.
lib/prompts.js                provider-agnostic prompts; lenient JSON
lib/export.js                 TXT / WebVTT / SRT / JSON
native-host/                  Node native messaging host for local CLI (no deps)
sidepanel/                    accessible side panel (no inline JS; textContent only; CSP 'self')
```

**Message passing**: content/offscreen → service worker via `chrome.runtime`; offscreen only `chrome.runtime` + web APIs; side panel full `chrome.*`. `return true` for async responses; listeners registered synchronously. State sync via `chrome.storage.onChanged` + `STATE_UPDATE` broadcast. **Keepalive**: `chrome.alarms` + `chrome.runtime.connect('keepalive')`.

**Side panel** opens via `chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true })` (no `default_popup`). `tabCapture` double-start guarded. `chrome.permissions.request` called synchronously first in its handler.

## Permissions (least privilege)

| Permission | Why |
|---|---|
| `storage` | settings + transcript + keys (local/session) |
| `sidePanel` | UI |
| `offscreen` | tab-audio capture + PCM in a hidden doc |
| `tabCapture` | capture meeting-tab audio |
| `unlimitedStorage` | avoid 10MB `chrome.storage.local` overflow from transcript + full-session WAV. |
| `scripting` | attach the caption reader when Start is pressed in an already-open meeting |
| `tabs` | find the active meeting tab; read its title/URL (meeting code) |
| `nativeMessaging` | talk to local native host for CLI provider |
| `alarms` | keep worker warm during long meetings |
| `host_permissions for Google Meet and Teams` | content scripts and live captions on supported meeting pages |
| `optional_host_permissions: https://*/*`, `http://localhost/*`, `http://127.0.0.1/*`, `http://[::1]/*` | reach **your** chosen BYOK endpoint / local LLM, granted at runtime |

No `downloads` permission (downloads via object-URL `<a download>`). No `<all_urls>`. No cookies. No `webRequest`. No remote code. CSP `script-src 'self'; object-src 'none'`. **No `innerHTML` on untrusted content; no `eval`.**

## Security notes

- Prompt content = meeting transcript = **untrusted**. We never inject it as instructions to a tool-enabled agent; local-CLI provider disables tools; JSON output is validated; transcript rendered with `textContent`.
- Keys never leave device except to your endpoint; native host never sees them.
- Consider encrypting keys at rest yourself if threat model requires (not built-in).
- See `PRIVACY.md`, `CHROMEWEBSTORE.md`, `native-host/README.md`.

## Verification done in this environment

- `node --check` on all extension + native-host JS; manifest JSON validity; HTML/CSS reviewed against modern-web-guidance.
- Native-host framing + `ping` smoke test.
- **Not** tested against a live Google Meet; **Gemini CLI** not installed here; **Claude/Codex STT** not applicable (LLM-only).

See `### Modern Web Guidance` in the delivery notes.

## Keeping and searching your meetings

Past sessions keeps all meetings and available original recordings until you delete them or run out of disk space. Search by meeting title, code, speaker, summary or transcript. Enter a local date such as `2026-12-09`, combine words with a date, or use the **Meeting date** calendar picker. To restrict a name to the speaker field, enter `speaker:"Mali Arun"`. Thai text is searchable. Audio bytes are never indexed.

The searched words are highlighted in the list and in the meeting you open. The bar next to **Fix words** counts them and steps through them with its arrows; **Enter** and **Shift+Enter** in the search box do the same. Its **×** stops the highlighting until the search changes.

With the updated Bun helper installed, choosing an auto-save directory automatically connects the meeting library. If you already chose a folder, allow read/write access when Chrome asks. The root contains `meetings.sqlite` alongside the individual meeting folders. It includes **all archived meetings and original recordings** on this device. Choose a folder whose sharing settings are appropriate for that history.

A second device using the same synced folder merges received meetings, edits, recordings and deletions into its fast local library. Changes to different meetings are retained. Concurrent changes to the same meeting use the later recorded version. Let the sync client finish before switching devices. If the client creates a conflict copy, choose **Past sessions → Import** and select that SQLite file to reconcile it. A large recording increases the size of each complete snapshot. The helper keeps a working database in **Leka Meet/Library/meetings.sqlite** under the OS application-data directory. With browser storage alone, **Export all** before uninstalling and **Import** after reinstalling.
