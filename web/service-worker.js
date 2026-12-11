import { folderLibrary } from './lib/folder-library.js';
import { meetingLibrary } from './lib/meeting-library.js';
import { searchFields, searchQuery, matches } from './lib/archive-search.js';
import { mergeTeamsHistory, matchHistoryForLive, splitTeamsLabel } from './lib/teams-transcript.js';
import { attachCaptions, finishTranscript } from './lib/attach-captions.js';
import { meetingSite, canContinueMeeting } from './lib/meeting-sites.js';
// Service worker: source of truth. MV3 service workers are ephemeral, so ALL
// durable state lives in chrome.storage; nothing important is kept in globals.

import { MSG, SOURCE, isAudioSource, STT_PROVIDERS, DEFAULT_SETTINGS, PROVIDER_DEFAULTS, NATIVE_HOST_NAME, makeSegment, summaryTextSize } from './lib/types.js';
import { meetingTitleText } from './lib/naming.js';
import { createSessionEditor } from './lib/session-edit.js';
import { APP_NAME } from './lib/brand.js';
import { llmComplete, transcribeAudioWav, pingNativeHost, canCallProvider } from './lib/providers.js';
import { mergeCaptionEvent } from './lib/captions.js';
import { cleanSpeakerPrompt, summaryPrompt, parseJsonLoose } from './lib/prompts.js';
import { applyTemplateChange, resolveTemplate, sanitizeTemplate, LIMITS as TEMPLATE_LIMITS } from './lib/templates.js';
import { toVTT, toSRT } from './lib/export.js';
import { encodeWav, bufferToBase64, wavToFloat32, to16k, chunkPcm } from './offscreen/wav.js';
import { recordingBytes, getRecording, hasRecording, deleteRecording } from './lib/recordings.js';
import { languageName, isLanguage } from './lib/languages.js';
import { upsertProfile, resolveAi, profileKeySlot } from './lib/ai-profiles.js';
import { reapplyTerms, correctionsForPrompt } from './lib/corrections.js';
import { readSavedSession } from './lib/saved-sessions.js';
import { listModels, modelsFor } from './lib/models.js';
import { mergeChat, chatForPrompt, chatText, withChat } from './lib/chat.js';

const STORAGE_KEYS = {
  SETTINGS: 'settings',
  PROVIDER_KEYS_LOCAL: 'providerKeysLocal',
  PROVIDER_KEYS_SESSION: 'providerKeysSession',
  ACTIVE_SESSION: 'activeSession',
  SESSIONS: 'sessions',
};

const OFFSCREEN_URL = 'offscreen/offscreen.html';

// ---------- storage helpers ----------

async function getSettings() {
  const { [STORAGE_KEYS.SETTINGS]: saved } = await chrome.storage.local.get(STORAGE_KEYS.SETTINGS);
  const settings = { ...DEFAULT_SETTINGS, ...(saved || {}), providers: { ...(saved?.providers || {}) } };
  // a saved model that was deleted meanwhile: summaries go back to the AI provider
  if (settings.summaryAiProfile && !(settings.aiProfiles || []).some((p) => p.id === settings.summaryAiProfile)) settings.summaryAiProfile = '';
  return settings;
}

async function getProviderKeys() {
  const { [STORAGE_KEYS.PROVIDER_KEYS_LOCAL]: local } = await chrome.storage.local.get(STORAGE_KEYS.PROVIDER_KEYS_LOCAL);
  const { [STORAGE_KEYS.PROVIDER_KEYS_SESSION]: session } = await chrome.storage.session.get(STORAGE_KEYS.PROVIDER_KEYS_SESSION);
  return { ...(local || {}), ...(session || {}) }; // session keys override + are not persisted
}

async function providerConfig(provider) {
  const settings = await getSettings();
  const keys = await getProviderKeys();
  return { settings, provider, cfg: settings.providers[provider] || {}, apiKey: keys[provider] || '' };
}

async function getActiveSession() {
  const { [STORAGE_KEYS.ACTIVE_SESSION]: s } = await chrome.storage.local.get(STORAGE_KEYS.ACTIVE_SESSION);
  return s || null;
}

async function saveActiveSession(session) {
  await chrome.storage.local.set({ [STORAGE_KEYS.ACTIVE_SESSION]: session });
  broadcastState();
}

async function broadcastState() {
  try {
    await chrome.runtime.sendMessage({ type: MSG.STATE_UPDATE, state: await publicState() });
  } catch {
    /* no listener; fine */
  }
}

async function publicState() {
  const session = await getActiveSession();
  const settings = await getSettings();
  return {
    session,
    settings,
    // never expose raw keys to pages; only whether a key is set
    hasKey: Object.fromEntries(
      await Promise.all(
        Object.keys(await getProviderKeys()).map((k) => [k, true]),
      ),
    ),
  };
}

// ---------- session ----------

async function startSession({ source, meetingCode, title, tabId }) {
  // prevent double-start / "Cannot capture a tab with an active stream"
  await stopCapture().catch(() => {});
  const settings = await getSettings();
  const kind = source || settings.source;
  const inPerson = kind === SOURCE.MIC; // a meeting in the same room: the microphone, no tab
  const session = {
    id: crypto.randomUUID(),
    meetingCode: inPerson ? null : meetingCode || null,
    title: meetingTitleText(title) || (inPerson ? 'In-person meeting' : null),
    tabId: inPerson ? null : tabId ?? null,
    source: kind,
    recordMode: isAudioSource(kind) ? (settings.recordMode || 'live') : null,
    startedAt: new Date().toISOString(),
    endedAt: null,
    participants: [],
    segments: [],
    captionState: {}, // internal merge state keyed by row
    cleaned: null,
    summary: null,
    status: 'recording',
  };
  // under the lock, so a late clear/stop of the previous meeting can't wipe this one
  await serial(async () => {
    await chrome.storage.session.set({ recordingSessionId: session.id });
    await chrome.storage.local.set({ [STORAGE_KEYS.ACTIVE_SESSION]: session });
  });

  if (isAudioSource(session.source)) {
    try {
      await startAudioCapture(session.tabId, session.source);
    } catch (err) {
      session.status = 'error';
      session.error = String(err?.message || err);
      await saveActiveSession(session);
      await stopCapture();
      return session;
    }
  }

  if (session.tabId != null) {
    try {
      await attachCaptions(chrome, session, settings.autoEnableCaptions);
    } catch (err) {
      if (session.source === SOURCE.MEET_CAPTIONS) {
        session.status = 'error';
        session.error = 'Could not attach to this meeting. Allow site access for the extension and press Start again. ' + (err?.message || err);
        await serial(async () => {
          if ((await getActiveSession())?.id === session.id) await chrome.storage.local.set({ [STORAGE_KEYS.ACTIVE_SESSION]: session });
        });
      }
    }
  }

  await broadcastState();
  return session;
}

// Stop the recorder and drain in-flight STT OUTSIDE the session lock (the last
// chunks commit through serial()), then mark stopped + archive inside it.
// expectId: only stop that session (a late call must never stop the next meeting).
async function stopFlow(expectId = null) {
  const s = await getActiveSession();
  if (expectId && s?.id !== expectId) return s;
  if (s?.status === 'stopped') return s;
  await finishMeetingReaders(s).catch(() => {}); // the chat, while the Meet tab still shows it
  await stopCapture();
  await audioQueue.catch(() => {});
  return serial(() => stopSession(s?.id || null));
}

// Runs inside serial(). Never waits on capture or the audio queue (see stopFlow).
async function stopSession(id, endedAt = new Date().toISOString()) {
  const session = await getActiveSession();
  if (!session || (id && session.id !== id)) return session || null;
  if (session.status === 'stopped') return session; // already stopped (Stop raced the meeting end)
  session.endedAt = endedAt;
  session.status = 'stopped';
  // strip internal merge state before saving
  delete session.captionState;
  for (const segment of session.segments) {
    delete segment.historyKey;
    delete segment.historyText;
    delete segment.historyAt;
    delete segment.liveKeys;
    delete segment.liveReplay;
  }
  await library.put(archivable(session));
  await chrome.storage.local.set({ [STORAGE_KEYS.ACTIVE_SESSION]: session });
  await broadcastState();
  broadcastSessionsChanged(session.id);
  // summarize etc. in the background; not awaited (this runs inside serial())
  if (endedAt) setTimeout(() => { autoProcess(session.id).catch((err) => console.warn('autoProcess', err)); }, 0);
  return session;
}

// ---------- session archive (past sessions), addressed by id ----------

const library = meetingLibrary(chrome, STORAGE_KEYS.SESSIONS, sessionRow, () => folderSync.schedule());
const folderSync = folderLibrary(chrome,library,() => broadcastSessionsChanged());

// Archive copy: no merge state, no WAV bytes (those live in IndexedDB).
function archivable(session) {
  const a = { ...session };
  delete a.captionState;
  delete a.captionSpeakerHints;
  if (a.recording) { const { wavBase64, ...meta } = a.recording; a.recording = meta; }
  return a;
}

// The live copy of a session: the active one if it matches, else the archive's.
async function loadSession(id) {
  if (!id) return null;
  const active = await getActiveSession();
  if (active?.id === id && active.status === 'recording') return active;
  return await library.load(id) || null;
}

function broadcastSessionsChanged(id) {
  chrome.runtime.sendMessage({ type: MSG.SESSIONS_CHANGED, id }).catch(() => {});
}

// Change one session wherever it lives (active and/or archive), one writer at a time.
// Never call from inside serial() (it queues behind it).
function updateSession(id, mutate) {
  return serial(async () => {
    const active = await getActiveSession();
    const target = active?.id === id && active.status === 'recording' ? active : await library.load(id);
    if (!target) return null;
    await mutate(target);
    if (target.status !== 'recording') await library.put(archivable(target));
    if (active?.id === id) await chrome.storage.local.set({ [STORAGE_KEYS.ACTIVE_SESSION]: target });
    if (active?.id === id) broadcastState();
    broadcastSessionsChanged(id);
    return target;
  });
}

// Older versions stored whole Meet tiles' text as "participants" (icon names,
// menu labels…). Keep only entries that look like a person's name.
const UI_TEXT = /^(you|reframe|pin|unpin|mute|unmute|close|devices|more options|backgrounds and effects)$/i;
function cleanParticipants(list) {
  const out = [];
  for (const raw of list || []) {
    const t = String(raw || '').replace(/\s+/g, ' ').trim();
    if (!t || t.length > 60 || /[_:\n]|https?:/.test(t) || t.split(' ').length > 6 || UI_TEXT.test(t) || !/\p{L}/u.test(t)) continue;
    if (!out.includes(t)) out.push(t);
  }
  return out;
}

function sessionRow(s, stored) {
  return {
    id: s.id, title: s.title || null, meetingCode: s.meetingCode || null,
    startedAt: s.startedAt || null, endedAt: s.endedAt || null,
    source: s.source, recordMode: s.recordMode || null, status: s.status,
    segmentCount: (s.segments || []).filter((x) => !x.provisional).length,
    participants: cleanParticipants(s.participants),
    hasCleaned: !!(s.cleaned?.segments?.length || s.cleaned?.raw), hasSummary: !!s.summary,
    hasRecording: stored.has(s.id), savedFolder: s.savedFolder || null,
    durationMs: s.recording?.durationMs || (s.startedAt && s.endedAt ? Date.parse(s.endedAt) - Date.parse(s.startedAt) : null),
    post: s.post || null,
  };
}

async function listSessions(options = {}) {
  const page = await library.page(options);
  const active = await getActiveSession();
  if (active?.status === 'recording' && !options.before && !options.archiveOnly) {
    const q = searchQuery(options.text, options.filter, options.day);
    const time = Date.parse(active.startedAt);
    if (time >= q.from && time < q.until && matches(searchFields(active), q)) page.sessions.unshift(sessionRow(active, new Set()));
  }
  await Promise.all(page.sessions.map(async row => {
    if (!row.libraryAudio) row.hasRecording = await hasRecording(row.id).catch(() => false);
  }));
  return { ...page, activeId: active?.id || null };
}

async function getSessionById(id) {
  const s = await loadSession(id);
  if (!s) return { code: 'session-not-found', error: 'Session not found. It may have been deleted.' };
  return { session: { ...archivable(s), participants: cleanParticipants(s.participants) }, hasRecording: await hasRecording(id).catch(() => false) };
}

async function deleteSession(id) {
  if (processing.has(id)) throw new Error('This session is still being processed. Wait for it to finish, then delete.');
  await serial(async () => {
    const active = await getActiveSession();
    if (active?.id === id && active.status === 'recording') throw new Error('This session is still recording. Press Stop first.');
    await library.remove(id);
    const out = {};
    if (active?.id === id) out[STORAGE_KEYS.ACTIVE_SESSION] = null;
    const { lastRecording } = await chrome.storage.local.get('lastRecording');
    if (lastRecording?.sessionId === id) out.lastRecording = null;
    await chrome.storage.local.set(out);
    if (active?.id === id) broadcastState();
  });
  await deleteRecording(id).catch(() => {});
  broadcastSessionsChanged(id);
  return { deleted: true };
}

// ---------- saved folder: open it / move it to the Trash (native helper) ----------

// The helper finds <output folder>/<session folder> by name; remember the output
// folder's path it reports so the next lookup is instant.
async function folderAction(type, id, { session, newFolder, base: knownBase } = {}) {
  const s = session || await loadSession(id);
  if (!s) throw new Error('Session not found. It may have been deleted.');
  if (!s.savedFolder) return { ok: false, reason: 'not-saved' };
  const { outputBasePath } = await chrome.storage.local.get('outputBasePath');
  let r;
  try {
    r = await chrome.runtime.sendNativeMessage(NATIVE_HOST_NAME, { type, folder: s.savedFolder, newFolder, sessionId: s.id, base: knownBase || outputBasePath || null });
  } catch (err) {
    return { ok: false, reason: 'no-helper', error: String(err?.message || err) };
  }
  if (r?.error && /unknown message type/.test(r.error)) return { ok: false, reason: 'old-helper', error: r.error };
  if (r?.base) await chrome.storage.local.set({ outputBasePath: r.base }).catch(() => {});
  return r || { ok: false, reason: 'failed', error: 'No reply from the helper.' };
}

// Several panels (one per window) all see a meeting end; only the first to claim saves it,
// so two panels never write the same files at once (Firefox's overwrite then loses files).
// A claim is a lease the saving panel renews; if that panel closes mid-save the lease
// lapses and a waiting panel takes over. Kept in session storage so a restart of the
// background doesn't forget who is saving.
const SAVE_LEASE_MS = 60_000;
const saveClaims = new Map(); // key -> { at, done, owner }
const claimsReady = chrome.storage.session.get('saveClaims')
  .then((r) => { for (const [k, v] of Object.entries(r?.saveClaims || {})) if (!saveClaims.has(k)) saveClaims.set(k, v); })
  .catch(() => {});
let claimQueue = claimsReady;
function claimSave(key, action = 'claim', owner = null) {
  const result = claimQueue.then(() => updateSaveClaim(key, action, owner));
  claimQueue = result.catch(() => {});
  return result;
}
async function updateSaveClaim(key, action, owner) {
  if (!key) return { claimed: false };
  const now = Date.now();
  for (const [k, c] of saveClaims) if (c.done && now - c.at > 30 * 60_000) saveClaims.delete(k);
  const c = saveClaims.get(key);
  if (c?.done) return { claimed: false, done: true };
  if (action === 'claim') {
    if (c && now - c.at < SAVE_LEASE_MS && (!owner || c.owner !== owner)) return { claimed: false };
    saveClaims.set(key, { at: now, done: false, owner });
  } else {
    if (!c || (c.owner ?? null) !== owner) return { ok: false };
    if (action === 'release') saveClaims.delete(key);
    else if (action === 'done') saveClaims.set(key, { at: now, done: true });
    else if (action === 'renew') saveClaims.set(key, { ...c, at: now });
    else return { ok: false };
  }
  try {
    await chrome.storage.session.set({ saveClaims: Object.fromEntries(saveClaims) });
  } catch (err) {
    if (c) saveClaims.set(key, c);
    else saveClaims.delete(key);
    throw err;
  }
  return action === 'claim' ? { claimed: true } : { ok: true };
}

async function setSessionSaved(id, folder, missingRecording) {
  await updateSession(id, (s) => {
    s.savedFolder = folder || null;
    if (typeof missingRecording === 'boolean') s.missingRecording = missingRecording;
  });
  return { ok: true };
}

// ---------- background processing: transcribe → clean → summarize ----------

const processing = new Set(); // session ids being processed by THIS worker instance
const STEP_ORDER = ['transcribe', 'clean', 'summarize'];
const RUNNING_STEPS = ['waiting-recording', 'transcribing', 'cleaning', 'summarizing'];

function setPost(id, post) {
  return updateSession(id, (s) => { s.post = { ...post, updatedAt: Date.now() }; });
}

// Corrections from Past sessions: rename speakers, fix lines (see lib/corrections.js).
// Never while the meeting records or is being processed: that work would overwrite them.
// Past sessions read back from the output folder (after a reinstall the browser's copy is gone).
// Adds only sessions the archive doesn't hold; never touches the active one.
async function importSessions(list) {
  const active = await getActiveSession();
  let added = 0;
  for (const raw of Array.isArray(list) ? list : []) {
    const s = readSavedSession(JSON.stringify(raw), null, raw?.savedFolder);
    if (!s || s.id === active?.id || await library.exists(s.id)) continue;
    await library.put(s, 'add');
    added++;
  }
  if (added) broadcastSessionsChanged();
  return { ok: true, added };
}

const editSession = createSessionEditor({
  updateSession,
  busy: (s) => processing.has(s.id) || RUNNING_STEPS.includes(s.post?.step),
  renameFolder: (session, newFolder, base) => folderAction('rename-folder', session.id, { session, newFolder, base }),
});

// Validate, then run in the background. Returns at once; progress lands in session.post.
// profile: a saved model id, '' for the AI provider, or undefined for the default in Settings.
async function processSession(id, steps, { waitForRecordingMs = 0, template = null, language = undefined, profile } = {}) {
  const wanted = STEP_ORDER.filter((x) => (steps || []).includes(x));
  if (!wanted.length) throw new Error('Nothing to do: choose transcribe, clean or summarize.');
  const s = await loadSession(id);
  if (!s) throw new Error('Session not found. It may have been deleted.');
  if (s.status === 'recording') throw new Error('This session is still recording. Press Stop first.');
  if (processing.has(id)) throw new Error('This session is already being processed.');
  processing.add(id);
  runProcess(id, wanted, waitForRecordingMs, template, language, profile).finally(() => processing.delete(id));
  return { started: true, steps: wanted };
}

async function runProcess(id, steps, waitForRecordingMs, template = null, language = undefined, profile) {
  try {
    // nothing picked for this run: the default model for summaries in Settings
    const profileChoice = profile === undefined ? (await getSettings()).summaryAiProfile || '' : profile;
    if (steps.includes('transcribe')) {
      if (!(await hasRecording(id).catch(() => false)) && waitForRecordingMs > 0) {
        await setPost(id, { step: 'waiting-recording' });
        const until = Date.now() + waitForRecordingMs;
        while (Date.now() < until && !(await hasRecording(id).catch(() => false))) await new Promise((r) => setTimeout(r, 1000));
      }
      const rec = await getRecording(id);
      if (!recordingBytes(rec).bytes) {
        const s = await loadSession(id);
        throw new Error(s?.savedFolder
          ? 'No recording stored for this session. Open Past sessions, then press “Add recording” (it is in the output folder).'
          : 'No recording stored for this session. Open Past sessions, then press “Add recording”.');
      }
      await setPost(id, { step: 'transcribing', progress: { done: 0, total: 0 } });
      const { segments, sttError } = await transcribeSavedRecording(id, rec, (done, total) => setPost(id, { step: 'transcribing', progress: { done, total } }));
      if (sttError) {
        // some parts failed: keep an existing transcript; else keep what we got. Don't summarize a partial one.
        await updateSession(id, (s) => { if (!(s.segments || []).length && segments.length) { s.segments = reapplyTerms(segments, s.corrections); s.cleaned = null; } s.sttError = sttError; });
        throw new Error(`${sttError}. Press Transcribe again.`);
      }
      if (!segments.length) throw new Error('The recording produced no speech. Check that it has audio.');
      await updateSession(id, (s) => { s.segments = reapplyTerms(segments, s.corrections); s.cleaned = null; s.sttError = s.sttPending = null; s.cleanedStale = false; }); // the user's text fixes still apply
    }
    if (steps.includes('clean')) {
      await setPost(id, { step: 'cleaning' });
      const cleaned = await cleanSessionText(await loadSession(id), profileChoice);
      await updateSession(id, (s) => { s.cleaned = cleaned; s.cleanedStale = false; });
    }
    if (steps.includes('summarize')) {
      await setPost(id, { step: 'summarizing' });
      const summary = await summarizeSessionText(await loadSession(id), template, language, profileChoice);
      await updateSession(id, (s) => { s.summary = summary.text; s.summaryTemplate = summary.template; s.summaryLanguage = summary.language; s.summaryAi = summary.ai; s.summaryStale = false; });
    }
    await setPost(id, { step: 'done', steps });
  } catch (err) {
    console.warn('process session failed', err);
    await setPost(id, { step: 'error', steps, error: String(err?.message || err) }).catch(() => {});
  }
}

// After a meeting stops: summarize it automatically (transcribe record-only audio first).
async function autoProcess(id) {
  const settings = await getSettings();
  const s = await loadSession(id);
  if (!s || s.status !== 'stopped') return;
  const recordOnly = isAudioSource(s.source) && s.recordMode === 'record-only';
  // Without a key (or a server of your own), the meeting is kept as it is: summarize later.
  const ai = await aiFor(settings.summaryAiProfile || '').catch(() => null);
  const canAi = !!ai && canCallProvider(ai.provider, ai.cfg, ai.apiKey);
  const stt = recordOnly ? await sttProviderConfig().catch(() => null) : null;
  const canStt = !!stt && STT_PROVIDERS.includes(stt.provider) && canCallProvider(stt.provider, stt.cfg, stt.apiKey);
  const steps = [];
  if (recordOnly && settings.autoSummarize !== false && canStt) steps.push('transcribe');
  if (settings.autoClean && canAi) steps.push('clean');
  if (settings.autoSummarize !== false && canAi) steps.push('summarize');
  if (!steps.length) return;
  const hasText = (s.segments || []).some((x) => !x.provisional && x.text);
  // Speech that was never transcribed (no STT yet): summarize it after transcribing it,
  // not now as "nothing was said aloud".
  if (!hasText && isAudioSource(s.source) && s.sttPending) return;
  if (!steps.includes('transcribe') && !hasText) {
    // nothing was said; a chat alone still gets its summary
    if (!s.chat?.length || !steps.includes('summarize')) return;
    steps.splice(0, steps.length, 'summarize');
  }
  if (recordOnly && !steps.includes('transcribe')) return; // autoClean alone on an empty record-only session
  // record-only: the WAV arrives a moment after stop (or from the panel, when streamed to disk)
  await processSession(id, steps, { waitForRecordingMs: recordOnly ? 90_000 : 0 }).catch((err) => setPost(id, { step: 'error', steps, error: String(err?.message || err) }));
}

// A fresh worker has nothing in flight: a stored "running" step was interrupted.
async function markInterrupted() {
  await library.ready();
  const active = await getActiveSession();
  const ids = new Set(await library.runningIds());
  if (active && RUNNING_STEPS.includes(active.post?.step)) ids.add(active.id);
  for (const id of ids) {
    const s = active?.id === id ? active : await library.load(id);
    if (!s || !RUNNING_STEPS.includes(s.post?.step) || processing.has(id)) continue;
    s.post = { step: 'error', steps: s.post.steps, error: 'Interrupted. Run the operation again.', updatedAt: Date.now() };
    if (s.status !== 'recording') await library.put(archivable(s));
    if (active?.id === id) await chrome.storage.local.set({ [STORAGE_KEYS.ACTIVE_SESSION]: s });
  }
  void library.wake();
}
// (called at the end of this file, after the session queue exists)

// Session read-modify-write handlers run one at a time, so a burst of caption
// events (or a stop racing the last flushed caption) can't overwrite each other.
let sessionQueue = Promise.resolve();
function serial(fn) { const p = sessionQueue.then(fn, fn); sessionQueue = p.catch(() => {}); return p; }

// ---------- meeting chat (content/meet-chat.js, lib/chat.js) ----------

// Tab events (chat, captions, Meet's mic, page audio) belong to the session's own tab.
// A microphone session has none, so it never takes them from another tab.
const fromSessionTab = (session, tabId) => tabId != null && session.tabId === tabId;

// New messages from the Meet tab that is being recorded.
async function onChatEvent(messages, tabId) {
  const session = await getActiveSession();
  if (!session || session.status !== 'recording' || !Array.isArray(messages) || !messages.length) return;
  if (!fromSessionTab(session, tabId)) return; // another Meet tab, or none
  if ((await getSettings()).captureChat === false) return;
  const before = JSON.stringify(session.chat || []);
  session.chat = mergeChat(session.chat || [], messages.slice(0, 500), session.startedAt);
  if (JSON.stringify(session.chat) === before) return;
  await chrome.storage.local.set({ [STORAGE_KEYS.ACTIVE_SESSION]: session });
  broadcastState();
}

// Before Stop: ask the Meet tab for every chat message (it may open the chat panel for a moment).
// Never holds up Stop for long: whatever the tab answers in 4 s is kept.
async function sweepChat(session) {
  if (!session || session.status !== 'recording' || session.tabId == null) return;
  const settings = await getSettings();
  if (settings.captureChat === false || settings.chatSweepOnStop === false) return;
  let reply = null;
  try {
    reply = await Promise.race([
      chrome.tabs.sendMessage(session.tabId, { type: MSG.CHAT_SWEEP }),
      new Promise((resolve) => setTimeout(() => resolve(null), 4000)),
    ]);
  } catch { return; } // tab closed, or the page has no chat reader yet
  if (reply?.messages?.length) await serial(() => onChatEvent(reply.messages, session.tabId));
}

// ---------- captions ----------

async function finishMeetingReaders(session) {
  const rows = await finishTranscript(chrome, session);
  if (rows.length) await serial(() => onTeamsTranscript({ sessionId: session.id, rows }, session.tabId));
  await sweepChat(session);
}

async function onTeamsTranscript(msg, tabId) {
  const session = await getActiveSession();
  if (!session || session.id !== msg.sessionId || session.tabId !== tabId || session.status !== 'recording') return;
  const merged = mergeTeamsHistory(session, msg.rows);
  if (merged !== session) {
    await chrome.storage.local.set({ [STORAGE_KEYS.ACTIVE_SESSION]: merged });
    broadcastState();
  }
  return { ok: true };
}

async function onCaptionEvent(event, tabId, teamsLive) {
  const session = await getActiveSession();
  if (!session || session.status !== 'recording' || session.tabId !== tabId) return;

  // track participant names from captions in every mode
  if (teamsLive) event = splitTeamsLabel(event, session.participants);
  const speaker = (event.speaker || '').trim();
  if (speaker && speaker !== 'Unknown' && !session.participants.includes(speaker)) {
    session.participants.push(speaker);
  }

  if (session.source === SOURCE.TAB_AUDIO) {
    // Tab-audio mode: transcript comes from STT. Captions are used ONLY as
    // speaker-name hints + participant tracking; do NOT add caption text to the
    // transcript (would double-count). Keep a rolling hint list for reconciliation.
    const hints = session.captionSpeakerHints || [];
    if (event.kind === 'final' && speaker && speaker !== 'Unknown') {
      hints.push({ speaker, text: (event.text || '').trim(), at: Date.now() });
      if (hints.length > 500) hints.splice(0, hints.length - 500);
      session.captionSpeakerHints = hints;
    }
    await chrome.storage.local.set({ [STORAGE_KEYS.ACTIVE_SESSION]: session });
    broadcastState();
    return;
  }

  if (teamsLive) {
    const matched = matchHistoryForLive(session, event);
    if (matched) {
      if (matched !== session) {
        await chrome.storage.local.set({ [STORAGE_KEYS.ACTIVE_SESSION]: matched });
        broadcastState();
      }
      return;
    }
  }
  const merged = mergeCaptionEvent(session, event);
  merged.session.participants = session.participants;
  await chrome.storage.local.set({ [STORAGE_KEYS.ACTIVE_SESSION]: merged.session });
  broadcastState();
}

async function onMeetingInfo(info, tabId) {
  const session = await getActiveSession();
  if (!session || session.status !== 'recording' || session.tabId !== tabId) return;
  if (info.meetingCode) session.meetingCode = info.meetingCode;
  if (info.title) session.title = meetingTitleText(info.title) || session.title;
  for (const p of cleanParticipants(info.participants)) {
    if (!session.participants.includes(p)) session.participants.push(p);
  }
  await chrome.storage.local.set({ [STORAGE_KEYS.ACTIVE_SESSION]: session });
  broadcastState();
}

// ---------- audio / STT ----------

async function startAudioCapture(tabId, source = SOURCE.TAB_AUDIO) {
  const settings = await getSettings();
  await ensureOffscreen(true);
  const micOnly = source === SOURCE.MIC; // an in-person meeting: no tab, just the microphone
  let streamId = null;
  let pageAudio = false;
  if (!micOnly && settings.captureTab !== false) {
    if (tabId == null) throw new Error('No tab to capture. Open the meeting in the active tab.');
    try {
      streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tabId });
    } catch (err) {
      // Some browsers (Vivaldi) only allow tab capture after the extension was
      // "invoked" on the tab. Then record Meet's own incoming audio from the page.
      if (!/not been invoked|activeTab|cannot be captured|cannot capture a tab with an active stream/i.test(err?.message || '')) throw err;
      pageAudio = true;
    }
  }
  const session = await getActiveSession();
  // Meet's current mic + muted state, straight from the Meet tab
  let meetMic = null;
  if (!micOnly && tabId != null) { try { meetMic = await chrome.tabs.sendMessage(tabId, { type: 'mt:get-mic-state' }); } catch { /* content not ready */ } }
  const request = {
    type: MSG.START_CAPTURE,
    streamId,
    sessionId: session?.id,
    chunkSeconds: settings.chunkSeconds,
    recordMode: settings.recordMode || 'live',
    recordFormat: settings.recordFormat,
    streamToDisk: settings.streamToDisk === true,
    captureMic: micOnly || settings.captureMic !== false,   // record microphone too
    captureTab: !micOnly && settings.captureTab !== false,
    micDeviceId: settings.micDeviceId || '',     // manual override; '' = follow Meet
    meetMicLabel: micOnly || settings.micDeviceId ? null : (meetMic?.label || null),
    meetMicMuted: !micOnly && settings.followMeetMute !== false && typeof meetMic?.muted === 'boolean' ? meetMic.muted : null,
    pageAudio,
  };
  let capture = await chrome.runtime.sendMessage(request);
  // Vivaldi can issue a tab stream ID that its offscreen document cannot open.
  if (streamId && capture?.tabStreamUnavailable) {
    pageAudio = true;
    capture = await chrome.runtime.sendMessage({ ...request, streamId: null, pageAudio });
  }
  if (!capture?.ok) throw new Error(capture?.error || 'The audio recorder did not start.');
  if (pageAudio) {
    let r = null;
    try { r = await chrome.tabs.sendMessage(tabId, { type: 'mt:page-capture', on: true, sessionId: session?.id }); } catch (err) { r = { ok: false, error: String(err?.message || err) }; }
    if (!r?.ok) throw new Error(`${r?.error || 'page audio capture failed'}. Reload the meeting tab, then press Start.`);
  }
}

async function stopCapture() {
  // stop page-audio capture in the Meet tab, if that fallback was used
  try { const s = await getActiveSession(); if (s?.tabId != null) await chrome.tabs.sendMessage(s.tabId, { type: 'mt:page-capture', on: false }); } catch { /* tab gone */ }
  try { await chrome.runtime.sendMessage({ type: MSG.STOP_CAPTURE }); } catch { /* offscreen may be gone */ }
  await releaseOffscreen(true);
}

let decodingJobs = 0;
let closeWhenIdle = false;
function ensureOffscreen(forCapture) {
  return navigator.locks.request('offscreen-lifecycle', async () => {
    if (!(await chrome.offscreen.hasDocument())) {
      await chrome.offscreen.createDocument({
        url: OFFSCREEN_URL, reasons: ['USER_MEDIA', 'BLOBS'],
        justification: 'Capture meeting audio and decode saved recordings for transcription.',
      });
      closeWhenIdle = true;
    }
    if (forCapture) closeWhenIdle = false;
    else decodingJobs++;
  });
}

function releaseOffscreen(forCapture) {
  return navigator.locks.request('offscreen-lifecycle', async () => {
    if (forCapture) closeWhenIdle = true;
    else decodingJobs--;
    if (closeWhenIdle && !decodingJobs && await chrome.offscreen.hasDocument()) await chrome.offscreen.closeDocument();
  });
}

// Serialize audio-chunk STT so segments stay ordered.
let audioQueue = Promise.resolve();

function onAudioChunk(msg) {
  audioQueue = audioQueue.then(() => processAudioChunk(msg)).catch((err) => {
    console.warn('audio chunk failed', err);
  });
  return audioQueue;
}

// Write to the active session under the lock, only if it is still `id`.
function commitActive(id, mutate) {
  return serial(async () => {
    const cur = await getActiveSession();
    if (!cur || cur.id !== id) return;
    mutate(cur);
    await chrome.storage.local.set({ [STORAGE_KEYS.ACTIVE_SESSION]: cur });
    broadcastState();
  });
}

async function processAudioChunk(msg) {
  const session = await getActiveSession();
  if (!session || session.status !== 'recording') return;
  if (msg.sessionId && msg.sessionId !== session.id) return; // a chunk from an older recorder
  const { provider, cfg, apiKey, settings } = await sttProviderConfig();
  if (!STT_PROVIDERS.includes(provider) || !canCallProvider(provider, cfg, apiKey)) {
    // No speech-to-text yet (no key, or an AI provider that cannot hear audio): keep
    // recording (the audio is saved) and transcribe it later from Past sessions.
    await commitActive(session.id, (cur) => { cur.sttPending = true; if (cur.sttError) cur.sttError = null; });
    return;
  }
  let result;
  try {
    result = await transcribeAudioWav({ provider, cfg, apiKey, wavBase64: msg.wavBase64, language: settings.sttLanguage, offsetMs: msg.offsetMs || 0 });
  } catch (err) {
    // surface STT errors instead of silently dropping audio
    const sttError = String(err?.message || err);
    await commitActive(session.id, (cur) => { cur.sttError = sttError; });
    return;
  }
  if (!result || !result.text) { await commitActive(session.id, (cur) => { cur.sttError = cur.sttPending = null; }); return; }
  const source = isAudioSource(session.source) ? session.source : SOURCE.TAB_AUDIO;
  const newSegments = (result.segments && result.segments.length
    ? result.segments.map((s) => makeSegment({
        speaker: s.speaker || result.speaker || 'Speaker',
        text: s.text,
        startMs: (msg.offsetMs || 0) + (s.startMs || 0),
        endMs: (msg.offsetMs || 0) + (s.endMs || 0),
        source,
      }))
    : [makeSegment({ speaker: result.speaker || 'Speaker', text: result.text, startMs: msg.offsetMs || 0, endMs: (msg.offsetMs || 0) + (msg.durationMs || 0), source })]);
  // Under the lock, so a caption event can't overwrite these segments. Safe: stopFlow()
  // drains this queue without holding the lock.
  await commitActive(session.id, (cur) => {
    if (cur.sttPending) cur.sttPending = false; // it works again
    cur.segments.push(...newSegments.filter((s) => s.text));
    cur.sttError = null;
  });
}

async function onCaptureError(msg) {
  const session = await getActiveSession();
  if (session) { session.status = 'error'; session.error = msg.error || 'capture error'; await saveActiveSession(session); }
}

async function onRecordingReady(msg) {
  const active = await getActiveSession();
  const id = msg.sessionId || active?.id;
  if (!id) return { ok: false };
  if (msg.error || (!msg.stored && !msg.streamed)) {
    console.warn('recording not stored', msg.error);
    // NOT awaited: stopSession's capture stop is waiting for this reply (see stopFlow)
    commitActive(id, (cur) => { cur.recordingError = msg.error || 'The recording could not be saved.'; }).catch(() => {});
    return { ok: false };
  }
  const meta = {
    mime: msg.mime || 'audio/wav', ext: msg.ext || 'wav', diskOnly: !msg.stored,
    sampleRate: msg.sampleRate || 16000, durationMs: msg.durationMs || 0,
    capturingMic: !!msg.capturingMic, capturingTab: !!msg.capturingTab, at: Date.now(),
    sessionId: id, // saves must never write another meeting's audio
  };
  // Only metadata belongs in chrome.storage.
  await chrome.storage.local.set({ lastRecording: meta });
  // NOT awaited: keep this reply fast; the recorder is waiting for it
  updateSession(id, (s) => { s.recording = meta; }).catch((err) => console.warn('recording meta', err));
  return { ok: true };
}

async function onMicSelected(msg) {
  const session = await getActiveSession();
  if (session) {
    session.mic = { deviceId: msg.deviceId || null, label: msg.label || null };
    await chrome.storage.local.set({ [STORAGE_KEYS.ACTIVE_SESSION]: session });
    broadcastState();
  }
  // also remember globally for the picker
  const cur = await chrome.storage.local.get('micSeen');
  const seen = cur.micSeen || [];
  if (msg.deviceId && !seen.some((m) => m.deviceId === msg.deviceId)) {
    seen.push({ deviceId: msg.deviceId, label: msg.label || msg.deviceId });
    await chrome.storage.local.set({ micSeen: seen });
  }
}

// Page-audio fallback: keep what the Meet hook can see with the session (how many audio streams
// it found), so "no meeting sound" can be read back as a quiet meeting or as audio it never found.
async function onPageAudioStatus(msg, tabId) {
  const session = await getActiveSession();
  if (!session || session.status !== 'recording') return;
  if (msg.sessionId && msg.sessionId !== session.id) return; // a status from an older recorder
  if (!fromSessionTab(session, tabId)) return;
  const { attached, pcs, players, graph, ctx, kind, posted } = msg.status || {};
  const prev = session.pageAudio;
  const same = prev && prev.attached === attached && prev.pcs === pcs && prev.players === players && prev.graph === graph && prev.ctx === ctx && prev.kind === kind;
  if (same && Date.now() - (prev.at || 0) < 60_000) return; // changes, and a heartbeat once a minute
  session.pageAudio = { attached: attached || 0, pcs: pcs || 0, players: players || 0, graph: graph || 0, ctx: ctx || '', kind: kind || '', posted: posted || 0, at: Date.now() };
  await chrome.storage.local.set({ [STORAGE_KEYS.ACTIVE_SESSION]: session });
  broadcastState();
}

// Meet tab reported its mic label / muted state. Forward to the offscreen
// recorder so it uses the same mic and goes silent while Meet is muted.
async function onMeetMicState(msg, tabId) {
  const mic = { label: msg.label || null, muted: typeof msg.muted === 'boolean' ? msg.muted : null };
  const session = await getActiveSession();
  if (!session || session.status !== 'recording') return;
  if (!fromSessionTab(session, tabId)) return;
  if (JSON.stringify(session.meetMic || null) !== JSON.stringify(mic)) {
    session.meetMic = mic;
    await chrome.storage.local.set({ [STORAGE_KEYS.ACTIVE_SESSION]: session });
    broadcastState();
  }
  if (session.source !== SOURCE.TAB_AUDIO) return;
  const settings = await getSettings();
  if (settings.captureMic === false) return;
  try {
    await chrome.runtime.sendMessage({
      type: MSG.SET_MIC_STATE,
      muted: settings.followMeetMute !== false ? mic.muted : null,
      label: settings.micDeviceId ? null : mic.label,
    });
  } catch { /* offscreen not up */ }
}

async function listMicDevices() {
  // MediaDevices enumeration happens in an offscreen doc / page with media access;
  // here we return previously-seen devices + note. The side panel can also enumerate directly.
  const cur = await chrome.storage.local.get('micSeen');
  return { devices: cur.micSeen || [], note: 'Leave on “Same as meeting” to follow the meeting microphone automatically.' };
}

// Panel button: transcribe the current session's recording (replaces its transcript).
async function transcribeRecording() {
  const session = await getActiveSession();
  if (!session) throw new Error('No active session');
  if (!(await hasRecording(session.id).catch(() => false))) throw new Error('No recording available');
  return processSession(session.id, ['transcribe']);
}

const LATER_CHUNK_SECONDS = 60;
async function transcribeSavedRecording(id, rec, onProgress) {
  const config = await sttProviderConfig();
  const saved = await loadSession(id);
  const source = isAudioSource(saved?.source) ? saved.source : SOURCE.TAB_AUDIO; // an attached recording is audio
  const { bytes, mime, ext } = recordingBytes(rec);
  if (ext === 'wav') {
    const decoded = wavToFloat32(bytes);
    const { pcm, sampleRate } = to16k(decoded.pcm, decoded.sampleRate);
    const chunks = chunkPcm(pcm, sampleRate, LATER_CHUNK_SECONDS);
    return transcribeParts(config, chunks.length, i => ({
      wavBase64: bufferToBase64(encodeWav(chunks[i], sampleRate)),
      durationMs: Math.round(chunks[i].length / sampleRate * 1000),
    }), onProgress, source);
  }
  if (config.provider !== 'gemini' && bytes.byteLength <= 24_000_000) {
    return transcribeParts(config, 1, () => ({ bytes, mime, filename: `recording.${ext}`, durationMs: rec.durationMs }), onProgress, source);
  }
  const decode = async action => {
    const reply = await chrome.runtime.sendMessage({ type: MSG.DECODE_RECORDING, id, ...action });
    if (!reply || reply.error) throw new Error(reply?.error || 'Audio decoder unavailable.');
    return reply;
  };
  await ensureOffscreen(false);
  try {
    const { total } = await decode({ action: 'open', seconds: LATER_CHUNK_SECONDS });
    return await transcribeParts(config, total, index => decode({ action: 'chunk', index }), onProgress, source);
  } finally {
    try { await decode({ action: 'close' }); } finally { await releaseOffscreen(false); }
  }
}

async function transcribeParts({ provider, cfg, apiKey, settings }, total, getPart, onProgress, source = SOURCE.TAB_AUDIO) {
  const segments = [];
  let sttError = null; let failed = 0;
  let offsetMs = 0;
  await onProgress(0, total);
  for (let i = 0; i < total; i++) {
    const { durationMs, ...audio } = await getPart(i);
    try {
      const result = await transcribeAudioWav({ provider, cfg, apiKey, ...audio, language: settings.sttLanguage, offsetMs });
      if (result?.text) {
        const segs = result.segments?.length
          ? result.segments.map((sg) => makeSegment({ speaker: sg.speaker || result.speaker || 'Speaker', text: sg.text, startMs: offsetMs + (sg.startMs || 0), endMs: offsetMs + (sg.endMs || 0), source }))
          : [makeSegment({ speaker: result.speaker || 'Speaker', text: result.text, startMs: offsetMs, endMs: offsetMs + durationMs, source })];
        segments.push(...segs.filter((x) => x.text));
      }
    } catch (err) {
      failed++; sttError = String(err?.message || err);
      // the same error on the first chunks (bad key, wrong model…) won't fix itself
      if (failed >= 2 && segments.length === 0) { failed = total - i - 1 + failed; break; }
    }
    offsetMs += durationMs;
    await onProgress(i + 1, total);
  }
  if (failed) sttError = `${failed} of ${total} parts failed: ${sttError}`;
  return { segments, sttError };
}

// Speech-to-text may use its own provider (e.g. Groq) separate from the AI provider.
async function sttProviderConfig() {
  const settings = await getSettings();
  return providerConfig(settings.sttProvider || settings.provider);
}

// Send 1s of quiet audio to check the STT provider, key and model. `form` holds what is
// typed in Settings but not saved yet ({ provider, cfg, key, language }); saved values fill the rest.
async function testStt(form = {}) {
  const saved = form.provider ? await providerConfig(form.provider) : await sttProviderConfig();
  const { provider, settings } = saved;
  const cfg = { ...saved.cfg, ...(form.cfg || {}) };
  const apiKey = form.key || saved.apiKey;
  if (typeof form.language === 'string') settings.sttLanguage = form.language;
  const sr = 16000; const pcm = new Float32Array(sr);
  for (let i = 0; i < sr; i++) pcm[i] = 0.001 * Math.sin((2 * Math.PI * 440 * i) / sr);
  const r = await transcribeAudioWav({ provider, cfg, apiKey, wavBase64: bufferToBase64(encodeWav(pcm, sr)), language: settings.sttLanguage });
  return { ok: true, provider, model: cfg.sttModel || PROVIDER_DEFAULTS[provider]?.sttModel || null, sample: (r?.text || '').slice(0, 120) };
}

// Models the endpoint lists, for the model picker. Uses what is typed in Settings, else what is saved.
async function listProviderModels(provider, form = {}, purpose = 'chat') {
  const saved = await providerConfig(provider);
  const cfg = { ...saved.cfg, ...(form.cfg || {}) };
  const all = await listModels({ provider, cfg, apiKey: form.key || saved.apiKey });
  return { ok: true, models: modelsFor(all, purpose === 'stt' ? 'stt' : 'chat', provider), total: all.length };
}

// Check the AI provider with what is typed in Settings (cfg, key), falling back to what is saved.
async function testProvider(provider, form = {}) {
  const settings = await getSettings();
  const p = provider || settings.provider;
  const saved = await providerConfig(p);
  const cfg = { ...saved.cfg, ...(form.cfg || {}) };
  const apiKey = form.key || saved.apiKey;
  const out = await llmComplete({ provider: p, cfg, apiKey, system: 'You are a connectivity test.', prompt: 'Reply with exactly the single word: OK', json: false });
  return { ok: true, sample: (out || '').slice(0, 200) };
}

// ---------- provider operations ----------

function transcriptText(session) {
  return (session.segments || [])
    .filter((s) => !s.provisional)
    .map((s) => `${s.speaker}: ${s.text}`)
    .join('\n');
}

// profileId: a saved model (lib/ai-profiles.js) to use instead of Settings' provider.
async function aiFor(profileId = '') { return resolveAi(await getSettings(), await getProviderKeys(), profileId || ''); }

async function cleanSessionText(session, profileId = '') {
  if (!session) throw new Error('Session not found. It may have been deleted.');
  const { provider, cfg, apiKey } = await aiFor(profileId);
  const raw = transcriptText(session);
  if (!raw.trim()) return { segments: [] };
  const { system, prompt } = cleanSpeakerPrompt(raw, session.participants || [], session.title || '', correctionsForPrompt(session.corrections));
  const out = await llmComplete({ provider, cfg, apiKey, system, prompt, json: true });
  const parsed = parseJsonLoose(out);
  const segments = Array.isArray(parsed?.segments) ? parsed.segments : null;
  return segments
    ? { segments: segments.filter((s) => s && s.text).map((s) => ({ speaker: String(s.speaker || 'Unknown'), text: String(s.text) })) }
    : { segments: null, raw: out }; // provider didn't return valid JSON; keep raw
}

// language: a lib/languages.js code chosen for this summary; undefined = the one in settings.
async function summarizeSessionText(session, templateId = null, language = undefined, profileId = undefined) {
  if (!session) throw new Error('Session not found. It may have been deleted.');
  const settings = await getSettings();
  // no model asked for: the default for summaries in Settings ('' = the AI provider)
  const chosen = profileId === undefined ? settings.summaryAiProfile || '' : profileId;
  const { provider, cfg, apiKey, used } = await aiFor(chosen);
  const source = session.cleaned?.segments?.length
    ? session.cleaned.segments.map((s) => `${s.speaker}: ${s.text}`).join('\n')
    : transcriptText(session);
  if (!source.trim() && !session.chat?.length) throw new Error('Nothing to summarize: this session has no transcript yet.');
  const withChatSource = (source.trim() ? source : '(nothing was said aloud)') + chatForPrompt(session.chat || []) + correctionsForPrompt(session.corrections);
  // the template asked for (Past sessions), else the default one from settings
  const template = resolveTemplate(templateId || settings.summaryTemplate, settings.customTemplates);
  const lang = typeof language === 'string' && isLanguage(language) ? language // chosen for this summary
    : (typeof settings.summaryLanguage === 'string' && isLanguage(settings.summaryLanguage) ? settings.summaryLanguage : '');
  const { system, prompt } = summaryPrompt(withChatSource, session.title || '', session.participants || [], template, languageName(lang));
  const out = await llmComplete({ provider, cfg, apiKey, system, prompt, json: false });
  const summary = String(out || '').trim();
  if (!summary) throw new Error('The AI provider returned an empty summary. Try again.');
  return { text: summary, template: { id: template.id, name: template.name }, language: lang, ai: used };
}

// Panel buttons: work on the active session, wait for the result.
async function cleanTranscript() {
  const session = await getActiveSession();
  if (!session) throw new Error('No active session');
  const cleaned = await cleanSessionText(session);
  await updateSession(session.id, (s) => { s.cleaned = cleaned; s.cleanedStale = false; });
  return cleaned;
}

async function summarize() {
  const session = await getActiveSession();
  if (!session) throw new Error('No active session');
  const summary = await summarizeSessionText(session);
  await updateSession(session.id, (s) => { s.summary = summary.text; s.summaryTemplate = summary.template; s.summaryLanguage = summary.language; s.summaryAi = summary.ai; s.summaryStale = false; });
  return summary.text;
}

// ---------- export ----------

async function exportTranscript(format, id = null) {
  const session = id ? await loadSession(id) : await getActiveSession();
  if (!session) throw new Error(id ? 'Session not found. It may have been deleted.' : 'No active session');
  const rawSegments = (session.segments || []).filter((s) => !s.provisional);
  const cleaned = session.cleaned?.segments?.length
    ? session.cleaned.segments.map((s) => ({ speaker: s.speaker, text: s.text, startMs: 0, endMs: 0 }))
    : null;
  const textSegments = cleaned || rawSegments; // cleaned has no timing; only used for text formats
  switch (format) {
    case 'vtt': return { filename: `${baseName(session)}.vtt`, mime: 'text/vtt', text: toVTT(rawSegments, session.startedAt) }; // VTT needs timing → raw
    case 'srt': return { filename: `${baseName(session)}.srt`, mime: 'application/x-subrip', text: toSRT(rawSegments, session.startedAt) }; // SRT needs timing → raw
    case 'json': return { filename: `${baseName(session)}.json`, mime: 'application/json', text: JSON.stringify(archivable(session), null, 2) };
    case 'chat': return { filename: `${baseName(session)}-chat.txt`, mime: 'text/plain', text: chatText(session.chat || []) };
    case 'txt':
    default: {
      // the chat in time order with what was said (after a cleaned transcript, which has no times)
      const lines = textSegments.filter((x) => x.text).map((x) => ({ line: `${x.speaker || 'Unknown'}: ${x.text}`, startMs: x.startMs, endMs: x.endMs }));
      return { filename: `${baseName(session)}.txt`, mime: 'text/plain', text: withChat(lines, session.chat || [], session.startedAt, !cleaned).join('\n') };
    }
  }
}

function baseName(session) {
  const safe = (session.title || session.meetingCode || 'meet-transcript').replace(/[^\w.-]+/g, '_').slice(0, 60);
  return `${safe}-${(session.startedAt || '').slice(0, 10) || 'export'}`;
}

// ---------- settings ----------

async function setSettings(patch, templateChange, summarySizeStep) {
  const current = await getSettings();
  const next = { ...current, ...patch, providers: { ...current.providers, ...(patch.providers || {}) } };
  // the user's own summary templates: bounded, known formats only
  if (templateChange) applyTemplateChange(next, templateChange);
  if ('customTemplates' in patch) next.customTemplates = (Array.isArray(patch.customTemplates) ? patch.customTemplates : []).map(sanitizeTemplate).filter((t) => t.sections.length).slice(0, TEMPLATE_LIMITS.custom);
  if ('summaryTemplate' in patch && typeof patch.summaryTemplate !== 'string') next.summaryTemplate = current.summaryTemplate;
  if (summarySizeStep === -1 || summarySizeStep === 1) {
    next.summaryTextSize = summaryTextSize(summaryTextSize(current.summaryTextSize) + summarySizeStep);
  } else if ('summaryTextSize' in patch) next.summaryTextSize = summaryTextSize(patch.summaryTextSize);
  if ('summaryLanguage' in patch && !isLanguage(patch.summaryLanguage)) next.summaryLanguage = current.summaryLanguage || ''; // known languages only
  next.aiProfiles = current.aiProfiles || []; // saved models change only through SAVE_AI_PROFILE / DELETE_AI_PROFILE
  if ('summaryAiProfile' in patch) next.summaryAiProfile = next.aiProfiles.some((p) => p.id === patch.summaryAiProfile) ? patch.summaryAiProfile : ''; // known saved model, or the provider above
  await chrome.storage.local.set({ [STORAGE_KEYS.SETTINGS]: next });
  broadcastState();
  return next;
}

// ---------- saved AI models (lib/ai-profiles.js) ----------
async function saveAiProfile(raw, key) {
  const settings = await getSettings();
  const { list, profile, replaced } = upsertProfile(settings.aiProfiles, raw);
  await chrome.storage.local.set({ [STORAGE_KEYS.SETTINGS]: { ...settings, aiProfiles: list } });
  if (typeof key === 'string' && key.trim()) await setProviderKey(profileKeySlot(profile.id), key.trim());
  broadcastState();
  return { ok: true, profile, replaced };
}
async function deleteAiProfile(id) {
  const settings = await getSettings();
  const aiProfiles = (settings.aiProfiles || []).filter((p) => p.id !== id);
  // the model summaries used by default is gone: fall back to the AI provider in the same write
  await chrome.storage.local.set({ [STORAGE_KEYS.SETTINGS]: { ...settings, aiProfiles, summaryAiProfile: settings.summaryAiProfile === id ? '' : settings.summaryAiProfile } });
  await clearProviderKey(profileKeySlot(id));
  return { ok: true };
}

async function setProviderKey(provider, key) {
  const settings = await getSettings();
  const area = settings.storeKeysLocally ? chrome.storage.local : chrome.storage.session;
  const slot = settings.storeKeysLocally ? STORAGE_KEYS.PROVIDER_KEYS_LOCAL : STORAGE_KEYS.PROVIDER_KEYS_SESSION;
  const cur = (await area.get(slot))[slot] || {};
  cur[provider] = key;
  await area.set({ [slot]: cur });
  broadcastState();
}

async function clearProviderKey(provider) {
  for (const [area, slot] of [[chrome.storage.local, STORAGE_KEYS.PROVIDER_KEYS_LOCAL], [chrome.storage.session, STORAGE_KEYS.PROVIDER_KEYS_SESSION]]) {
    const cur = (await area.get(slot))[slot] || {};
    delete cur[provider];
    await area.set({ [slot]: cur });
  }
  broadcastState();
}

// Stop (if still recording), then forget the active session. Past sessions stay in
// the archive (STORAGE_KEYS.SESSIONS); this only resets the panel for the next meeting.
// id: clear only that session (the panel's auto-clear after a meeting must never
// clear a meeting that started in the meantime). No id: clear whatever is active.
async function clearSession(id = null) {
  const session = await getActiveSession();
  if (!session || (id && session.id !== id)) return { cleared: false };
  if (session.status === 'recording') await stopFlow(session.id);
  return serial(async () => {
    const cur = await getActiveSession();
    if (cur?.id !== session.id) return { cleared: false };
    await chrome.storage.local.set({ [STORAGE_KEYS.ACTIVE_SESSION]: null });
    await broadcastState();
    return { cleared: true };
  });
}

// ---------- auto-stop when the meeting ends ----------

// Stop only the session recording this tab. Tab events without a tab match are ignored.
async function onMeetingEnded(reason, tabId) {
  const session = await getActiveSession();
  if (!session || session.status !== 'recording') return null;
  // an in-person meeting has no meeting tab: only the user ends it
  if (session.source === SOURCE.MIC) return null;
  if (session.tabId != null && tabId != null && session.tabId !== tabId) return null;
  if (session.tabId == null && reason !== 'call-ended' && reason !== 'call-ui-gone') return null;
  session.endReason = reason;
  await saveActiveSession(session);
  return session.id;
}
// Mark the end under the lock, then stop outside it (see stopFlow).
function meetingEnded(reason, tabId) {
  return serial(() => onMeetingEnded(reason, tabId)).then((id) => (id ? stopFlow(id) : null));
}

chrome.tabs.onRemoved.addListener((tabId) => { meetingEnded('tab-closed', tabId).catch(() => {}); });
chrome.tabs.onUpdated.addListener((tabId, info) => {
  if (info.url && !canContinueMeeting(info.url)) meetingEnded('navigated-away', tabId).catch(() => {});
});

// ---------- message routing ----------

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  // ignore our own broadcasts
  if (msg?.type === MSG.STATE_UPDATE) return false;

  const respond = (p) => Promise.resolve(p).then(sendResponse).catch((err) => sendResponse({ error: String(err?.message || err) }));

  switch (msg?.type) {
    case MSG.CONTENT_READY:
      broadcastState();
      return false;
    case 'mt:teams-transcript': respond(serial(() => onTeamsTranscript(msg, sender?.tab?.id))); return true;
    case MSG.CAPTION_EVENT:
      respond(serial(() => onCaptionEvent(msg.event, sender?.tab?.id, msg.teamsLive)));
      return true;
    case MSG.CHAT_EVENT:
      respond(serial(() => onChatEvent(msg.messages, sender?.tab?.id ?? null)));
      return true;
    case MSG.CAPTIONS_STATUS:
      broadcastState();
      return false;
    case MSG.MEETING_INFO:
      respond(serial(() => onMeetingInfo(msg.info, sender?.tab?.id)));
      return true;
    case MSG.MEETING_ENDED:
      respond(meetingEnded(msg.reason || 'call-ended', sender?.tab?.id ?? null));
      return true;
    case MSG.OFFSCREEN_READY:
      return false;
    case MSG.AUDIO_CHUNK:
      respond(onAudioChunk(msg));
      return true;
    case MSG.RECORDING_READY:
      respond(onRecordingReady(msg));
      return true;
    case MSG.RECORDING_PCM:
      // NOTE: offscreen already delivers mt:recording-pcm to every extension frame;
      // do NOT re-broadcast here (would double-append in the side panel).
      return false;
    case MSG.MEET_MIC_STATE:
      respond(serial(() => onMeetMicState(msg, sender?.tab?.id ?? null)));
      return true;
    case MSG.PAGE_AUDIO_STATUS:
      respond(serial(() => onPageAudioStatus(msg, sender?.tab?.id ?? null)));
      return true;
    case MSG.MIC_SELECTED:
      respond(serial(() => onMicSelected(msg)));
      return true;
    case MSG.TRANSCRIBE_RECORDING:
      respond(transcribeRecording());
      return true;
    case MSG.GET_MIC_DEVICES:
      respond(listMicDevices());
      return true;
    case MSG.CAPTURE_ERROR:
      respond(onCaptureError(msg));
      return true;
    case MSG.GET_STATE:
      respond(startupReady.then(publicState));
      return true;
    case MSG.START_SESSION:
      respond(startSession(msg));
      return true;
    case MSG.STOP_SESSION:
      respond(stopFlow(msg.id));
      return true;
    case MSG.CLEAR_SESSION:
      respond(clearSession(msg.id || null));
      return true;
    case MSG.SET_SETTINGS:
      respond(serial(() => setSettings(msg.patch || {}, msg.templateChange, msg.summarySizeStep)));
      return true;
    case MSG.SET_PROVIDER_KEY:
      respond(setProviderKey(msg.provider, msg.key || ''));
      return true;
    case MSG.CLEAR_PROVIDER_KEY:
      respond(clearProviderKey(msg.provider));
      return true;
    case MSG.CLEAN_TRANSCRIPT:
      respond(cleanTranscript());
      return true;
    case MSG.SUMMARIZE:
      respond(summarize());
      return true;
    case MSG.EXPORT:
      respond(exportTranscript(msg.format || 'txt'));
      return true;
    case MSG.PING_NATIVE_HOST:
      respond(pingNativeHost());
      return true;
    case MSG.TEST_STT:
      respond(testStt(msg.form || {}));
      return true;
    case MSG.SAVE_AI_PROFILE:
      respond(serial(() => saveAiProfile(msg.profile, msg.key)));
      return true;
    case MSG.DELETE_AI_PROFILE:
      respond(serial(() => deleteAiProfile(msg.id)));
      return true;
    case MSG.LIST_MODELS:
      respond(listProviderModels(msg.provider, msg.form || {}, msg.purpose));
      return true;
    case MSG.TEST_PROVIDER:
      respond(testProvider(msg.provider || null, msg.form || {}));
      return true;
    case 'mt:folder-ready':
      if (![chrome.runtime.getURL('permission/folder.html'),chrome.runtime.getURL('sidepanel/sidepanel.html')].includes(sender?.url?.split(/[?#]/)[0])) return false;
      folderSync.schedule(); return false;
    case 'mt:folder-merged':
      if(sender?.url?.split(/[?#]/)[0]!==chrome.runtime.getURL('history/history.html'))return false;
      broadcastSessionsChanged();folderSync.schedule();respond(Promise.resolve({ok:true}));return true;
    case 'mt:library-status':
      if (sender?.url?.split(/[?#]/)[0] !== chrome.runtime.getURL('history/history.html')) return false;
      respond(library.status(msg.connect === true)); return true;
    case 'mt:library-wake': respond(library.wake().then(()=>({ok:true}))); return true;
    case MSG.LIST_SESSIONS:
      respond(listSessions(msg.options));
      return true;
    case MSG.GET_SESSION:
      respond(getSessionById(msg.id));
      return true;
    case MSG.DELETE_SESSION:
      respond(deleteSession(msg.id));
      return true;
    case MSG.PROCESS_SESSION:
      respond(processSession(msg.id, msg.steps, { template: typeof msg.template === 'string' ? msg.template : null, language: typeof msg.language === 'string' ? msg.language : undefined, profile: typeof msg.profile === 'string' ? msg.profile : undefined }));
      return true;
    case MSG.EXPORT_SESSION:
      respond(exportTranscript(msg.format || 'txt', msg.id));
      return true;
    case MSG.RENAME_FOLDER:
      respond(editSession(msg.id, msg.edit, { folder: msg.folder, newFolder: msg.newFolder }));
      return true;
    case MSG.REVEAL_FOLDER:
      respond(folderAction('reveal-folder', msg.id));
      return true;
    case MSG.TRASH_FOLDER:
      respond(folderAction('trash-folder', msg.id));
      return true;
    case MSG.CLAIM_SAVE:
      respond(claimSave(msg.key, msg.action, msg.owner));
      return true;
    case MSG.IMPORT_SESSIONS:
      respond(serial(() => importSessions(msg.sessions)));
      return true;
    case MSG.EDIT_SESSION:
      respond(editSession(msg.id, msg.edit));
      return true;
    case MSG.SESSION_SAVED:
      respond(setSessionSaved(msg.id, msg.folder, msg.missingRecording));
      return true;
    case MSG.OPEN_HISTORY:
      respond(chrome.tabs.create({ url: chrome.runtime.getURL(`history/history.html${msg.id ? `#${encodeURIComponent(msg.id)}` : ''}`) }).then(() => ({ ok: true })));
      return true;
    default:
      return false;
  }
});

// ---------- keepalive + lifecycle ----------

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'keepalive') return;
  port.onMessage.addListener(() => { /* any message resets idle timer */ });
});

// A periodic alarm keeps the worker warm during long meetings and survives restarts.
chrome.alarms.create('mt-keepalive', { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener((alarm) => { if (alarm.name === 'mt-keepalive') folderSync.sync().catch(console.warn); });

// Open side panel on action click (no default_popup); use setPanelBehavior, not onClicked.
chrome.runtime.onInstalled.addListener(async () => {
  await chrome.sidePanel?.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  // defaults
  const current = await chrome.storage.local.get(STORAGE_KEYS.SETTINGS);
  if (!current[STORAGE_KEYS.SETTINGS]) {
    await chrome.storage.local.set({ [STORAGE_KEYS.SETTINGS]: { ...DEFAULT_SETTINGS } });
  }
});

chrome.sidePanel?.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

// Keyboard shortcut (Alt+Shift+R by default): start or stop on the current Meet tab.
// A shortcut counts as invoking the extension on that tab, which tabCapture needs
// when the panel wasn't opened from the toolbar icon (e.g. Vivaldi's panel bar).
chrome.commands?.onCommand.addListener(async (command, tab) => {
  if (command !== 'toggle-recording') return;
  try { if (tab?.id != null) chrome.sidePanel?.open?.({ tabId: tab.id })?.catch?.(() => {}); } catch { /* not supported */ }
  const session = await getActiveSession();
  if (session?.status === 'recording') { await stopFlow(session.id); return; }
  const site = meetingSite(tab?.url);
  if (!site) return;
  const settings = await getSettings();
  // an in-person meeting asks for the microphone in the panel, which a shortcut cannot show
  if (settings.source === SOURCE.MIC) return;
  await startSession({ source: settings.source, tabId: tab.id, meetingCode: site.meetingCode, title: tab.title || site.provider });
});

// A fresh worker: mark background work that a previous worker was killed during.
// Session storage survives background-worker suspension, but clears on browser restart.
const startupReady = serial(async () => {
  await markInterrupted();
  folderSync.schedule();
  const session = await getActiveSession();
  if (session?.status !== 'recording') return;
  const { recordingSessionId } = await chrome.storage.session.get('recordingSessionId');
  if (recordingSessionId !== session.id) await stopSession(session.id, null);
}).catch(() => {});

// ---------- toolbar badge: shows recording is on, even with the panel closed or another tab open ----------
// Steady (no blinking) and without the meeting's title, which would show in the toolbar.
async function updateBadge(session) {
  const on = session?.status === 'recording';
  const title = !on ? `Open ${APP_NAME}` : session.source === SOURCE.MIC ? `${APP_NAME}: recording microphone` : session.source === SOURCE.TAB_AUDIO ? `${APP_NAME}: recording meeting audio` : `${APP_NAME}: transcribing captions`;
  try {
    await Promise.all([
      chrome.action.setBadgeText({ text: on ? 'REC' : '' }),
      chrome.action.setTitle({ title }),
      chrome.action.setBadgeBackgroundColor({ color: '#d93025' }),
      chrome.action.setBadgeTextColor?.({ color: '#ffffff' }),
    ]);
  } catch { /* no toolbar button (e.g. some embedders) */ }
}
chrome.storage.onChanged.addListener((changes, area) => {
  const change = changes[STORAGE_KEYS.ACTIVE_SESSION];
  if (area === 'local' && change && (change.oldValue?.status !== change.newValue?.status || change.oldValue?.source !== change.newValue?.source)) {
    updateBadge(change.newValue);
  }
});
serial(getActiveSession).then(updateBadge).catch(() => {});
