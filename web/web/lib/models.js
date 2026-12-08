// Model lists from the provider's own API, for the model picker in Settings.
//   OpenAI-compatible (OpenAI, Groq, GLM, Ollama, LM Studio, OpenRouter…): GET {base}/models
//   Anthropic: GET {base}/v1/models     Gemini: GET {base}/models (generateContent models only)
// Shared by web/ and web-firefox/ (keep byte-identical).

import { PROVIDER, CLI_PROVIDERS, PROVIDER_DEFAULTS } from './types.js';

const trim = (url) => String(url || '').replace(/\/+$/, '');
const MAX_PAGES = 10;

async function getJSON(url, headers) {
  const res = await fetch(url, { headers });
  const text = await res.text();
  if (res.status === 404 || res.status === 405) {
    const e = new Error(`${res.status}: this endpoint doesn't list its models. Type the model name instead.`); e.noList = true; throw e;
  }
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}: ${text.slice(0, 500)}`);
  try { return JSON.parse(text); } catch { throw new Error(`Not a model list from ${url}: ${text.slice(0, 200)}`); }
}

// -> [{ id, name?, created? }] sorted by id; throws when the endpoint can't list.
export async function listModels({ provider, cfg = {}, apiKey = '' }) {
  if (CLI_PROVIDERS.includes(provider)) throw new Error("Command-line tools don't list models. Type the model name.");
  const d = PROVIDER_DEFAULTS[provider] || {};
  const base = trim(cfg.baseUrl || d.baseUrl);
  if (!base) throw new Error('Add the Base URL first.');
  let out = [];
  if (provider === PROVIDER.ANTHROPIC) {
    const headers = { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' };
    let after = '';
    for (let i = 0; i < MAX_PAGES; i++) {
      const r = await getJSON(`${base}/v1/models?limit=1000${after ? `&after_id=${encodeURIComponent(after)}` : ''}`, headers);
      for (const m of r.data || []) if (m?.id) out.push({ id: m.id, name: m.display_name || '', created: Date.parse(m.created_at) || 0 });
      if (!r.has_more || !r.last_id) break;
      after = r.last_id;
    }
  } else if (provider === PROVIDER.GEMINI) {
    let token = '';
    for (let i = 0; i < MAX_PAGES; i++) {
      const r = await getJSON(`${base}/models?pageSize=1000${token ? `&pageToken=${encodeURIComponent(token)}` : ''}`, { 'x-goog-api-key': apiKey });
      for (const m of r.models || []) {
        if (!m?.name || (Array.isArray(m.supportedGenerationMethods) && !m.supportedGenerationMethods.includes('generateContent'))) continue;
        out.push({ id: m.name.replace(/^models\//, ''), name: m.displayName || '' });
      }
      if (!r.nextPageToken) break;
      token = r.nextPageToken;
    }
  } else {
    const r = await getJSON(`${base}/models`, apiKey ? { authorization: `Bearer ${apiKey}` } : {});
    const rows = Array.isArray(r) ? r : (r.data || r.models || []);
    for (const m of rows) {
      const id = typeof m === 'string' ? m : (m?.id || m?.name || m?.model);
      if (id) out.push({ id: String(id), name: typeof m === 'object' ? (m.name && m.name !== id ? m.name : '') : '', created: (m?.created || 0) * 1000 });
    }
  }
  const seen = new Set();
  out = out.filter((m) => !seen.has(m.id) && seen.add(m.id));
  if (!out.length) throw new Error("The endpoint answered, but listed no models. Type the model name instead.");
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

const NOT_TEXT = /embed|whisper|tts|dall-?e|moderation|transcri|image|vision-preview|guard|rerank|audio|realtime|speech|search-preview|computer-use|sora|omni-moderation/i;
const SPEECH = /whisper|transcri|speech|stt|audio|asr/i;

// Text models for summaries; speech models for STT. Falls back to everything when
// the filter would leave nothing (unknown naming on custom endpoints).
export function modelsFor(models, purpose, provider) {
  if (provider === PROVIDER.GEMINI) return models; // Gemini models take text and audio alike
  const pick = purpose === 'stt' ? models.filter((m) => SPEECH.test(m.id)) : models.filter((m) => !NOT_TEXT.test(m.id));
  return pick.length ? pick : models;
}

