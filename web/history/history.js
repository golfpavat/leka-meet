import { MSG, SOURCE, DEFAULT_SETTINGS, PROVIDER_DEFAULTS } from '../lib/types.js';
import { APP_NAME, APP_FOLDER } from '../lib/brand.js';
import { getRecording, putRecording, recordingBytes, hasRecording as hasStoredRecording } from '../lib/recordings.js';
import { segmentStartMs } from '../lib/captions.js';
import { createFeedback, feedbackError } from '../sidepanel/feedback.js';
import { fillTemplateSelect } from '../templates/picker.js';
import { openSavedFolder } from '../sidepanel/saved-folder.js';
import { applyIcons, icon } from '../sidepanel/icons.js';
import { applySummaryTextSize, applyTheme } from '../sidepanel/theme.js';
import { toGoogleChat } from '../lib/chat-format.js';
import { meetingTitleText } from '../lib/naming.js';
import { speakersOf, stepsForFixes, countTerm, fixedPieces } from '../lib/corrections.js';
import { fillLanguageSelect, languageLabel } from '../lib/languages.js';
import { profileText, settingsAiText } from '../lib/ai-profiles.js';
import { sessionsFromFiles, sessionsFromDirectory, sessionsFromJsonFiles } from '../lib/saved-sessions.js';
import { searchWords } from '../lib/archive-search.js';
import { createFindBar } from './find-bar.js';
import { attachHelperSetup } from '../sidepanel/helper-setup.js';
// set a button's text and keep its icon
const label = (el, text) => { el.textContent = text; applyIcons(el.parentElement || document); };
// the copy button keeps a small caret when it opens the format menu
const labelCopy = (text) => { label($('copy'), text); const caret = el('span', '▾', 'caret'); caret.setAttribute('aria-hidden', 'true'); $('copy').append(caret); };

const $ = id => document.getElementById(id);
const api = globalThis.browser || chrome;
const article = document.querySelector('article');
const mobile = matchMedia('(max-width: 720px)');
const announce = text => { $('announce').textContent = text; };
const fb = createFeedback({ errorsEl: $('errors'), announce });
const bind = (button, fn) => button.addEventListener('click', () => fb.act(button, fn));
let nextPage = null, searchTimer, visibleLimit = 25;
let rows = [], selected = '', current = null, hasAudio = false, view = 'summary';
let request = 0, listRequest = 0, deleteTimer, armedId, ingesting = '';
const showDownloads = new Set(); // sessions whose saved folder couldn't be opened: offer downloads instead
let settings = null;              // for the summary templates
const templateChoice = new Map(); // session id -> template picked here (else the one it was summarized with)
const languageChoice = new Map(); // session id -> summary language picked here (else the one it was summarized in, else Settings)
const aiChoice = new Map();       // session id -> saved model picked here ('' = Settings' provider)
let contentSig = '';               // what #content shows now (see content())
let editing = null;                // { id, view } while lines are being corrected
// The searched words, highlighted in the open meeting (history/find-bar.js).
const findBar = createFindBar({ onView: (name) => { view = name; render(); } });
// What the search box asks for, as words to highlight: its text and its speaker names,
// plus each one as typed, to show in the bar.
function findWords() {
  const words = searchWords($('search').value).filter((word) => !word.date);
  if (!words.length) return null;
  return {
    terms: words.filter((word) => !word.speaker).map((word) => word.text),
    speakers: words.filter((word) => word.speaker).map((word) => word.text),
    chips: words.map((word) => `${word.speaker ? 'speaker: ' : ''}“${word.raw}”`),
  };
}

async function send(type, fields = {}) {
  const reply = await api.runtime.sendMessage({ type, ...fields });
  if (!reply) throw new Error('The session service did not reply.');
  // Folder actions reply { ok: false, reason, error? }: callers branch on reason, so keep it.
  if (reply.error && !reply.reason) throw Object.assign(new Error(reply.error), { code: reply.code });
  return reply;
}
function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
}
const title = s => meetingTitleText(s.title) || s.meetingCode || 'Untitled meeting';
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
  const { session: focused, editSession: focusedEdit } = document.activeElement.dataset;
  const visible = rows;
  $('count').textContent = visible.length + (nextPage ? '+' : '');
  $('more-results').hidden = !nextPage;
  // the list's highlights go with the bar's: closing the bar turns both off for this search
  const words = findBar.isDismissed($('search').value) ? null : findWords();
  const found = []; // the title and excerpt of each row: painted once the rows are in the page
  const entries = visible.map(s => {
    const row = el('div', null, 'session-row');
    const heading = el('div', null, 'session-heading');
    const b = el('button', null, 'session'); b.type = 'button'; b.dataset.session = s.id;
    b.setAttribute('aria-current', String(selected === s.id));
    const name = el('strong', title(s));
    b.append(name);
    const pen = el('button', null, 'edit-session');
    pen.type = 'button'; pen.dataset.editSession = s.id;
    pen.title = busy(s) ? 'Editing is available when recording and processing finish' : 'Edit session';
    pen.setAttribute('aria-label', `Edit session “${title(s)}”`);
    pen.setAttribute('aria-haspopup', 'dialog');
    pen.disabled = busy(s);
    pen.append(icon('edit'));
    pen.addEventListener('click', () => openSessionEditor(s));
    heading.append(b, pen);
    row.append(heading, el('small', timing(s)));
    const snippet = s.excerpt ? el('small', s.excerpt, 'search-excerpt') : null;
    if (snippet) row.append(snippet);
    const badges = el('span', null, 'badges');
    for (const label of [s.hasSummary && 'Summary', s.segmentCount && 'Transcript ' + s.segmentCount, s.hasRecording && 'Audio', status(s)]) {
      if (label) badges.append(el('span', label, 'badge'));
    }
    if (badges.childElementCount) row.append(badges);
    if (words) found.push(name, snippet);
    bind(b, () => openRow(s));
    // Anywhere in the card opens the session; only the edit button keeps its own action.
    row.addEventListener('click', (e) => {
      if (e.target.closest('.edit-session') || e.target.closest('.session')) return;
      b.click();
    });
    return row;
  });
  $('sessions').replaceChildren(...(entries.length ? entries : [emptyList()]));
  findBar.inList(found, words);
  if (focused) $('sessions').querySelector(`[data-session="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
  if (focusedEdit) focusSessionEditorButton(focusedEdit);
}
// Opens a meeting from the list and moves focus to its title.
async function openRow(s) {
  history.pushState(null, '', '#' + encodeURIComponent(s.id));
  await openSession(s.id, true);
  return false;
}
// No meetings to list: say why, and offer the way out when a filter is the cause.
function emptyList() {
  const text = $('search').value.trim(), day = $('date-day').value;
  if (!text && !day) return el('p', `No meetings yet. Start one from the ${APP_NAME} panel on your Google Meet or Teams tab; it shows up here when it ends. Have a backup or a saved folder? Press “Import” or “Load from folder”.`, 'empty');
  const box = el('div', null, 'empty');
  box.append(el('p', day ? `No meetings on ${day} match this search.` : 'No meetings match this search.'));
  if (day) {
    const clear = el('button', 'Search all dates', 'secondary small'); clear.type = 'button';
    clear.addEventListener('click', () => $('clear-date').click());
    box.append(clear);
  } else box.append(el('p', 'Try fewer words, a date like 2026-12-09, or a speaker like speaker:“Mali”.', 'hint'));
  return box;
}

const dialog = $('session-editor');
let editedRow;
function focusSessionEditorButton(id) {
  const button = $('sessions').querySelector(`[data-edit-session="${CSS.escape(id)}"]`);
  (button && !button.disabled ? button : $('search')).focus({ preventScroll: true });
}
function openSessionEditor(row) {
  editedRow = row;
  $('session-name').value = title(row);
  $('folder-name').value = row.savedFolder || '';
  $('folder-name').disabled = !row.savedFolder;
  $('folder-hint').textContent = row.savedFolder ? 'Changing this name renames the folder on disk.' : 'This session has no saved folder.';
  $('edit-error').textContent = '';
  dialog.showModal();
  $('session-name').select();
}
$('cancel-session-edit').addEventListener('click', () => dialog.close());
dialog.addEventListener('cancel', event => { if ($('save-session-edit').disabled) event.preventDefault(); });
dialog.addEventListener('close', () => focusSessionEditorButton(editedRow.id));
$('session-form').addEventListener('submit', async event => {
  event.preventDefault();
  if ($('save-session-edit').disabled) return;
  const row = editedRow;
  const name = $('session-name').value.trim();
  const newFolder = $('folder-name').value.trim();
  const rename = row.savedFolder && newFolder !== row.savedFolder;
  const edit = name === title(row) ? {} : { title: name };
  if (!rename && !Object.hasOwn(edit, 'title')) { dialog.close(); return; }
  $('edit-error').textContent = '';
  $('save-session-edit').textContent = 'Saving…';
  $('save-session-edit').disabled = $('cancel-session-edit').disabled = true;
  $('session-name').readOnly = $('folder-name').readOnly = true;
  try {
    if (rename) await send(MSG.RENAME_FOLDER, { id: row.id, folder: row.savedFolder, newFolder, edit });
    else await send(MSG.EDIT_SESSION, { id: row.id, edit });
    dialog.close();
    fb.toast('Session updated');
    await refresh().catch(fb.showError);
  } catch (err) {
    $('edit-error').textContent = err.message;
  } finally {
    $('save-session-edit').textContent = 'Save changes';
    $('save-session-edit').disabled = $('cancel-session-edit').disabled = false;
    $('session-name').readOnly = $('folder-name').readOnly = false;
    if (dialog.open) (rename ? $('folder-name') : $('session-name')).focus();
  }
});
function hashId() {
  try { return decodeURIComponent(location.hash.slice(1)); } catch { return ''; }
}
function removeSessionFromView(id) {
  rows = rows.filter(row => row.id !== id);
  if (hashId() === id) history.replaceState(history.state, '', location.pathname + location.search);
}
function disarm() {
  clearTimeout(deleteTimer); armedId = null; label($('delete'), 'Delete session');
}
async function openSession(id, focus = false) {
  const version = ++request;
  if (id !== selected) {
    $('file').oncancel?.();
    current = null; article.hidden = true; disarm(); fb.clearError();
    editing = null; closeNames();
  }
  selected = id;
  document.querySelector('.settings-link').hash = location.hash;
  document.body.classList.toggle('detail', Boolean(hashId() && id));
  $('placeholder').hidden = !article.hidden;
  $('placeholder').textContent = id ? 'Loading meeting…' : 'Pick a meeting to see its summary and transcript.';
  list();
  if (!id) return;
  let detail;
  try {
    detail = await send(MSG.GET_SESSION, { id });
  } catch (err) {
    if (version !== request) return;
    if (err.code !== 'session-not-found') throw err;
    // Another tab can delete the selection, and Back can revisit an old meeting link.
    removeSessionFromView(id);
    return openSession(selectedFromLocation(), focus);
  }
  if (version !== request) return;
  const { session, hasRecording } = detail;
  if (!session) throw feedbackError('Session unavailable', ['Choose another session from the list.']);
  if (!current) view = session.summary ? 'summary' : session.cleaned ? 'cleaned' : 'transcript';
  current = session; hasAudio = hasRecording;
  article.hidden = false; $('placeholder').hidden = true;
  render();
  if (focus) $('title').focus();
}
function selectedFromLocation() {
  const id = hashId();
  if (id) return id;
  return mobile.matches ? '' : rows[0]?.id || '';
}
async function refresh(changed = null, append = false) {
  const version = ++listRequest;
  const options = { text: $('search').value.trim(), filter: 'day', day: $('date-day').value, excerpts:true };
  if (append) { options.before = nextPage; visibleLimit += 25; }
  else options.limit = Math.min(visibleLimit,100);
  const result = await send(MSG.LIST_SESSIONS, { options });
  while (!append && result.next && result.sessions.length < visibleLimit && version === listRequest) {
    const page = await send(MSG.LIST_SESSIONS, {options: {...options,before:result.next,limit:Math.min(100,visibleLimit-result.sessions.length)}});
    result.sessions.push(...page.sessions);
    result.next = page.next;
  }
  if (version !== listRequest) return;
  rows = append ? rows.concat(result.sessions) : result.sessions;
  nextPage = result.next;
  if (append) { list(); return; }
  const id = selectedFromLocation();
  if (!changed || !current || selected !== id || changed.has(id)) await openSession(id);
  else list();

}
// Text with the user's word fixes highlighted (and their note on hover).
function fixed(text) {
  return fixedPieces(text, current?.corrections).map((p) => {
    if (!p.fix) return p.text;
    const m = el('mark', p.text, p.fix.from === p.fix.to ? 'fixed noted' : 'fixed');
    m.title = [p.fix.from !== p.fix.to ? `Fixed: was “${p.fix.from}”` : '', p.fix.note].filter(Boolean).join(' · ');
    return m;
  });
}
function bold(node, text) {
  for (const part of text.split(/(\*\*[^*]+\*\*)/g)) {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) { const b = el('strong'); b.append(...fixed(part.slice(2, -2))); node.append(b); }
    else node.append(...fixed(part));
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
  const sec = Number.isFinite(ms) ? Math.max(0, Math.floor(ms / 1000)) : 0;
  return String(Math.floor(sec / 60)).padStart(2, '0') + ':' + String(sec % 60).padStart(2, '0');
}
// ---------- corrections ----------
// The lines the current view shows, or null; a cleaned transcript may be plain text only.
function viewLines() {
  if (view === 'cleaned') return current.cleaned?.segments?.length ? current.cleaned.segments : null;
  if (view === 'transcript') return current.segments?.length ? current.segments : null;
  return null;
}
const viewRaw = () => view === 'cleaned' && !current.cleaned?.segments?.length && typeof current.cleaned?.raw === 'string';
function nameList() {
  let dl = $('speaker-names');
  if (!dl) { dl = el('datalist'); dl.id = 'speaker-names'; document.body.append(dl); }
  dl.replaceChildren(...speakersOf(current).map((n) => { const o = el('option'); o.value = n; return o; }));
}
function editor(body) {
  body.replaceChildren(); contentSig = ''; // the next normal view draws afresh
  body.dataset.editing = `${editing.id}:${editing.view}`;
  if (viewRaw()) {
    const t = el('textarea', null, 'edit-raw'); t.id = 'edit-raw'; t.value = current.cleaned.raw;
    t.setAttribute('aria-label', 'Cleaned transcript'); body.append(t); return;
  }
  nameList();
  viewLines().forEach((line, i) => {
    const row = el('div', null, 'edit-line');
    const when = segmentStartMs(line, current.startedAt);
    row.append(Number.isFinite(when) ? el('time', stamp(when)) : el('span'));
    const who = el('input'); who.value = line.speaker || ''; who.setAttribute('list', 'speaker-names'); who.dataset.part = 'speaker';
    who.setAttribute('aria-label', `Speaker, line ${i + 1}`); who.autocomplete = 'off';
    const text = el('textarea'); text.value = line.text || ''; text.dataset.part = 'text'; text.rows = 1;
    text.setAttribute('aria-label', `Text, line ${i + 1}`);
    row.append(who, text); body.append(row);
  });
}
function readEditor() {
  const body = $('content');
  if (viewRaw()) return { cleanedRaw: $('edit-raw').value };
  const lines = [...body.querySelectorAll('.edit-line')].map((r) => ({ speaker: r.querySelector('[data-part=speaker]').value, text: r.querySelector('[data-part=text]').value }));
  return editing.view === 'cleaned' ? { cleanedSegments: lines } : { segments: lines };
}
function fixTools(locked) {
  const isEditing = !!editing;
  $('fix-names').hidden = isEditing || !speakersOf(current).length;
  $('fix-names').disabled = locked;
  $('edit-text').hidden = isEditing || !(viewLines() || viewRaw());
  $('fix-text').hidden = isEditing || !hasText(current);
  $('fix-text').disabled = locked;
  if (isEditing || $('term-panel').dataset.session !== current.id) closeTerm(); // another meeting: start over
  renderFixes();
  $('edit-text').disabled = locked;
  $('save-text').hidden = $('cancel-text').hidden = !isEditing;
  $('save-text').disabled = locked;
  for (const b of document.querySelectorAll('[data-view]')) b.disabled = isEditing;
  // a summary written before the fixes: offer to write it again from the fixed text
  const stale = current.summaryStale || (current.cleanedStale && !current.summary);
  $('fix-note').hidden = !stale || isEditing;
  if (stale) {
    $('fix-note-text').textContent = current.summary
      ? 'You fixed the transcript after this summary was written.'
      : 'The cleaned transcript was written before your fixes.';
    label($('fix-summarize'), current.summary ? 'Summarize with fixes' : 'Clean again');
    $('fix-summarize').disabled = locked;
  }
}
const hasText = (s) => !!(s.segments?.length || s.cleaned?.segments?.length || s.cleaned?.raw || s.summary || s.chat?.length);
// The word fixes and notes this meeting has, newest first.
function renderFixes() {
  const list = (current.corrections || []).slice().reverse();
  $('fixes').hidden = !list.length || !!editing;
  if (!list.length) return;
  $('fixes-summary').textContent = `Your fixes (${list.length})`;
  $('fixes-list').replaceChildren(...list.map((c) => {
    const li = el('li');
    if (c.from !== c.to) li.append('“', el('del', c.from), '” → “', el('strong', c.to), '”');
    else li.append('“', el('strong', c.from), '”');
    const meta = [c.from !== c.to ? `${c.count} place${c.count === 1 ? '' : 's'}` : 'note', c.note].filter(Boolean).join(' · ');
    li.append(' ', el('span', meta, 'fix-meta'));
    return li;
  }));
}
function closeTerm() {
  $('term-panel').hidden = true;
  $('fix-text').setAttribute('aria-expanded', 'false');
}
function termCount() {
  const from = $('term-from').value.trim();
  const to = $('term-to').value.trim();
  const out = $('term-count'); delete out.dataset.none;
  label($('save-term'), to ? 'Fix everywhere' : 'Add note');
  if (!from) { out.textContent = ''; return 0; }
  const c = countTerm(current, from, $('term-case').checked);
  if (!c.total) { out.textContent = 'Not found in this meeting.'; out.dataset.none = ''; return 0; }
  const where = [['summary', c.summary], ['transcript', c.transcript], ['cleaned transcript', c.cleaned], ['chat', c.chat]].filter(([, n]) => n).map(([w, n]) => `${w} ${n}`);
  out.textContent = `Found in ${c.total} place${c.total === 1 ? '' : 's'}: ${where.join(', ')}.`;
  return c.total;
}
function openTerm(text = '') {
  closeNames();
  $('term-from').value = text; $('term-to').value = ''; $('term-note').value = ''; $('term-case').checked = false;
  $('term-panel').hidden = false; $('term-panel').dataset.session = current.id;
  $('fix-text').setAttribute('aria-expanded', 'true');
  termCount();
  (text ? $('term-to') : $('term-from')).focus();
}
function closeNames() {
  $('names-panel').hidden = true;
  $('fix-names').setAttribute('aria-expanded', 'false');
}
function openNames() {
  closeTerm();
  const list = $('names-list');
  list.replaceChildren();
  speakersOf(current).forEach((name, i) => {
    const id = `name-${i}`;
    const l = el('label', name); l.htmlFor = id;
    const input = el('input'); input.id = id; input.value = name; input.dataset.from = name; input.autocomplete = 'off';
    list.append(l, input);
  });
  $('names-panel').hidden = false;
  $('fix-names').setAttribute('aria-expanded', 'true');
  list.querySelector('input')?.focus();
}

function content() {
  const body0 = $('content');
  body0.classList.toggle('summary-reading', view === 'summary');
  closeCopyMenu();
  if (editing) {
    if (body0.dataset.editing !== `${editing.id}:${editing.view}`) editor(body0);
    $('copy').hidden = true;
    $('copy').classList.remove('has-menu');
    $('copy').removeAttribute('aria-haspopup');
    return;
  }
  delete body0.dataset.editing;
  // unchanged content stays as it is, so a selection (Fix this) and the scroll survive background updates
  const shows = view === 'chat' ? current.chat : view === 'summary' ? [current.summary, current.summaryTemplate?.name, current.summaryLanguage, current.summaryAi?.name] : view === 'cleaned' ? current.cleaned : current.segments;
  const sig = JSON.stringify([current.id, view, shows ?? null, current.corrections || null]);
  if (contentSig === sig && body0.childNodes.length) return;
  contentSig = sig;
  if (view === 'chat') {
    body0.replaceChildren();
    for (const m of current.chat || []) {
      const p = el('p');
      if (m.time) p.append(el('time', m.time));
      p.append(el('strong', (m.sender || 'Unknown') + ': '), ...fixed(m.text || '')); body0.append(p);
    }
    if (!current.chat?.length) body0.append(el('p', 'No chat messages.', 'empty'));
    for (const b of document.querySelectorAll('[data-view]')) {
      b.setAttribute('aria-pressed', String(b.dataset.view === view));
      if (b.dataset.view === view) body0.setAttribute('aria-label', b.textContent);
    }
    labelCopy('Copy chat');
    $('copy').hidden = !current.chat?.length;
    $('copy').classList.remove('has-menu');
    $('copy').removeAttribute('aria-haspopup');
    return;
  }
  const cleaned = view === 'cleaned';
  const summary = view === 'summary';
  const text = summary ? current.summary : cleaned && current.cleaned?.raw;
  const segments = cleaned ? current.cleaned?.segments : current.segments;
  const body = $('content');
  body.replaceChildren();
  if (summary && text) {
    const used = [current.summaryTemplate?.name && `Template: ${current.summaryTemplate.name}`, current.summaryLanguage && `Language: ${languageLabel(current.summaryLanguage)}`, current.summaryAi?.name && `AI: ${current.summaryAi.name}${current.summaryAi.model && !current.summaryAi.name.includes(current.summaryAi.model) ? ` (${current.summaryAi.model})` : ''}`].filter(Boolean).join(' · ');
    if (used) body.append(el('p', used, 'template-used'));
    body.append(markdown(text));
  }
  else if (!summary && segments?.length) {
    for (const s of segments) {
      const p = el('p');
      const when = segmentStartMs(s, current.startedAt);
      if (Number.isFinite(when)) p.append(el('time', stamp(when)));
      p.append(el('strong', (s.speaker || 'Unknown') + ': '), ...fixed(s.text || '')); body.append(p);
    }
  } else if (text) { const p = el('p'); p.append(...fixed(text)); body.append(p); }
  else body.append(el('p', summary ? 'No summary yet.' : cleaned ? 'No cleaned transcript yet.' : 'No transcript yet. Transcribe the recording, or add it from disk.', 'empty'));
  for (const b of document.querySelectorAll('[data-view]')) {
    b.setAttribute('aria-pressed', String(b.dataset.view === view));
    if (b.dataset.view === view) body.setAttribute('aria-label', b.textContent);
  }
  labelCopy(summary ? 'Copy summary' : 'Copy transcript');
  $('copy').hidden = !(text || (!summary && segments?.length));
  const hasMenu = Boolean(summary && text);
  $('copy').classList.toggle('has-menu', hasMenu);
  if (hasMenu) $('copy').setAttribute('aria-haspopup', 'menu');
  else $('copy').removeAttribute('aria-haspopup');
}
function render() {
  const s = current;
  const locked = busy(s) || ingesting === s.id;
  const heading = title(s);
  if ($('title').textContent !== heading) $('title').textContent = heading; // a new text node would lose its search highlight
  $('source').textContent = s.source === SOURCE.MIC ? 'Microphone' : s.source === SOURCE.TAB_AUDIO ? 'Tab audio' : 'Meet captions';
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
  $('clean').disabled = locked || !s.segments?.length;
  $('summarize').disabled = locked || !(s.segments?.length || s.chat?.length);
  const chatTab = document.querySelector('[data-view=chat]');
  chatTab.hidden = !s.chat?.length;
  chatTab.textContent = s.chat?.length ? `Chat (${s.chat.length})` : 'Chat';
  if (view === 'chat' && !s.chat?.length) view = 'summary';
  $('delete').disabled = locked;
  $('download-md').disabled = !s.summary;
  $('download-wav').disabled = !hasAudio;
  fillTemplateSelect($('template'), settings, templateChoice.get(s.id) || s.summaryTemplate?.id);
  fillLanguageSelect($('summary-lang'), languageChoice.get(s.id) ?? s.summaryLanguage ?? settings?.summaryLanguage ?? '');
  $('summary-lang').disabled = locked;
  fillAiSelect($('summary-ai'), aiChoice.get(s.id) ?? settings?.summaryAiProfile ?? ''); // the default saved in Settings
  $('summary-ai').disabled = locked;
  for (const id of ['template', 'summary-lang', 'summary-ai']) fullTitle($(id));
  $('template').disabled = locked;
  fixTools(locked);
  content();
  findBar.update({
    query: $('search').value, words: findWords(), session: s, view,
    key: JSON.stringify([s.id, view, contentSig, heading]), // what the meeting shows now
    roots: editing ? null : [$('title'), $('content')], // none while the lines are being edited
  });
}
// A narrow menu can cut its text short: the tooltip shows all of it.
function fullTitle(select) { const o = select.selectedOptions[0]; select.title = o ? (o.title || o.textContent) : ''; }
// Settings' provider first, then the saved models (lib/ai-profiles.js). A choice that was deleted falls back to Settings.
function fillAiSelect(select, wanted) {
  const profiles = settings?.aiProfiles || [];
  const d = PROVIDER_DEFAULTS[settings?.provider] || {};
  const model = settings?.providers?.[settings?.provider]?.model || d.model || d.label || 'not set';
  // '' is the AI provider from Settings (not the default summary model, which is a saved one)
  const options = [['', `Main provider · ${model}`], ...profiles.map((p) => [p.id, profileText(p)])];
  const sig = JSON.stringify(options);
  if (select.dataset.sig !== sig) {
    select.replaceChildren(...options.map(([value, text]) => { const o = document.createElement('option'); o.value = value; o.textContent = text; return o; }));
    select.options[0].title = settingsAiText(settings); // "From Settings: provider · model"
    select.dataset.sig = sig;
  }
  select.value = profiles.some((p) => p.id === wanted) ? wanted : '';
  $('ai-pick').hidden = !profiles.length; // nothing to pick until one is saved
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
      if (d.getUint16(offset + 2, true) !== 1) throw feedbackError('Only mono recordings are supported', ['Convert the recording to a mono, 16-bit PCM WAV and add it again.']);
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
  // and the AI picked here (Settings' provider when none); cleanup uses it too
  await send(MSG.PROCESS_SESSION, { id, steps, profile: $('summary-ai').value || '', ...(steps.includes('summarize') ? { template: $('template').value || undefined, language: $('summary-lang').value } : {}) });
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
bind($('open-folder'), async () => {
  const s = current;
  try {
    if (!await openSavedFolder(s)) return false;
    fb.toast('Folder opened');
  } catch (err) {
    showDownloads.add(s.id);
    if (current?.id === s.id) render();
    throw err;
  }
});

// Saved files go with the session. With the native helper the folder is moved to
// the Trash; without it the page can only delete it permanently, which the Delete
// button says before you confirm. Either way only a folder whose marker names this
// session and that holds nothing but the files this extension wrote is touched.
const SESSION_FILES = new Set(['.leka-meet.json', 'leka-meet.json', 'cleaned.txt', 'summary.md', 'chat.txt', 'transcript.txt', 'transcript.vtt', 'transcript.srt', 'transcript.json', 'recording.wav', 'recording.webm', 'recording.ogg']);
let helperCanTrash = null; // null = not checked yet
let armedMode = 'trash';   // what the armed Delete button promised
async function checkHelper() {
  try {
    const r = await api.runtime.sendNativeMessage('com.meet_transcriber.native_host', { type: 'ping' });
    const [maj, min] = String(r?.version || '0.0').split('.').map(Number);
    helperCanTrash = !!r?.ok && (maj > 0 || min >= 2);
  } catch { helperCanTrash = false; }
}
const foreignFiles = (folder) => feedbackError("Didn't delete the saved folder", [`“${folder}” also holds files ${APP_NAME} didn't create.`, 'Move them out, then delete again.']);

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
  if (r.reason === 'refused') throw feedbackError("Didn't delete the saved folder", [`“${s.savedFolder}” has files ${APP_NAME} didn't create, or belongs to another meeting.`, 'Delete it yourself, then delete the session again.'], r.error);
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
    throw feedbackError('The Trash is not available now', [`The ${APP_NAME} helper did not answer.`, 'Press Delete again to delete the files permanently, or keep them.'], r.error);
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
  const session = current;
  const id = session.id;
  if (armedId !== id) {
    armedId = id;
    if (session.savedFolder && helperCanTrash == null) await checkHelper();
    if (armedId !== id) return false;
    armedMode = helperCanTrash ? 'trash' : 'permanent';
    const filesText = !session.savedFolder ? '' : helperCanTrash ? 'move saved files to Trash' : 'saved files are deleted permanently';
    label($('delete'), filesText ? `Press again: delete, ${filesText}` : 'Press again to delete');
    announce(filesText ? `Press again within three seconds to delete this session; its ${filesText.replace('saved files are', 'saved files will be')}.` : 'Press again within three seconds to delete this session and its recording.');
    deleteTimer = setTimeout(disarm, 3000);
    return false;
  }
  disarm();
  const filesNote = await deleteSavedFiles(session, armedMode); // first: a failure keeps the session
  await send(MSG.DELETE_SESSION, { id });
  removeSessionFromView(id);
  await refresh();
  fb.toast(filesNote ? `Session deleted · ${filesNote}` : 'Session deleted');
});
for (const b of document.querySelectorAll('[data-view]')) bind(b, () => {
  view = b.dataset.view; render(); return false;
});
// The bar under the fix tools: step through the searched words, or stop highlighting them.
bind($('find-prev'), () => { findBar.step(-1); return false; });
bind($('find-next'), () => { findBar.step(1); return false; });
bind($('find-close'), () => {
  findBar.dismiss($('search').value);
  list(); // the list's highlights go with the bar's
  // its button goes away with the bar: leave focus somewhere useful
  ($('search').getClientRects().length ? $('search') : $('title')).focus({ preventScroll: true });
  return false;
});
// Keyboard users skip the list: focus moves to the open meeting.
$('skip-to-meeting').addEventListener('click', () => (article.hidden ? document.querySelector('main') : $('title')).focus());
bind($('fix-names'), () => {
  if ($('names-panel').hidden) openNames(); else closeNames();
  return false;
});
bind($('cancel-names'), () => { closeNames(); $('fix-names').focus(); return false; });
$('names-panel').addEventListener('submit', (e) => {
  e.preventDefault();
  fb.act($('save-names'), async () => {
    const renames = [...$('names-list').querySelectorAll('input')]
      .map((i) => [i.dataset.from, i.value.trim()]).filter(([from, to]) => to && to !== from);
    if (!renames.length) { closeNames(); return false; }
    const id = current.id;
    await send(MSG.EDIT_SESSION, { id, edit: { renames } });
    closeNames();
    await openSession(id);
    fb.toast(renames.length === 1 ? 'Name fixed' : `${renames.length} names fixed`);
    return true;
  });
});
bind($('fix-text'), () => {
  if ($('term-panel').hidden) openTerm(selectedText()); else closeTerm();
  return false;
});
bind($('cancel-term'), () => { closeTerm(); $('fix-text').focus(); return false; });
for (const id of ['term-from', 'term-to', 'term-case']) $(id).addEventListener('input', termCount);
$('term-panel').addEventListener('submit', (e) => {
  e.preventDefault();
  fb.act($('save-term'), async () => {
    const from = $('term-from').value.trim(); const to = $('term-to').value.trim(); const note = $('term-note').value.trim();
    if (!from) throw feedbackError('Type the wrong text', ['Or select it in the summary, transcript or chat.'], '', { field: 'term-from' });
    if (!to && !note) throw feedbackError('Type the right text, or a note', ['Leave “Right text” empty only to add a note.'], '', { field: 'term-to' });
    if (!termCount()) throw feedbackError(`Couldn't find “${from}”`, ['Check the spelling, or untick “Match upper and lower case”.'], '', { field: 'term-from' });
    const id = current.id;
    const r = await send(MSG.EDIT_SESSION, { id, edit: { terms: [{ from, to: to || from, note, matchCase: $('term-case').checked }] } });
    closeTerm();
    await openSession(id);
    const n = r.changed?.terms?.[0]?.count || 0;
    fb.toast(to && to !== from ? `Fixed ${n} place${n === 1 ? '' : 's'}` : 'Note added');
    return true;
  });
});
// Select wrong text in the view: a "Fix this" button appears next to it.
function selectedText() {
  const sel = getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount || !$('content').contains(sel.getRangeAt(0).commonAncestorContainer)) return '';
  const t = sel.toString().replace(/\s+/g, ' ').trim();
  return t.length <= 300 ? t : '';
}
function placeFixButton() {
  const b = $('fix-selection');
  const t = !editing && current && !busy(current) ? selectedText() : '';
  if (!t) { b.hidden = true; return; }
  const r = getSelection().getRangeAt(0).getBoundingClientRect();
  b.hidden = false;
  b.style.top = `${r.bottom + scrollY + 6}px`;
  b.style.left = `${Math.max(8, Math.min(r.left + scrollX, scrollX + document.documentElement.clientWidth - b.offsetWidth - 8))}px`;
}
document.body.append($('fix-selection')); // positioned on the page, next to the selection
document.addEventListener('selectionchange', () => requestAnimationFrame(placeFixButton));
$('fix-selection').addEventListener('mousedown', (e) => e.preventDefault()); // keep the selection
bind($('fix-selection'), () => { const t = selectedText(); $('fix-selection').hidden = true; openTerm(t); return false; });

bind($('edit-text'), () => {
  closeNames(); closeTerm();
  editing = { id: current.id, view };
  render();
  $('content').querySelector('textarea, input')?.focus();
  return false;
});
bind($('cancel-text'), () => { editing = null; render(); $('edit-text').focus(); return false; });
bind($('save-text'), async () => {
  const id = current.id;
  const edit = readEditor();
  const r = await send(MSG.EDIT_SESSION, { id, edit });
  editing = null;
  await openSession(id);
  const any = r.changed?.transcript || r.changed?.cleaned;
  fb.toast(any ? 'Fixes saved' : 'Nothing changed');
  $('edit-text').focus();
  return any ? true : false;
});
bind($('fix-summarize'), () => processSession(current.id, stepsForFixes(current)));
function closeCopyMenu() {
  $('copy-menu').hidden = true;
  $('copy').setAttribute('aria-expanded', 'false');
}
function openCopyMenu() {
  if (!current?.summary) return;
  $('copy-menu').hidden = false;
  $('copy').setAttribute('aria-expanded', 'true');
  $('copy-md').focus();
}
async function copyCurrent() {
  if (view === 'chat') {
    await navigator.clipboard.writeText((current.chat || []).map((m) => `${m.time ? `[${m.time}] ` : ''}${m.sender}: ${m.text}`).join('\n'));
    fb.toast('Chat copied');
    return;
  }
  const segments = view === 'cleaned' ? current.cleaned?.segments : current.segments;
  const text = view === 'summary' ? current.summary : segments?.map(s => (s.speaker || 'Unknown') + ': ' + s.text).join('\n') || current.cleaned?.raw;
  await navigator.clipboard.writeText(text);
  fb.toast(view === 'summary' ? 'Summary copied' : 'Transcript copied');
}
// Only the Summary view has a format choice; the other views still copy in one press.
$('copy').addEventListener('click', () => {
  if (view === 'summary' && current?.summary) {
    if ($('copy-menu').hidden) openCopyMenu(); else closeCopyMenu();
  } else {
    closeCopyMenu();
    fb.act($('copy'), copyCurrent).catch(fb.showError);
  }
});
$('copy').addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown' && view === 'summary' && current?.summary) { e.preventDefault(); openCopyMenu(); }
  else if (e.key === 'Escape') closeCopyMenu();
});
$('copy-menu').addEventListener('keydown', (e) => {
  const items = [...$('copy-menu').querySelectorAll('[role="menuitem"]')];
  if (e.key === 'Escape') { e.preventDefault(); closeCopyMenu(); $('copy').focus(); }
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    const i = items.indexOf(document.activeElement);
    items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length].focus();
  }
});
document.addEventListener('click', (e) => { if (!e.target.closest('.copy-menu')) closeCopyMenu(); });
async function copyAs(kind) {
  try {
    await navigator.clipboard.writeText(kind === 'chat' ? toGoogleChat(current?.summary) : (current?.summary || ''));
    fb.toast(kind === 'chat' ? 'Summary copied for Google Chat' : 'Summary copied');
  } catch (err) { fb.showError(err); }
  closeCopyMenu();
  $('copy').focus();
}
$('copy-md').addEventListener('click', () => copyAs('md'));
$('copy-chat').addEventListener('click', () => copyAs('chat'));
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
      if (!bytes) throw feedbackError('Recording unavailable', ['Add the recording to this session, then try again.']);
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
function searchChanged() {
  clearTimeout(searchTimer);
  visibleLimit = 25;
  listRequest++;
  $('more-results').hidden = true;
  history.replaceState(null,'',location.pathname);
  searchTimer=setTimeout(()=>refresh().catch(fb.showError),45);
}
$('search').addEventListener('input',searchChanged);
// Enter steps through the searched words; with nothing to step through, it opens the first meeting.
$('search').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || e.isComposing) return;
  e.preventDefault();
  if (!findBar.step(e.shiftKey ? -1 : 1) && rows[0]) openRow(rows[0]).catch(fb.showError);
});
// Native date editors localize their visible order. Share the calendar's ISO value with the text field.
const dateText = $('date-text'), calendar = $('date-day');
function dateChanged() {
  dateText.value = calendar.value;
  dateText.removeAttribute('aria-invalid');
  $('date-error').hidden = true;
  $('clear-date').hidden = !calendar.value;
  searchChanged();
}
calendar.addEventListener('input', dateChanged);
$('open-date').addEventListener('click', () => calendar.showPicker());
dateText.addEventListener('input', () => {
  const previous = calendar.value;
  const typed = dateText.value;
  calendar.value = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(typed) ? typed : '';
  if (!typed || calendar.value === typed) {
    dateChanged();
  } else {
    calendar.value = previous;
    $('clear-date').hidden = false;
    $('date-error').hidden = true;
    dateText.removeAttribute('aria-invalid');
  }
});
dateText.addEventListener('blur', () => {
  if (dateText.value !== calendar.value) {
    dateText.setAttribute('aria-invalid', 'true');
    $('date-error').hidden = false;
  }
});
$('clear-date').addEventListener('click', () => {
  calendar.value = '';
  dateChanged();
  dateText.focus();
});
bind($('more-results'),()=>refresh(null,true));
// The helper sets up the device library (meetings.sqlite) and the local CLI: its install
// command is shown in Past sessions while the library isn't connected.
const helperSetup = attachHelperSetup({ api, toast: (text) => fb.toast(text) });
async function libraryStatus(connect=false) {
  const result=await send('mt:library-status',{connect});
  $('connect-library').hidden=result.enabled;
  $('library-status').textContent=result.enabled
    ? result.issue ? 'Device library unavailable. '+result.issue : result.pending ? result.pending+' items waiting to save on disk.' : 'Saved in this device’s library.'
    : 'Connect the helper to keep meetings and audio through reinstall.';
  const {folderLibraryStatus:folder}=await api.storage.local.get('folderLibraryStatus');
  if(folder && !result.pending) $('library-status').textContent=folder.busy ? 'Syncing '+folder.folder+'/meetings.sqlite…' : folder.ok
    ? 'Library saved in '+folder.folder+'/meetings.sqlite.'
    : 'Folder library pending. '+folder.error;
  $('helper-setup-library').hidden = result.enabled || !!folder;
  if(result.enabled && result.pending) setTimeout(()=>libraryStatus().catch(fb.showError),5000);
}
bind($('connect-library'),async()=>{await libraryStatus(true);await refresh();});
libraryStatus().catch(fb.showError);
const navigate = () => openSession(selectedFromLocation()).catch(fb.showError);
window.addEventListener('hashchange', navigate);
mobile.addEventListener('change', navigate);
let timer, pending = new Set(), all = false;
api.runtime.onMessage.addListener(msg => {
  if (msg.type !== MSG.SESSIONS_CHANGED && msg.type !== MSG.STATE_UPDATE) return;
  // STATE_UPDATE fires on every live caption: refresh for it at most every 2 s
  const id = msg.id || msg.state?.session?.id;
  if (id) { pending.add(id); }
  else all = true;
  if (!timer) timer = setTimeout(() => {
    const changed = all ? null : pending;
    pending = new Set(); all = false; timer = null;
    refresh(changed).catch(fb.showError);
  }, msg.type === MSG.STATE_UPDATE ? 2000 : 300);
});
$('template').addEventListener('change', (e) => { if (current) templateChoice.set(current.id, e.target.value); });
$('summary-lang').addEventListener('change', (e) => { if (current) languageChoice.set(current.id, e.target.value); });
$('summary-ai').addEventListener('change', (e) => { if (current) aiChoice.set(current.id, e.target.value); });
for (const id of ['template', 'summary-lang', 'summary-ai']) $(id).addEventListener('change', (e) => fullTitle(e.target));
function useSettings(saved) {
  settings = { ...DEFAULT_SETTINGS, ...saved };
  applyTheme(settings.theme);
  applySummaryTextSize(settings.summaryTextSize);
  if (current) render();
}
api.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.folderLibraryStatus) libraryStatus().catch(fb.showError);
  if (area === 'local' && changes.settings) useSettings(changes.settings.newValue);
});
// ---- Past sessions from the output folder (after a reinstall the browser's copy is gone) ----
async function restoreFolderAudio(session,file) {
  if(await hasStoredRecording(session.id)) return;
  const ext=file.name.split('.').pop();
  await putRecording(session.id,await file.arrayBuffer(),{...session.recording,ext,mime:file.type || 'audio/'+ext,origin:'import'});
}
async function importFound(sessions, quiet, from = 'the folder') {
  let added=0,found=0;
  for await (const session of sessions) {
    found++;
    added+=(await send(MSG.IMPORT_SESSIONS,{sessions:[session]})).added;
  }
  if (!found) {
    if (!quiet) throw feedbackError(`No ${APP_NAME} meetings found in ${from}`, from === 'the folder' ? [`Pick the folder you chose for saving (or the ${APP_FOLDER} folder in Downloads).`] : ['Pick an “Export all” backup, or a meeting’s transcript.json.']);
    return;
  }
  if (added) { fb.toast(`Added ${added} meeting${added === 1 ? '' : 's'} from ${from}`); await refresh(); }
  else if (!quiet) fb.toast(`Every meeting in ${from} is already here`);
}
bind($('import-file'), async () => { $('import-json').value = ''; $('import-json').click(); return false; });
$('import-json').addEventListener('change', () => fb.act($('import-file'), async () => {
  const files = $('import-json').files;
  if (!files?.length) return false;
  for(const file of files) {
    if(file.name.toLowerCase().endsWith('.sqlite')) {
      const {folderRequest,importFolderFile}=await import('../lib/library-port.js');
      await folderRequest({action:'folder-generation'});
      await send('mt:library-status',{connect:true});
      await send('mt:library-wake');
      const result=await importFolderFile(file);
      await send('mt:folder-merged');
      fb.toast(result.imported?'Merged the SQLite meeting library.':'This library is already up to date.');
      await refresh();
    } else if(file.name.toLowerCase().endsWith('.jsonl')) {
      const {restoreLibrary}=await import('../lib/library-backup.js');
      const count=await restoreLibrary(file,send); fb.toast('Read '+count+' meetings from backup.');await refresh();
    } else await importFound(sessionsFromJsonFiles([file]),false,file.name);
  }
}));
bind($('export-all'), async () => {
  const {exportLibrary}=await import('../lib/library-backup.js');
  const count=await exportLibrary(send);
  fb.toast('Exported '+count+' meetings with their available audio.');
});
bind($('import-folder'), async () => { $('import-dir').value = ''; $('import-dir').click(); return false; });
$('import-dir').addEventListener('change', () => fb.act($('import-folder'), async () => {
  const files = $('import-dir').files;
  if (!files?.length) return;
  await importFound(sessionsFromFiles(files,restoreFolderAudio), false);
}));
// Chrome keeps the chosen output folder: when it is already allowed, read it back quietly.
async function importSavedFolder() {
  if (!('showDirectoryPicker' in window)) return; // Firefox saves through downloads: no folder handle
  const dir = await savedDirectory().catch(() => null);
  if (!dir || await dir.queryPermission({ mode: 'read' }) !== 'granted') return;
  // A synced library carries newer edits and deletion records than individual exports.
  try { if((await (await dir.getFileHandle('meetings.sqlite')).getFile()).size) return true; }
  catch(e) { if(e.name!=='NotFoundError') throw e; }
  await importFound(sessionsFromDirectory(dir,restoreFolderAudio), true);
  return true;
}
api.storage.local.get('settings').then(({ settings: saved }) => { if (!settings) useSettings(saved); }).catch(fb.showError);
refresh().then(async()=>{
  // Previously saved folders need one scan when upgrading the archive.
  if(!(await api.storage.local.get('historyFolderMigrated')).historyFolderMigrated) {
    if(await importSavedFolder()) await api.storage.local.set({historyFolderMigrated:true});
  }
}).catch(fb.showError);
applyIcons();
