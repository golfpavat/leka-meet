// Corrections to a finished meeting: rename a speaker everywhere, or fix the text or
// speaker of single lines. Pure functions, shared by both builds' background scripts
// (they validate and store) and Past sessions (it builds the edit).
//
// edit = {
//   renames?: [[from, to], ...]                 // speakers, chat senders and the name in every text, summary included
//   segments?: [{ speaker, text }, ...]          // the whole transcript, same length and order
//   cleanedSegments?: [{ speaker, text }, ...]   // the whole cleaned transcript, same length and order
//   cleanedRaw?: string                          // a cleaned transcript kept as plain text
//   terms?: [{ from, to, note?, matchCase? }]    // wrong words fixed everywhere (transcript, cleaned, summary, chat);
//                                                // kept in session.corrections, highlighted, and told to the AI
// }
// After a text fix the summary no longer matches: `summaryStale` asks for a new summary,
// and `cleanedStale` says the cleaned transcript was written from the old wording.

export const LIMITS = Object.freeze({ name: 120, text: 20000, renames: 200, raw: 2000000, term: 300, note: 300, terms: 100, kept: 300 });

const str = (v, max, what) => {
  if (typeof v !== 'string') throw new Error(`${what} must be text.`);
  const t = v.replace(/\s+$/u, '');
  if (t.length > max) throw new Error(`${what} is too long (at most ${max} characters).`);
  return t;
};
const nameOf = (v, what) => {
  const n = str(v, LIMITS.name, what).trim().replace(/\s+/gu, ' ');
  if (!n) throw new Error(`${what} can't be empty.`);
  return n;
};
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// The name as a whole word, so "Jon" leaves "Jonathan" alone. Scripts written without
// spaces between words (Thai, Chinese, Japanese…) have no word edges: match the name anywhere.
const NO_SPACES = /[\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const wordRe = (name) => (NO_SPACES.test(name)
  ? new RegExp(escape(name), 'gu')
  : new RegExp(`(?<![\\p{L}\\p{N}_])${escape(name)}(?![\\p{L}\\p{N}_])`, 'gu'));

// A wrong word or phrase: whole words where the text has word edges (so "Jon" leaves
// "Jonathan" alone), anywhere in scripts without spaces; any case unless asked.
const WORD = /[\p{L}\p{N}_]/u;
export function termRe(term, matchCase = false) {
  const flags = matchCase ? 'gu' : 'giu';
  if (NO_SPACES.test(term)) return new RegExp(escape(term), flags);
  const head = WORD.test(term[0]) ? '(?<![\\p{L}\\p{N}_])' : '';
  const tail = WORD.test(term[term.length - 1]) ? '(?![\\p{L}\\p{N}_])' : '';
  return new RegExp(`${head}${escape(term)}${tail}`, flags);
}
const countIn = (text, re) => (typeof text === 'string' ? (text.match(re) || []).length : 0);

// Where a wrong word appears: { transcript, cleaned, summary, chat, total }.
export function countTerm(session, from, matchCase = false) {
  const t = String(from || '').trim();
  const out = { transcript: 0, cleaned: 0, summary: 0, chat: 0, total: 0 };
  if (!t) return out;
  const re = termRe(t, matchCase);
  for (const seg of session?.segments || []) out.transcript += countIn(seg.text, re);
  for (const seg of session?.cleaned?.segments || []) out.cleaned += countIn(seg.text, re);
  out.cleaned += countIn(session?.cleaned?.raw, re);
  out.summary = countIn(session?.summary, re);
  for (const m of session?.chat || []) out.chat += countIn(m.text, re);
  out.total = out.transcript + out.cleaned + out.summary + out.chat;
  return out;
}

function checkTerms(list) {
  if (!Array.isArray(list)) throw new Error('Text fixes must be a list.');
  if (list.length > LIMITS.terms) throw new Error('Too many text fixes at once.');
  return list.map((t) => {
    const from = str(t?.from ?? '', LIMITS.term, 'The wrong text').trim();
    if (!from) throw new Error("The wrong text can't be empty.");
    const to = str(t?.to ?? '', LIMITS.term, 'The right text').trim();
    const note = t?.note == null ? '' : str(t.note, LIMITS.note, 'The note').trim();
    return { from, to, note, matchCase: !!t?.matchCase };
  }).filter((t) => t.from !== t.to || t.note);
}

// Text fixes the meeting already has, for a new transcript (after transcribing again).
export function reapplyTerms(segments, corrections) {
  let out = segments || [];
  for (const c of corrections || []) {
    if (c?.from == null || c.from === c.to) continue;
    const re = termRe(c.from, !!c.matchCase);
    out = out.map((seg) => (typeof seg.text === 'string' ? { ...seg, text: seg.text.replace(re, () => c.to) } : seg));
  }
  return out;
}

// Splits text into pieces, marking where a fixed word now stands: [{ text, fix? }].
export function fixedPieces(text, corrections) {
  const fixes = (corrections || []).filter((c) => c?.to);
  if (!fixes.length || !text) return [{ text: text || '' }];
  const hits = [];
  for (const c of fixes) {
    const re = termRe(c.to, true);
    for (const m of String(text).matchAll(re)) hits.push({ start: m.index, end: m.index + m[0].length, fix: c });
  }
  hits.sort((a, b) => a.start - b.start || b.end - a.end);
  const out = []; let at = 0;
  for (const h of hits) {
    if (h.start < at) continue; // overlaps an earlier mark
    if (h.start > at) out.push({ text: text.slice(at, h.start) });
    out.push({ text: text.slice(h.start, h.end), fix: h.fix });
    at = h.end;
  }
  if (at < text.length) out.push({ text: text.slice(at) });
  return out;
}

// Tells the AI which words the user corrected (and why), so it keeps the right spelling.
export function correctionsForPrompt(corrections) {
  const list = (corrections || []).filter((c) => c?.from && (c.to || c.note)).slice(-50);
  if (!list.length) return '';
  const line = (c) => `- "${c.from}"${c.to && c.to !== c.from ? ` should be "${c.to}"` : ''}${c.note ? ` (${c.note})` : ''}`;
  return `\n\nWords the user corrected in this transcript (use the corrected spelling):\n${list.map(line).join('\n')}`;
}

// Speaker names the meeting knows, most used first (for the rename list).
export function speakersOf(session) {
  const count = new Map();
  const add = (n, w = 1) => { const k = String(n || '').trim(); if (k) count.set(k, (count.get(k) || 0) + w); };
  for (const s of session?.segments || []) add(s.speaker);
  for (const s of session?.cleaned?.segments || []) add(s.speaker);
  for (const m of session?.chat || []) add(m.sender);
  for (const p of session?.participants || []) add(p, 0);
  return [...count.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([n]) => n);
}

function checkRenames(list) {
  if (!Array.isArray(list)) throw new Error('Renames must be a list.');
  if (list.length > LIMITS.renames) throw new Error('Too many renames at once.');
  const out = [];
  for (const pair of list) {
    if (!Array.isArray(pair) || pair.length !== 2) throw new Error('Each rename needs an old and a new name.');
    const from = nameOf(pair[0], 'The old name'); const to = nameOf(pair[1], 'The new name');
    if (from !== to) out.push([from, to]);
  }
  return out;
}
function checkLines(list, current, what) {
  if (!Array.isArray(list)) throw new Error(`${what} must be a list of lines.`);
  if (list.length !== (current || []).length) throw new Error(`${what} changed while you were editing. Reopen the meeting and try again.`);
  return list.map((l, i) => ({
    speaker: l?.speaker == null ? (current[i].speaker || '') : str(l.speaker, LIMITS.name, 'A speaker name').trim(),
    text: str(l?.text ?? '', LIMITS.text, `Line ${i + 1}`),
  }));
}

// Returns { session, changed: { names, transcript, cleaned } }; the input is not modified.
export function applyCorrections(session, edit = {}) {
  if (!session) throw new Error('Session not found. It may have been deleted.');
  const s = structuredClone(session);
  const changed = { names: false, transcript: false, cleaned: false };

  if (edit.segments != null) {
    const lines = checkLines(edit.segments, s.segments, 'The transcript');
    s.segments = s.segments.map((seg, i) => {
      if (seg.text !== lines[i].text) changed.transcript = true;
      if ((seg.speaker || '') !== lines[i].speaker) changed.transcript = true;
      return { ...seg, speaker: lines[i].speaker, text: lines[i].text };
    });
  }
  if (edit.cleanedSegments != null) {
    const lines = checkLines(edit.cleanedSegments, s.cleaned?.segments, 'The cleaned transcript');
    s.cleaned = { ...s.cleaned, segments: s.cleaned.segments.map((seg, i) => {
      if (seg.text !== lines[i].text || (seg.speaker || '') !== lines[i].speaker) changed.cleaned = true;
      return { ...seg, speaker: lines[i].speaker, text: lines[i].text };
    }) };
  }
  if (edit.cleanedRaw != null) {
    const raw = str(edit.cleanedRaw, LIMITS.raw, 'The cleaned transcript');
    if (!s.cleaned) throw new Error('This meeting has no cleaned transcript to edit.');
    if (raw !== (s.cleaned.raw || '')) { s.cleaned = { ...s.cleaned, raw }; changed.cleaned = true; }
  }

  for (const [from, to] of checkRenames(edit.renames || [])) {
    const re = wordRe(from);
    // the speaker, and the name where people said it (speech-to-text often misspells names)
    const swap = (seg) => ({ ...seg, speaker: (seg.speaker || '').trim() === from ? to : seg.speaker, text: typeof seg.text === 'string' ? seg.text.replace(re, to) : seg.text });
    s.segments = (s.segments || []).map(swap);
    if (s.cleaned?.segments) s.cleaned = { ...s.cleaned, segments: s.cleaned.segments.map(swap) };
    if (typeof s.cleaned?.raw === 'string') s.cleaned = { ...s.cleaned, raw: s.cleaned.raw.replace(re, to) };
    if (typeof s.summary === 'string') s.summary = s.summary.replace(re, to);
    if (Array.isArray(s.chat)) s.chat = s.chat.map((m) => ({ ...m, sender: (m.sender || '').trim() === from ? to : m.sender, text: typeof m.text === 'string' ? m.text.replace(re, to) : m.text }));
    const people = (s.participants || []).map((p) => (p === from ? to : p));
    if (!people.includes(to) && speakersOf(s).includes(to)) people.push(to);
    s.participants = [...new Set(people)];
    changed.names = true;
  }

  const terms = checkTerms(edit.terms || []);
  changed.terms = [];
  for (const t of terms) {
    const re = termRe(t.from, t.matchCase);
    const found = countTerm(s, t.from, t.matchCase);
    if (!found.total) throw new Error(`Couldn't find “${t.from}” in this meeting.`);
    if (t.from !== t.to) {
      const fix = (text) => (typeof text === 'string' ? text.replace(re, () => t.to) : text);
      s.segments = (s.segments || []).map((seg) => ({ ...seg, text: fix(seg.text) }));
      if (s.cleaned?.segments) s.cleaned = { ...s.cleaned, segments: s.cleaned.segments.map((seg) => ({ ...seg, text: fix(seg.text) })) };
      if (typeof s.cleaned?.raw === 'string') s.cleaned = { ...s.cleaned, raw: fix(s.cleaned.raw) };
      if (typeof s.summary === 'string') s.summary = fix(s.summary);
      if (Array.isArray(s.chat)) s.chat = s.chat.map((m) => ({ ...m, text: fix(m.text) }));
      // the summary may say it in other words: when the wrong word was heard but isn't in the summary, offer a new one
      if (s.summary && !found.summary && (found.transcript || found.cleaned || found.chat)) s.summaryStale = true;
    } else if (s.summary) s.summaryStale = true; // a note only: a new summary can use it
    s.corrections = [...(s.corrections || []), { from: t.from, to: t.to, note: t.note, matchCase: t.matchCase, count: found.total, at: Date.now() }].slice(-LIMITS.kept);
    changed.terms.push({ from: t.from, to: t.to, count: found.total });
  }

  if (changed.transcript && s.cleaned) s.cleanedStale = true;
  if ((changed.transcript || changed.cleaned) && s.summary) s.summaryStale = true;
  if (changed.names || changed.transcript || changed.cleaned || changed.terms.length) s.correctedAt = Date.now();
  return { session: s, changed };
}

// Which steps bring the summary up to date with the corrections.
export function stepsForFixes(session) {
  if (session?.cleanedStale && session?.cleaned) return ['clean', 'summarize'];
  return ['summarize'];
}
