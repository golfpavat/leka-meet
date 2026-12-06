import { MSG, SOURCE } from '../lib/types.js';
import { getRecording, putRecording, recordingBytes } from '../lib/recordings.js';
import { createFeedback, feedbackError } from '../sidepanel/feedback.js';
import { fillTemplateSelect } from '../templates/picker.js';
import { applyIcons } from '../sidepanel/icons.js';
// set a button's text and keep its icon
const label = (el, text) => { el.textContent = text; applyIcons(el.parentElement || document); };

const $ = id => document.getElementById(id);
const article = document.querySelector('article');
const mobile = matchMedia('(max-width: 720px)');
const announce = text => { $('announce').textContent = text; };
const fb = createFeedback({ errorsEl: $('errors'), announce });
const bind = (button, fn) => button.addEventListener('click', () => fb.act(button, fn));
const participantIndex = new Map();
let rows = [], selected = '', current = null, hasAudio = false, view = 'summary';
let request = 0, listRequest = 0, deleteTimer, armedId, ingesting = '', indexing = false;
const showDownloads = new Set(); // sessions whose saved folder couldn't be opened: offer downloads instead
let settings = null;              // for the summary templates
const templateChoice = new Map(); // session id -> template picked here (else the one it was summarized with)

async function send(type, fields = {}) {
  const reply = await chrome.runtime.sendMessage({ type, ...fields });
  if (!reply) throw new Error('The session service did not reply.');
  // Folder actions reply { ok: false, reason, error? }: callers branch on reason, so keep it.
  if (reply.error && !reply.reason) throw new Error(reply.error);
  return reply;
}
function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
}
const title = s => s.title || s.meetingCode || 'Untitled meeting';
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
function timing(s) {
  if (!s.startedAt) return '';
  const start = new Date(s.startedAt).getTime();
  if (!Number.isFinite(start)) return '';
  const end = s.endedAt ? new Date(s.endedAt).getTime() : s.status === 'recording' ? Date.now() : NaN;
  const minutes = Math.max(0, Math.round((end - start) / 60000));
  return [dateFormat.format(start), Number.isFinite(minutes) && (minutes < 1 ? '<1 min' : minutes + ' min')].filter(Boolean).join(' · ');
}
function status(s) {
  const p = s.post;
  if (s.status === 'recording') return 'Recording…';
  if (p?.step === 'transcribing') return p.progress?.total ? `Transcribing ${p.progress.done}/${p.progress.total}…` : 'Transcribing…';
  return ({ 'waiting-recording': 'Waiting for recording…', cleaning: 'Cleaning speakers…', summarizing: 'Summarizing…', done: 'Done', error: 'Processing failed' })[p?.step] || '';
}
function busy(s) {
  return s.status === 'recording' || ['waiting-recording','transcribing','cleaning','summarizing'].includes(s.post?.step);
}
function list() {
  const focused = document.activeElement.dataset.session;
  const filter = $('search').value.trim().toLocaleLowerCase();
  const visible = rows.filter(s => [s.title, s.meetingCode, ...(s.participants || participantIndex.get(s.id) || [])].join(' ').toLocaleLowerCase().includes(filter));
  $('count').textContent = visible.length;
  const buttons = visible.map(s => {
    const b = el('button', null, 'session'); b.type = 'button'; b.dataset.session = s.id;
    b.setAttribute('aria-current', String(selected === s.id));
    b.append(el('strong', title(s)), el('small', timing(s)));
    const badges = el('span', null, 'badges');
    for (const label of [s.hasSummary && 'Summary', s.segmentCount && 'Transcript ' + s.segmentCount, s.hasRecording && 'Audio', status(s)]) {
      if (label) badges.append(el('span', label, 'badge'));
    }
    if (badges.childElementCount) b.append(badges);
    bind(b, async () => {
      history.pushState(null, '', '#' + encodeURIComponent(s.id));
      await openSession(s.id, true);
      return false;
    });
    return b;
  });
  $('sessions').replaceChildren(...(buttons.length ? buttons : [el('p', rows.length ? 'No meetings match your search.' : 'No meetings yet. Start one from the Leka_Meet panel on your Google Meet tab; it shows up here when it ends.', 'empty')]));
  if (focused) buttons.find(b => b.dataset.session === focused)?.focus({ preventScroll: true });
}
// Older list rows omit participants. Fetch missing names only while searching.
async function indexNames() {
  if (indexing) return;
  indexing = true;
  try {
    for (const row of rows) {
      if (!$('search').value.trim()) break;
      if (!row.participants && !participantIndex.has(row.id)) {
        const { session } = await send(MSG.GET_SESSION, { id: row.id });
        participantIndex.set(row.id, session?.participants || []);
        list();
      }
    }
  } catch (err) { fb.showError(err); }
  finally { indexing = false; }
}
function hashId() {
  try { return decodeURIComponent(location.hash.slice(1)); } catch { return ''; }
}
function disarm() {
  clearTimeout(deleteTimer); armedId = null; label($('delete'), 'Delete session');
}
async function openSession(id, focus = false) {
  const version = ++request;
  if (id !== selected) {
    $('file').oncancel?.();
    current = null; article.hidden = true; disarm(); fb.clearError();
  }
  selected = id;
  document.body.classList.toggle('detail', Boolean(hashId() && id));
  $('placeholder').hidden = !article.hidden;
  $('placeholder').textContent = id ? 'Loading meeting…' : 'Pick a meeting to see its summary and transcript.';
  list();
  if (!id) return;
  const { session, hasRecording } = await send(MSG.GET_SESSION, { id });
  if (version !== request) return;
  if (!session) throw feedbackError('Session unavailable', ['Choose another session from the list.']);
  if (!current) view = session.summary ? 'summary' : session.cleaned ? 'cleaned' : 'transcript';
  current = session; hasAudio = hasRecording;
  participantIndex.set(id, session.participants || []);
  article.hidden = false; $('placeholder').hidden = true;
  render();
  if (focus) $('title').focus();
}
function selectedFromLocation() {
  const id = hashId();
  if (rows.some(row => row.id === id)) return id;
  if (id) history.replaceState(null, '', location.pathname + location.search);
  return mobile.matches ? '' : rows[0]?.id || '';
}
async function refresh(changed = null) {
  const version = ++listRequest;
  const result = await send(MSG.LIST_SESSIONS);
  if (version !== listRequest) return;
  rows = result.sessions;
  const id = selectedFromLocation();
  if (!changed || !current || selected !== id || changed.has(id)) await openSession(id);
  else list();
  if ($('search').value.trim()) await indexNames();
}
function bold(node, text) {
  for (const part of text.split(/(\*\*[^*]+\*\*)/g)) {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) node.append(el('strong', part.slice(2, -2)));
    else node.append(part);
  }
}
function markdown(text) {
  const fragment = document.createDocumentFragment();
  let ul, paragraph;
  for (const line of text.split(/\r?\n/)) {
    const heading = /^(#{1,6})\s+(.+)/.exec(line);
    const item = /^\s*[-*]\s+(.+)/.exec(line);
    if (!line.trim()) { ul = paragraph = null; continue; }
    if (item) {
      paragraph = null;
      if (!ul) { ul = el('ul'); fragment.append(ul); }
      const li = el('li'); bold(li, item[1]); ul.append(li);
    } else if (heading) {
      ul = paragraph = null;
      const h = el('h' + Math.min(6, heading[1].length + 2)); bold(h, heading[2]); fragment.append(h);
    } else {
      ul = null;
      if (!paragraph) { paragraph = el('p'); fragment.append(paragraph); }
      else paragraph.append(' ');
      bold(paragraph, line);
    }
  }
  return fragment;
}
function stamp(ms) {
  const sec = Math.floor(ms / 1000);
  return String(Math.floor(sec / 60)).padStart(2, '0') + ':' + String(sec % 60).padStart(2, '0');
}
function content() {
  const cleaned = view === 'cleaned';
  const summary = view === 'summary';
  const text = summary ? current.summary : cleaned && current.cleaned?.raw;
  const segments = cleaned ? current.cleaned?.segments : current.segments;
  const body = $('content');
  body.replaceChildren();
  if (summary && text) {
    if (current.summaryTemplate?.name) body.append(el('p', 'Template: ' + current.summaryTemplate.name, 'template-used'));
    body.append(markdown(text));
  }
  else if (!summary && segments?.length) {
    for (const s of segments) {
      const p = el('p');
      if (Number.isFinite(s.startMs)) p.append(el('time', stamp(s.startMs)));
      p.append(el('strong', (s.speaker || 'Unknown') + ': '), s.text || ''); body.append(p);
    }
  } else if (text) body.append(el('p', text));
  else body.append(el('p', summary ? 'No summary yet.' : cleaned ? 'No cleaned transcript yet.' : 'No transcript yet. Transcribe the recording, or load it from disk.', 'empty'));
  for (const b of document.querySelectorAll('[data-view]')) {
    b.setAttribute('aria-pressed', String(b.dataset.view === view));
    if (b.dataset.view === view) body.setAttribute('aria-label', b.textContent);
  }
  label($('copy'), summary ? 'Copy summary' : 'Copy transcript');
  $('copy').hidden = !(text || (!summary && segments?.length));
}
function render() {
  const s = current;
  const locked = busy(s) || ingesting === s.id;
  $('title').textContent = title(s);
  $('source').textContent = s.source === SOURCE.TAB_AUDIO ? 'Tab audio' : 'Meet captions';
  $('date').textContent = timing(s);
  // saved to the output folder: open that folder instead of downloading copies
  const saved = !!s.savedFolder && !showDownloads.has(s.id);
  $('saved').hidden = !s.savedFolder;
  $('saved-folder').textContent = s.savedFolder || '';
  $('downloads-block').hidden = saved;
  $('delete').dataset.files = s.savedFolder ? 'true' : '';
  const failed = s.post?.step === 'error';
  $('post').classList.toggle('error-card', failed);
  const message = failed ? 'Processing failed. ' + (s.post.error || '') + ' Check provider settings and retry the action.' : status(s);
  if ($('post').textContent !== message) $('post').textContent = message;
  $('load').hidden = hasAudio;
  $('load').disabled = locked;
  $('combined').hidden = !hasAudio;
  $('combined').disabled = $('transcribe').disabled = locked || !hasAudio;
  $('clean').disabled = $('summarize').disabled = locked || !s.segments?.length;
  $('delete').disabled = locked;
  $('download-md').disabled = !s.summary;
  $('download-wav').disabled = !hasAudio;
  fillTemplateSelect($('template'), settings, templateChoice.get(s.id) || s.summaryTemplate?.id);
  $('template').disabled = locked;
  content();
}
function savedDirectory() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('leka-meet', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('handles');
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const db = req.result;
      try {
        const get = db.transaction('handles').objectStore('handles').get('saveDir');
        get.onsuccess = () => resolve(get.result);
        get.onerror = () => reject(get.error);
      } catch (err) { reject(err); }
      finally { db.close(); }
    };
  });
}
async function savedWav(folder) {
  const dir = await savedDirectory();
  if (!dir) return;
  const read = { mode: 'read' };
  if (await dir.queryPermission(read) !== 'granted' && await dir.requestPermission(read) !== 'granted') return;
  const sub = await dir.getDirectoryHandle(folder);
  for (const name of ['recording.wav', 'recording.webm', 'recording.ogg']) {
    try { return await (await sub.getFileHandle(name)).getFile(); } catch { /* try the next format */ }
  }
  return undefined;
}
function chooseFile() {
  const input = $('file');
  input.value = '';
  return new Promise(resolve => {
    const finish = () => {
      input.hidden = true;
      input.onchange = input.oncancel = null;
      resolve(input.files[0]);
    };
    input.onchange = input.oncancel = finish;
    // A directory permission prompt can consume the original click activation.
    if (navigator.userActivation.isActive) input.click();
    else { input.hidden = false; input.focus(); }
  });
}
function readWav(buffer) {
  const invalid = () => feedbackError('Unsupported WAV file', ['Choose a mono, 16-bit PCM WAV recording.']);
  const d = new DataView(buffer);
  const tag = pos => String.fromCharCode(...new Uint8Array(buffer, pos, 4));
  if (d.byteLength < 44 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw invalid();
  let rate, start, size;
  for (let pos = 12; pos + 8 <= d.byteLength;) {
    const len = d.getUint32(pos + 4, true);
    const offset = pos + 8;
    if (tag(pos) === 'fmt ') {
      if (len < 16 || offset + len > d.byteLength || d.getUint16(offset, true) !== 1 || d.getUint16(offset + 14, true) !== 16) throw invalid();
      if (d.getUint16(offset + 2, true) !== 1) throw feedbackError('Only mono recordings are supported', ['Convert the recording to a mono, 16-bit PCM WAV and load it again.']);
      rate = d.getUint32(offset + 4, true);
    } else if (tag(pos) === 'data') {
      start = offset; size = len || d.byteLength - offset; break;
    }
    pos = offset + len + (len % 2);
  }
  if (!rate || !size || size % 2 || start + size > d.byteLength) throw invalid();
  // Store a canonical 44-byte header for the chunk transcriber. Some recorders
  // add metadata before the samples or leave RIFF and data sizes unset.
  let wav = buffer;
  if (start !== 44 || start + size !== d.byteLength) {
    wav = new ArrayBuffer(44 + size);
    new Uint8Array(wav, 44).set(new Uint8Array(buffer, start, size));
  }
  const out = new DataView(wav);
  out.setUint32(0, 0x52494646); out.setUint32(4, size + 36, true); out.setUint32(8, 0x57415645);
  out.setUint32(12, 0x666d7420); out.setUint32(16, 16, true); out.setUint16(20, 1, true); out.setUint16(22, 1, true);
  out.setUint32(24, rate, true); out.setUint32(28, rate * 2, true); out.setUint16(32, 2, true); out.setUint16(34, 16, true);
  out.setUint32(36, 0x64617461); out.setUint32(40, size, true);
  return { wav, sampleRate: rate, durationMs: Math.round(size * 500 / rate) };
}
// WAV is checked + normalised; compressed Opus (WebM/Ogg) is stored as-is for the STT.
function readAudio(file, buffer) {
  const head = String.fromCharCode(...new Uint8Array(buffer, 0, Math.min(4, buffer.byteLength)));
  if (head === 'RIFF') { const w = readWav(buffer); return { bytes: w.wav, mime: 'audio/wav', ext: 'wav', sampleRate: w.sampleRate, durationMs: w.durationMs }; }
  if (head === '\x1aE\xdf\xa3') return { bytes: buffer, mime: 'audio/webm', ext: 'webm', sampleRate: 0, durationMs: 0 };
  if (head === 'OggS') return { bytes: buffer, mime: 'audio/ogg', ext: 'ogg', sampleRate: 0, durationMs: 0 };
  throw feedbackError('Unsupported recording file', ['Choose the meeting’s recording.wav, recording.webm or recording.ogg.'], file.name);
}
async function processSession(id, steps) {
  // summarize with the template picked on this page
  await send(MSG.PROCESS_SESSION, { id, steps, ...(steps.includes('summarize') ? { template: $('template').value || undefined } : {}) });
  fb.toast('Processing started');
  await refresh();
}
bind($('load'), async () => {
  const s = current;
  ingesting = s.id; render();
  try {
    let file;
    if (s.savedFolder) {
      try { file = await savedWav(s.savedFolder); }
      catch { /* Missing directory, permission or file: allow a manual choice. */ }
    }
    if (selected !== s.id) return false;
    file ||= await chooseFile();
    if (!file || selected !== s.id) return false;
    const audio = readAudio(file, await file.arrayBuffer());
    const latest = await send(MSG.GET_SESSION, { id: s.id });
    if (!latest.session || busy(latest.session) || latest.hasRecording) throw feedbackError('Session changed', ['Reopen the session and check its recording.']);
    await putRecording(s.id, audio.bytes, { mime: audio.mime, ext: audio.ext, sampleRate: audio.sampleRate, durationMs: audio.durationMs, origin: 'file' });
    if (selected === s.id) hasAudio = true;
    await processSession(s.id, ['transcribe','summarize']);
  } finally { ingesting = ''; if (current) render(); }
});
for (const [id, steps] of Object.entries({ combined: ['transcribe','summarize'], transcribe: ['transcribe'], clean: ['clean'], summarize: ['summarize'] })) {
  bind($(id), () => processSession(current.id, steps));
}
// Open the session's folder in the file manager (via the Leka_Meet native helper).
bind($('open-folder'), async () => {
  const s = current;
  const r = await send(MSG.REVEAL_FOLDER, { id: s.id }).catch((err) => ({ ok: false, reason: 'failed', error: err.message }));
  if (r.ok) { fb.toast('Folder opened'); return; }
  showDownloads.add(s.id); render(); // downloads still work without the helper
  throw folderError(r, s.savedFolder);
});
function folderError(r, folder) {
  if (r.reason === 'no-helper' || r.reason === 'old-helper') {
    return feedbackError(r.reason === 'old-helper' ? 'Update the Leka_Meet helper' : 'Opening folders needs the Leka_Meet helper',
      ['Run web/native-host/install.sh, then restart the browser.', `Or open your output folder and find “${folder}”.`], r.error);
  }
  if (r.reason === 'not-found') return feedbackError('Folder not found', ['It was moved, renamed or deleted.', 'Use the downloads below instead.'], r.error);
  return feedbackError("Couldn't open the folder", [`Open your output folder and find “${folder}”.`], r.error);
}

// Saved files go with the session. With the Leka_Meet helper the folder is moved to
// the Trash; without it the page can only delete it permanently, which the Delete
// button says before you confirm. Either way only a folder whose marker names this
// session and that holds nothing but Leka_Meet's own files is touched.
const SESSION_FILES = new Set(['.leka-meet.json', 'leka-meet.json', 'cleaned.txt', 'summary.md', 'transcript.txt', 'transcript.vtt', 'transcript.srt', 'transcript.json', 'recording.wav', 'recording.webm', 'recording.ogg']);
let helperCanTrash = null; // null = not checked yet
let armedMode = 'trash';   // what the armed Delete button promised
async function checkHelper() {
  try {
    const r = await chrome.runtime.sendNativeMessage('com.meet_transcriber.native_host', { type: 'ping' });
    const [maj, min] = String(r?.version || '0.0').split('.').map(Number);
    helperCanTrash = !!r?.ok && (maj > 0 || min >= 2);
  } catch { helperCanTrash = false; }
}
const foreignFiles = (folder) => feedbackError("Didn't delete the saved folder", [`“${folder}” also holds files Leka_Meet didn't create.`, 'Move them out, then delete again.']);

// The saved folder through the browser's folder access: 'missing' only on NotFoundError.
async function browserFolder(s, mode) {
  const dir = await savedDirectory().catch(() => null);
  if (!dir) return { state: 'unknown' };
  const perm = { mode };
  if (await dir.queryPermission(perm) !== 'granted' && await dir.requestPermission(perm) !== 'granted') return { state: 'unknown' };
  try { return { state: 'present', dir, sub: await dir.getDirectoryHandle(s.savedFolder) }; }
  catch (err) { return { state: err?.name === 'NotFoundError' ? 'missing' : 'unknown', error: err }; }
}

async function deleteSavedFiles(s, mode) {
  if (!s.savedFolder) return '';
  const r = await send(MSG.TRASH_FOLDER, { id: s.id }).catch((err) => ({ ok: false, reason: 'failed', error: err.message }));
  if (r.ok) return 'Saved files moved to Trash';
  if (r.reason === 'refused') throw feedbackError("Didn't delete the saved folder", [`“${s.savedFolder}” has files Leka_Meet didn't create, or belongs to another meeting.`, 'Delete it yourself, then delete the session again.'], r.error);
  if (r.reason === 'ambiguous') throw feedbackError('Several folders have this name', [`Delete the right “${s.savedFolder}” yourself, then delete the session again.`], r.error);
  if (r.reason === 'not-found') {
    // the helper only searches part of your home folder: ask the browser too
    const f = await browserFolder(s, 'read');
    if (f.state === 'present') throw feedbackError(`Couldn't find “${s.savedFolder}” to move it to Trash`, ['Delete it from your output folder yourself, then delete the session again.'], r.error);
    // the chosen output folder may have changed since this meeting: "not here" isn't "gone"
    return 'Saved files not found: if they still exist, delete them yourself';
  }
  if (r.reason !== 'no-helper' && r.reason !== 'old-helper') throw feedbackError("Couldn't move the files to Trash", ['Try again, or delete the folder yourself.'], r.error);
  if (mode !== 'permanent') {
    // the button promised Trash: never switch to permanent deletion without a new confirmation
    helperCanTrash = false;
    throw feedbackError('The Trash is not available now', ['The Leka_Meet helper did not answer.', 'Press Delete again to delete the files permanently, or keep them.'], r.error);
  }
  // no helper: permanent delete (announced on the button). Firefox's background page
  // deletes the files it downloaded; Chrome answers 'no-helper' again and the page
  // deletes through its folder access instead.
  const p = await send(MSG.TRASH_FOLDER, { id: s.id, permanent: true }).catch((err) => ({ ok: false, reason: 'failed', error: err.message }));
  if (p.ok) return 'Saved files deleted permanently';
  if (p.reason === 'not-found') return 'Saved files not found: if they still exist, delete them yourself';
  if (p.reason !== 'no-helper' && p.reason !== 'old-helper') throw feedbackError("Couldn't delete the saved files", ['Try again, or delete the folder yourself.'], p.error);
  const f = await browserFolder(s, 'readwrite');
  if (f.state === 'missing') return 'Saved files not found: if they still exist, delete them yourself';
  if (f.state !== 'present') throw feedbackError("Can't reach the saved files", ['Allow access to the output folder, or choose it again in the side panel.'], f.error?.message);
  let marker = null;
  for await (const [name, h] of f.sub.entries()) {
    if (h.kind !== 'file' || !SESSION_FILES.has(name)) throw foreignFiles(s.savedFolder);
    if (name === '.leka-meet.json' || name === 'leka-meet.json') { try { marker = JSON.parse(await (await h.getFile()).text()); } catch { marker = null; } }
  }
  if (marker?.sessionId !== s.id) throw feedbackError("Didn't delete the saved folder", [`“${s.savedFolder}” isn't marked as this meeting's folder.`, 'Delete it yourself, then delete the session again.']);
  await f.dir.removeEntry(s.savedFolder, { recursive: true });
  return 'Saved files deleted permanently';
}

bind($('delete'), async () => {
  const id = current.id;
  if (armedId !== id) {
    armedId = id;
    if (current.savedFolder && helperCanTrash == null) await checkHelper();
    armedMode = helperCanTrash ? 'trash' : 'permanent';
    const filesText = !current.savedFolder ? '' : helperCanTrash ? 'move saved files to Trash' : 'saved files are deleted permanently';
    label($('delete'), filesText ? `Press again: delete, ${filesText}` : 'Press again to delete');
    announce(filesText ? `Press again within three seconds to delete this session; its ${filesText.replace('saved files are', 'saved files will be')}.` : 'Press again within three seconds to delete this session and its recording.');
    deleteTimer = setTimeout(disarm, 3000);
    return false;
  }
  disarm();
  const filesNote = await deleteSavedFiles(current, armedMode); // first: a failure keeps the session
  await send(MSG.DELETE_SESSION, { id });
  participantIndex.delete(id);
  await refresh();
  fb.toast(filesNote ? `Session deleted · ${filesNote}` : 'Session deleted');
});
for (const b of document.querySelectorAll('[data-view]')) bind(b, () => {
  view = b.dataset.view; content(); return false;
});
bind($('copy'), async () => {
  const segments = view === 'cleaned' ? current.cleaned?.segments : current.segments;
  const text = view === 'summary' ? current.summary : segments?.map(s => (s.speaker || 'Unknown') + ': ' + s.text).join('\n') || current.cleaned?.raw;
  await navigator.clipboard.writeText(text);
  fb.toast(view === 'summary' ? 'Summary copied' : 'Transcript copied');
});
for (const format of ['txt','vtt','srt','json','md','wav']) {
  const label = format === 'md' ? 'summary.md' : format === 'wav' ? 'recording' : '.' + format;
  const b = el('button', label, 'secondary small'); b.type = 'button'; b.id = 'download-' + format;
  $('downloads').append(b);
  bind(b, async () => {
    const s = current;
    let blob, filename = label;
    if (format === 'md') blob = new Blob([s.summary], { type: 'text/markdown' });
    else if (format === 'wav') {
      const rec = await getRecording(s.id);
      const { bytes, mime, ext } = recordingBytes(rec);
      if (!bytes) throw feedbackError('Recording unavailable', ['Load the recording from disk and try again.']);
      blob = new Blob([bytes], { type: mime }); filename = `recording.${ext}`;
    } else {
      const result = await send(MSG.EXPORT_SESSION, { id: s.id, format });
      blob = new Blob([result.text], { type: result.mime }); filename = result.filename;
    }
    const a = el('a'); a.href = URL.createObjectURL(blob); a.download = filename; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 30000);
    fb.toast('Download started');
  });
}
bind($('back'), async () => {
  history.pushState(null, '', location.pathname + location.search);
  await openSession(''); $('search').focus(); return false;
});
$('search').addEventListener('input', () => { list(); void indexNames(); });
const navigate = () => openSession(selectedFromLocation()).catch(fb.showError);
window.addEventListener('hashchange', navigate);
mobile.addEventListener('change', navigate);
let timer, pending = new Set(), all = false;
chrome.runtime.onMessage.addListener(msg => {
  if (msg.type !== MSG.SESSIONS_CHANGED && msg.type !== MSG.STATE_UPDATE) return;
  // STATE_UPDATE fires on every live caption: refresh for it at most every 2 s
  const id = msg.id || msg.state?.session?.id;
  if (id) { pending.add(id); participantIndex.delete(id); }
  else all = true;
  if (!timer) timer = setTimeout(() => {
    const changed = all ? null : pending;
    pending = new Set(); all = false; timer = null;
    refresh(changed).catch(fb.showError);
  }, msg.type === MSG.STATE_UPDATE ? 2000 : 300);
});
$('template').addEventListener('change', (e) => { if (current) templateChoice.set(current.id, e.target.value); });
async function loadSettings() {
  try { settings = (await send(MSG.GET_STATE)).settings || null; } catch { /* old worker */ }
  if (current) render();
}
// templates edited elsewhere (side panel, templates page) show up here
chrome.storage.onChanged.addListener((changes, area) => { if (area === 'local' && changes.settings) loadSettings(); });
loadSettings();
refresh().catch(fb.showError);
applyIcons();
