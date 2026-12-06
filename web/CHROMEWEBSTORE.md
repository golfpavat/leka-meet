# Chrome Web Store Listing: Leka_Meet

> Last updated: 2026-12-06 · Version 0.2.0
> Copy each field into the Chrome Web Store Developer Dashboard. Firefox's listing is in `web-firefox/AMO.md`.

## Store listing tab

**Name**
Leka_Meet

**Summary** (132 characters max; manifest description)
Transcribe Google Meet with speaker names. Get summaries using your own AI key or a local AI command-line tool.

**Description**

Leka_Meet writes down your Google Meet calls with who said what, and gives you a summary when the call ends.

WHAT IT DOES
• Live transcript with speaker names, taken from Google Meet's own captions. No key needed for the transcript.
• Or record the meeting tab and your microphone, and turn the speech into text with a speech-to-text service you choose. Transcribe live, or record now and transcribe later.
• When the meeting ends, the summary is written in the background: key points, decisions and action items.
• Past sessions: every meeting (up to 50) in one place, with its transcript and summary. Transcribe or summarize an older recording any time.
• Save each meeting automatically to a folder you pick: transcript (text, subtitles, JSON), cleaned transcript, summary and recording.
• Compact recordings: 16 kHz WAV, or Opus for files about ten times smaller.

USE YOUR OWN AI
• OpenAI-compatible services, Anthropic Claude, Google Gemini, Z.ai GLM and Groq, with your own key.
• Or a server on your own computer, or an AI command-line tool you already use (Codex, Claude Code, Gemini CLI) through the optional Leka_Meet helper.

PRIVATE BY DESIGN
• No account, no analytics, no tracking. The developer receives nothing.
• Transcripts, recordings and keys are stored locally. Your configured services receive meeting text or audio and the key used for each request.
• Turn off automatic summaries to keep record-only audio for manual transcription. Live transcription sends audio during the call.

HOW TO USE
1. Join a Google Meet call.
2. Click the Leka_Meet icon to open the side panel.
3. Choose your AI service and paste your key (or skip this and use captions only).
4. Press Start transcribing. Leka_Meet turns on Meet's captions; if they stay off, press CC. When the call ends, the summary appears on its own.

GOOD TO KNOW
• Speaker names come from Google Meet's captions; Meet sometimes changes its page, so check them on your first call.
• Claude has no speech-to-text service. For recorded audio, pick a service that does (for example Groq, OpenAI-compatible or Gemini).
• Opening saved folders, moving them to the Trash, and AI command-line tools need the optional helper (a small program you install from the project page).

**Category**: Productivity → Tools
**Language**: English

## Graphics

| Asset | Size | Status | File |
|---|---|---|---|
| Icon | 128×128 PNG | ✅ | `icons/icon-128.png` (also 16, 32, 48) |
| Screenshot 1: live transcript with speaker names (side panel during a call) | 1280×800 | ✅ | `brag-output/store/leka-meet-1-live-transcript.png` |
| Screenshot 2: the summary, ready when the call ends | 1280×800 | ✅ | `brag-output/store/leka-meet-2-summary.png` |
| Screenshot 3: Past sessions with a timestamped transcript | 1280×800 | ✅ | `brag-output/store/leka-meet-3-past-sessions.png` |
| Screenshot 4: your AI, your key (settings, automatic summary) | 1280×800 | ✅ | `brag-output/store/leka-meet-4-your-ai.png` |
| Small promo tile | 440×280 PNG (24-bit, no alpha) | ✅ | `brag-output/store/leka-meet-promo-440x280.png` |
| Promo video (YouTube link) | | ⬜ optional | the /brag launch video can go here |

Screenshots must use made-up meetings and names, never a real call.

## Privacy practices tab

**Single purpose**
Transcribe Google Meet calls with speaker names and summarize them, using an AI service the user chooses.

**Permission justifications**

| Permission | Justification |
|---|---|
| `storage` | Keeps settings, the current transcript, past meetings and the user's API keys on the device. |
| `unlimitedStorage` | Past meetings and their audio recordings can exceed the default storage limit; everything stays on the device. |
| `sidePanel` | Leka_Meet's controls and live transcript live in the side panel next to the meeting. |
| `tabs` | Finds the open Google Meet tab and reads its address and title to know which meeting is being transcribed, and opens the Past sessions page. |
| `tabCapture` | Records the Google Meet tab's sound, only when the user picks the "Microphone + tab audio" source and presses Start. |
| `offscreen` | Records and encodes meeting audio in the background while the user keeps working; started only by the user. |
| `alarms` | Keeps a long meeting's recording and transcription running without interruption. |
| `nativeMessaging` | Talks to the optional Leka_Meet helper the user installs, to open or trash a meeting's saved folder and to run the user's own AI command-line tool. |
| Host `https://meet.google.com/*` | Reads the captions and speaker names Google Meet shows on the meeting page. |
| Optional hosts `https://*/*`, `http://localhost/*`, `http://127.0.0.1/*`, `http://[::1]/*` | Asked for the configured text and speech-to-text service hosts (a cloud AI service, or a server on their own computer), when they save its settings. |

**Remote code**: No. All code is in the package.

**Data usage** (tick these in the form)

| Data type | Tick? | Why |
|---|---|---|
| Personally identifiable information | ✅ | Participant names shown in Meet are kept with the transcript, and may be sent to the user's own AI service to label speakers. |
| Authentication information | ✅ | The user's API keys, kept on the device and sent only to that key's service. |
| Personal communications | ✅ | Meeting transcripts and, if the user chooses, meeting audio and microphone. |
| Website content | ✅ | Captions read from the Google Meet page. |
| Health, financial, location, web history, user activity | ✗ | Not handled. |

Certify all three: not sold; not used for unrelated purposes; not used for creditworthiness or lending.

**Privacy policy URL**: https://github.com/golfpavat/leka-meet/blob/main/web/PRIVACY.md (the same policy covers Firefox).

## Distribution tab

- Visibility: **Unlisted** (chosen): only people with the link can find and install it. Installs and updates work like any store extension. Share the listing link (for example in the GitHub README); switch to Public any time.
- Regions: all.

## Before uploading

- [ ] `./package.sh` → upload `dist/leka-meet-chrome-<version>.zip`
- [ ] Privacy policy hosted, contact line filled in
- [ ] At least one 1280×800 screenshot
- [ ] After the first upload: put the store ID in `STORE_IDS` in `native-host/install.sh` and `$StoreIds` in `install.ps1`, then rebuild the helper bundle
- [ ] Optional: copy the dashboard's public key into your *development* copy's manifest as `"key"`, so it gets the store ID too (never upload a manifest with `"key"`; `package.sh` refuses)

## Known limitations

- Google Meet's caption layout isn't a public interface; speaker detection may need updating when Meet changes.
- Claude has no speech-to-text service; AI command-line tools handle text only.
- The helper on Windows is untested.

## Version history

| Version | Date | Changes | Status |
|---|---|---|---|
| 0.2.0 | 2026-12-06 | Background summary when a meeting ends; Past sessions page; transcribe a recording later; 16 kHz WAV and Opus recordings; auto-save; open saved folder and move it to the Trash on delete (helper); `debugger` permission removed (Leka_Meet clicks Meet's own "Turn on captions" button; otherwise the user presses CC); icons. | Ready to submit |
| 0.1.0 | 2026-12-05 | Meet-caption transcript with speaker names, optional tab-audio speech-to-text, bring-your-own-key AI, local AI CLI, cleanup, summary, export. | Not published |
