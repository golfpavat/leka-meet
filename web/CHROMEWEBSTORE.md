# Chrome Web Store listing for Leka Meet

> Last updated: 2026-12-09 · Version 0.2.27
> Copy each field into the Chrome Web Store Developer Dashboard. Firefox's listing is in `web-firefox/AMO.md`.

## Store listing tab

**Name**
Leka Meet

**Summary** (132 characters max; manifest description)
Transcribe Google Meet and Microsoft Teams with speaker names. Get summaries using your own AI key or a local AI tool.

**Description**

Leka Meet writes down who said what in Google Meet and Microsoft Teams web calls. Choose a summary language and turn on Auto-summary to get a summary when the call ends.

WHAT IT DOES
• Read live captions with speaker names on Meet or Teams, without an AI key. Recover missed speech from available Teams transcript history. On Meet, you can also include meeting chat.
• Or record the meeting tab and your microphone, and turn the speech into text with a speech-to-text service you choose. Transcribe live, or record now and transcribe later.
• With Auto-summary enabled, get key points, decisions and action items in the background.
• Past sessions: all retained meetings in one place, with its transcript and summary. Transcribe or summarize an older recording any time.
• Save each meeting automatically to a folder you pick: transcript (text, subtitles, JSON), cleaned transcript, summary and recording.
• Compact recordings: 16 kHz WAV, or Opus for files about ten times smaller.

USE YOUR OWN AI
• OpenAI-compatible services, Anthropic Claude, Google Gemini, Z.ai GLM and Groq, with your own key.
• Or a server on your own computer, or an AI command-line tool you already use (Codex, Claude Code, Gemini CLI) through the optional Leka Meet helper.

PRIVATE BY DESIGN
• No account, no analytics, no tracking. The developer receives nothing.
• Transcripts, recordings and keys are stored locally. Your configured services receive meeting text or audio and the key used for each request.
• Turn off automatic summaries to keep record-only audio for manual transcription. Live transcription sends audio during the call.

HOW TO USE
1. Join a Google Meet or Microsoft Teams call in the browser.
2. Click the Leka Meet icon to open the side panel.
3. Choose your AI service and paste your key (or skip this and use captions only).
4. Choose the summary language and press Start transcribing. If captions are off, use the meeting's caption controls. You can also open Transcript in Teams.

GOOD TO KNOW
• Speaker names come from the labels Meet or Teams displays. Teams may show a label such as Speaker 1.
• Claude has no speech-to-text service. For recorded audio, pick a service that does (for example Groq, OpenAI-compatible or Gemini).
• Opening saved folders, moving them to the Trash, and AI command-line tools need the optional helper (a small program you install from the project page).

**Category**: Productivity → Tools
**Language**: English

## Graphics

| Asset | Size | Status | File |
|---|---|---|---|
| Icon | 128×128 PNG | ✅ | `icons/icon-128.png` (also 16, 32, 48) |
| Screenshot 1: live transcript with speaker names (side panel during a call) | 1280×800 | ✅ | `store-assets/screenshots/01-live-transcript.png` |
| Screenshot 2: the summary, ready when the call ends | 1280×800 | ✅ | `store-assets/screenshots/02-summary.png` |
| Screenshot 3: Past sessions with a timestamped transcript | 1280×800 | ✅ | `store-assets/screenshots/03-past-sessions-transcript.png` |
| Screenshot 4: your AI, your key (settings, automatic summary) | 1280×800 | ✅ | `store-assets/screenshots/04-your-ai-settings.png` |
| Screenshot 5: summary templates (built-in and your own) | 1280×800 | ✅ | `store-assets/screenshots/05-templates.png` |
| Small promo tile | 440×280 PNG (24-bit, no alpha) | ✅ | `store-assets/promo-tile-440x280.png` |
| Promo video (YouTube link) | 1280×720 MP4, 15 s | ⬜ optional | `store-assets/demo-15s.mp4` — upload to YouTube (unlisted) and paste the link here |

Screenshots must use made-up meetings and names, never a real call.

## Privacy practices tab

Copy the text under each heading into the corresponding Dashboard field. The Host permission justification is a single field covering both required meeting sites and optional provider access. After entering the answers, choose **Save Draft**. [Chrome Web Store privacy field guide](https://developer.chrome.com/docs/webstore/cws-dashboard-privacy)

### Single purpose description

Leka Meet creates speaker-labeled transcripts of Google Meet and Microsoft Teams web calls and can summarize them in the user's chosen language. It reads live captions and can fill gaps from the transcript Teams displays to the user. Google Meet users can include meeting chat. Users can also choose to record meeting audio and their microphone for transcription. Transcripts and summaries are saved on the device and can be exported. Optional AI processing uses a provider or command-line tool the user configures. Users can turn Auto-summary on or off before a meeting.

### Permission justifications

**storage**

Keeps settings, the current meeting, past sessions and the provider API keys the user chooses to remember on the device. Keys entered for the browser session can be held in session storage.

**scripting**

When the user starts transcription in an already-open Google Meet or Microsoft Teams call, Leka Meet checks the tab's URL and attaches its bundled reader if needed. It captures captions already on screen, speaker names and new captions without refreshing the call. On Teams it can also read the displayed Transcript pane to recover missed speech. On Google Meet it loads a bundled chat reader for optional meeting chat capture.

**sidePanel**

Shows Start and Stop, the live speaker-labeled transcript, the last meeting result and Settings beside the call. The user can read captions and control transcription while keeping the meeting in view.

**offscreen**

Chrome's background service worker uses an offscreen document to capture and encode the audio inputs the user enables for a meeting. This lets recording continue while the user switches tabs. It also decodes saved audio for later transcription.

**tabCapture**

When the user starts an audio session and enables meeting audio, Leka Meet captures sound from the selected Google Meet or Microsoft Teams tab so that other participants' speech can be recorded and transcribed. The user can still hear the call.

**tabs**

Reads a tab's address to identify a supported Google Meet or Microsoft Teams call, uses the meeting tab's title to name the session and detects when that tab closes or leaves the meeting. It also opens extension pages such as Past sessions.

**nativeMessaging**

Communicates with the optional Leka Meet helper installed separately by the user. When the user connects the device library, the helper keeps a searchable SQLite archive and original recordings on the user’s device across extension reinstalls. Selecting an auto-save folder also saves a complete SQLite snapshot in that folder. Other devices can merge it through the user’s own sync client. Only text and metadata enter the search index. The helper can open a meeting's saved folder, move it to the Trash when the meeting is deleted, and pass meeting text to a user-configured AI command-line tool such as Codex, Claude Code or Gemini CLI for cleanup or summarization.

**alarms**

Periodically wakes the background service worker during long meetings so it can continue managing the recording and transcription session.

**unlimitedStorage**

Meeting transcripts and audio recordings are stored on the device and can exceed Chrome's default extension storage quota. This permission provides room for the local meeting archive and recording database.

**Host permission justification**

Required meeting pages are https://meet.google.com/*, https://teams.cloud.microsoft/* and https://teams.microsoft.com/v2/*. Leka Meet identifies the meeting and reads its title, speaker names and captions. On Teams it can read visible Transcript entries and timestamps to recover missed speech. On Meet it can include chat when enabled. Optional patterns https://*/*, http://localhost/*, http://127.0.0.1/* and http://[::1]/* support user-configured AI and speech-to-text services, including local servers. Leka Meet requests access to the configured service origins as needed. It sends meeting text for cleanup or summaries and audio for transcription to the corresponding provider, with its key when required.

### Remote code

Select **No, I am not using remote code**. The extension runs packaged scripts. It treats responses from configured AI providers as data.

### Data usage

| Dashboard category | Select | What the extension handles |
|---|---|---|
| Personally identifiable information | Yes | Speaker and participant names from captions, Teams transcript history and optional Meet chat. |
| Health information | No | The extension has no health-data feature. |
| Financial and payment information | No | The extension has no financial or payment-data feature. |
| Authentication information | Yes | User-supplied provider API keys are stored on the device and used to authenticate requests to the configured service. |
| Personal communications | Yes | Spoken contributions, meeting transcripts, optional meeting and microphone audio, and optional Google Meet chat messages. |
| Location | No | The extension has no location feature. |
| Web history | Yes | Limited to meetings the user records. Past sessions keeps the meeting tab title, session times and a Google Meet code when available. |
| User activity | No | The extension does not log the user's clicks, mouse movements, scrolling or keystrokes. |
| Website content | Yes | Captions, speaker labels, displayed Teams transcript entries and timestamps, optional Google Meet chat, and meeting tab audio when enabled. |

Web history is a conservative selection for the meeting records kept in Past sessions. The extension does not request Chrome's browsing history. Google includes locally handled data in its disclosure guidance. [Chrome Web Store user data FAQ](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq)

### Certifications

Review all three statements in the Dashboard and check them if they are true for your published item. They cover approved transfers only, use limited to the item's single purpose, and no use or transfer for creditworthiness or lending.

### Privacy policy URL

```text
https://github.com/golfpavat/leka-meet/blob/main/web/PRIVACY.md
```

Publish the matching policy to that URL and check that it mentions Microsoft Teams before submitting the store update.

## Distribution tab

- Visibility: **Unlisted** (chosen): only people with the link can find and install it. Installs and updates work like any store extension. Share the listing link (for example in the GitHub README); switch to Public any time.
- Regions: all.

## Before uploading

- [ ] `./package.sh` → upload `dist/ai-leka-chrome-<version>.zip`
- [ ] Privacy policy hosted, contact line filled in
- [ ] At least one 1280×800 screenshot
- [ ] After the first upload: put the store ID in `STORE_IDS` in `native-host/install.sh` and `$StoreIds` in `install.ps1`, then rebuild the helper bundle
- [ ] Optional: copy the dashboard's public key into your *development* copy's manifest as `"key"`, so it gets the store ID too (never upload a manifest with `"key"`; `package.sh` refuses)

## Known limitations

- Meet and Teams can change their caption layouts. Teams history recovery depends on the transcript available to the user.
- Claude has no speech-to-text service; AI command-line tools handle text only.
- The helper on Windows is untested.

## Version history

| Version | Date | Changes | Status |
|---|---|---|---|
| 0.2.0 | 2026-12-06 | Background summary when a meeting ends; Past sessions page; transcribe a recording later; 16 kHz WAV and Opus recordings; auto-save; open saved folder and move it to the Trash on delete (helper); `debugger` permission removed (Leka_Meet clicks Meet's own "Turn on captions" button; otherwise the user presses CC); icons. | Ready to submit |
| 0.1.0 | 2026-12-05 | Meet-caption transcript with speaker names, optional tab-audio speech-to-text, bring-your-own-key AI, local AI CLI, cleanup, summary, export. | Not published |
