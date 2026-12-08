# Leka_Meet Privacy Policy

_Last updated: 2026-12-06. Applies to Leka_Meet for Chrome (and other Chromium browsers) and Leka_Meet for Firefox._

**Leka_Meet's developer receives none of your data.** The extension has no account, no server, no analytics, no telemetry and no remotely loaded code. Everything it handles stays on your device, except what goes to the AI service you choose yourself.

## What Leka_Meet handles, and where it goes

| What | Where it is kept | Where it is sent |
|---|---|---|
| **Meeting captions** that Google Meet shows on the page (who said what) | On your device | To your chosen AI service, to tidy speaker names and write the summary |
| **Meeting audio and your microphone** (Chrome only, and only if you pick the "Microphone + tab audio" source) | On your device, as a recording for the 10 most recent meetings | Live transcription sends audio during the call. Record-only mode sends audio after the meeting if automatic summaries are on, or when you request transcription. |
| **Transcripts and summaries** | On your device: the current meeting and an archive of up to 50 sessions (Past sessions) | To your chosen AI service, to clean up or summarize them |
| **Meeting details**: meeting code, tab title, participant names shown in Meet | On your device | Summaries can send the meeting title and participant names along with the transcript |
| **API keys** you enter | In local extension storage. In Chrome, unticking "Remember key on this device" makes newly entered keys session-only. Use "Clear saved key" to remove a previously saved copy. Keys are never synced | With requests to the configured provider endpoint |
| **Settings** | On your device | Nowhere |
| **Saved files** (if you turn on auto-save) | Chrome: the folder you pick. Firefox: Downloads/Leka_Meet | Nowhere |

"Your chosen AI service" is whatever you set up: an OpenAI-compatible service, Anthropic Claude, Z.ai GLM, Google Gemini, Groq, a server on your own computer, or an AI command-line tool installed on your computer. Leka_Meet adds no other recipients. What that service does with the data is covered by **its** privacy policy.

**Automatic summaries.** With "Summarize automatically when the meeting ends" turned on (the default), the meeting's transcript is sent to your AI service when the meeting ends. Turning it off disables automatic summaries and automatic transcription of record-only audio. Live audio transcription and automatic speaker cleanup, if enabled, send data independently.

## The optional helper

The Leka_Meet helper is a small program you can install separately on your computer. It never connects to the internet. It is used to:

- open a meeting's saved folder, or move it to the Trash when you delete the meeting (it looks for the folder by name inside your home folder and requires a matching `leka-meet.json` marker before moving a folder to the Trash);
- run an AI command-line tool (Codex, Claude Code, Gemini CLI) on your computer, using that tool's own sign-in. Leka_Meet never reads that tool's credentials.

## Permissions, in plain words

- **Google Meet pages**: to read the captions and the meeting title.
- **Tab audio and microphone** (Chrome): only for the "Microphone + tab audio" source, after you allow it.
- **Captions in Chrome**: if captions stay off, turn them on using Meet’s CC button.
- **Other websites** (optional): the host of each AI service you configure, asked when you save its settings.
- **Downloads** (Firefox): to save transcripts and summaries to your Downloads folder.
- **Native messaging**: to talk to the optional helper.

## Deleting your data

- Delete a meeting under Past sessions. If its files were saved, they are moved to the Trash (or, with your confirmation, deleted).
- Remove a key with the key-clearing button in provider settings. Revoke it at your AI service if needed.
- Removing the extension deletes everything it stored in the browser. Files you saved to disk stay until you delete them.

## Children

Leka_Meet is not directed at children.

## Changes and contact

If this policy changes, the date at the top changes too, and the store listing links to the new version.
Questions: open an issue at https://github.com/golfpavat/leka-meet/issues
