// "Browse models" for a model text field: a button next to the field opens a panel
// with a search box and the models the endpoint lists. Typing a name by hand still works.
// Shared by web/ and web-firefox/ (keep byte-identical).
//
// attachModelPicker(input, { load, cacheKey, describe })
//   load():     called straight from the click (so it may ask for site access first);
//               resolves to [{ id, name? }].
//   cacheKey(): same key -> the last list is reused without asking the endpoint again.
//   describe(err): short text for a failed load.
// Returns { set hidden(v), close() }.

import { applyIcons } from './icons.js';
import { friendlyError } from './feedback.js';

// Our own plain messages pass through; service errors get their friendly title and first step.
const OWN = /doesn't list|listed no models|Command-line tools|Add the Base URL/;
function describeError(err) {
  const raw = String(err?.message || err || '');
  if (OWN.test(raw)) return `Couldn't list models: ${raw.replace(/^\d{3}:\s*/, '')}`;
  const f = friendlyError(err);
  return `Couldn't list models. ${f.title}. ${(f.steps || [])[0] || ''}`.trim();
}

let seq = 0;
const SHOW_MAX = 300;

export function attachModelPicker(input, { load, cacheKey = () => '', describe = describeError }) {
  const n = ++seq;
  const wrap = document.createElement('div'); wrap.className = 'input-with-toggle model-field';
  input.replaceWith(wrap); wrap.append(input);
  const btn = document.createElement('button');
  btn.type = 'button'; btn.className = 'icon-button reveal model-browse'; btn.dataset.icon = 'list';
  btn.setAttribute('aria-label', 'Browse models'); btn.title = 'Browse models';
  btn.setAttribute('aria-expanded', 'false'); btn.setAttribute('aria-controls', `model-pop-${n}`);
  wrap.append(btn);

  const pop = document.createElement('div'); pop.className = 'model-pop'; pop.id = `model-pop-${n}`; pop.hidden = true;
  const search = document.createElement('input');
  search.type = 'search'; search.placeholder = 'Search models'; search.autocomplete = 'off'; search.spellcheck = false;
  search.setAttribute('aria-label', 'Search models'); search.setAttribute('role', 'combobox');
  search.setAttribute('aria-controls', `model-list-${n}`); search.setAttribute('aria-expanded', 'true'); search.setAttribute('aria-autocomplete', 'list');
  const status = document.createElement('p'); status.className = 'hint model-status'; status.setAttribute('role', 'status');
  const list = document.createElement('ul'); list.className = 'model-list'; list.id = `model-list-${n}`; list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', 'Models');
  pop.append(search, status, list);
  wrap.after(pop);
  applyIcons(wrap);

  let models = null; let key = null; let shown = []; let active = -1; let loading = null;

  function render() {
    const words = search.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const match = (m) => { const hay = `${m.id} ${m.name || ''}`.toLowerCase(); return words.every((w) => hay.includes(w)); };
    const all = (models || []).filter(match);
    shown = all.slice(0, SHOW_MAX);
    list.replaceChildren(...shown.map((m, i) => {
      const li = document.createElement('li');
      li.id = `model-${n}-${i}`; li.setAttribute('role', 'option'); li.className = 'model-option';
      li.setAttribute('aria-selected', String(m.id === input.value.trim()));
      const id = document.createElement('span'); id.className = 'model-id'; id.textContent = m.id; li.append(id);
      if (m.name) { const nm = document.createElement('span'); nm.className = 'model-name'; nm.textContent = m.name; li.append(nm); }
      li.addEventListener('mousedown', (e) => e.preventDefault()); // keep focus in the search box
      li.addEventListener('click', () => choose(m.id));
      return li;
    }));
    if (models) {
      status.textContent = !all.length ? 'No model matches. You can still type any name in the field.'
        : all.length > shown.length ? `${all.length} models, showing ${shown.length}. Type to narrow down.`
        : `${all.length} model${all.length === 1 ? '' : 's'}`;
    }
    const cur = shown.findIndex((m) => m.id === input.value.trim());
    setActive(cur >= 0 && !words.length ? cur : (shown.length ? 0 : -1));
  }
  function setActive(i) {
    list.querySelector('[data-active]')?.removeAttribute('data-active');
    active = i;
    const li = i >= 0 ? list.children[i] : null;
    if (li) { li.dataset.active = ''; search.setAttribute('aria-activedescendant', li.id); li.scrollIntoView?.({ block: 'nearest' }); }
    else search.removeAttribute('aria-activedescendant');
  }
  function choose(id) {
    input.value = id;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    close(); input.focus();
  }
  function open() {
    pop.hidden = false; btn.setAttribute('aria-expanded', 'true');
    const k = cacheKey();
    if (models && k === key) { render(); search.focus(); return; }
    models = null; shown = []; list.replaceChildren(); status.textContent = 'Loading models…';
    search.focus();
    let p;
    try { p = Promise.resolve(load()); } catch (err) { p = Promise.reject(err); } // load() runs inside the click
    const mine = loading = p.then((rows) => {
      if (loading !== mine) return;
      models = rows; key = k; render();
    }, (err) => {
      if (loading !== mine) return;
      models = null; status.textContent = describe(err);
    });
  }
  function close() {
    if (pop.hidden) return;
    pop.hidden = true; btn.setAttribute('aria-expanded', 'false'); search.value = '';
  }

  btn.addEventListener('click', () => (pop.hidden ? open() : close()));
  search.addEventListener('input', render);
  search.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); if (shown.length) setActive(Math.min(shown.length - 1, active + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); if (shown.length) setActive(Math.max(0, active - 1)); }
    else if (e.key === 'Enter') { e.preventDefault(); if (shown[active]) choose(shown[active].id); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); btn.focus(); }
  });
  document.addEventListener('pointerdown', (e) => { if (!pop.hidden && !pop.contains(e.target) && !wrap.contains(e.target)) close(); });
  // a different provider, URL or key means a different list
  input.form?.addEventListener('change', (e) => { if (e.target !== input && e.target !== search && cacheKey() !== key) { models = null; close(); } });

  return {
    set hidden(v) { btn.hidden = !!v; if (v) close(); },
    close,
  };
}
