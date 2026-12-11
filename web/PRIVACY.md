# Leka Meet Privacy Policy

_Last updated: 2026-12-11. Applies to Leka Meet for Chrome (and other Chromium browsers) and Leka Meet for Firefox._

**Leka Meet's developer receives none of your data.** The extension has no account, no server, no analytics, no telemetry and no remotely loaded code. Meeting records are saved on your device. When you use AI features, the configured AI or speech-to-text service receives the data needed for the request.

## What Leka Meet handles, and where it goes

| What | Where it is kept | Where it is sent |
|---|---|---|
| **Meeting captions and Teams transcript history** shown in the meeting tab (speaker names, speech and displayed timestamps) | On your device | To your chosen AI service, to tidy speaker names and write the summary |
| **Google Meet chat** (when chat capture is enabled) | Message text, sender names and available message times are kept with the meeting transcript | Chat can be included with the text sent to your chosen AI service for a summary |
| **Meeting audio and your microphone** (Chrome only, and only if you pick the "Microphone + tab audio" source, or "Microphone only" for an in-person meeting) | On your device, as an original recording until you delete it | Live transcription sends audio during the call. Record-only mode sends audio after the meeting if automatic summaries are on, or when you request transcription. In-person meetings send only your microphone audio, and never to the developer. |
| **Transcripts and summaries** | On your device: the current meeting and all archived sessions (Past sessions) | To your chosen AI service, to clean up or summarize them |
| **Meeting details** from recorded sessions, including the tab title, start and end times, Google Meet code when available, and participant names | On your device | Summaries can send the meeting title and participant names along with the transcript |
| **API keys** you enter | In local extension storage. In Chrome, unticking "Remember key on this device" makes newly entered keys session-only. Use "Clear saved key" to remove a previously saved copy. Keys are never synced | With requests to the configured provider endpoint |
| **Settings** | On your device | Nowhere |
| **Saved files** (when you export or use auto-save) | Chrome: the folder you pick. Firefox: Downloads/Leka Meet | Nowhere |

"Your chosen AI service" is whatever you set up: an OpenAI-compatible service, Anthropic Claude, Z.ai GLM, Google Gemini, Groq, a server on your own computer, or an AI command-line tool installed on your computer. If you choose a cloud-synced meeting folder, your sync client can send the full library, including recordings, to that provider and people with access to the folder. An installed command-line tool may send meeting text to its own provider using your existing sign-in. Each service handles that data under its own privacy policy.

**Teams transcript recovery.** During a caption session, Leka Meet can read earlier entries that Teams makes available in the meeting's Transcript pane, including speech from before you pressed Start. If Teams closes captions when you return from picture-in-picture, Leka Meet can try to reopen the existing transcript and match its entries to live captions by speaker and text. This uses your access to the meeting. It does not start a Teams recording or Teams transcription.

**Automatic summaries.** With Auto-summary enabled (the default) and an AI provider configured, Leka Meet sends the transcript and any captured chat to that provider when the meeting ends. You can choose the summary language and switch Auto-summary on or off before the meeting or in Settings. Turning it off disables automatic summaries and automatic transcription of record-only audio. Live audio transcription and automatic speaker cleanup, if enabled, send data independently.

## The optional helper

The Leka Meet helper is a small program you can install separately on your computer. It never connects to the internet. It is used to:

- store and search a local SQLite meeting library when you connect it in Past sessions or use a supported auto-save folder. It stores meeting text, speaker names, dates and original recordings outside the browser profile. A complete meetings.sqlite snapshot is saved alongside your meeting folders and merged on other devices using that folder. Only text and metadata enter the search index;
- open a meeting's saved folder, or move it to the Trash when you delete the meeting (it looks for the folder by name inside your home folder and requires a matching `leka-meet.json` marker before moving a folder to the Trash);
- run an AI command-line tool (Codex, Claude Code, Gemini CLI) on your computer, using that tool's own sign-in. Leka Meet never reads that tool's credentials.

## Permissions, in plain words

- **Meeting site access** covers Google Meet at `meet.google.com` and Teams on the web at `teams.cloud.microsoft` and `teams.microsoft.com/v2/`. Leka Meet checks the tab address to identify the call. Past sessions keeps details about meetings you record. Leka Meet does not request your browser history.
- **Scripting** lets the extension attach its bundled reader when you start transcription in an already-open Google Meet or Microsoft Teams tab. It can then read captions still on screen and follow new ones without refreshing the call. On Google Meet, the bundled chat reader also supports optional chat capture.
- **Tab audio and microphone** (Chrome): only for the "Microphone + tab audio" source, or the microphone alone for an in-person meeting, after you allow it. Listing your microphones may briefly open the microphone when permission is needed, and release it at once.
- **Captions in Chrome**: if captions stay off, turn them on in your meeting’s caption controls.
- **Other websites** (optional): the host of each AI service you configure, asked when you save its settings.
- **Downloads** (Firefox): to save transcripts and summaries to your Downloads folder.
- **Native messaging**: to talk to the optional helper.

## Deleting your data

- Delete a meeting under Past sessions. If its files were saved, they are moved to the Trash (or, with your confirmation, deleted).
- Remove a key with the key-clearing button in provider settings. Revoke it at your AI service if needed.
- Removing the extension deletes everything it stored in the browser. The connected device library and exported backup files stay on disk. Reconnect the library or import a backup to recover your meetings and recordings. The helper retains deletion records so synced devices can apply them. Remove exported copies and cloud backups separately.

## Children

Leka Meet is not directed at children.

## Changes and contact

If this policy changes, the date at the top changes too, and the store listing links to the new version.
Questions: open an issue at https://github.com/golfpavat/leka-meet/issues
