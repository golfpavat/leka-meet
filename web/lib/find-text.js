// Where search words occur in text that a page shows as it was stored. The archive search
// (archive-search.js) matches NFC, lower-case text: findIn folds the same way and reports
// each hit as a range of the original text, so a page can highlight it without changing
// what it shows. No DOM here: both builds' Past sessions page and bun tests use it.
import { fold } from './archive-search.js';

// Every place one of `words` occurs in `text`, in order, as [start, end) in the original.
// Words that overlap each other make one hit; a word never overlaps itself.
export function findIn(text, words) {
  if (!text || !words.length) return [];
  const f = fold(text);
  const found = [];
  for (const word of words) {
    const w = fold(word).text;
    for (let at = w ? f.text.indexOf(w) : -1; at >= 0; at = f.text.indexOf(w, at + w.length)) {
      const end = at + w.length;
      found.push(f.map ? [f.map.starts[at], f.map.ends[end - 1]] : [at, end]);
    }
  }
  if (found.length < 2) return found;
  found.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const out = [];
  for (const [start, end] of found) {
    const last = out.at(-1);
    if (last && start < last[1]) last[1] = Math.max(last[1], end);
    else out.push([start, end]);
  }
  return out;
}
