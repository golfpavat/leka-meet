// BYOK provider layer. Two kinds:
//   LLM (text in -> text out): openai-compatible | anthropic | glm | gemini | local CLI
//   STT (wav audio in -> text/segments): groq | openai-compatible | glm | gemini
// Claude has no audio transcription API; local CLIs are LLM-only. See README.

import { PROVIDER, CLI_PROVIDERS, PROVIDER_DEFAULTS, NATIVE_HOST_NAME } from './types.js';

const JSON_MODE_HINT = '\n\nReturn ONLY valid JSON. No markdown fences, no commentary.';

function base(url, fallback) { return (url || fallback).replace(/\/+$/, ''); }

// Keyless requests are for a server of your own (Ollama, LM Studio, vLLM…): the built-in
// cloud endpoint needs a key, so meeting text can never leave the device without one.
// A Base URL you set yourself counts as your server.
const originOf = (url) => { try { return new URL(url).origin; } catch { return ''; } };
// Whether a request can be made at all: a key, a CLI's own sign-in, or a server you configured
// yourself. The same destination written differently (default port, trailing slash, path) is
// still the built-in endpoint: compare what the URL means, not how it is spelled.
export function canCallProvider(provider, cfg = {}, apiKey = '') {
  if (apiKey || CLI_PROVIDERS.includes(provider)) return true;
  if (provider !== PROVIDER.OPENAI_COMPATIBLE || !cfg?.baseUrl) return false;
  const origin = originOf(cfg.baseUrl);
  return !!origin && origin !== originOf(PROVIDER_DEFAULTS[PROVIDER.OPENAI_COMPATIBLE].baseUrl);
}
function requireKey(provider, cfg, d, apiKey) {
  if (canCallProvider(provider, cfg, apiKey)) return;
  throw new Error(`No API key set for ${d.label || provider}. Add a key in Settings, or set the Base URL of your own server.`);
}

// A Groq URL under the generic "OpenAI-compatible" provider gets Groq's model
// defaults (OpenAI's gpt-4o-mini / whisper-1 don't exist on Groq).
const isGroqUrl = (url) => /^https:\/\/api\.groq\.com\//i.test(url || '');
function defaultsFor(provider, cfg) {
  const d = PROVIDER_DEFAULTS[provider] || {};
  return provider === PROVIDER.OPENAI_COMPATIBLE && isGroqUrl(cfg?.baseUrl) ? { ...d, model: PROVIDER_DEFAULTS[PROVIDER.GROQ].model, sttModel: PROVIDER_DEFAULTS[PROVIDER.GROQ].sttModel } : d;
}

async function postJSON(url, headers, body) {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const text = await res.text();
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}: ${text.slice(0, 500)}`);
  try { return JSON.parse(text); } catch { throw new Error(`Non-JSON response from ${url}: ${text.slice(0, 300)}`); }
}

// ---------------- native messaging (local CLI) ----------------

export async function nativeRequest(message) {
  if (!chrome.runtime.sendNativeMessage) throw new Error('nativeMessaging not available');
  return chrome.runtime.sendNativeMessage(NATIVE_HOST_NAME, message);
}

export async function pingNativeHost() {
  try {
    const res = await nativeRequest({ type: 'ping' });
    return { ok: !!res?.ok, ...res };
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  }
}

async function llmViaCli({ provider, cfg, system, prompt }) {
  const which = PROVIDER_DEFAULTS[provider].cli; // codex | claude | gemini
  const res = await nativeRequest({
    type: 'complete',
    provider: which,
    model: cfg.model || '',
    system: system || '',
    prompt,
    timeoutMs: 180000,
  });
  if (!res || res.ok === false) throw new Error(res?.error || `native host '${which}' failed`);
  return String(res.text ?? '').trim();
}

// ---------------- LLM ----------------

export async function llmComplete({ provider, cfg = {}, apiKey = '', system = '', prompt, json = false }) {
  const d = defaultsFor(provider, cfg);
  const sys = json ? `${system}${JSON_MODE_HINT}` : system;
  const userPrompt = json ? `${prompt}${JSON_MODE_HINT}` : prompt;

  if (CLI_PROVIDERS.includes(provider)) {
    return llmViaCli({ provider, cfg, system: sys, prompt: userPrompt });
  }

  requireKey(provider, cfg, d, apiKey);

  if (provider === PROVIDER.ANTHROPIC) {
    const url = `${base(cfg.baseUrl, d.baseUrl)}/v1/messages`;
    const body = {
      model: cfg.model || d.model,
      max_tokens: 4096,
      temperature: 0.2,
      system: sys || undefined,
      messages: [{ role: 'user', content: userPrompt }],
    };
    const out = await postJSON(url, {
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
      // required for direct browser/extension calls (no server proxy)
      'anthropic-dangerous-direct-browser-access': 'true',
    }, body);
    const text = (out.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
    return text.trim();
  }

  if (provider === PROVIDER.GEMINI) {
    const model = cfg.model || d.model;
    const url = `${base(cfg.baseUrl, d.baseUrl)}/models/${encodeURIComponent(model)}:generateContent`;
    const body = {
      systemInstruction: sys ? { parts: [{ text: sys }] } : undefined,
      contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
      generationConfig: { temperature: 0.2, responseMimeType: json ? 'application/json' : 'text/plain' },
    };
    const out = await postJSON(url, { 'x-goog-api-key': apiKey }, body);
    const text = (out.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('');
    return text.trim();
  }

  // openai-compatible + glm
  const url = `${base(cfg.baseUrl, d.baseUrl)}/chat/completions`;
  const body = {
    model: cfg.model || d.model,
    temperature: 0.2,
    messages: [
      ...(sys ? [{ role: 'system', content: sys }] : []),
      { role: 'user', content: userPrompt },
    ],
    ...(json ? { response_format: { type: 'json_object' } } : {}),
  };
  const out = await postJSON(url, apiKey ? { authorization: `Bearer ${apiKey}` } : {}, body);
  return (out.choices?.[0]?.message?.content || '').trim();
}

// ---------------- STT ----------------

function b64ToBytes(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

const secToMs = (n) => (typeof n === 'number' ? Math.round(n * 1000) : 0);

export async function transcribeAudioWav({ provider, cfg = {}, apiKey = '', wavBase64, bytes, mime = 'audio/wav', filename = 'chunk.wav', language = '', offsetMs = 0 }) {
  const d = defaultsFor(provider, cfg);

  if (CLI_PROVIDERS.includes(provider)) {
    throw new Error('Local CLI providers are LLM-only and cannot transcribe audio. Use live captions, or an STT-capable provider.');
  }
  if (provider === PROVIDER.ANTHROPIC) {
    throw new Error('The Claude API has no audio transcription endpoint. Use live captions, or an STT-capable provider.');
  }
  requireKey(provider, cfg, d, apiKey);

  if (provider === PROVIDER.GEMINI) {
    const model = cfg.sttModel || d.sttModel || cfg.model || d.model;
    const url = `${base(cfg.baseUrl, d.baseUrl)}/models/${encodeURIComponent(model)}:generateContent`;
    const instruction =
      'Transcribe this audio verbatim. Differentiate speakers. ' +
      'Return ONLY JSON: {"segments":[{"speaker":"Speaker 1","text":"...","startMs":0,"endMs":0}],"speakerCount":N}. ' +
      'Use real speaker names if clearly spoken/announced; otherwise "Speaker N". Do not invent content.' +
      (language ? ` The spoken language is likely "${language}".` : '');
    const out = await postJSON(url, { 'x-goog-api-key': apiKey }, {
      contents: [{ role: 'user', parts: [{ text: instruction }, { inlineData: { mimeType: mime, data: wavBase64 } }] }],
      generationConfig: { temperature: 0, responseMimeType: 'application/json' },
    });
    const text = (out.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('');
    return parseSttJson(text);
  }

  // openai-compatible + glm multipart transcription
  const model = cfg.sttModel || d.sttModel || 'whisper-1';
  const url = `${base(cfg.baseUrl, d.baseUrl)}/audio/transcriptions`;
  const fd = new FormData();
  fd.append('file', new Blob([bytes ?? b64ToBytes(wavBase64)], { type: mime }), filename);
  fd.append('model', model);
  fd.append('response_format', 'verbose_json');
  if (language) fd.append('language', language);
  // request segment timestamps; harmless if server ignores it
  fd.append('timestamp_granularities[]', 'segment');

  // Rate limits (e.g. Groq Whisper: 20 req/min, 7,200 audio s/hour): on 429,
  // wait for `retry-after` (capped) and try again, up to 3 attempts.
  let res; let bodyText = ''; let retryAfter = null;
  for (let attempt = 0; ; attempt++) {
    res = await fetch(url, { method: 'POST', headers: apiKey ? { authorization: `Bearer ${apiKey}` } : {}, body: fd });
    bodyText = await res.text();
    if (res.status !== 429 || attempt >= 2) break;
    retryAfter = Number(res.headers.get('retry-after'));
    const waitS = Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter, 30) : 2 * (attempt + 1);
    await new Promise((r) => setTimeout(r, waitS * 1000));
  }
  if (res.status === 429) {
    const ra = Number(res.headers.get('retry-after'));
    throw new Error(`${d.label || provider} rate limit reached (429)${Number.isFinite(ra) && ra > 0 ? `, retry in ${Math.ceil(ra)}s` : ''}: ${bodyText.slice(0, 300)}`);
  }
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}: ${bodyText.slice(0, 500)}`);
  let out;
  try { out = JSON.parse(bodyText); } catch { return { text: bodyText.trim(), segments: [] }; }

  const text = (out.text ?? out.transcript ?? '').trim();
  const segs = Array.isArray(out.segments) ? out.segments : [];
  return {
    text: text || segs.map((s) => s.text || '').join(' ').trim(),
    speaker: out.speaker || null,
    segments: segs.map((s) => ({
      speaker: s.speaker || s.speaker_label || null,
      text: (s.text || '').trim(),
      startMs: secToMs(s.start),
      endMs: secToMs(s.end),
    })).filter((s) => s.text),
  };
}

function parseSttJson(text) {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try {
      const o = JSON.parse(text.slice(start, end + 1));
      const segs = Array.isArray(o.segments) ? o.segments : [];
      return {
        text: (o.text || segs.map((s) => s.text || '').join(' ')).trim(),
        speaker: null,
        segments: segs.map((s) => ({ speaker: s.speaker || null, text: (s.text || '').trim(), startMs: s.startMs || 0, endMs: s.endMs || 0 })).filter((s) => s.text),
      };
    } catch { /* fall through */ }
  }
  return { text: text.trim(), segments: [] };
}
