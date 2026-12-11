// Saved AI models ("profiles"): named provider + endpoint + model, kept in settings.aiProfiles.
// Past sessions can summarize or clean again with any of them, and Settings picks one as
// the default for summaries (settings.summaryAiProfile), which automatic speaker cleanup
// also uses - even when only cleanup runs. The main provider stays the default otherwise. A profile's key is stored like the provider keys, under
// "profile:<id>", and never shown to pages.
// Shared by web/ and web-firefox/ (keep byte-identical).

import { PROVIDER_DEFAULTS, CLI_PROVIDERS } from './types.js';

export const PROFILE_LIMITS = Object.freeze({ count: 20, name: 60, model: 120, url: 500 });
export const profileKeySlot = (id) => `profile:${id}`;

const clip = (v, n) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const trimUrl = (u) => String(u || '').trim().replace(/\/+$/, '');

// Throws on anything unusable; returns { id, name, provider, baseUrl, model }.
export function sanitizeProfile(p) {
  const provider = String(p?.provider || '');
  if (!Object.hasOwn(PROVIDER_DEFAULTS, provider)) throw new Error('Pick a provider for this saved model.');
  const cli = CLI_PROVIDERS.includes(provider);
  let baseUrl = cli ? '' : trimUrl(p?.baseUrl).slice(0, PROFILE_LIMITS.url);
  if (baseUrl) {
    let u; try { u = new URL(baseUrl); } catch { throw new Error('The Base URL is not a web address.'); }
    if (!['http:', 'https:'].includes(u.protocol)) throw new Error('Use an http:// or https:// Base URL.');
  }
  const model = clip(p?.model, PROFILE_LIMITS.model);
  const d = PROVIDER_DEFAULTS[provider];
  const name = clip(p?.name, PROFILE_LIMITS.name) || clip(`${d.label} · ${model || d.model || 'default model'}`, PROFILE_LIMITS.name);
  const id = typeof p?.id === 'string' && /^[\w-]{1,64}$/.test(p.id) ? p.id : crypto.randomUUID();
  return { id, name, provider, baseUrl, model };
}

// Adds a profile, or replaces the one with the same id or the same name. -> { list, profile, replaced }
export function upsertProfile(list, raw) {
  const all = Array.isArray(list) ? list.slice() : [];
  let profile = sanitizeProfile(raw);
  const at = all.findIndex((x) => x.id === profile.id || x.name.toLowerCase() === profile.name.toLowerCase());
  if (at >= 0) { profile = { ...profile, id: all[at].id }; all[at] = profile; return { list: all, profile, replaced: true }; }
  if (all.length >= PROFILE_LIMITS.count) throw new Error(`You can keep up to ${PROFILE_LIMITS.count} saved models. Delete one first.`);
  all.push(profile);
  return { list: all, profile, replaced: false };
}

const effectiveUrl = (provider, baseUrl) => trimUrl(baseUrl || PROVIDER_DEFAULTS[provider]?.baseUrl || '');

// Which AI to use: the saved model `profileId`, or Settings' provider when none is given.
// keys: every stored key ({ [provider]: key, ["profile:<id>"]: key }).
// A profile without its own key borrows the provider's key only for the very same endpoint.
// -> { provider, cfg, apiKey, used: { id, name, provider, model } }
export function resolveAi(settings, keys, profileId = '') {
  if (profileId) {
    const p = (settings?.aiProfiles || []).find((x) => x.id === profileId);
    if (!p) throw new Error('That saved model is gone (deleted in Settings). Pick another one.');
    const main = settings?.providers?.[p.provider] || {};
    const sameEndpoint = effectiveUrl(p.provider, p.baseUrl) === effectiveUrl(p.provider, main.baseUrl);
    const apiKey = keys?.[profileKeySlot(p.id)] || (sameEndpoint ? keys?.[p.provider] || '' : '');
    const cfg = { ...(p.baseUrl ? { baseUrl: p.baseUrl } : {}), ...(p.model ? { model: p.model } : {}) };
    return { provider: p.provider, cfg, apiKey, used: { id: p.id, name: p.name, provider: p.provider, model: p.model || PROVIDER_DEFAULTS[p.provider]?.model || '' } };
  }
  const provider = settings?.provider;
  const cfg = settings?.providers?.[provider] || {};
  const d = PROVIDER_DEFAULTS[provider] || {};
  return { provider, cfg, apiKey: keys?.[provider] || '', used: { id: '', name: d.label || provider, provider, model: cfg.model || d.model || '' } };
}

// "Name (model)" for menus; the Settings choice reads "From Settings: …".
export function profileText(p) { return p.model && !p.name.includes(p.model) ? `${p.name} (${p.model})` : p.name; }
export function settingsAiText(settings) {
  const provider = settings?.provider; const d = PROVIDER_DEFAULTS[provider] || {};
  const model = settings?.providers?.[provider]?.model || d.model || '';
  return `From Settings: ${d.label || provider || 'not set'}${model ? ` · ${model}` : ''}`;
}
