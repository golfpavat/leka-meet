// The words of a search entry, as typed: [{ text, raw, speaker, date }]. "text" is folded for
// matching; a date narrows the list to one day and is not a word to find in a meeting.
export function searchWords(input = '') {
  const out = [];
  for (const m of input.matchAll(/(speaker:)?(?:"([^"]*)"|([^\s"]+))/gi)) {
    const raw = (m[2] ?? m[3] ?? '').trim();
    const text = normalize(raw);
    if (!text) continue;
    out.push({ text, raw, speaker: !!m[1], date: !m[1] && /^\d{4}-\d\d-\d\d$/.test(text) });
  }
  return out;
}

// Dates use the same local calendar as the meeting list, including DST transitions.
export function searchQuery(input = '', filter = 'all', day = '') {
  let from = 0,
    until = 8640000000000000;
  function range(start, end) {
    from = Math.max(from, start.getTime());
    until = Math.min(until, end.getTime());
  }
  function onDay(value) {
    const [y, m, d] = value.split('-').map(Number);
    const start = new Date(y, m - 1, d);
    if (start.getFullYear() !== y || start.getMonth() !== m - 1 || start.getDate() !== d) {
      until = 0;
      return;
    }
    range(start, new Date(y, m - 1, d + 1));
  }
  if (filter === 'day' && day) onDay(day);
  const terms = [],
    speakers = [];
  for (const word of searchWords(input)) {
    if (word.date) onDay(word.text);
    else (word.speaker ? speakers : terms).push(word.text);
  }
  return { terms, speakers, from, until };
}
export const normalize = (value) =>
  String(value ?? '')
    .normalize('NFC')
    .toLowerCase()
    .trim();

export function searchFields(s) {
  const text = [],
    names = new Set(s.participants || []);
  for (const line of [...(s.segments || []), ...(s.cleaned?.segments || [])]) {
    if (line.speaker) names.add(line.speaker);
    if (line.text) text.push(line.text);
  }
  if (s.cleaned?.raw) text.push(s.cleaned.raw);
  return {
    heading: normalize([s.title, s.meetingCode].join('\n')),
    names: normalize([...names].join('\n')),
    summary: normalize(s.summary),
    transcript: normalize(text.join('\n'))
  };
}

export function grams(word) {
  const chars = Array.from(word);
  const size = Math.min(3, chars.length),
    tokens = [];
  for (let i = 0; size && i <= chars.length - size; i++) tokens.push(chars.slice(i, i + size).join(''));
  return tokens;
}

export function indexKeys(fields) {
  const keys = new Set();
  for (const value of Object.values(fields)) {
    for (const word of value.split(/\s+/u)) {
      const chars = Array.from(word);
      for (let i = 0; i < chars.length; i++) {
        let token = '';
        for (let j = i; j < Math.min(i + 3, chars.length); j++) {
          token += chars[j];
          keys.add(token);
        }
      }
    }
  }
  return [...keys];
}

export function matches(fields, query) {
  return (
    query.speakers.every((s) => fields.names.includes(s)) &&
    query.terms.every((term) => Object.values(fields).some((value) => value.includes(term)))
  );
}

// `text` folded the way the search folds it (NFC, lower case), with where each of its code
// units starts and ends in the original. `map` is null when the two line up, as they
// nearly always do.
const Segmenter = typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter() : null;
export function fold(text) {
  const lower = text.normalize('NFC').toLowerCase();
  if (lower.length === text.length && text.normalize('NFC') === text) return { text: lower, map: null };
  const starts = [],
    ends = [];
  let out = '';
  const add = (piece, start, end) => {
    out += piece;
    for (let i = 0; i < piece.length; i++) {
      starts.push(start);
      ends.push(end);
    }
  };
  // One character cluster at a time, so composing (e + ́ → é) stays inside one run of the original.
  if (Segmenter) for (const { segment, index } of Segmenter.segment(text)) add(segment.normalize('NFC').toLowerCase(), index, index + segment.length);
  else {
    let index = 0;
    for (const ch of text) {
      add(ch.normalize('NFC').toLowerCase(), index, index + ch.length);
      index += ch.length;
    }
  }
  return { text: out, map: { starts, ends } };
}

// A summary's Markdown (headings, list markers, bold) would only clutter an excerpt.
const plain = (value) =>
  String(value)
    .replace(/^\s*(?:#{1,6}\s+|[-*+]\s+|\d+[.)]\s+)/gm, '')
    .replace(/\*\*|__/g, '');

// The character cluster that holds `text[at]`: [start, end), so a cut never splits a letter from its marks.
function cluster(text, at) {
  if (!Segmenter) return [at, at];
  for (const { index, segment } of Segmenter.segment(text)) if (at < index + segment.length) return [index, index + segment.length];
  return [at, at];
}

// A little of `text` around [start, end): 30 characters before and 90 after, cut between
// phrases where the text has spaces, and never inside a character.
function around(text, start, end) {
  let from = Math.max(0, start - 30),
    to = Math.min(text.length, end + 90);
  if (from > 0) {
    const space = text.lastIndexOf(' ', start - 1);
    if (space >= from) from = space + 1;
    from = cluster(text, from)[0];
  }
  if (to < text.length) {
    const space = text.lastIndexOf(' ', to);
    if (space > end + 20) to = space;
    const [clusterStart, clusterEnd] = cluster(text, to);
    if (clusterStart < to) to = clusterEnd;
  }
  return (from ? '…' : '') + text.slice(from, to) + (to < text.length ? '…' : '');
}

export function excerpt(session, query) {
  for (const term of query.terms) {
    // Look in the folded text, then cut the original at the matching places: the raw text
    // can be another length (decomposed characters), which would cut beside the word.
    const sample = (label, value) => {
      const text = plain(value)
        .replace(/\s+/g, ' ')
        .trim();
      const f = fold(text);
      const at = f.text.indexOf(term);
      if (at < 0) return null;
      const start = f.map ? f.map.starts[at] : at;
      const end = f.map ? f.map.ends[at + term.length - 1] : at + term.length;
      return label + ' · ' + around(text, start, end);
    };
    const summary = sample('Summary', session.summary || '');
    if (summary) return summary;
    for (const lines of [session.segments, session.cleaned?.segments]) {
      for (const line of lines || []) {
        // Keep this self-contained: the bundled helper installer embeds this file alone.
        const t0 = Date.parse(session.startedAt);
        const end = Number(line.endMs) || 0;
        const hist = Number(line.historyAt) || 0;
        const clock = Number.isFinite(end) && end > 1e12 ? end : Number.isFinite(hist) && hist > 1e12 ? hist : 0;
        const offset = Number(line.startMs) || 0;
        const start = Number.isFinite(offset) && offset > 0 ? offset : clock && Number.isFinite(t0) ? Math.max(0, clock - t0) : 0;
        const sec = Number.isFinite(start) ? Math.floor(Math.max(0, start) / 1000) : 0;
        const hit = sample(
          (Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0') + ' ' + (line.speaker || '')).trim(),
          line.text
        );
        if (hit) return hit;
      }
    }
    const raw = sample('Transcript', session.cleaned?.raw || '');
    if (raw) return raw;
  }
  return '';
}
