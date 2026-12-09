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
  for (const m of input.matchAll(/(speaker:)?(?:"([^"]*)"|([^\s"]+))/gi)) {
    const word = normalize(m[2] ?? m[3]);
    if (!word) continue;
    if (!m[1] && /^\d{4}-\d\d-\d\d$/.test(word)) onDay(word);
    else (m[1] ? speakers : terms).push(word);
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

export function excerpt(session, query) {
  for (const term of query.terms) {
    const sample = (label, value) => {
      const pos = normalize(value).indexOf(term);
      return pos < 0
        ? null
        : label +
            ' · ' +
            String(value)
              .slice(Math.max(0, pos - 30), pos + 90)
              .replace(/\s+/g, ' ');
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
          Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0') + ' ' + (line.speaker || ''),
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
