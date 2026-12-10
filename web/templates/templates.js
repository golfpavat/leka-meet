// Summary templates page: browse the built-in templates, make your own, pick the default.
// Templates live in settings.customTemplates; the background cleans them on save.
import { MSG } from '../lib/types.js';
import { APP_NAME } from '../lib/brand.js';
import { BUILT_IN_TEMPLATES, DEFAULT_TEMPLATE_ID, LIMITS, SECTION_FORMATS, allTemplates, resolveTemplate, templatesBackup, importTemplates } from '../lib/templates.js';
import { createFeedback, feedbackError } from '../sidepanel/feedback.js';
import { applyIcons } from '../sidepanel/icons.js';
import { applyTheme } from '../sidepanel/theme.js';
// set a button's text and keep its icon
const label = (el, text) => { el.textContent = text; applyIcons(el.parentElement || document); };

const $ = (id) => document.getElementById(id);
const el = (tag, text, className) => { const n = document.createElement(tag); if (text != null) n.textContent = text; if (className) n.className = className; return n; };
const mobile = matchMedia('(max-width: 720px)');
// Lengths are not enforced in the editor: these are guidance only.
const RECOMMENDED = Object.freeze({ name: 10, description: 30, templateInstruction: 60, title: 10, instruction: 60 });
const words = (text) => (text.trim() ? text.trim().split(/\s+/).length : 0);
function setCount(input, counter, max) {
  if (!input || !counter) return;
  const n = words(input.value);
  counter.textContent = `${n} ${n === 1 ? 'word' : 'words'} · recommended max ${max}`;
  counter.classList.toggle('over', n > max);
}
function updateCounts() {
  setCount($('t-name'), $('count-name'), RECOMMENDED.name);
  setCount($('t-description'), $('count-description'), RECOMMENDED.description);
  setCount($('t-instruction'), $('count-instruction'), RECOMMENDED.templateInstruction);
  for (const li of $('rows').children) {
    setCount(li.querySelector('.r-title'), li.querySelector('.r-count-title'), RECOMMENDED.title);
    setCount(li.querySelector('.r-instruction'), li.querySelector('.r-count-instruction'), RECOMMENDED.instruction);
  }
}
const fb = createFeedback({ errorsEl: $('errors'), announce: (t) => { $('announce').textContent = t; } });
const bind = (button, fn) => button.addEventListener('click', () => fb.act(button, fn));
async function send(type, fields = {}) {
  const reply = await chrome.runtime.sendMessage({ type, ...fields });
  if (!reply || reply.error) throw new Error(reply?.error || `${APP_NAME} did not reply. Reload this page.`);
  return reply;
}

let settings = { customTemplates: [], summaryTemplate: DEFAULT_TEMPLATE_ID };
let selected = DEFAULT_TEMPLATE_ID;
let editing = null; // id being edited, 'new', or null
let original = null;
let deleteArmed = false;

const custom = () => settings.customTemplates || [];
const defaultId = () => resolveTemplate(settings.summaryTemplate, custom()).id;

async function load() {
  settings = (await send(MSG.GET_STATE)).settings || settings;
  applyTheme(settings.theme);
  if (!allTemplates(custom()).some((t) => t.id === selected)) selected = defaultId();
  renderList();
  if (!editing) renderView();
}
async function save(patch, templateChange) {
  const layout = document.querySelector('.layout');
  layout.inert = true;
  try {
    settings = await send(MSG.SET_SETTINGS, { patch, templateChange });
    applyTheme(settings.theme);
    renderList();
  } finally {
    layout.inert = false;
  }
}

// ---------- list ----------
function renderList() {
  const nav = $('templates');
  const item = (t) => {
    const b = el('button', null, 'session');
    b.type = 'button';
    b.setAttribute('aria-current', String(t.id === selected));
    b.append(el('strong', t.name), el('small', t.description || `${t.sections.length} sections`));
    const badges = el('span', null, 'badges');
    if (t.id === defaultId()) badges.append(el('span', 'Default', 'badge default'));
    if (t.custom) badges.append(el('span', 'Yours', 'badge'));
    if (badges.childElementCount) b.append(badges);
    b.addEventListener('click', () => open(t.id));
    return b;
  };
  const mine = allTemplates(custom()).filter((t) => t.custom);
  nav.replaceChildren(
    el('h2', 'Built in', 'group'), ...BUILT_IN_TEMPLATES.map(item),
    el('h2', 'Yours', 'group'),
    ...(mine.length ? mine.map(item) : [el('p', 'None yet. Make a copy of a built-in template, or start a new one.', 'empty')]),
  );
  $('new').disabled = mine.length >= LIMITS.custom;
  $('export').disabled = !mine.length;
  $('export').title = mine.length ? 'Save your templates to a file' : 'Nothing to export yet: make a template first';
}

function open(id) {
  if (editing && !confirmLeave()) return;
  delete $('editor').dataset.dirty;
  editing = null; selected = id; deleteArmed = false;
  renderList(); renderView();
  document.body.classList.add('detail');
  $('name').focus();
}
function confirmLeave() { return !$('editor').dataset.dirty || confirm('Discard your changes to this template?'); }

// ---------- read-only view ----------
function renderView() {
  const t = resolveTemplate(selected, custom());
  $('editor').hidden = true;
  $('view').hidden = false;
  $('kind').textContent = t.custom ? 'Your template' : 'Built-in template';
  $('name').textContent = t.name;
  $('description').textContent = t.description || '';
  const note = $('template-instruction');
  note.hidden = !t.instruction;
  note.replaceChildren(...(t.instruction ? [el('strong', 'Instructions for the AI'), el('span', t.instruction)] : []));
  const isDefault = t.id === defaultId();
  label($('make-default'), isDefault ? 'Default for new summaries' : 'Use by default');
  $('make-default').disabled = isDefault;
  $('copy').disabled = custom().length >= LIMITS.custom;
  $('edit').hidden = !t.custom;
  label($('copy'), t.custom ? 'Duplicate' : 'Make a copy to edit');
  $('sections').replaceChildren(...t.sections.map((x) => {
    const li = el('li');
    li.append(el('h3', x.title), el('p', `${cap(SECTION_FORMATS[x.format] || SECTION_FORMATS.list)}. ${x.instruction || ''}`.trim()));
    return li;
  }));
}
const cap = (x) => x.charAt(0).toUpperCase() + x.slice(1);

bind($('make-default'), async () => { await save({ summaryTemplate: selected }); renderView(); fb.toast('New summaries will use this template'); });
bind($('copy'), async () => {
  const t = resolveTemplate(selected, custom());
  startEditor({ ...t, id: null, name: `${t.name} (copy)`.slice(0, LIMITS.name) });
});
bind($('edit'), async () => startEditor(resolveTemplate(selected, custom())));
bind($('new'), async () => {
  if (editing && !confirmLeave()) return;
  startEditor({ id: null, name: '', description: '', instruction: '', sections: [{ title: 'Summary', format: 'paragraph', instruction: 'What the meeting was about, in two to four sentences.' }, { title: '', format: 'list', instruction: '' }] });
});

// ---------- editor ----------
function startEditor(t) {
  original = t.id ? t : null;
  editing = t.id || 'new';
  deleteArmed = false;
  $('view').hidden = true;
  $('editor').hidden = false;
  delete $('editor').dataset.dirty;
  $('editor-title').textContent = t.id ? 'Edit template' : 'New template';
  $('t-name').value = t.name || '';
  $('t-description').value = t.description || '';
  $('t-instruction').value = t.instruction || '';
  $('rows').replaceChildren(...(t.sections || []).map(row));
  $('delete').hidden = !t.id;
  label($('delete'), 'Delete template');
  updateRowTools();
  updateCounts();
  document.body.classList.add('detail');
  $('t-name').focus();
}
function row(section = { title: '', format: 'list', instruction: '' }) {
  const li = $('row-template').content.firstElementChild.cloneNode(true);
  li.querySelector('.r-title').value = section.title || '';
  li.querySelector('.r-format').value = SECTION_FORMATS[section.format] ? section.format : 'list';
  li.querySelector('.r-instruction').value = section.instruction || '';
  li.querySelector('.r-up').addEventListener('click', () => { li.previousElementSibling?.before(li); updateRowTools(); dirty(); li.querySelector(li.previousElementSibling ? '.r-up' : '.r-down').focus(); });
  li.querySelector('.r-down').addEventListener('click', () => { li.nextElementSibling?.after(li); updateRowTools(); dirty(); li.querySelector(li.nextElementSibling ? '.r-down' : '.r-up').focus(); });
  li.querySelector('.r-remove').addEventListener('click', () => { const next = li.nextElementSibling || li.previousElementSibling; li.remove(); updateRowTools(); dirty(); (next?.querySelector('.r-title') || $('add-row')).focus(); });
  return li;
}
function updateRowTools() {
  const items = [...$('rows').children];
  items.forEach((li, i) => {
    li.querySelector('.r-up').disabled = i === 0;
    li.querySelector('.r-down').disabled = i === items.length - 1;
    li.querySelector('.r-remove').disabled = items.length === 1;
  });
  $('add-row').disabled = items.length >= LIMITS.sections;
}
const dirty = () => {
  $('editor').dataset.dirty = '1';
  deleteArmed = false;
  label($('delete'), 'Delete template');
};
$('editor').addEventListener('input', () => { dirty(); updateCounts(); });
$('add-row').addEventListener('click', () => { const li = row(); $('rows').append(li); updateRowTools(); updateCounts(); dirty(); li.querySelector('.r-title').focus(); });

function readEditor() {
  const name = $('t-name').value.trim();
  const sections = [...$('rows').children].map((li) => ({
    title: li.querySelector('.r-title').value.trim(),
    format: li.querySelector('.r-format').value,
    instruction: li.querySelector('.r-instruction').value.trim(),
  }));
  const blank = sections.findIndex((x) => !x.title && x.instruction);
  if (!name) throw feedbackError('Give the template a name', ['For example “Design review”.'], '', { field: $('t-name') });
  if (blank >= 0) throw feedbackError('A section needs a heading', [`Section ${blank + 1} has instructions but no heading.`], '', { field: $('rows').children[blank].querySelector('.r-title') });
  const kept = sections.filter((x) => x.title);
  if (!kept.length) throw feedbackError('Add at least one section', ['Give it a heading, like “Decisions”.'], '', { field: $('rows').querySelector('.r-title') });
  return { name, description: $('t-description').value.trim(), instruction: $('t-instruction').value.trim(), sections: kept };
}
$('editor').addEventListener('submit', (e) => { e.preventDefault(); fb.act($('save'), async () => {
  const t = readEditor();
  const id = original?.id || `custom-${crypto.randomUUID()}`;
  await save({}, { id, original, value: t });
  delete $('editor').dataset.dirty;
  editing = null; selected = id;
  renderList(); renderView();
  fb.toast('Template saved');
}); });
$('cancel').addEventListener('click', () => {
  if (!confirmLeave()) return;
  delete $('editor').dataset.dirty;
  editing = null; renderView();
});
bind($('delete'), async () => {
  if (!deleteArmed) { deleteArmed = true; label($('delete'), 'Press again to delete'); return false; }
  const id = editing;
  await save({}, { id, original, value: null });
  delete $('editor').dataset.dirty;
  editing = null; selected = defaultId();
  renderList(); renderView();
  fb.toast('Template deleted');
});

// ---------- small screens: list, then one template ----------
$('back').addEventListener('click', () => {
  if (editing && !confirmLeave()) return;
  delete $('editor').dataset.dirty;
  editing = null; renderView();
  document.body.classList.remove('detail');
  $('templates').querySelector('[aria-current="true"]')?.focus();
});
mobile.addEventListener('change', () => { document.body.classList.toggle('detail', mobile.matches && !!editing); });
addEventListener('beforeunload', (e) => { if ($('editor').dataset.dirty) e.preventDefault(); });

// ---------- Back: to Past sessions when it opened this page, else close this tab ----------
// Extension pages get no referrer, so Past sessions says so in the link (?from=history).
const cameFrom = new URLSearchParams(location.search).get('from') === 'history' ? 'history' : '';
const leaveText = cameFrom ? 'Past sessions' : 'Back';
const leaveTitle = cameFrom ? 'Go back to Past sessions' : `Close this tab and go back to ${APP_NAME}`;
const leaveToPast = async () => {
  if (editing && !confirmLeave()) return;
  delete $('editor').dataset.dirty; // already confirmed
  if (cameFrom) { if (history.length > 1) history.back(); else location.href = '../history/history.html'; return; }
  try { const api = globalThis.browser || chrome; const tab = await api.tabs.getCurrent(); if (tab?.id != null) { await api.tabs.remove(tab.id); return; } } catch { /* not a tab */ }
  window.close();
};
for (const button of [$('leave'), $('leave-list')]) {
  label(button, leaveText);
  button.title = leaveTitle;
  button.addEventListener('click', leaveToPast);
}

// ---------- backup: Export / Import your own templates ----------
bind($('export'), async () => {
  const { filename, text, count } = templatesBackup(settings);
  if (!count) throw feedbackError('Nothing to export yet', ['Make a template first: copy a built-in one, or press “New template”.']);
  const a = el('a'); a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' })); a.download = filename; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
  fb.toast(`Exported ${count} template${count === 1 ? '' : 's'}`);
});
bind($('import'), async () => { $('import-file').value = ''; $('import-file').click(); return false; });
$('import-file').addEventListener('change', () => fb.act($('import'), async () => {
  const file = $('import-file').files?.[0];
  if (!file) return false;
  let data = null;
  try { data = JSON.parse(await file.text()); } catch { /* reported below */ }
  const latest = (await send(MSG.GET_STATE)).settings || settings; // merge into what is stored now
  const r = importTemplates(latest, data);
  if (!r.found) throw feedbackError('No templates in that file', ['Pick a file made with “Export” on this page.']);
  if (r.added || r.summaryTemplate !== latest.summaryTemplate) await save({ customTemplates: r.customTemplates, summaryTemplate: r.summaryTemplate });
  const parts = [r.added && `Added ${r.added} template${r.added === 1 ? '' : 's'}`, r.same && `${r.same} already here`, r.full && `${r.full} skipped (you can keep ${LIMITS.custom})`].filter(Boolean);
  fb.toast(parts.join(' · ') || 'Nothing new in that file');
  if (r.added) { selected = r.customTemplates[r.customTemplates.length - r.added].id; renderList(); renderView(); }
}));

// edits from another window or the side panel
chrome.storage.onChanged.addListener((changes, area) => { if (area === 'local' && changes.settings) load().catch(fb.showError); });
load().catch(fb.showError);
applyIcons();
