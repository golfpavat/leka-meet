// Past sessions: the words searched for in the list, highlighted in the open meeting and
// counted in a bar that steps through them. Where the browser has the CSS Custom Highlight
// API the hits are painted ranges; older Firefox gets <mark> elements instead.
import { findIn } from '../lib/find-text.js';

const $ = (id) => document.getElementById(id);
const custom = typeof Highlight === 'function' && !!CSS.highlights;
const VIEWS = [['summary', 'Summary'], ['cleaned', 'Cleaned transcript'], ['transcript', 'Transcript'], ['chat', 'Chat']];
const node = (tag, text, className) => {
  const n = document.createElement(tag);
  if (text != null) n.textContent = text;
  if (className) n.className = className;
  return n;
};

export function createFindBar({ onView } = {}) {
  const bar = $('find-bar'),
    chips = $('find-terms'),
    count = $('find-count'),
    elsewhere = $('find-away');
  const stepper = [$('find-prev'), $('find-next')];
  const divider = $('find-divider');
  const all = custom ? new Highlight() : null;
  const current = custom ? new Highlight() : null;
  if (custom) {
    current.priority = 10; // the current hit paints over the others
    CSS.highlights.set('search-hit', all);
    CSS.highlights.set('search-current', current);
  }
  let shown = null, // { query, key, roots }: what is highlighted in the meeting now
    dismissed = '', // the query whose highlighting the user closed
    hits = [], // what paints each hit in the meeting, in reading order: a Range or a <mark>
    listed = [], // same in the session list
    away = [], // buttons that open a view where the words are, when this view has none
    active = -1, // index in hits of the current one; -1 while none is in view
    jump = false; // show the first hit at the next update (the user asked for another view)

  // Highlights `words` in the text under `root` (and `names` in the speaker labels, where
  // `isLabel` recognises them) and returns what paints each hit.
  function paint(root, words, names, isLabel) {
    const found = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let text = walker.nextNode(); text; text = walker.nextNode()) {
      const ranges = findIn(text.data, names && isLabel(text) ? words.concat(names) : words);
      if (ranges.length) found.push({ text, ranges });
    }
    if (custom)
      return found.flatMap(({ text, ranges }) =>
        ranges.map(([start, end]) => {
          const range = new Range();
          range.setStart(text, start);
          range.setEnd(text, end);
          return range;
        })
      );
    return found.flatMap(({ text, ranges }) => {
      const marks = [],
        fragment = document.createDocumentFragment();
      let at = 0;
      for (const [start, end] of ranges) {
        if (start > at) fragment.append(text.data.slice(at, start));
        marks.push(fragment.appendChild(node('mark', text.data.slice(start, end), 'search-hit')));
        at = end;
      }
      if (at < text.data.length) fragment.append(text.data.slice(at));
      text.replaceWith(fragment);
      return marks;
    });
  }
  // <mark> path: the text as it was, ready to be painted again.
  function unmark(root) {
    for (const mark of root.querySelectorAll('mark.search-hit')) {
      const parent = mark.parentNode;
      mark.replaceWith(mark.textContent);
      parent.normalize();
    }
  }
  function refresh() {
    if (!all) return;
    all.clear();
    for (const hit of [...listed, ...hits]) all.add(hit);
  }
  // Midway down the window, clear of the bar, which stays at the top.
  function reveal(i) {
    const r = hits[i].getBoundingClientRect();
    const box = bar.getBoundingClientRect();
    const sticky = parseFloat(getComputedStyle(bar).top) || 0;
    const under = box.top <= sticky + 1 ? box.bottom + 8 : 0; // the bar covers the top of the window once it sticks
    if (r.height > 0 && r.top >= under && r.bottom <= innerHeight) return; // already in view: let the page stay still
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    window.scrollTo({ top: Math.max(0, r.top + r.height / 2 + scrollY - innerHeight / 2), behavior: reduce ? 'auto' : 'smooth' });
  }
  const inView = (hit) => {
    const r = hit.getBoundingClientRect();
    return r.height > 0 && r.top >= 0 && r.bottom <= innerHeight;
  };

  // Paints hit `i` as the current one and counts them; -1 when none is current.
  function setActive(i, show) {
    if (custom) {
      current.clear();
      if (i >= 0) current.add(hits[i]);
    } else if (hits.length) {
      hits[active]?.classList.remove('current');
      hits[i]?.classList.add('current');
    }
    active = i;
    count.replaceChildren();
    if (i >= 0) count.append(node('span', 'Match ', 'visually-hidden'), `${i + 1} of ${hits.length}`);
    else if (hits.length) count.append(`${hits.length} match${hits.length === 1 ? '' : 'es'}`);
    if (i >= 0 && show) reveal(i);
  }
  function clear() {
    if (!custom && shown) for (const root of shown.roots) unmark(root);
    hits = [];
    away = [];
    active = -1;
    shown = null;
    refresh();
    current?.clear();
    bar.hidden = true;
  }

  // When the open view has none of the words: buttons that open the other views of this meeting
  // that have some, each saying how many.
  function otherViews(session, view, { terms, speakers }) {
    const countIn = (texts, words) => texts.reduce((n, text) => n + findIn(text, words).length, 0);
    const speech = (lines) => lines.map((line) => line.text || '');
    const names = (lines) => lines.map((line) => line.speaker || line.sender || 'Unknown');
    const withNames = speakers.concat(terms);
    const cleaned = session.cleaned?.segments?.length ? [session.cleaned.segments] : [];
    const views = [
      ['summary', 'Summary', countIn([session.summary || ''], terms), 0],
      [
        'cleaned',
        'Cleaned transcript',
        countIn(cleaned.length ? speech(cleaned[0]) : [session.cleaned?.raw || ''], terms),
        countIn(cleaned.length ? names(cleaned[0]) : [], withNames),
      ],
      ['transcript', 'Transcript', countIn(speech(session.segments || []), terms), countIn(names(session.segments || []), withNames)],
      [
        'chat',
        'Chat',
        session.chat?.length ? countIn(session.chat.map((m) => m.text || ''), terms) : 0,
        session.chat?.length ? countIn(names(session.chat), withNames) : 0,
      ],
    ];
    return views
      .filter(([id, , said, named]) => id !== view && said + named)
      .map(([id, name, said, named]) => {
        const button = node('button', `${said + named} in ${name}`, 'secondary small');
        button.type = 'button';
        button.addEventListener('click', () => {
          jump = true;
          onView?.(id);
        });
        return button;
      });
  }

  // `words` is what the search box asks for ({ terms, speakers, chips }); `roots` hold the
  // meeting's text, or are null while it is edited. `key` changes whenever that text does.
  function update({ query, key, roots, words, session, view }) {
    if (shown && shown.key === key && shown.query === query) return;
    clear();
    if (!words || !roots || query === dismissed) return;
    shown = { query, key, roots };
    // speaker:"Name" matches the name at the start of a transcript or chat line, not what was said
    const lines = view !== 'summary';
    const isLabel = (text) => lines && text.parentElement?.tagName === 'STRONG' && text.parentElement.parentElement?.tagName === 'P';
    for (const root of roots) hits.push(...paint(root, words.terms, words.speakers, isLabel));
    refresh();
    chips.replaceChildren(
      ...words.chips.map((text) => {
        const chip = node('span', text, 'find-term');
        chip.title = text;
        return chip;
      })
    );
    // A hit already in view is the current one, so "next" never skips one that was never seen.
    const show = jump;
    away = hits.length ? [] : otherViews(session, view, words);
    jump = false;
    if (!hits.length && !away.length) return clear(); // the words are nowhere in what this meeting shows
    bar.hidden = false;
    elsewhere.hidden = hits.length > 0;
    for (const b of [...stepper, divider]) b.hidden = !hits.length;
    if (!hits.length) elsewhere.replaceChildren(node('span', `Not in ${VIEWS.find(([id]) => id === view)?.[1] || 'this view'}.`), ...away);
    setActive(show ? 0 : hits.findIndex(inView), show);
  }

  // Next or previous hit, wrapping around; with no hit in this view, it opens a view that has
  // some. False when there is nothing to step through.
  function step(direction) {
    if (!hits.length) {
      if (!away.length) return false;
      away[direction > 0 ? 0 : away.length - 1].click();
      return true;
    }
    setActive(active < 0 ? (direction > 0 ? 0 : hits.length - 1) : (active + direction + hits.length) % hits.length, true);
    return true;
  }

  // The list draws its rows again on every search: paint their hits again, in one go and once
  // the rows are in the page (Firefox drops ranges made in nodes that are inserted after it).
  function inList(parts, words) {
    const every = words ? words.terms.concat(words.speakers) : [];
    listed = words ? parts.filter(Boolean).flatMap((part) => paint(part, every, null, null)) : [];
    refresh();
  }
  return { update, step, inList, isDismissed: (query) => query === dismissed, dismiss: (query) => { dismissed = query; clear(); } };
}
