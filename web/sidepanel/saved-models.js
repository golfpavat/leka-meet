// Settings → "Saved models": the AI endpoints/models kept by name. The provider form's Save
// button stores them (Settings → AI provider → Name for the saved model); this lists them, so
// Past sessions can summarize (or clean up) a meeting again with any of them. Shared by web/ and
// web-firefox/ (keep byte-identical).

import { MSG, PROVIDER_DEFAULTS, CLI_PROVIDERS } from '../lib/types.js';
import { profileKeySlot } from '../lib/ai-profiles.js';

// opts:
//   send(type, payload)  -> Promise (throws on { error })
//   act(button, fn), toast(text)          from createFeedback
//   loadForm(profile)    put a saved model into the provider form
export function attachSavedModels(opts) {
  const $ = (id) => document.getElementById(id);
  const list = $('profiles'), name = $('profile-name'), empty = $('profiles-empty');
  let sig = '';

  function keyNote(p, settings, hasKey) {
    if (CLI_PROVIDERS.includes(p.provider)) return 'no key needed';
    if (hasKey?.[profileKeySlot(p.id)]) return 'own key';
    const url = (u) => String(u || '').trim().replace(/\/+$/, '');
    const d = PROVIDER_DEFAULTS[p.provider] || {};
    const same = url(p.baseUrl || d.baseUrl) === url(settings?.providers?.[p.provider]?.baseUrl || d.baseUrl);
    return same && hasKey?.[p.provider] ? `uses the ${d.label || p.provider} key` : 'no key (fine for local servers)';
  }

  function row(p, settings, hasKey) {
    const d = PROVIDER_DEFAULTS[p.provider] || {};
    const li = document.createElement('li');
    li.className = 'profile';
    const text = document.createElement('div');
    const title = document.createElement('strong'); title.textContent = p.name;
    let host = '';
    try { if (p.baseUrl) host = new URL(p.baseUrl).host; } catch { /* shown as typed */ }
    const meta = document.createElement('span');
    meta.className = 'hint';
    meta.textContent = [d.label || p.provider, p.model || d.model || 'default model', host, keyNote(p, settings, hasKey)].filter(Boolean).join(' · ');
    text.append(title, meta);
    const load = document.createElement('button');
    load.type = 'button'; load.className = 'secondary small'; load.textContent = 'Load into form';
    load.setAttribute('aria-label', `Load ${p.name} into the form`);
    load.addEventListener('click', () => {
      opts.loadForm(p);
      if (name) name.value = p.name; // Save provider settings then updates this model
      opts.toast(`Loaded ${p.name}. Save provider settings updates it.`);
    });
    const del = document.createElement('button');
    del.type = 'button'; del.className = 'secondary small'; del.textContent = 'Delete';
    del.setAttribute('aria-label', `Delete ${p.name}`);
    del.addEventListener('click', () => opts.act(del, async () => {
      await opts.send(MSG.DELETE_AI_PROFILE, { id: p.id });
      if (name && name.value === p.name) name.value = ''; // otherwise saving would bring it back
      opts.toast(`Deleted ${p.name}`);
    }));
    const buttons = document.createElement('div');
    buttons.className = 'row';
    buttons.append(load, del);
    li.append(text, buttons);
    return li;
  }

  // called with every state update; redraws only when something shown changed
  function render(settings, hasKey) {
    const profiles = settings?.aiProfiles || [];
    const next = JSON.stringify([profiles, profiles.map((p) => keyNote(p, settings, hasKey))]);
    if (next === sig) return;
    sig = next;
    list.replaceChildren(...profiles.map((p) => row(p, settings, hasKey)));
    list.hidden = !profiles.length;
    empty.hidden = !!profiles.length;
  }
  return { render };
}
