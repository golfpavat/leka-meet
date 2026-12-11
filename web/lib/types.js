// Shared constants and helpers. No DOM, no chrome.* — safe to import anywhere.

export const SOURCE = Object.freeze({
  MEET_CAPTIONS: 'meet-captions',
  TAB_AUDIO: 'tab-audio',
  MIC: 'microphone', // an in-person meeting: the microphone only, no meeting tab
});
// Sources whose transcript comes from recorded audio (a speech-to-text provider is needed).
export const isAudioSource = (source) => source === SOURCE.TAB_AUDIO || source === SOURCE.MIC;

export const PROVIDER = Object.freeze({
  OPENAI_COMPATIBLE: 'openai-compatible',
  ANTHROPIC: 'anthropic',
  GLM: 'glm',
  GEMINI: 'gemini',
  GROQ: 'groq',
  CLI_CODEX: 'cli-codex',
  CLI_CLAUDE: 'cli-claude',
  CLI_GEMINI: 'cli-gemini',
});

export const CLI_PROVIDERS = Object.freeze([PROVIDER.CLI_CODEX, PROVIDER.CLI_CLAUDE, PROVIDER.CLI_GEMINI]);
// Providers that can turn audio into text (Claude and the local CLIs cannot).
export const STT_PROVIDERS = Object.freeze([PROVIDER.GROQ, PROVIDER.OPENAI_COMPATIBLE, PROVIDER.GEMINI, PROVIDER.GLM]);

export const NATIVE_HOST_NAME = 'com.meet_transcriber.native_host';

export const MSG = Object.freeze({
  // content script -> service worker
  CAPTION_EVENT: 'mt:caption-event',
  CHAT_EVENT: 'mt:chat-event',     // content/meet-chat.js: { messages: [{ id, sender, text, time, seenAt }] }
  CHAT_SWEEP: 'mt:chat-sweep',     // to the Meet tab at Stop: open the chat, read it all -> { messages }
  CAPTIONS_STATUS: 'mt:captions-status',
  MEETING_INFO: 'mt:meeting-info',
  MEETING_ENDED: 'mt:meeting-ended', // content script saw the call end
  MEET_MIC_STATE: 'mt:meet-mic-state', // Meet's mic label + muted state
  CONTENT_READY: 'mt:content-ready',
  // side panel -> service worker
  GET_STATE: 'mt:get-state',
  START_SESSION: 'mt:start-session',
  STOP_SESSION: 'mt:stop-session',
  CLEAR_SESSION: 'mt:clear-session', // stop if needed, then forget the active session
  SET_SETTINGS: 'mt:set-settings',
  SET_PROVIDER_KEY: 'mt:set-provider-key',
  CLEAR_PROVIDER_KEY: 'mt:clear-provider-key',
  SAVE_TRANSCRIPT: 'mt:save-transcript',
  CLEAN_TRANSCRIPT: 'mt:clean-transcript',
  SUMMARIZE: 'mt:summarize',
  EXPORT: 'mt:export',
  PING_NATIVE_HOST: 'mt:ping-native-host',
  TEST_PROVIDER: 'mt:test-provider',
  SAVE_AI_PROFILE: 'mt:save-ai-profile',   // { profile: { id?, name, provider, baseUrl, model }, key? } -> { profile, replaced }
  DELETE_AI_PROFILE: 'mt:delete-ai-profile', // { id }
  LIST_MODELS: 'mt:list-models',           // { provider, purpose: 'chat'|'stt', form: { cfg, key } } -> { models: [{ id, name }] }
  TEST_STT: 'mt:test-stt',
  // offscreen <-> service worker
  OFFSCREEN_READY: 'mt:offscreen-ready',
  START_CAPTURE: 'mt:start-capture',
  STOP_CAPTURE: 'mt:stop-capture',
  AUDIO_CHUNK: 'mt:audio-chunk',
  AUDIO_LEVELS: 'mt:audio-levels', // offscreen → panel, 4×/s while recording: { sessionId, tab, mic, micMuted } (0–1 or null)
  STREAM_PCM: 'mt:stream-pcm',
  RECORDING_PCM: 'mt:recording-pcm',
  RECORDING_OPUS: 'mt:recording-opus',
  DECODE_RECORDING: 'mt:decode-recording',
  RECORDING_READY: 'mt:recording-ready',
  MIC_SELECTED: 'mt:mic-selected',
  SET_MIC_STATE: 'mt:set-mic-state', // service worker -> offscreen: follow Meet's mic / mute
  PAGE_AUDIO_STATUS: 'mt:page-audio-status', // Meet tab -> service worker: what the page hook can see of the meeting's audio { sessionId, status }
  TRANSCRIBE_RECORDING: 'mt:transcribe-recording',
  GET_MIC_DEVICES: 'mt:get-mic-devices',
  CAPTURE_ERROR: 'mt:capture-error',
  // past sessions (history page) — every call names a session by id
  LIST_SESSIONS: 'mt:list-sessions',       // -> { sessions: [summary rows], activeId }
  GET_SESSION: 'mt:get-session',           // { id } -> { session, hasRecording } or { error, code: 'session-not-found' }
  DELETE_SESSION: 'mt:delete-session',     // { id } -> { deleted: true }
  PROCESS_SESSION: 'mt:process-session',   // { id, steps: ['transcribe'|'clean'|'summarize'] } -> { started: true }
  EXPORT_SESSION: 'mt:export-session',     // { id, format } -> { filename, mime, text }
  SESSIONS_CHANGED: 'mt:sessions-changed', // broadcast { id } when an archived session changed
  OPEN_HISTORY: 'mt:open-history',         // { id? } open the past-sessions page
  IMPORT_SESSIONS: 'mt:import-sessions',   // { sessions } read back from the output folder (lib/saved-sessions.js) -> { added }
  EDIT_SESSION: 'mt:edit-session',         // { id, edit } title or transcript corrections -> { ok, changed }
  SESSION_SAVED: 'mt:session-saved',       // { id, folder } outputs/streamed audio went to this subfolder
  RENAME_FOLDER: 'mt:rename-folder',       // { id, folder, newFolder, edit?: { title } }
  REVEAL_FOLDER: 'mt:reveal-folder',       // { id } open the session's saved folder (native helper)
  CLAIM_SAVE: 'mt:claim-save',           // { key, owner, action: 'claim'|'renew'|'done'|'release' } -> { claimed, done }: one panel saves each meeting/update
  TRASH_FOLDER: 'mt:trash-folder',         // { id } move the session's saved folder to the Trash (native helper)
  // state broadcast
  STATE_UPDATE: 'mt:state-update',
  KEEPALIVE: 'mt:keepalive',
});

// Default per-provider model + endpoint. Users override in settings.
export const PROVIDER_DEFAULTS = Object.freeze({
  [PROVIDER.OPENAI_COMPATIBLE]: {
    label: 'OpenAI-compatible',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    sttModel: 'whisper-1', // also: gpt-4o-transcribe, gpt-4o-transcribe-diarize
  },
  [PROVIDER.ANTHROPIC]: {
    label: 'Anthropic Claude',
    baseUrl: 'https://api.anthropic.com',
    model: 'claude-sonnet-4-5',
    sttModel: null, // Claude API has no audio transcription endpoint.
  },
  [PROVIDER.GLM]: {
    label: 'GLM (Zhipu / z.ai)',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    model: 'glm-4.6',
    sttModel: 'glm-asr', // best-effort; verify against your GLM endpoint.
  },
  [PROVIDER.GEMINI]: {
    label: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    model: 'gemini-2.5-flash',
    sttModel: 'gemini-2.5-flash', // Gemini accepts audio input.
  },
  [PROVIDER.GROQ]: {
    label: 'Groq',
    baseUrl: 'https://api.groq.com/openai/v1', // OpenAI-compatible
    model: 'llama-3.3-70b-versatile',
    sttModel: 'whisper-large-v3-turbo', // also: whisper-large-v3 (more accurate, slower)
  },
  [PROVIDER.CLI_CODEX]: { label: 'Local CLI: Codex', cli: 'codex', model: '' },
  [PROVIDER.CLI_CLAUDE]: { label: 'Local CLI: Claude', cli: 'claude', model: '' },
  [PROVIDER.CLI_GEMINI]: { label: 'Local CLI: Gemini', cli: 'gemini', model: '' },
});

export const MIN_SUMMARY_TEXT_SIZE = 12;
export const MAX_SUMMARY_TEXT_SIZE = 30;

export function summaryTextSize(value) {
  if (!Number.isInteger(value)) return DEFAULT_SETTINGS.summaryTextSize;
  return Math.max(MIN_SUMMARY_TEXT_SIZE, Math.min(MAX_SUMMARY_TEXT_SIZE, value));
}

export const DEFAULT_SETTINGS = Object.freeze({
  source: SOURCE.MEET_CAPTIONS,
  provider: PROVIDER.OPENAI_COMPATIBLE,
  autoEnableCaptions: true,
  autoClean: false, // run provider speaker-reconciliation automatically on stop
  autoSummarize: true, // after the meeting: summarize in the background (transcribes record-only audio first)
  captureChat: true,      // keep the messages typed in Meet's chat (lib/chat.js)
  chatSweepOnStop: true,  // at Stop, open Meet's chat panel for a moment to read every message
  setupDone: false, // the first-run setup card was finished or skipped
  summaryTextSize: 18,
  theme: 'auto', // 'auto' follows the system, or 'light' / 'dark'
  summaryTemplate: 'standard', // lib/templates.js id: built-in, or one of customTemplates
  aiProfiles: [],              // saved AI models (lib/ai-profiles.js): Past sessions can summarize again with any
  summaryLanguage: '',         // lib/languages.js code; '' = the language the meeting was held in
  summaryAiProfile: '',        // id of a saved model (aiProfiles) used for summaries; '' = the AI provider above
  customTemplates: [],         // the user's own summary templates
  sttLanguage: '', // e.g. "en"; empty = auto
  sttProvider: '', // '' = same as the AI provider; else one of STT_PROVIDERS
  chunkSeconds: 10,
  // audio capture (tab-audio source)
  recordMode: 'live',
  recordFormat: 'opus',
  captureMic: true,   // record your microphone too (mixed with meeting tab)
  streamToDisk: false, // write arriving audio chunks with the File System Access API
  captureTab: true,   // capture meeting tab audio
  micDeviceId: '',    // '' = follow Google Meet's mic (by label); set to force a device
  followMeetMute: true, // silence my mic in the recording while muted in Meet
  storeKeysLocally: true, // chrome.storage.local vs chrome.storage.session
  // per-provider non-secret config; keys are stored separately, never in settings
  providers: {},
});

export function makeSegment({ speaker, text, startMs = 0, endMs = 0, source = SOURCE.MEET_CAPTIONS, provisional = false, speakerId = null }) {
  return {
    id: crypto.randomUUID(),
    speaker: speaker || 'Unknown',
    speakerId: speakerId ?? null,
    text: (text ?? '').trim(),
    startMs,
    endMs,
    source,
    provisional,
    at: Date.now(),
  };
}
