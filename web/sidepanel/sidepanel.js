// Side panel controller. All DOM built with textContent — never innerHTML for
// transcript/provider content. No inline scripts/handlers.

import { MSG, SOURCE, isAudioSource, PROVIDER, CLI_PROVIDERS, PROVIDER_DEFAULTS, STT_PROVIDERS, DEFAULT_SETTINGS } from '../lib/types.js';
import { openStreamingWav, appendPcm16, closeStreamingWav, base64ToInt16 } from '../lib/streaming-wav.js';
import { createFeedback, feedbackError, friendlyError } from './feedback.js';
import { fillTemplateSelect, describeTemplate } from '../templates/picker.js';
import { applyIcons, wireReveal } from './icons.js';
import { summaryLine, meetingTitle, setLine } from './result-card.js';
import { openSavedFolder } from './saved-folder.js';
import { createViews } from './views.js';
import { createSetup, saveProviderForm, formSnapshot } from './setup.js';
import { attachModelPicker } from './model-picker.js';
import { attachSavedModels } from './saved-models.js';
import { attachHelperSetup } from './helper-setup.js';
import { profileText, settingsAiText } from '../lib/ai-profiles.js';
import { applySummaryTextSize, bindPanelTheme } from './theme.js';
import { APP_NAME, DATA_APP_ID } from '../lib/brand.js';
import { fillLanguageSelect } from '../lib/languages.js';
import { meetingFolderName } from '../lib/naming.js';
import { sessionsFromDirectory } from '../lib/saved-sessions.js';
import { base64ToBuffer } from '../offscreen/wav.js';
import { putRecording, getRecording, hasRecording, recordingBytes } from '../lib/recordings.js';

const $ = (id) => document.getElementById(id);

const els = {
  status: $('status'), source: $('source'), captionsStatus: $('captions-status'),
  start: $('start'), stop: $('stop'),
  providerForm: $('provider-form'), provider: $('provider'),
  apiKey: $('api-key'), toggleKey: $('toggle-key'), baseUrl: $('base-url'), model: $('model'),
  storeKeysLocally: $('store-keys-locally'), clearKey: $('clear-key'),
  byokFields: $('byok-fields'), cliFields: $('cli-fields'), sttFields: $('stt-fields'),
  cliModel: $('cli-model'), pingNative: $('ping-native'), nativeStatus: $('native-status'),
  sttModel: $('stt-model'), sttProvider: $('stt-provider'), sttKeyField: $('stt-key-field'), sttApiKey: $('stt-api-key'), testStt: $('test-stt'), sttMsg: $('stt-msg'), sttLanguage: $('stt-language'), sttNote: $('stt-note'), baseUrlField: $('base-url-field'), sttBaseUrlField: $('stt-base-url-field'), sttBaseUrl: $('stt-base-url'),
  providerMsg: $('provider-msg'), saveProvider: $('save-provider'),
  transcript: $('transcript'), segCount: $('seg-count'),
  clean: $('clean'), summarize: $('summarize'), cleaned: $('cleaned'), summary: $('summary'),
  clear: $('clear'),
  announcer: $('sr-announcer'), errors: $('errors'), aiStatus: $('ai-status'), aiProgress: $('ai-progress'),
  audioExtra: $('audio-extra'), recordMode: $('record-mode'), recordFormat: $('record-format'), captureMic: $('capture-mic'), followMeetMute: $('follow-meet-mute'), captureTab: $('capture-tab'),
  micDevice: $('mic-device'), refreshMics: $('refresh-mics'), micHint: $('mic-hint'),
  transcribeRecording: $('transcribe-recording'), downloadWav: $('download-wav'), testProvider: $('test-provider'),
  autoSave: $('auto-save'), chooseDir: $('choose-dir'), saveNow: $('save-now'), saveDirStatus: $('save-dir-status'),
  streamToDisk: $('stream-to-disk'),
  openHistory: $('open-history'), lastSession: $('last-session'), lastSessionText: $('last-session-text'), openLastSession: $('open-last-session'),
  autoSummarize: $('auto-summarize'), captureChat: $('capture-chat'), chatSweep: $('chat-sweep'),
  profileName: $('profile-name'),
};
// ---- streaming-to-disk (recordings via File System Access; serialized) ----
let streamWriter = null;
let streamQueue = Promise.resolve();
const streamedFolders = new Map(); // session id → committed folder and audio extension

let state = { session: null, settings: { ...DEFAULT_SETTINGS }, hasKey: {} };
let currentProvider = PROVIDER.OPENAI_COMPATIBLE;
let captionsOn = false;
let historyOpen = false;
let readyTarget = null;

function captionTabId() {
  return state.session?.status === 'recording' ? state.session.tabId : readyTarget?.tabId;
}

async function refreshCaptionStatus() {
  const tabId = captionTabId();
  if (tabId == null) { renderCaptionsStatus(false); return; }
  const reply = await chrome.tabs.sendMessage(tabId, { type: 'mt:captions-state' }).catch(() => null);
  if (captionTabId() === tabId) renderCaptionsStatus(reply?.regionFound, reply?.historyOpen);
}

function onTargetChange(target) {
  readyTarget = target;
  if (state.session?.status !== 'recording') refreshCaptionStatus();
}
let shownSessionError = null; // last session error shown as a card (don't repeat it)
let shownSttError = null;

// ---------- messaging ----------

for (const [id, summarySizeStep] of [['summary-size-down', -1], ['summary-size-up', 1]]) {
  $(id).addEventListener('click', () => send(MSG.SET_SETTINGS, { summarySizeStep }).catch(showError));
}

const renderTheme = bindPanelTheme(theme => send(MSG.SET_SETTINGS, { patch: { theme } }), showError);

function send(type, payload = {}) {
  return chrome.runtime.sendMessage({ type, ...payload }).then((res) => {
    if (res && res.error) throw new Error(res.error);
    return res;
  });
}

// Like send(), but give up after ms with a clear error (for steps that should be quick).
function sendWithin(ms, type, payload = {}) {
  let timer;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(feedbackError("The recorder didn't answer", ['Reload the extension, then press Start again.'], `${type}: no reply after ${ms / 1000}s`)), ms); });
  return Promise.race([send(type, payload), timeout]).finally(() => clearTimeout(timer));
}

function announce(msg) { els.announcer.textContent = msg; }

function setAiBusy(on, msg = '') {
  if (els.aiProgress) { els.aiProgress.hidden = !on; }
  if (els.aiStatus) { els.aiStatus.textContent = on ? msg : (msg || ''); }
  els.clean?.setAttribute('aria-busy', String(on));
  els.summarize?.setAttribute('aria-busy', String(on));
  announce(on ? msg : (msg || 'Done.'));
}
// Which field an error is about, so its card shows right there (not at the top).
function errorField(f, err) {
  const raw = `${f.detail || ''} ${err?.message || err || ''}`;
  const s = state.settings || {};
  const sttOwn = isAudioSource(s.source) && !!s.sttProvider && s.sttProvider !== s.provider;
  const sttLabel = sttOwn ? PROVIDER_DEFAULTS[s.sttProvider]?.label : '';
  const aboutStt = (!!sttLabel && raw.includes(sttLabel)) || /speech-to-text|transcri/i.test(raw);
  switch (f.title) {
    case 'API key missing': case 'API key rejected': return aboutStt && sttOwn ? 'stt-api-key' : 'api-key';
    case 'Model not found': return aboutStt ? 'stt-model' : 'model';
    case "Can't reach the provider": case 'Access not allowed': return aboutStt && sttOwn ? 'stt-provider' : 'base-url';
    case "This provider can't transcribe audio": return 'stt-provider';
    case 'Microphone not found': return 'mic-device';
    case 'Microphone is blocked': return 'capture-mic';
    default: return null;
  }
}
const fb = createFeedback({ errorsEl: els.errors, announce, fieldFor: (f, err) => revealField(errorField(f, err)) });
const { act, toast } = fb;
function showError(err) { fb.showError(err); }
function clearError() { fb.clearError(); }

// keepalive port
try {
  const port = chrome.runtime.connect({ name: 'keepalive' });
  setInterval(() => { try { port.postMessage({ type: MSG.KEEPALIVE }); } catch { /* ignore */ } }, 20000);
} catch { /* ignore */ }

// ---------- rendering (safe DOM) ----------

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
}

function renderTranscript() {
  const session = state.session;
  const segments = session?.segments || [];
  els.transcript.replaceChildren();
  let nFinal = 0;
  for (const s of segments) {
    if (!s.text) continue;
    if (!s.provisional) nFinal++;
    const turn = el('p', `turn${s.provisional ? ' provisional' : ''}`);
    turn.append(el('span', 'speaker', `${s.speaker || 'Unknown'}: `));
    turn.append(el('span', 'text', s.text));
    els.transcript.append(turn);
  }
  els.segCount.textContent = nFinal ? `${nFinal} segment${nFinal === 1 ? '' : 's'}` : '';
  // stick to bottom
  els.transcript.scrollTop = els.transcript.scrollHeight;

  els.clean.disabled = els.summarize.disabled = nFinal === 0;
}

function renderCleaned() {
  const cleaned = state.session?.cleaned;
  els.cleaned.replaceChildren();
  if (!cleaned) return;
  if (cleaned.segments?.length) {
    for (const s of cleaned.segments) {
      const turn = el('p', 'turn');
      turn.append(el('span', 'speaker', `${s.speaker || 'Unknown'}: `));
      turn.append(el('span', 'text', s.text));
      els.cleaned.append(turn);
    }
  } else if (cleaned.raw) {
    els.cleaned.append(el('pre', '', cleaned.raw)); // textContent — safe
  }
}

function renderSummary() {
  els.summary.textContent = state.session?.summary || '';
}

// Show which mic Meet is using and whether it's muted (tab-audio recording).
const MIC_HINT = 'The microphone to record. The system default, unless you pick a device.';
const MIC_HINT_FOLLOWS = 'Follows the mic your meeting is using. Pick a device only to override it.';
function renderMeetMic() {
  if (!els.micHint) return;
  const m = state.session?.status === 'recording' ? state.session.meetMic : null;
  if (!m || (!m.label && m.muted == null)) {
    // no meeting mic (yet), or an in-person meeting that records the mic alone
    els.micHint.textContent = els.source?.value === SOURCE.MIC ? MIC_HINT : MIC_HINT_FOLLOWS;
    return;
  }
  const follow = !(state.settings?.micDeviceId);
  const parts = [];
  if (m.label) parts.push(follow ? `Following meeting microphone: ${m.label}` : `Meeting microphone: ${m.label} (you picked a different mic)`);
  if (m.muted === true) parts.push(state.settings?.followMeetMute !== false ? 'muted in the meeting, your mic is silent in the recording' : 'muted in the meeting');
  els.micHint.textContent = parts.join(' · ');
}

function renderRecording() {
  const recording = state.session?.recording;
  const has = !!recording?.durationMs && !(recording.diskOnly && state.session.recordMode !== 'record-only');
  if (els.downloadWav) els.downloadWav.disabled = !has;
  if (els.transcribeRecording) els.transcribeRecording.disabled = !has;
  const actions = document.getElementById('record-actions');
  if (actions) actions.hidden = !has; // only meetings with a recording (audio mode)
}

function renderStatus() {
  const s = state.session;
  try {
  els.status.toggleAttribute('data-stt-error', s?.status === 'recording' && !!s.sttError);
  // shown too (not only announced): the transcript is empty for a reason
  els.status.toggleAttribute('data-stt-pending', s?.status === 'recording' && !!s.sttPending && !s.sttError);
  const providerLabel = PROVIDER_DEFAULTS[state.settings?.provider]?.label || '';
  if (!s) { els.status.textContent = `Idle. Provider: ${providerLabel}.`; delete els.status.dataset.live; els.start.disabled = false; els.stop.disabled = true; return; }
  let text;
  if (s.status === 'recording') text = `Recording${s.meetingCode ? ` (${s.meetingCode})` : ''}`;
  else if (s.status === 'error') text = `Not recording: ${friendlyError(s.error).title.toLowerCase()}.`;
  else { const n = nFinalCount(s); text = `Stopped. ${n} segment${n === 1 ? '' : 's'}.`; }
  if (s.sttError && s.status === 'recording') text += ` · transcription paused: ${friendlyError(s.sttError).title.toLowerCase()}`;
  else if (s.sttPending && s.status === 'recording') text += ' · speech-to-text is not set up: the audio is recorded, transcribe it later from Past sessions';
  if (els.status.textContent !== text) { els.status.textContent = text; fb.pulseText(els.status); }
  if (s.status === 'recording') els.status.dataset.live = ''; else delete els.status.dataset.live;
  els.start.disabled = s.status === 'recording';
  els.stop.disabled = s.status !== 'recording';
  } catch (e) { console.warn('renderStatus', e); els.start.disabled = false; }
}

const nFinalCount = (s) => (s?.segments || []).filter((x) => !x.provisional).length;

function renderCaptionsStatus(on, transcriptPane = false) {
  historyOpen = !!transcriptPane;
  captionsOn = !!on;
  const recordingCaptions = state.session?.status === 'recording' && state.session.source === SOURCE.MEET_CAPTIONS;
  const card = $(recordingCaptions ? 'transcript-card' : 'ready-card');
  if (els.captionsStatus.parentElement !== card) card.append(els.captionsStatus);
  let text = captionsOn ? 'Captions: on.' : 'Captions: not found yet.';
  if (historyOpen) text = 'Reading Teams transcript history.';
  if (!captionsOn && readyTarget?.provider === 'Microsoft Teams' && (!recordingCaptions || state.session.tabId === readyTarget.tabId)) text = 'Open Transcript or Live captions in Teams to capture speech.';
  if (els.captionsStatus.textContent !== text) els.captionsStatus.textContent = text;
}

// ---------- provider form ----------

const CLI = new Set(CLI_PROVIDERS);

function providerDefaults(p) { return PROVIDER_DEFAULTS[p] || {}; }

// STT provider: '' = same as the AI provider. Claude and local CLIs can't transcribe.
function effectiveSttProvider() { return els.sttProvider?.value || els.provider.value; }
function renderSttFields() {
  if (!els.sttProvider) return;
  const ai = els.provider.value;
  const stt = effectiveSttProvider();
  const capable = STT_PROVIDERS.includes(stt);
  const separate = !!els.sttProvider.value && els.sttProvider.value !== ai;
  const keyProvider = separate ? stt : '';
  if (els.sttApiKey.dataset.provider !== keyProvider) els.sttApiKey.value = '';
  els.sttApiKey.dataset.provider = keyProvider;
  els.sttKeyField.hidden = !separate;
  if (els.sttBaseUrl) {
    els.sttBaseUrlField.hidden = !separate;
    if (els.sttBaseUrl.dataset.provider !== keyProvider) els.sttBaseUrl.value = separate ? (state.settings?.providers?.[stt]?.baseUrl || '') : '';
    els.sttBaseUrl.dataset.provider = keyProvider;
    els.sttBaseUrl.placeholder = providerDefaults(stt).baseUrl || 'https://…';
  }
  els.sttApiKey.placeholder = state.hasKey?.[stt] ? '(saved key on this device — type to replace)' : 'Enter API key';
  const d = providerDefaults(stt);
  els.sttModel.placeholder = d.sttModel || '(provider default)';
  els.sttModel.value = state.settings?.providers?.[stt]?.sttModel || '';
  if (!capable) {
    els.sttNote.textContent = `${d.label || stt} can't transcribe audio. Pick a speech-to-text provider above (e.g. Groq) — the AI provider is still used for cleanup and summaries.`;
  } else if (stt === PROVIDER.GROQ) {
    els.sttNote.textContent = 'Groq Whisper (whisper-large-v3-turbo by default). Base limits: 20 requests/min, 2,000/day, 7,200 audio seconds/hour. Each request is billed as at least 10 s, so the 10 s chunks waste nothing.';
  } else {
    els.sttNote.textContent = 'This provider can transcribe tab audio. Verify your account has the transcription model.';
  }
}

function applyProviderUI(p) {
  currentProvider = p;
  const isCli = CLI.has(p);
  els.cliFields.hidden = !isCli;
  els.byokFields.hidden = isCli;
  renderSttFields();
  if (!isCli) {
    const d = providerDefaults(p);
    if (!els.baseUrl.value) els.baseUrl.value = d.baseUrl || '';
    // Anthropic has no custom base for our purposes; still allow it
    els.baseUrlField.hidden = false;
    els.baseUrl.placeholder = d.baseUrl || 'https://…';
  }
  // audio sources need STT; an in-person meeting is the microphone alone
  const source = els.source.value;
  const audio = isAudioSource(source);
  const micOnly = source === SOURCE.MIC;
  els.sttFields.hidden = !audio;
  const hint = $('source-hint');
  if (hint) hint.textContent = micOnly
    ? `Records your microphone only: for a meeting in the same room. Pick your microphone below, then press Start.`
    : source === SOURCE.TAB_AUDIO
      ? `Live captions are optional here. If they are on, ${APP_NAME} uses them only to learn who is speaking, for the cleaned transcript.`
      : `Use live captions or open the Teams Transcript pane. ${APP_NAME} tries to turn on live captions. In Teams, choose More → Language and speech → Show live captions if needed.`;
  if (els.audioExtra) els.audioExtra.hidden = !audio;
  // with the microphone alone there is no meeting tab and no Meet mic to follow
  for (const field of [els.captureTab, els.captureMic, els.followMeetMute]) {
    const wrapper = field?.closest('.field');
    if (wrapper) wrapper.hidden = micOnly;
  }
  if (els.captionsStatus) els.captionsStatus.hidden = micOnly;
}

function fillProviderForm(settings, hasKey) {
  renderTheme(settings.theme);
  const p = settings.provider || PROVIDER.OPENAI_COMPATIBLE;
  els.provider.value = p;
  els.source.value = settings.source || SOURCE.MEET_CAPTIONS;
  const cfg = (settings.providers && settings.providers[p]) || {};
  const d = providerDefaults(p);
  els.baseUrl.value = cfg.baseUrl || d.baseUrl || '';
  els.model.value = (CLI.has(p) ? '' : (cfg.model || '')) || '';
  els.model.placeholder = d.model || '(provider default)';
  if (els.sttProvider) els.sttProvider.value = settings.sttProvider || '';
  els.cliModel.value = cfg.model || '';
  els.sttLanguage.value = settings.sttLanguage || '';
  els.storeKeysLocally.checked = settings.storeKeysLocally !== false;
  els.recordFormat.value = settings.recordFormat || 'opus';
  if (els.recordMode) els.recordMode.value = settings.recordMode || 'live';
  if (els.captureMic) els.captureMic.checked = settings.captureMic !== false;
  if (els.followMeetMute) els.followMeetMute.checked = settings.followMeetMute !== false;
  if (els.captureTab) els.captureTab.checked = settings.captureTab !== false;
  if (els.micDevice) els.micDevice.value = settings.micDeviceId || '';
  if (els.autoSave) els.autoSave.checked = settings.autoSave === true;
  if (els.autoSummarize) els.autoSummarize.checked = settings.autoSummarize !== false;
  renderChatSettings(settings);
  renderTemplatePicker(settings);
  if (els.streamToDisk) els.streamToDisk.checked = settings.streamToDisk === true;
  // never echo the key back; show only a placeholder
  els.apiKey.value = '';
  els.apiKey.placeholder = hasKey?.[p] ? '(saved key on this device — type to replace)' : 'Enter API key';
  applyProviderUI(p);
}

function readProviderCfg() {
  const p = els.provider.value;
  const isCli = CLI.has(p);
  const cfg = {};
  if (isCli) {
    cfg.model = els.cliModel.value.trim();
  } else {
    if (els.baseUrl.value.trim()) cfg.baseUrl = els.baseUrl.value.trim();
    if (els.model.value.trim()) cfg.model = els.model.value.trim();
  }
  return { p, cfg };
}

// ---------- event handlers ----------

async function saveSource() {
  applyProviderUI(els.provider.value);
  try { await send(MSG.SET_SETTINGS, { patch: { source: els.source.value } }); toast('Saved'); renderMeetMic(); views?.refreshTarget?.(); return true; } catch (err) { showError(err); return false; }
}
els.source.addEventListener('change', saveSource);

async function persistAudioSetting(patch) {
  try { await send(MSG.SET_SETTINGS, { patch }); toast('Saved'); } catch (err) { showError(err); }
}
els.recordFormat.addEventListener('change', () => persistAudioSetting({ recordFormat: els.recordFormat.value }));
els.recordMode?.addEventListener('change', () => persistAudioSetting({ recordMode: els.recordMode.value }));
els.captureMic?.addEventListener('change', () => persistAudioSetting({ captureMic: els.captureMic.checked }));
els.followMeetMute?.addEventListener('change', () => persistAudioSetting({ followMeetMute: els.followMeetMute.checked }));
els.captureTab?.addEventListener('change', () => persistAudioSetting({ captureTab: els.captureTab.checked }));
els.micDevice?.addEventListener('change', () => persistAudioSetting({ micDeviceId: els.micDevice.value }));


els.refreshMics?.addEventListener('click', () => act(els.refreshMics, async () => {
  {
    // enumerateDevices needs mic permission for names; never wait on a prompt that can't show
    if ((await micPermissionState()) !== 'granted') {
      try { await openMicInPanel({ audio: true }); }
      catch (err) { await askMicInTab(err, ['In the tab that just opened, choose Allow.', 'Then press “List microphones” again.']); }
    }
    const devices = await navigator.mediaDevices.enumerateDevices();
    const mics = devices.filter((d) => d.kind === 'audioinput');
    const cur = els.micDevice.value;
    els.micDevice.replaceChildren();
    const def = document.createElement('option');
    def.value = ''; def.textContent = 'Same as meeting (automatic)';
    els.micDevice.append(def);
    for (const m of mics) {
      const o = document.createElement('option');
      o.value = m.deviceId; o.textContent = m.label || `Microphone ${m.deviceId.slice(0, 8) || '?'}`;
      els.micDevice.append(o);
    }
    if (cur) els.micDevice.value = cur;
    els.micHint.textContent = `${mics.length} mic(s) found. Leave on “Same as meeting” unless you want to override it.`;
    announce(`${mics.length} microphones listed.`);
  }
}));

els.transcribeRecording?.addEventListener('click', () => act(els.transcribeRecording, async () => {
  await send(MSG.TRANSCRIBE_RECORDING);
  if (state.session?.id) watchLastSession(state.session.id);
  toast('Transcribing in the background…');
}));

els.downloadWav?.addEventListener('click', () => act(els.downloadWav, async () => {
  {
    const rec = state.session?.id ? await getRecording(state.session.id) : null;
    const { bytes, mime, ext } = recordingBytes(rec);
    if (!bytes) throw new Error('No recording');
    const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
    const a = document.createElement('a');
    a.href = url; a.download = `meet-recording-${Date.now()}.${ext}`;
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast('Recording downloaded');
  }
}));

els.provider.addEventListener('change', () => {
  // load this provider's own saved endpoint/model (don't carry the previous provider's over)
  const p = els.provider.value; const c = state.settings?.providers?.[p] || {};
  els.baseUrl.value = c.baseUrl || '';
  if (CLI.has(p)) els.cliModel.value = c.model || '';
  else els.model.value = c.model || '';
  els.apiKey.value = '';
  els.apiKey.placeholder = state.hasKey?.[p] ? '(saved key on this device — type to replace)' : 'Enter API key';
  applyProviderUI(p);
});
els.sttProvider?.addEventListener('change', () => { renderSttFields(); });

// Ask for site access to these endpoints. Call straight from a click, before any await.
function askAccess(urls) {
  const origins = [];
  for (const u of urls) {
    if (!u) continue;
    let origin = null;
    try { origin = new URL(u).origin; } catch { /* invalid URL; the request will say so */ }
    if (origin && /^https?:\/\//.test(origin) && !origins.includes(`${origin}/*`)) origins.push(`${origin}/*`);
  }
  return origins.length ? chrome.permissions.request({ origins }).then((ok) => ({ ok, origins })) : Promise.resolve({ ok: true, origins });
}
const notAllowed = (origins) => feedbackError('Access not allowed', ['Try again and choose Allow.'], `Not granted: ${origins.join(', ')}`);

const savedModels = attachSavedModels({
  send, act: fb.act, toast: (t) => fb.toast(t),
  loadForm: (prof) => {
    els.provider.value = prof.provider;
    els.provider.dispatchEvent(new Event('change')); // that provider's own fields first
    if (CLI.has(prof.provider)) els.cliModel.value = prof.model || '';
    else { els.baseUrl.value = prof.baseUrl || ''; els.model.value = prof.model || ''; }
    applyProviderUI(prof.provider);
    els.providerForm.scrollIntoView({ block: 'start' });
  },
});

// What the STT part of the form says right now (saved or not), for Test.
function sttFormNow() {
  const { p, cfg } = readProviderCfg();
  const prov = (els.sttProvider && els.sttProvider.value) || p;
  const own = prov !== p;
  const baseUrl = own ? (els.sttBaseUrl?.value.trim() || '') : (cfg.baseUrl || '');
  const sttModel = els.sttModel.value.trim();
  return {
    provider: prov,
    cfg: { ...(baseUrl ? { baseUrl } : {}), ...(sttModel ? { sttModel } : {}) },
    key: (own ? els.sttApiKey?.value : els.apiKey.value)?.trim() || '',
    language: els.sttLanguage.value.trim(),
    url: baseUrl || state.settings?.providers?.[prov]?.baseUrl || providerDefaults(prov).baseUrl,
  };
}

// Browse the models the endpoint lists (what is typed counts, saved or not).
const aiEndpoint = () => { const { p, cfg } = readProviderCfg(); return { p, cfg, key: els.apiKey.value.trim(), url: cfg.baseUrl || state.settings?.providers?.[p]?.baseUrl || providerDefaults(p).baseUrl }; };
attachModelPicker(els.model, {
  cacheKey: () => { const e = aiEndpoint(); return [e.p, e.url, e.key].join('\n'); },
  load: () => {
    const e = aiEndpoint();
    return askAccess([e.url]).then(({ ok, origins }) => { // asked inside the click
      if (!ok) throw notAllowed(origins);
      return send(MSG.LIST_MODELS, { provider: e.p, purpose: 'chat', form: { cfg: { baseUrl: e.cfg.baseUrl }, key: e.key } });
    }).then((r) => r.models);
  },
});
attachModelPicker(els.sttModel, {
  cacheKey: () => { const f = sttFormNow(); return [f.provider, f.url, f.key].join('\n'); },
  load: () => {
    const f = sttFormNow();
    return askAccess([f.url]).then(({ ok, origins }) => {
      if (!ok) throw notAllowed(origins);
      return send(MSG.LIST_MODELS, { provider: f.provider, purpose: 'stt', form: { cfg: { baseUrl: f.cfg.baseUrl }, key: f.key } });
    }).then((r) => r.models);
  },
});

els.testStt?.addEventListener('click', () => {
  const form = sttFormNow();
  const access = askAccess([form.url]); // nothing awaited before this
  act(els.testStt, async () => {
    els.sttMsg.textContent = '';
    const { ok, origins } = await access;
    if (!ok) throw notAllowed(origins);
    const r = await send(MSG.TEST_STT, { form });
    els.sttMsg.textContent = `Works: ${providerDefaults(r.provider).label || r.provider}${r.model ? ` · ${r.model}` : ''}`;
    fb.pulseText(els.sttMsg);
  });
});

wireReveal();

els.providerForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const { p, cfg } = readProviderCfg();
  const isCli = CLI.has(p);

  // --- request optional host permission for the chosen endpoint. RULE: call
  // chrome.permissions.request FIRST, synchronously, no await before it. ---
  const sttChoice = els.sttProvider ? els.sttProvider.value : '';
  const sttProv = sttChoice || p;
  const keyToSave = els.apiKey.value;
  const sttKey = sttProv !== p ? els.sttApiKey.value : '';
  const textBase = isCli ? '' : (cfg.baseUrl || providerDefaults(p).baseUrl);
  const sttOwnBase = sttProv !== p ? (els.sttBaseUrl?.value.trim() || '') : '';
  const sttBase = sttProv === p ? textBase : (sttOwnBase || providerDefaults(sttProv).baseUrl);
  let permPromise = null;
  const origins = [];
  for (const u of [textBase, isAudioSource(els.source.value) && sttBase]) {
    if (!u) continue;
    let origin = null;
    try { origin = new URL(u).origin; } catch { /* invalid URL; will fail later */ }
    if (origin && (origin.startsWith('http://') || origin.startsWith('https://')) && !origins.includes(`${origin}/*`)) origins.push(`${origin}/*`);
  }
  if (origins.length) permPromise = chrome.permissions.request({ origins }); // nothing awaited before this

  const saved = await act(els.saveProvider, async () => {
    const granted = permPromise ? await permPromise : true;
    if (!granted) throw feedbackError('Access not allowed', ['Press Save again and choose Allow.'], `Not granted: ${origins.join(', ')}`);
    // STT model lives on the STT provider's config
    const sttModel = els.sttModel.value.trim();
    const providersPatch = { [p]: cfg };
    if (sttProv === p) { if (sttModel) cfg.sttModel = sttModel; }
    else providersPatch[sttProv] = { ...(state.settings?.providers?.[sttProv] || {}), sttModel: sttModel || undefined, baseUrl: sttOwnBase || undefined };

    // persist non-secret provider config + settings
    await send(MSG.SET_SETTINGS, {
      patch: {
        provider: p,
        source: els.source.value,
        storeKeysLocally: els.storeKeysLocally.checked,
        sttLanguage: els.sttLanguage.value.trim(),
        sttProvider: sttChoice,
        providers: providersPatch,
      },
    });
    // persist secret separately (never in `settings`)
    if (!isCli && keyToSave) await send(MSG.SET_PROVIDER_KEY, { provider: p, key: keyToSave });
    if (sttKey && sttProv !== p) await send(MSG.SET_PROVIDER_KEY, { provider: sttProv, key: sttKey });
    if (els.sttApiKey) { els.sttApiKey.value = ''; if (sttKey) { state.hasKey = { ...(state.hasKey || {}), [sttProv]: true }; els.sttApiKey.placeholder = '(saved key on this device — type to replace)'; } }
    // the model is saved with the provider, under the name typed above (blank = provider and model)
    const savedModel = await send(MSG.SAVE_AI_PROFILE, {
      profile: { name: els.profileName?.value.trim() || '', provider: p, baseUrl: isCli ? '' : cfg.baseUrl || '', model: cfg.model || '' },
      key: isCli ? '' : keyToSave,
    });
    if (els.profileName) els.profileName.value = '';
    // reset key field after save
    els.apiKey.value = '';
    els.apiKey.placeholder = '(saved key on this device — type to replace)';
    els.providerMsg.textContent = '';
    toast(`Provider settings saved · model saved: ${savedModel.profile.name}`);
    return true;
  });
  // lets the first-run setup know the key was saved (or not)
  els.providerForm.dispatchEvent(new CustomEvent(saved === true ? 'provider-saved' : 'provider-save-failed'));
});

// Test what is typed in the form, saved or not (the key field is empty once saved: the saved key is used).
els.testProvider?.addEventListener('click', () => {
  const { p, cfg } = readProviderCfg();
  const isCli = CLI.has(p);
  const access = isCli ? Promise.resolve({ ok: true, origins: [] })
    : askAccess([cfg.baseUrl || state.settings?.providers?.[p]?.baseUrl || providerDefaults(p).baseUrl]); // nothing awaited before this
  act(els.testProvider, async () => {
    els.providerMsg.textContent = '';
    const { ok, origins } = await access;
    if (!ok) throw notAllowed(origins);
    const r = await send(MSG.TEST_PROVIDER, { provider: p, form: { cfg, key: isCli ? '' : els.apiKey.value.trim() } });
    els.providerMsg.textContent = `Works${r?.sample ? `: “${r.sample}”` : ''}`;
    fb.pulseText(els.providerMsg);
  });
});

els.clearKey.addEventListener('click', () => act(els.clearKey, async () => {
  await send(MSG.CLEAR_PROVIDER_KEY, { provider: els.provider.value });
  state.hasKey = { ...(state.hasKey || {}), [els.provider.value]: false };
  els.apiKey.placeholder = 'Enter API key';
  toast('Saved key cleared');
}));

// The helper answers, but can't find the command-line tool picked as provider.
function cliMissing(res, p) {
  const cli = PROVIDER_DEFAULTS[p]?.cli;
  if (!cli || !res.available || res.available[cli]) return;
  helperSetup.open();
  throw feedbackError(`The helper can't find ${cli}`, [`Install ${cli} and sign in, so \`${cli}\` works in a terminal.`, 'Run the command under Set up the helper from that terminal, then reopen the browser.'], `Found: ${Object.keys(res.available).filter((k) => res.available[k]).join(', ') || 'none'}`);
}
const helperSetup = attachHelperSetup({ api: chrome, toast: (t) => fb.toast(t) });
els.pingNative.addEventListener('click', () => act(els.pingNative, async () => {
  els.nativeStatus.textContent = '';
  let res;
  try { res = await send(MSG.PING_NATIVE_HOST); } catch (err) { helperSetup.open(); throw err; } // send throws on { error }
  if (!res?.ok) { helperSetup.open(); throw new Error(`native host not reachable: ${res?.error || 'unknown'}`); }
  els.nativeStatus.textContent = `Connected${res.version ? ` (${res.version})` : ''}`;
  fb.pulseText(els.nativeStatus);
  cliMissing(res, els.provider.value);
}));

// The side panel may not be able to show the mic prompt (e.g. Vivaldi).
// Then open a normal tab that can, and tell the user what to do.
// Some Chromium side panels (e.g. Vivaldi) can't show the mic prompt, and then
// getUserMedia never settles. So: skip it when the mic is already allowed, and
// never wait on it for more than PROMPT_WAIT_MS.
const PROMPT_WAIT_MS = 4000;
async function micPermissionState() {
  try { return (await navigator.permissions.query({ name: 'microphone' })).state; } catch { return 'unknown'; }
}
async function openMicInPanel(constraints) {
  const req = navigator.mediaDevices.getUserMedia(constraints);
  let timer;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => {
    const e = new Error('The microphone prompt did not appear in the side panel.'); e.name = 'PromptTimeout'; reject(e);
  }, PROMPT_WAIT_MS); });
  try {
    const stream = await Promise.race([req, timeout]);
    stream.getTracks().forEach((t) => t.stop());
  } catch (err) {
    req.then((late) => late.getTracks().forEach((t) => t.stop()), () => {}); // a late stream must not keep the mic on
    throw err;
  } finally { clearTimeout(timer); }
}
// Open the "Allow microphone" tab and explain in short steps.
async function askMicInTab(err, steps) {
  await chrome.tabs.create({ url: chrome.runtime.getURL('permission/mic.html') });
  throw feedbackError('Allow the microphone', steps, `${err?.name || ''}: ${err?.message || err}`);
}
async function ensureMicPermission(micOnly = false) {
  const dev = els.micDevice?.value;
  const state = await micPermissionState();
  if (state === 'granted' && !dev) return; // the recorder opens it itself; no prompt needed
  try {
    if (state === 'denied') throw Object.assign(new Error('Microphone permission denied'), { name: 'NotAllowedError' });
    await openMicInPanel({ audio: dev ? { deviceId: { exact: dev } } : true });
  } catch (err) {
    if (err?.name === 'NotFoundError' || err?.name === 'OverconstrainedError') throw err; // "Microphone not found"
    await askMicInTab(err, ['In the tab that just opened, choose Allow.', 'Come back here and press Start again.', ...(micOnly ? [] : ['Or untick “Record my microphone too”.'])]);
  }
}

els.start.addEventListener('click', () => act(els.start, async () => {
  const source = els.source.value;
  {
    // an in-person meeting needs no tab: just the microphone
    const target = source === SOURCE.MIC ? { title: 'In-person meeting' } : await views.meetingTarget();
    if (!target) throw new Error('Open a Google Meet or Teams tab first.');
    // MV3 offscreen documents can't show a mic prompt; get permission here first.
    if (isAudioSource(source) && (source === SOURCE.MIC || els.captureMic?.checked)) await ensureMicPermission(source === SOURCE.MIC);
    await send(MSG.SET_SETTINGS, { patch: { source } });
    const session = await sendWithin(20000, MSG.START_SESSION, { source, ...target });
    // the service worker reports a failed start as status "error", not a throw
    if (session?.status === 'error') { shownSessionError = session.error; throw new Error(session.error || 'capture failed'); }
  }
}));

els.stop.addEventListener('click', () => act(els.stop, async () => {
  const id = state.session?.id;
  if (!id) return;
  finishing.add(id); // this handler finishes it, not the state watcher
  // Start the permission request while Stop still has user activation. Draining STT can take seconds.
  const outputDir = state.settings?.autoSave ? getSavedDir().then(async dir => {
    try { await ensureDirPermission(dir, true); } catch { /* the prompt moved to a tab; the save waits for it */ }
    return dir;
  }) : null;
  const key = `finish:${id}`;
  const owner = crypto.randomUUID();
  const previous = state.session;
  try {
    // Reserve the save before Stop broadcasts the state transition.
    await navigator.locks.request(key, { ifAvailable: true }, lock => lock && claimSave(key, owner)).catch(console.warn);
    const session = await send(MSG.STOP_SESSION, { id });
    if (session?.id !== id || session.status !== 'stopped') {
      await claimSave(key, owner, 'release');
      finishing.delete(id);
      onSessionTransition(previous, state.session);
      return;
    }
    // Release the Stop button for the next meeting while this save completes.
    finishSession(session, { gesture: true, outputDir, clearAfter: !!session.endReason, owner }).catch(showError);
  } catch (err) {
    finishing.delete(id);
    await claimSave(key, owner, 'release').catch(() => {});
    onSessionTransition(previous, state.session);
    throw err;
  }
}));

// ---------- finishing a session (Stop button, or the meeting ended) ----------
// Close the streamed recording, auto-save the outputs, and — when the meeting itself
// ended — clear the panel for the next meeting, but only once the files are saved.
const finishing = new Set(); // session ids already being finished
async function claimSave(key, owner, action = 'claim') {
  return send(MSG.CLAIM_SAVE, { key, action, owner });
}
// The Web Lock also protects a live writer when its renewal timer is suspended.
async function saveOnce(key, work, owner = crypto.randomUUID()) {
  for (;;) {
    const result = await navigator.locks.request(key, async () => {
      const claim = await claimSave(key, owner);
      if (!claim) throw new Error('The recorder did not answer the save request.');
      if (claim.done) return true;
      if (!claim.claimed) return null;
      const renew = setInterval(() => claimSave(key, owner, 'renew').catch(console.warn), 20_000);
      try {
        const saved = await work() !== false;
        await claimSave(key, owner, saved ? 'done' : 'release');
        return saved;
      } catch (err) {
        await claimSave(key, owner, 'release');
        throw err;
      } finally { clearInterval(renew); }
    });
    if (result !== null) return result;
    await new Promise(resolve => setTimeout(resolve, 20_000));
  }
}
async function finishSession(session, { gesture = false, clearAfter = false, owner, outputDir = null } = {}) {
  await stopStreamingDisk();
  if (!session) return;
  watchLastSession(session.id);
  if (streamedFolders.has(session.id)) {
    await navigator.locks.request(`leka-meet-save:${session.id}`, async () => {
      const latest = await send(MSG.GET_SESSION, { id: session.id });
      await keepStreamedRecording(latest.session);
    });
  }
  // one panel (of several windows) saves it; the others take over only if that one goes away
  await saveOnce(`finish:${session.id}`, async () => {
    // not auto-saving: still clear after the meeting ended (it stays under Past sessions)
    if (!state.settings?.autoSave) { if (clearAfter) await clearSession(session.id); return; }
    // what happens to the files shows on the result card (not as an error at the top)
    fileIssue.set(session.id, 'saving'); refreshLastSession();
    let saved;
    try { saved = await saveSessionOutputs({ requestPermission: gesture, session, outputDir }); }
    catch (err) { fileIssue.set(session.id, 'failed'); refreshLastSession(); throw err; }
    if (!saved) { fileIssue.set(session.id, (await getSavedDir()) ? 'permission' : 'no-folder'); refreshLastSession(); return false; }
    fileIssue.delete(session.id); refreshLastSession();
    // never clear a session whose audio didn't make it to the folder
    const cleared = clearAfter && !saved.missingRecording && (await clearSession(session.id));
    toast(cleared ? `Saved to “${saved.folder}” · session cleared` : `Saved to “${saved.folder}”`);
    return !saved.missingRecording;
  }, owner);
}
// Archive the completed streamed recording for playback, backup and transcription.
async function keepStreamedRecording(session) {
  const stream = streamedFolders.get(session.id);
  if (!stream) return;
  const { ext } = stream;
  const folder = session.savedFolder || stream.folder;
  if (!session.savedFolder) await send(MSG.SESSION_SAVED, { id: session.id, folder });
  if (!isAudioSource(session.source)) return;
  try {
    const dir = await getSavedDir();
    if (!(await ensureDirPermission(dir, false))) return;
    if (ext !== 'wav' && await hasRecording(session.id)) return;
    const file = await (await (await dir.getDirectoryHandle(folder)).getFileHandle(`recording.${ext}`)).getFile();
    if (!file.size || (ext === 'wav' && file.size <= 44)) return;
    const buf = await file.arrayBuffer();
    const sampleRate = ext === 'wav' ? new DataView(buf).getUint32(24, true) : 48000;
    const durationMs = ext === 'wav' ? Math.round((buf.byteLength - 44) / 2 / sampleRate * 1000) : session.recording?.durationMs;
    await putRecording(session.id, buf, { sampleRate, durationMs, ext, mime: `audio/${ext}` });
  } catch (err) { console.warn('keep streamed recording', err); }
}

// ---------- last meeting's background work (summary etc.) ----------

let lastSessionId = null;
const POST_TEXT = {
  'waiting-recording': 'waiting for the recording…',
  transcribing: 'transcribing…',
  cleaning: 'cleaning speakers…',
  summarizing: 'summarizing…',
  done: 'summary ready.',
};
const savedAfterPost = new Set(); // `${id}:${post.updatedAt}` already written to the output folder
function watchLastSession(id) { lastSessionId = id; refreshLastSession(); }
let resultDir = null;
let lastRefreshTimer = null;
function refreshLastSession() {
  clearTimeout(lastRefreshTimer);
  lastRefreshTimer = setTimeout(async () => {
    const id = lastSessionId;
    if (!id) return;
    let r = null;
    try { r = await send(MSG.GET_SESSION, { id }); } catch { r = null; }
    const dir = await getSavedDir();
    if (id === lastSessionId) {
      resultDir = dir;
      renderLastSession(r?.session || null);
    }
    if (r?.session) await saveAfterBackgroundWork(r.session);
  }, 150);
}
function filesLine(sess) {
  const issue = fileIssue.get(sess.id);
  if (issue === 'saving') return { state: 'busy', text: 'Saving files…' };
  if (sess.missingRecording) return { state: 'warn', text: 'The transcript was saved without the recording.', action: 'Try again' };
  if (sess.savedFolder && (!issue || sess.missingRecording === false)) {
    return { state: 'ok', text: `Files in “${sess.savedFolder}”`, action: state.session?.id === sess.id ? '' : 'Open folder' };
  }
  if (issue === 'permission') return { state: 'warn', text: 'Files not saved yet: Chrome needs your OK for the folder.', action: 'Allow and save' };
  if (issue === 'no-folder') return { state: 'warn', text: 'Files not saved: no folder chosen yet.', action: 'Choose folder' };
  if (issue === 'failed') return { state: 'error', text: "Files weren't saved.", action: 'Try again' };
  if (!state.settings?.autoSave) return { state: 'off', text: 'Files not saved: automatic saving is off.', action: 'Save now' };
  return { state: 'off', text: 'Files not saved yet.', action: 'Save now' };
}
// The result card for the last meeting: kept, its files, its summary (sidepanel/result-card.js).
const fileIssue = new Map(); // session id -> 'saving' | 'permission' | 'failed' (this panel's saves)
let dismissedResult = null;
let lastSess = null;
function renderLastSession(sess) {
  if (!els.lastSession) return;
  lastSess = sess || null;
  const recordingAnother = state.session?.status === 'recording' && state.session.id !== sess?.id;
  if (!sess || sess.status === 'recording' || recordingAnother || dismissedResult === sess.id) { els.lastSession.hidden = true; return; }
  $('last-session-title').textContent = meetingTitle(sess);
  setLine($('last-session-kept'), { state: 'ok', text: 'Kept in Past sessions' });
  setLine($('last-session-files'), filesLine(sess));
  const sum = summaryLine(sess);
  const wasShown = !els.lastSession.hidden;
  if (setLine($('last-session-summary'), sum) && wasShown) announce(sum.text);
  els.lastSession.dataset.step = sess.post?.step || '';
  els.lastSession.hidden = false;
}
$('dismiss-last-session')?.addEventListener('click', () => { dismissedResult = lastSess?.id || null; els.lastSession.hidden = true; });
$('last-session-files-action')?.addEventListener('click', () => act($('last-session-files-action'), async () => {
  const sess = lastSess;
  if (!sess) return false;
  if (filesLine(sess).state === 'ok') return openSavedFolder(sess);
  // Invoke the gated API directly from the click, before storage reads or locks.
  let dir = resultDir;
  if (dir) {
    const granted = await dir.requestPermission({ mode: 'readwrite' });
    const current = await getSavedDir();
    if (!current || !(await dir.isSameEntry(current))) {
      resultDir = current;
      fileIssue.set(sess.id, current ? 'permission' : 'no-folder');
      refreshLastSession();
      return false;
    }
    if (granted !== 'granted') {
      fileIssue.set(sess.id, 'permission');
      refreshLastSession();
      return false;
    }
  } else {
    dir = await chooseOutputDir();
  }
  fileIssue.set(sess.id, 'saving');
  if (lastSess?.id === sess.id) renderLastSession(lastSess);
  try {
    const ok = await saveSessionOutputs({ requestPermission: true, session: sess, outputDir: dir });
    if (!ok) { fileIssue.set(sess.id, 'permission'); return false; }
    fileIssue.delete(sess.id);
    return !ok.missingRecording;
  } catch (err) { fileIssue.set(sess.id, 'failed'); throw err; } finally { refreshLastSession(); }
}));
// An earlier meeting can finish its summary after the next one started: still add it to its folder.
const earlierTimers = new Map();
function checkEarlierSession(id) {
  clearTimeout(earlierTimers.get(id));
  earlierTimers.set(id, setTimeout(async () => {
    earlierTimers.delete(id);
    const r = await send(MSG.GET_SESSION, { id }).catch(() => null);
    if (r?.session) await saveAfterBackgroundWork(r.session);
  }, 500));
}
// The summary lands after the meeting's files were saved: add it to the same folder.
async function saveAfterBackgroundWork(sess) {
  const post = sess.post;
  // only add to a folder this meeting already has (never start one for an unsaved meeting)
  if (post?.step !== 'done' || !state.settings?.autoSave || !sess.savedFolder) return;
  const key = `${sess.id}:${post.updatedAt}`;
  if (savedAfterPost.has(key)) return;
  savedAfterPost.add(key);
  try {
    const complete = await saveOnce(`post:${key}`, async () => {
      const saved = await saveSessionOutputs({ session: sess, withRecording: false });
      if (!saved) return false;
      toast(`Summary saved to “${saved.folder}”`);
    });
    if (!complete) savedAfterPost.delete(key);
  } catch (err) {
    savedAfterPost.delete(key);
    console.warn('save after summary', err);
  }
}
// ---------- summary template (the default for automatic summaries) ----------
function renderTemplatePicker(settings) {
  const chosen = fillTemplateSelect($('summary-template'), settings, settings?.summaryTemplate);
  if (chosen && $('summary-template-hint')) $('summary-template-hint').textContent = chosen.description;
  for (const select of [$('summary-language'), $('ready-summary-language')]) {
    if (!select.options.length) fillLanguageSelect(select, settings?.summaryLanguage);
    else if (select.value !== settings.summaryLanguage) select.value = settings.summaryLanguage || '';
  }
  $('ready-auto-summarize').checked = settings.autoSummarize !== false;
  renderSummaryAi(settings);
}
// The model summaries use by default: a saved model (AI provider) or the provider above.
function renderSummaryAi(settings) {
  const select = $('summary-ai-default');
  if (!select) return;
  const profiles = settings?.aiProfiles || [];
  const d = PROVIDER_DEFAULTS[settings?.provider] || {};
  const model = settings?.providers?.[settings?.provider]?.model || d.model || '';
  const options = [['', `Default · ${d.label || settings?.provider || 'AI provider'}${model ? ` · ${model}` : ''}`], ...profiles.map((p) => [p.id, profileText(p)])];
  const sig = JSON.stringify(options);
  if (select.dataset.sig !== sig) {
    select.replaceChildren(...options.map(([value, text]) => { const o = document.createElement('option'); o.value = value; o.textContent = text; return o; }));
    select.options[0].title = settingsAiText(settings);
    select.dataset.sig = sig;
  }
  $('summary-ai-field').hidden = !profiles.length; // nothing to pick until a model is saved
  select.value = profiles.some((p) => p.id === settings?.summaryAiProfile) ? settings.summaryAiProfile : '';
}
for (const select of [$('summary-language'), $('ready-summary-language')]) {
  select.addEventListener('change', () => persistAudioSetting({ summaryLanguage: select.value }));
}
$('summary-ai-default')?.addEventListener('change', (e) => persistAudioSetting({ summaryAiProfile: e.target.value }));
$('ready-auto-summarize').addEventListener('change', (e) => persistAudioSetting({ autoSummarize: e.target.checked }));
$('summary-template')?.addEventListener('change', (e) => {
  $('summary-template-hint').textContent = describeTemplate(state.settings, e.target.value);
  persistAudioSetting({ summaryTemplate: e.target.value });
});
$('edit-templates')?.addEventListener('click', () => act($('edit-templates'), () => chrome.tabs.create({ url: chrome.runtime.getURL('templates/templates.html') })));

function openHistory(id) {
  return chrome.tabs.create({ url: chrome.runtime.getURL(`history/history.html${id ? `#${encodeURIComponent(id)}` : ''}`) });
}
els.openHistory?.addEventListener('click', () => act(els.openHistory, () => openHistory()));
els.openLastSession?.addEventListener('click', () => act(els.openLastSession, () => openHistory(lastSessionId)));
els.autoSummarize?.addEventListener('change', () => persistAudioSetting({ autoSummarize: els.autoSummarize.checked }));
// the meeting chat: kept with the transcript; at Stop the chat panel may open for a moment
function renderChatSettings(settings) {
  if (!els.captureChat) return;
  els.captureChat.checked = settings.captureChat !== false;
  els.chatSweep.checked = settings.chatSweepOnStop !== false;
  els.chatSweep.disabled = !els.captureChat.checked;
}
els.captureChat?.addEventListener('change', () => { els.chatSweep.disabled = !els.captureChat.checked; persistAudioSetting({ captureChat: els.captureChat.checked }); });
els.chatSweep?.addEventListener('change', () => persistAudioSetting({ chatSweepOnStop: els.chatSweep.checked }));

function onSessionTransition(prev, next) {
  if (!prev || !next || prev.id !== next.id || finishing.has(next.id)) return;
  if (prev.status === 'recording' && next.status === 'stopped') {
    finishing.add(next.id);
    // ended by Meet (left the call / tab closed): clear afterwards; else keep it for review
    finishSession(next, { gesture: false, clearAfter: !!next.endReason }).catch((err) => showError(err));
  }
}

els.clean.addEventListener('click', () => act(els.clean, async () => {
  setAiBusy(true, 'Cleaning and naming speakers…');
  try { await send(MSG.CLEAN_TRANSCRIPT); setAiBusy(false, 'Cleaned.'); }
  catch (err) { setAiBusy(false, ''); throw err; }
}));

els.summarize.addEventListener('click', () => act(els.summarize, async () => {
  setAiBusy(true, 'Summarizing… this can take a few seconds.');
  try { await send(MSG.SUMMARIZE); setAiBusy(false, 'Summary ready.'); }
  catch (err) { setAiBusy(false, ''); throw err; }
}));

$('open-folder').addEventListener('click', (event) => act(event.currentTarget, () => openSavedFolder(state.session)));

// Side panels can't show confirm(), so confirm in place: the first press arms the
// button for 3 s ("Press again to clear"), the second clears.
const CLEAR_LABEL = els.clear.textContent.trim();
let clearArmTimer = null;
function disarmClear() { clearTimeout(clearArmTimer); delete els.clear.dataset.armed; els.clear.textContent = CLEAR_LABEL; applyIcons(els.clear.parentElement); }
// id: clear only that session (auto-clear after a meeting must not clear the next one)
async function clearSession(id = null) {
  const r = await send(MSG.CLEAR_SESSION, id ? { id } : {});
  if (r?.cleared !== false) applyState({ session: null });
  return r?.cleared !== false;
}
els.clear.addEventListener('click', () => {
  if (els.clear.dataset.armed !== 'true') {
    els.clear.dataset.armed = 'true'; els.clear.textContent = 'Press again to clear'; applyIcons(els.clear.parentElement);
    fb.pulseText(els.clear); announce('Press Clear session again to confirm.');
    clearArmTimer = setTimeout(disarmClear, 3000);
    return;
  }
  disarmClear();
  act(els.clear, async () => { await clearSession(); toast('Session cleared'); });
});

// ---------- auto-save (File System Access API; persisted dir in IndexedDB) ----------

const IDB_NAME = 'leka-meet';
function idbOpen() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => { try { req.result.createObjectStore('handles'); } catch { /* ignore */ } };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function idbGet(key) { const db = await idbOpen(); return new Promise((res, rej) => { const tx = db.transaction('handles', 'readonly').objectStore('handles').get(key); tx.onsuccess = () => res(tx.result); tx.onerror = () => rej(tx.error); }); }
async function idbPut(key, val) { const db = await idbOpen(); return new Promise((res, rej) => { const tx = db.transaction('handles', 'readwrite').objectStore('handles').put(val, key); tx.onsuccess = () => res(); tx.onerror = () => rej(tx.error); }); }


async function getSavedDir() { try { return (await idbGet('saveDir')) || null; } catch { return null; } }

// Some side panels (Vivaldi) never show the folder picker or the folder prompt, and the call
// never settles. A real prompt takes focus from the panel; if the panel keeps focus for
// DIALOG_WAIT_MS, the prompt didn't appear and we finish in a tab instead (permission/folder.html).
const DIALOG_WAIT_MS = 1500;
const FOLDER_IN_TAB = 'FolderInTab';
function withDialog(call) {
  let timer;
  const missing = new Promise((_, reject) => {
    timer = setTimeout(() => {
      if (document.hasFocus()) { const e = new Error('The folder prompt did not appear in the side panel.'); e.name = FOLDER_IN_TAB; reject(e); }
    }, DIALOG_WAIT_MS);
  });
  const p = call();
  p.catch(() => {}); // a late answer after we gave up must not surface as an unhandled rejection
  return Promise.race([p, missing]).finally(() => clearTimeout(timer));
}
async function openFolderTab(allow) {
  await chrome.tabs.create({ url: chrome.runtime.getURL(`permission/folder.html${allow ? '?allow=1' : ''}`) });
}

async function ensureDirPermission(dir, request = false) {
  if (!dir) return false;
  try {
    if ((await dir.queryPermission({ mode: 'readwrite' })) === 'granted') return true;
    if (request && (await withDialog(() => dir.requestPermission({ mode: 'readwrite' }))) === 'granted') return true;
  } catch (err) {
    if (err?.name === FOLDER_IN_TAB) {
      await openFolderTab(true);
      throw feedbackError('Allow the folder in the new tab', ['Press “Allow folder” there.', 'Then come back and press “Save now”.'], err.message);
    }
  }
  return false;
}

function showFolder(dir) {
  els.saveDirStatus.textContent = `Folder: ${dir.name}.`;
  resultDir = dir;
}
// Meetings already saved in this folder come back into Past sessions (e.g. after a reinstall).
async function importFromFolder(dir) {
  try {
    if (await dir.queryPermission({ mode: 'read' }) !== 'granted') return;
  // A synced library carries newer edits and deletion records than individual exports.
  try { if((await (await dir.getFileHandle('meetings.sqlite')).getFile()).size) return true; }
  catch(e) { if(e.name!=='NotFoundError') throw e; }
    const sessions = sessionsFromDirectory(dir);
    const r = {added:0};
    for await (const session of sessions) r.added += (await send(MSG.IMPORT_SESSIONS, { sessions:[session] })).added;
    if (r?.added) toast(`Past sessions: added ${r.added} meeting${r.added === 1 ? '' : 's'} from the folder`);
  } catch (err) { console.warn('import from folder', err); }
}
async function chooseOutputDir() {
  if (!window.showDirectoryPicker) throw feedbackError("This browser can't pick folders", ['Use the Download buttons instead.']);
  let dir;
  try {
    dir = await withDialog(() => window.showDirectoryPicker({ mode: 'readwrite', id: 'leka-meet-output' }));
  } catch (err) {
    if (err?.name !== FOLDER_IN_TAB) throw err;
    await openFolderTab(false);
    throw feedbackError('Choose the folder in the new tab', ['Your browser can’t open the folder picker in the side panel.', 'Press “Choose folder” in the tab that just opened.'], err.message);
  }
  await idbPut('saveDir', dir);
  chrome.runtime.sendMessage({type:'mt:folder-ready'}).catch(()=>{});
  try { await navigator.storage.persist(); } catch { /* ignore */ }
  showFolder(dir);
  void importFromFolder(dir);
  announce('Folder chosen.');
  return dir;
}

// Marks a folder as this session's, so the helper only ever opens/trashes our own folders.
async function writeMarker(sub, session) {
  try { await writeTextFile(sub, '.leka-meet.json', JSON.stringify({ app: DATA_APP_ID, sessionId: session?.id || null, title: session?.title || session?.meetingCode || null })); }
  catch (err) { console.warn('marker', err); }
}

async function writeTextFile(dir, name, text) {
  const h = await dir.getFileHandle(name, { create: true });
  const w = await h.createWritable();
  await w.write(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  await w.close();
}
async function writeBinFile(dir, name, bytes) {
  const h = await dir.getFileHandle(name, { create: true });
  const w = await h.createWritable();
  await w.write(bytes);
  await w.close();
}

async function saveSessionOutputs({ requestPermission = false, session: given = null, withRecording = true, outputDir = null } = {}) {
  if (requestPermission && !outputDir) {
    outputDir = getSavedDir().then(async dir => {
      await ensureDirPermission(dir, true);
      return dir;
    });
  }
  const target = given || (await chrome.storage.local.get('activeSession')).activeSession || state.session;
  if (!target) return false;
  return navigator.locks.request(`leka-meet-save:${target.id}`, async () => {
    const { session } = await send(MSG.GET_SESSION, { id: target.id });
    if (!session || (!withRecording && (!session.savedFolder || session.post?.updatedAt !== target.post?.updatedAt))) return false;
    return writeSessionOutputs(session, requestPermission, withRecording, outputDir);
  });
}
async function writeSessionOutputs(session, requestPermission, withRecording, outputDir) {
  const dir = await (outputDir || getSavedDir());
  if (!dir) { if (requestPermission) throw feedbackError('No output folder yet', ['Press “Choose folder” first.']); if (els.saveDirStatus) els.saveDirStatus.textContent = 'No folder chosen yet.'; return false; }
  if (!(await ensureDirPermission(dir, requestPermission && !outputDir))) {
    els.saveDirStatus.textContent = 'Chrome needs your OK for the folder. Press “Save now”.';
    return false;
  }

  const subName = session.savedFolder || streamedFolders.get(session.id)?.folder || folderNameFor(session); // same folder as the streamed recording
  const sub = await dir.getDirectoryHandle(subName, { create: withRecording });
  await writeMarker(sub, session);

  // transcript formats via the exporter, for THIS session (it may no longer be the active one)
  for (const format of ['txt', 'vtt', 'srt', 'json']) {
    const r = await send(MSG.EXPORT_SESSION, { id: session.id, format });
    await writeTextFile(sub, `transcript.${format}`, r.text);
  }
  // cleaned + summary
  if (session.cleaned?.segments?.length) {
    await writeTextFile(sub, 'cleaned.txt', session.cleaned.segments.map((x) => `${x.speaker}: ${x.text}`).join('\n'));
  } else if (session.cleaned?.raw) { await writeTextFile(sub, 'cleaned.txt', session.cleaned.raw); }
  if (session.summary) await writeTextFile(sub, 'summary.md', session.summary);
  if (session.chat?.length) await writeTextFile(sub, 'chat.txt', (await send(MSG.EXPORT_SESSION, { id: session.id, format: 'chat' })).text);
  // recording
  // recording: skip if it was streamed (the audio file is already there); otherwise only
  // this session's recording, never an older meeting's (it can arrive a moment late)
  const wantRecording = withRecording && !streamedFolders.has(session.id) && isAudioSource(session.source);
  const rec = wantRecording ? await recordingFor(session) : null;
  if (rec?.bytes) await writeBinFile(sub, `recording.${rec.ext}`, rec.bytes);
  if (wantRecording && !rec?.bytes) {
    // tell the caller: the meeting's audio is not there, so don't clear the session
    showError(feedbackError("The recording wasn't saved", ['The transcript and notes were saved.', 'Keep this session open and press “Save now” to try again.'], session.recordingError || 'No recording found for this session.'));
  }

  const missingRecording = wantRecording && !rec?.bytes;
  if (session.savedFolder !== subName || (withRecording && session.missingRecording !== missingRecording)) {
    await send(MSG.SESSION_SAVED, { id: session.id, folder: subName, missingRecording: withRecording ? missingRecording : undefined });
  }
  els.saveDirStatus.textContent = `Saved to “${subName}”.`;
  announce(`Saved outputs to ${subName}.`);
  return { folder: subName, missingRecording };
}

// e.g. meet_weekly_sync_20261208.165900 (lib/naming.js); the start second keeps rejoins apart
const folderNameFor = (session) => meetingFolderName(session);
// This session's recording from IndexedDB, never another meeting's (it can land a moment after stop).
async function recordingFor(session) {
  if (!isAudioSource(session.source)) return null;
  for (let i = 0; i < 15; i++) { // up to ~3 s
    const rec = await getRecording(session.id).catch(() => null);
    const audio = recordingBytes(rec);
    if (audio.bytes) return audio;
    await new Promise((r) => setTimeout(r, 200));
  }
  return null;
}

els.chooseDir?.addEventListener('click', () => act(els.chooseDir, chooseOutputDir));
els.saveNow?.addEventListener('click', () => act(els.saveNow, () => saveSessionOutputs({ requestPermission: true })));
els.autoSave?.addEventListener('change', () => persistAudioSetting({ autoSave: els.autoSave.checked }));
els.streamToDisk?.addEventListener('change', () => persistAudioSetting({ streamToDisk: els.streamToDisk.checked }));

async function startStreamingDisk(msg) {
  const session = state.session?.id === msg.sessionId ? state.session : (await send(MSG.GET_STATE))?.session;
  if (session?.id !== msg.sessionId) throw new Error('Recording session changed.');
  const dir = await getSavedDir();
  if (!dir || !(await ensureDirPermission(dir, false))) throw feedbackError('Choose a folder first', ['Press “Choose folder”, then turn this on again.']);
  const folder = folderNameFor(session);
  const sub = await dir.getDirectoryHandle(folder, { create: true });
  await writeMarker(sub, session);
  const ext = msg.type === MSG.RECORDING_PCM ? 'wav' : msg.ext;
  const filename = `recording.${ext}`;
  const writer = ext === 'wav' ? await openStreamingWav(sub, filename, msg.sampleRate)
    : { writable: await (await sub.getFileHandle(filename, { create: true })).createWritable({ mode: 'exclusive' }) };
  streamWriter = { ...writer, ext, folder, sessionId: session.id, seq: 0 };
  els.saveDirStatus.textContent = `Streaming to “${folder}/${filename}”…`;
}

function onRecordingChunk(msg) {
  streamQueue = streamQueue.then(async () => {
    if (msg.seq !== (streamWriter?.seq ?? 0)) throw new Error('The streamed recording is missing audio.');
    if (!streamWriter) await startStreamingDisk(msg);
    if (streamWriter.sessionId !== msg.sessionId) throw new Error('Previous recording file is still open.');
    if (msg.type === MSG.RECORDING_PCM) await appendPcm16(streamWriter, base64ToInt16(msg.pcm16Base64));
    else await streamWriter.writable.write(base64ToBuffer(msg.audioBase64));
    streamWriter.seq++;
  });
  return streamQueue;
}

async function stopStreamingDisk() {
  try {
    await streamQueue;
    if (!streamWriter) return;
    if (streamWriter.ext === 'wav') await closeStreamingWav(streamWriter);
    else await streamWriter.writable.close();
    const { sessionId, folder, ext } = streamWriter;
    streamedFolders.set(sessionId, { folder, ext });
  } catch (err) {
    await streamWriter?.writable.abort().catch(() => {});
    showError(err);
  } finally {
    streamWriter = null;
    streamQueue = Promise.resolve();
  }
}

// ---------- state sync ----------

function applyState(s) {
  if (!s) return;
  const prevSession = state.session;
  state = { ...state, ...s };
  if (s.settings) state.loaded = true; // saved settings have arrived (setup.js waits for this)
  if (s.settings) {
    applySummaryTextSize(s.settings.summaryTextSize);
    els.autoSave.checked = s.settings.autoSave === true;
    els.autoSummarize.checked = s.settings.autoSummarize !== false;
    renderChatSettings(s.settings);
    renderTemplatePicker(s.settings);
  }
  if (s.settings || s.hasKey) savedModels.render(state.settings, state.hasKey);
  if ('session' in s) {
    onSessionTransition(prevSession, state.session);
    if (prevSession?.id !== state.session?.id || prevSession?.status !== state.session?.status) refreshCaptionStatus();
  }
  if (lastSess) renderLastSession(lastSess); // hide it while another meeting records; settings change its lines
  views?.render(); // ready / recording / stopped, setup chips
  setup?.render(); // first-run setup card
  if (state.session?.status !== 'recording') resetLevels();
  const sess = state.session;
  if (sess?.status === 'error' && sess.error && sess.error !== shownSessionError) { shownSessionError = sess.error; showError(sess.error); }
  if (sess?.status === 'recording' && sess.sttError && sess.sttError !== shownSttError) { shownSttError = sess.sttError; showError(sess.sttError); }
  if (sess && !sess.sttError) shownSttError = null;
  renderStatus();
  renderTranscript();
  renderCleaned();
  renderSummary();
  renderRecording();
  renderMeetMic();
  renderCaptionsStatus(captionsOn, historyOpen);
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === MSG.STATE_UPDATE) { applyState(msg.state); return false; }
  if (msg?.type === MSG.CAPTIONS_STATUS) {
    if (_sender.tab?.id === captionTabId()) renderCaptionsStatus(msg.on, msg.historyOpen);
    return false;
  }
  if (msg?.type === MSG.RECORDING_PCM || msg?.type === MSG.RECORDING_OPUS) {
    onRecordingChunk(msg).then(() => sendResponse({ ok: true }), err => sendResponse({ error: String(err.message || err) }));
    return true;
  }
  if (msg?.type === MSG.AUDIO_LEVELS) { renderLevels(msg); return false; }
  if (msg?.type === 'mt:folder-ready') { // chosen or allowed in permission/folder.html
    getSavedDir().then((dir) => { if (dir) { showFolder(dir); announce('Folder ready.'); refreshLastSession(); } });
    return false;
  }
  if (msg?.type === MSG.SESSIONS_CHANGED) { if (msg.id && msg.id === lastSessionId) refreshLastSession(); else if (msg.id) checkEarlierSession(msg.id); scheduleRecent(); return false; }

  return false;
});

function showLibraryStatus(state) {
  $('folder-library-status').textContent = !state ? '' : state.busy ? 'Syncing '+state.folder+'/meetings.sqlite…' : state.ok
    ? 'Library saved in '+state.folder+'/meetings.sqlite.'
    : 'Folder library pending. '+state.error;
}
chrome.storage.local.get('folderLibraryStatus').then(r=>showLibraryStatus(r.folderLibraryStatus));
chrome.storage.onChanged.addListener((changes, area) => {
  if(area==='local' && changes.folderLibraryStatus)showLibraryStatus(changes.folderLibraryStatus.newValue);
  if (area === 'local' && changes.activeSession) { /* state_update also fires; keep render fresh */ }
  if (area === 'local' && changes.settings) {
    const saved = changes.settings.newValue || {};
    renderTheme(saved.theme);
    applySummaryTextSize(saved.summaryTextSize);
    // another panel may have changed the source: keep this panel's form, Start and ready card in step
    state = { ...state, settings: { ...state.settings, ...saved } };
    if (saved.source && els.source.value !== saved.source) { els.source.value = saved.source; renderSttFields(); }
    renderMeetMic();
    views?.refreshTarget?.();
  }
});

// ---------- init ----------

async function init() {
  // buttons start disabled; the current session's transcript (if any) enables them below
  els.clean.disabled = els.summarize.disabled = true;
  try {
    const s = await send(MSG.GET_STATE);
    applyState(s);
    if (s?.settings) fillProviderForm(s.settings, s.hasKey || {});
    views?.refreshTarget?.(); // the ready card follows the saved source (an in-person meeting needs no tab)
  } catch (err) { showError(String(err?.message || err)); }
  // still summarizing (or just finished) the last meeting? show it under the status line
  try {
    const { sessions = [] } = await send(MSG.LIST_SESSIONS);
    const last = sessions.find((x) => x.status !== 'recording');
    if (!lastSessionId && last && Date.now() - Math.max(Date.parse(last.endedAt) || 0, last.post?.updatedAt || 0) < 60 * 60 * 1000) watchLastSession(last.id);
  } catch { /* old worker */ }
}

init();
applyIcons();

// A field the error is about may be in Settings: open Settings so the error shows right there.
function revealField(id) {
  const field = id && document.getElementById(id);
  if (field && !views?.settingsOpen() && ($('settings-view').contains(field)
      || ($('setup-slot').contains(field) && !field.getClientRects().length))) {
    views?.openSettings(null, { focus: false });
  }
  return id;
}

// ---------- moments and Settings (sidepanel/views.js) ----------
var views = createViews({ api: chrome, onTargetChange, getState: () => state, send, MSG, openHistory, onViewChange: () => setup?.syncSection(), savingLabel: 'Saving to folder', hasSourceSetting: true });
views.render();
// recent meetings change as summaries finish: refresh at most every 2 s
let recentTimer = null;
function scheduleRecent() { if (!recentTimer) recentTimer = setTimeout(() => { recentTimer = null; views?.refreshRecent(); }, 2000); }

// ---------- live sound levels while recording audio (from offscreen.js) ----------
// Shows that the meeting and your mic are coming through, and flags a long silence once.
const SILENT_AFTER = { tab: 45_000, mic: 60_000 };
const NO_SOUND = { tab: 'No meeting sound for a while', mic: 'No sound from your mic for a while' };
const NO_SOURCE = 'No meeting audio found in this tab'; // page-audio fallback: the Meet hook sees no stream to record
const silentSince = { tab: 0, mic: 0 };
const warned = { tab: false, mic: false };
function renderLevels(m) {
  const box = $('levels');
  if (!box || state.session?.status !== 'recording' || m.sessionId !== state.session.id) return;
  box.hidden = false;
  const now = Date.now();
  for (const [key, id] of [['tab', 'meter-tab'], ['mic', 'meter-mic']]) {
    const row = $(id);
    const v = m[key];
    let st = 'ok', note = '';
    if (v == null) { st = 'off'; note = 'Not recorded'; silentSince[key] = 0; }
    else if (key === 'mic' && m.micMuted) { st = 'off'; note = 'Muted in the meeting'; silentSince[key] = 0; }
    else if (key === 'tab' && v < 0.04 && state.session?.pageAudio?.attached === 0) { st = 'warn'; note = NO_SOURCE; silentSince[key] = 0; }
    else if (v < 0.04) {
      silentSince[key] ||= now;
      if (now - silentSince[key] > SILENT_AFTER[key]) { st = 'warn'; note = NO_SOUND[key]; }
    } else silentSince[key] = 0;
    row.dataset.state = st;
    row.querySelector('i').style.inlineSize = `${Math.round((v || 0) * 100)}%`;
    const n = row.querySelector('.meter-note');
    if (n.textContent !== note) n.textContent = note;
    if (st === 'warn' && !warned[key]) { warned[key] = true; announce(note); }
    if (st !== 'warn') warned[key] = false;
  }
}
function resetLevels() {
  const box = $('levels');
  if (!box || box.hidden) return;
  box.hidden = true;
  silentSince.tab = silentSince.mic = 0;
  warned.tab = warned.mic = false;
}

// ---------- first-run setup (sidepanel/setup.js) ----------
let providerSnapshot = ''; // the provider form when its setup step opened
var setup = createSetup({ getState: () => state, send, MSG, act, steps: [
  { title: 'Meeting summaries', move: 'summary-defaults' },
  {
    title: `How should ${APP_NAME} listen?`, lead: 'You can change this any time in Settings.', choices: true,
    onEnter: () => { const v = state.settings?.source || SOURCE.MEET_CAPTIONS; for (const r of document.querySelectorAll('input[name="setup-source"]')) r.checked = r.value === v; },
    onNext: async () => {
      const v = document.querySelector('input[name="setup-source"]:checked')?.value;
      if (!v) return true; // nothing picked: keep the saved source
      if (v === state.settings?.source && v === els.source.value) return true;
      els.source.value = v;
      return saveSource();
    },
  },
  {
    title: 'Pick the AI that writes your summaries', move: 'provider-form',
    lead: 'Choose a service and paste its key. No key yet? Press Next: you still get transcripts.',
    onEnter: () => { providerSnapshot = formSnapshot(els.providerForm); },
    // saves only what changed; must run straight from the click (site access is asked first)
    onNext: () => saveProviderForm(els.providerForm, formSnapshot(els.providerForm) !== providerSnapshot
      || els.provider.value !== (state.settings?.provider || els.provider.value)),
  },
  {
    title: 'Save each meeting to a folder?', move: 'settings-saving',
    lead: 'Every meeting is kept under Past sessions either way. Saving also writes its files to a folder you pick.',
  },
] });
$('rerun-setup')?.addEventListener('click', () => { views?.closeSettings(); setup.restart(); });
setup.render();
