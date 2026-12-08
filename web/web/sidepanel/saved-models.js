// Settings → "Saved models": keep several AI endpoints/models by name, so Past sessions can
// summarize (or clean up) a meeting again with any of them. Settings' own provider stays the
// default for automatic work. Shared by web/ and web-firefox/ (keep byte-identical).

import { MSG, PROVIDER_DEFAULTS, CLI_PROVIDERS } from '../lib/types.js';
import { profileKeySlot } from '../lib/ai-profiles.js';

// opts:
//   send(type, payload)  -> Promise (throws on { error })
//   act(button, fn), toast(text)          from createFeedback
//   readForm()           -> { p, cfg: { baseUrl?, model? }, key } what the provider form says now
//   loadForm(profile)    put a saved model into the provider form
//   askAccess(url)       -> Promise that rejects when site access is refused; called inside the click
export function attachSavedModels(opts) {
  const $ = (id) => document.getElementById(id);
  const list = $('profiles'), name = $('profile-name'), save = $('save-profile'), empty = $('profiles-empty');
  let sig = '';

  save.addEventListener('click', () => {
    const { p, cfg, key } = opts.readForm();
    const cli = CLI_PROVIDERS.includes(p);
    // ask for the endpoint's site access first, straight from the click (before any await)
    const access = cli ? Promise.resolve() : opts.askAccess(cfg.baseUrl || PROVIDER_DEFAULTS[p]?.baseUrl || '');
    opts.act(save, async () => {
      await access;
      const profile = { name: name.value, provider: p, baseUrl: cli ? '' : cfg.baseUrl || '', model: cfg.model || '' };
      const r = await opts.send(MSG.SAVE_AI_PROFILE, { profile, key: cli ? '' : key || '' });
      name.value = '';
      opts.toast(r.replaced ? `Saved model updated: ${r.profile.name}` : `Saved model added: ${r.profile.name}`);
    });
  });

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
      name.value = p.name;
      opts.toast(`Loaded ${p.name}. Save it again here to update it, or Save provider settings to make it the default.`);
    });
    const del = document.createElement('button');
    del.type = 'button'; del.className = 'secondary small'; del.textContent = 'Delete';
    del.setAttribute('aria-label', `Delete ${p.name}`);
    del.addEventListener('click', () => opts.act(del, async () => {
      await opts.send(MSG.DELETE_AI_PROFILE, { id: p.id });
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
