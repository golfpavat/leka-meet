// Merge caption events into the session transcript. Pure functions; no chrome.*.

import { makeSegment, SOURCE } from './types.js';

const norm = (s) => (s || '').replace(/\s+/g, ' ').trim();

// Detect whether `next` is the same utterance as `prev`, possibly grown in place
// (Google Meet extends the last caption line as you speak).
function isGrowthOf(prev, next) {
  const a = norm(prev);
  const b = norm(next);
  if (!a || !b) return false;
  if (b === a) return true;
  if (b.startsWith(a)) return true;      // grew at the end
  if (a.startsWith(b)) return true;      // shrank (edit) — treat as same row
  // Meet sometimes re-lays-out the same sentence; tolerate suffix overlap
  const tail = a.slice(-Math.min(a.length, 24));
  return tail.length > 8 && b.startsWith(tail.slice(0, 8));
}

// Live captions store the clock time a line finished (endMs); audio transcription
// stores an offset from the start (startMs). Return elapsed ms for display/export.
export function segmentStartMs(segment, startedAt) {
  if (!segment) return 0;
  const start = Number(segment.startMs) || 0;
  if (Number.isFinite(start) && start > 0) return start;
  const end = Number(segment.endMs) || 0;
  const history = Number(segment.historyAt) || 0;
  const clock = Number.isFinite(end) && end > 1e12 ? end : Number.isFinite(history) && history > 1e12 ? history : 0;
  const t0 = Date.parse(startedAt);
  if (clock && Number.isFinite(t0)) return Math.max(0, clock - t0);
  return Number.isFinite(start) ? Math.max(0, start) : 0;
}

export function mergeCaptionEvent(session, event) {
  const segments = Array.isArray(session.segments) ? session.segments.slice() : [];
  const speaker = norm(event.speaker) || 'Unknown';
  const text = norm(event.text);
  const rowKey = event.rowKey || `${speaker}`;
  const provisionalId = `provisional:${rowKey}`;
  const participant = speaker !== 'Unknown' ? speaker : null;

  // drop any existing provisional for this row
  const pIdx = segments.findIndex((s) => s.provisional && s.rowKey === rowKey);
  if (pIdx >= 0) segments.splice(pIdx, 1);

  if (event.kind === 'provisional') {
    if (text) {
      segments.push({
        ...makeSegment({ speaker, text, source: SOURCE.MEET_CAPTIONS, provisional: true, startMs: event.startMs || 0, endMs: event.endMs || 0 }),
        id: provisionalId,
        rowKey,
      });
    }
    return { session: { ...session, segments }, participant };
  }

  // kind === 'final'
  if (!text) return { session: { ...session, segments }, participant };

  // A caption row already saved has grown or been corrected since (a pause mid-sentence,
  // or a slowed-down background tab): update that saved line instead of adding a piece again.
  if (event.stableRow && event.rowKey) {
    const at = segments.findIndex((s) => !s.provisional && s.rowKey === event.rowKey);
    if (at >= 0) {
      if (norm(segments[at].text) !== text) segments[at] = { ...segments[at], text, endMs: event.endMs || segments[at].endMs };
      return { session: { ...session, segments }, participant };
    }
  }

  // coalesce with a trailing final from the same speaker that this one extends,
  // but never duplicate an already-recorded identical line.
  const finals = segments.filter((s) => !s.provisional);
  const last = finals[finals.length - 1];
  const lastIndex = segments.length - 1 - [...segments].reverse().findIndex((s) => !s.provisional);

  if (last && last.speaker === speaker && !last.provisional) {
    // exact dup, unless both lines come from different, reliably tracked caption rows
    // (then it was really said twice, e.g. "Yes." … "Yes.")
    const twoRows = event.stableRow && last.rowKey && last.rowKey !== event.rowKey;
    if (norm(last.text) === text && !twoRows) {
      return { session: { ...session, segments }, participant };
    }
    if (isGrowthOf(last.text, text) && !(twoRows && norm(last.text) === text)) {
      // replace the trailing line with the grown version
      const replacement = { ...last, text, endMs: event.endMs || last.endMs, ...(event.stableRow ? { rowKey: event.rowKey } : {}) };
      const out = segments.slice();
      out[lastIndex] = replacement;
      return { session: { ...session, segments: out }, participant };
    }
  }

  // a caption line seen again (e.g. the caption box re-laid out): one of this speaker's
  // last few lines, word for word. Short lines ("Yes.") may really be said twice; keep those.
  if (text.split(' ').length >= 3 && finals.slice(-4).some((s) => s.speaker === speaker && norm(s.text) === text)) {
    return { session: { ...session, segments }, participant };
  }

  const seg = makeSegment({ speaker, text, source: SOURCE.MEET_CAPTIONS, startMs: event.startMs || 0, endMs: event.endMs || 0 });
  segments.push(event.stableRow ? { ...seg, rowKey: event.rowKey } : seg);
  return { session: { ...session, segments }, participant };
}
