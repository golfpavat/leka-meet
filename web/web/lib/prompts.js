// Prompt builders + lenient JSON parsing. Provider-agnostic.

import { resolveTemplate, templateInstructions } from './templates.js';

// corrections: the user's word fixes (lib/corrections.js correctionsForPrompt), told before the transcript.
export function cleanSpeakerPrompt(rawTranscript, participants, title, corrections = '') {
  const system =
    'You are a meticulous transcript editor. You receive a raw, auto-generated meeting transcript ' +
    'with speaker labels that may be wrong, missing, or inconsistent, and possible caption errors. ' +
    'Your job is ONLY to (a) normalize speaker differentiation — map every line to the correct ' +
    'speaker using context, the provided participant list, and self-introductions; keep a stable ' +
    'label per speaker; use "Unknown" when you genuinely cannot tell — and (b) fix obvious ' +
    'caption transcription errors (misheard words, broken punctuation) when context makes the ' +
    'intended words clear. You MUST NOT invent content, add or remove turns, summarize, translate, ' +
    'or change what was said. Preserve order. Unknown speakers may be "Speaker 1", "Speaker 2", …';
  const known = participants.length ? `Known participants: ${participants.join(', ')}.\n` : '';
  const t = title ? `Meeting title: ${title}.\n` : '';
  const prompt =
    `${t}${known}${corrections ? `${corrections.trim()}\n\n` : ''}Raw transcript (one line per segment, "speaker: text"):\n\n${rawTranscript}\n\n` +
    'Return JSON: {"segments":[{"speaker":"...","text":"..."}], ...} with exactly one object per input segment, in order.';
  return { system, prompt };
}

// template: one of lib/templates.js (built-in or the user's own); defaults to the standard one.
// language: the language to write in, by name (lib/languages.js languageName); '' = the meeting's own.
export function summaryPrompt(transcript, title, participants, template = resolveTemplate(), language = '') {
  const system =
    'You are a precise meeting-notes assistant. Summarize faithfully, using only what was said in ' +
    'the transcript. Do not invent names, numbers, dates or decisions. Keep speaker attribution when ' +
    'it matters. ' + (language
      ? `Write the whole summary in ${language}, even when the meeting was held in another language: translate the section ` +
        `headings and "None mentioned." too. Keep people's names, product names and other proper nouns as they were said.`
      : 'Write in the language the meeting was held in.') + '\n\n' + templateInstructions(template);
  const known = participants.length ? `Participants: ${participants.join(', ')}.\n` : '';
  const t = title ? `Meeting title: ${title}.\n` : '';
  const prompt = `${t}${known}Transcript (speaker-labeled):\n\n${transcript}`;
  return { system, prompt };
}

// Lenient JSON extraction for providers that wrap JSON in fences or prose.
export function parseJsonLoose(text) {
  if (!text) return null;
  let s = String(text).trim();
  // strip ```json fences
  s = s.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  try { return JSON.parse(s); } catch { /* continue */ }
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try { return JSON.parse(s.slice(start, end + 1)); } catch { /* continue */ }
  }
  // try array
  const aStart = s.indexOf('[');
  const aEnd = s.lastIndexOf(']');
  if (aStart >= 0 && aEnd > aStart) {
    try { return JSON.parse(s.slice(aStart, aEnd + 1)); } catch { /* continue */ }
  }
  return null;
}
