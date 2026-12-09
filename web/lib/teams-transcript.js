// Teams' history has meeting timestamps. Live captions have a local receipt time
// and a DOM row key. Keep the association on the saved segment across panel
// remounts and extension-worker restarts.
import { makeSegment, SOURCE } from './types.js';

const compareText = value => String(value || '').normalize('NFKC').toLowerCase().replace(/[\s\p{P}\u200b]+/gu, '');

export function splitTeamsLabel(line, names) {
  if (line.speaker !== 'Unknown') return line;
  const name = [...names].filter(n => n && n !== 'Unknown').sort((a,b) => b.length - a.length).find(n => {
    if (!line.text.startsWith(n) || n.length >= line.text.length) return false;
    const last = n.slice(-1), next = line.text.slice(n.length, n.length + 1);
    return !(/[a-z]/i.test(last) && /[a-z]/i.test(next)) && !(/\d/.test(last) && /\d/.test(next));
  });
  const text = name && line.text.slice(name.length).replace(/^\s*[:：]?\s*/u, '');
  return text ? { ...line, speaker: name, text } : line;
}

function historyTime(stamp, now) {
  if (/^\d{4}-\d\d-\d\dT/.test(stamp)) return Date.parse(stamp) || 0;
  const match = /^(\d{1,2})[:.](\d\d)(?::(\d\d))?\s*([ap])?\.?m?\.?$/i.exec(stamp);
  if (!match) return 0;
  let hour = Number(match[1]);
  if (match[4]) hour = hour % 12 + (match[4].toLowerCase() === 'p' ? 12 : 0);
  const date = new Date(now);
  date.setHours(hour, Number(match[2]), Number(match[3] || 0), 0);
  if (date.getTime() > now + 60000) date.setDate(date.getDate() - 1);
  return date.getTime();
}

// Older readers sometimes included the speaker label in an Unknown utterance.
// Repair it only when the transcript supplies the corresponding spoken text.
function spokenPart(segment, row) {
  const words = compareText(segment.text);
  if (compareText(segment.speaker) === compareText(row.speaker)) return words;
  if (segment.speaker !== 'Unknown') return null;
  const name = compareText(row.speaker);
  if (name && words.startsWith(name) && words !== compareText(row.text)) return words.slice(name.length);
  return words;
}

function matchLive(segments, row, at, from) {
  const wanted = compareText(row.text);
  for (let i = from; i < segments.length; i++) {
    const first = segments[i];
    if (first.historyKey || (at && wanted.length < 12 && Math.abs(first.at - at) > 120000)) continue;
    let combined = '';
    for (let j = i; j < segments.length && !segments[j].historyKey; j++) {
      const part = spokenPart(segments[j], row);
      if (!part) break;
      combined += part;
      if (combined === wanted) return [i, j - i + 1];
      if (!wanted.startsWith(combined)) break;
    }
  }
  return null;
}

// A single live caption can cover multiple consecutive history paragraphs.
function splitLiveTurn(segments, rows, i, cursor) {
  const row = rows[i];
  for (let j = cursor; j < segments.length; j++) {
    const segment = segments[j];
    if (segment.historyKey) continue;
    const words = spokenPart(segment, row);
    if (!words) continue;
    let combined = compareText(row.text);
    for (let k = i + 1; k < rows.length && rows[k].speaker === row.speaker && words.startsWith(combined); k++) {
      combined += compareText(rows[k].text);
      if (combined !== words) continue;
      const pieces = rows.slice(i, k + 1).map((r, n) => ({
        ...segment, id: n ? crypto.randomUUID() : segment.id, text: r.text, speaker: r.speaker, provisional: false,
      }));
      segments.splice(j, 1, ...pieces);
      return;
    }
  }
}

export function mergeTeamsHistory(session, rows, now = Date.now()) {
  if (session.source !== SOURCE.MEET_CAPTIONS) return session;
  const segments = session.segments.slice();
  const participants = new Set(session.participants);
  const incomingKeys = new Set(rows.map(row => row.key));
  let cursor = 0;
  let changed = false;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (!row.key || !row.speaker || !compareText(row.text)) continue;
    const at = historyTime(row.stamp, now);
    let existing = segments.findIndex(s => s.historyKey === row.key);
    // Without a Teams entry ID, a growing line's content-based key changes.
    if (existing < 0 && at) existing = segments.findIndex((s, index) => index >= cursor && s.historyKey &&
      !incomingKeys.has(s.historyKey) && s.historyAt === at && s.speaker === row.speaker &&
      compareText(row.text).startsWith(compareText(s.historyText)));
    if (existing >= 0) {
      // Overlapping windows of a virtual list reveal the order of rows with
      // identical timestamps, even when its last page was captured first.
      if (existing < cursor) {
        const [saved] = segments.splice(existing, 1);
        existing = cursor - 1;
        segments.splice(existing, 0, saved);
        changed = true;
      }
      cursor = existing + 1;
      const s = segments[existing];
      if (s.historyKey === row.key && s.historyText === row.text && s.speaker === row.speaker) continue;
      segments[existing] = { ...s, historyKey: row.key, historyText: row.text, text: row.text, speaker: row.speaker };
    } else {
      let match = matchLive(segments, row, at, cursor);
      if (!match && rows[i + 1]?.speaker === row.speaker) {
        splitLiveTurn(segments, rows, i, cursor);
        match = matchLive(segments, row, at, cursor);
      }
      if (match) {
        const [pos, count] = match;
        const live = segments.slice(pos, pos + count);
        const keys = live.map(s => s.rowKey).filter(Boolean);
        segments.splice(pos, count, { ...live[0], speaker: row.speaker, text: row.text, provisional: false,
          historyKey: row.key, historyText: row.text, historyAt: at, liveKeys: keys });
        // A final caption can have a pending edit with the same live row key.
        for (let k = segments.length - 1; k > pos; k--) {
          if (segments[k].provisional && keys.includes(segments[k].rowKey)) segments.splice(k, 1);
        }
        cursor = pos + 1;
      } else {
        // Insert a gap before its next known neighbour. This preserves ordering
        // even when several history entries share a minute-resolution timestamp.
        let pos = segments.findIndex((s, j) => j >= cursor && at && (s.historyAt || s.at) > at + 59999);
        if (pos < 0) pos = segments.length;
        if (cursor < pos) {
          // Use the next matching live or previously imported history row as
          // the upper bound when local receipt times are less precise.
          for (const next of rows.slice(i + 1)) {
            const anchor = segments.findIndex((s, j) => j >= cursor && (s.historyKey === next.key ||
              (!s.historyKey && spokenPart(s, next) === compareText(next.text))));
            if (anchor >= 0) { pos = Math.min(pos, anchor); break; }
          }
        }
        const offset = Math.max(0, at - Date.parse(session.startedAt)) || 0;
        const seg = makeSegment({ speaker: row.speaker, text: row.text, startMs: offset, endMs: offset });
        segments.splice(pos, 0, { ...seg, at: at || now, historyAt: at, historyKey: row.key, historyText: row.text });
        cursor = pos + 1;
      }
    }
    if (row.speaker !== 'Unknown') participants.add(row.speaker);
    changed = true;
  }
  return changed ? { ...session, segments: segments.map(line => splitTeamsLabel(line, participants)), participants: [...participants] } : session;
}

// A live row may reappear after the user switches back from the transcript.
// Claim a matching history occurrence once; a later repetition has its own key.
export function matchHistoryForLive(session, event, now = Date.now()) {
  const rows = session.segments;
  const linkedRows = rows.filter(s => s.historyKey && (s.rowKey === event.rowKey || s.liveKeys?.includes(event.rowKey)));
  if (linkedRows.length > 1) return session;
  const linked = linkedRows[0];
  if (linked) {
    // Live captions may still grow after the corresponding history row arrived.
    if (event.kind === 'final' && compareText(event.text).startsWith(compareText(linked.text)) && event.text !== linked.text) {
      return { ...session, segments: rows.map(s => s === linked ? { ...s, text: event.text } : s) };
    }
    return session;
  }
  if (!event.replay && !event.historyOpen) return null;
  const at = rows.findIndex(s => s.historyKey && (event.replay ? s.liveReplay !== event.replay : !s.liveKeys?.length) &&
    (event.replay || Math.abs(now - (s.historyAt || s.at)) < 120000) && spokenPart(event, s) === compareText(s.text));
  if (at < 0) return null;
  const matched = rows[at];
  const segments = rows.filter(s => !(s.provisional && s.rowKey === event.rowKey))
    .map(s => s === matched ? { ...s, liveKeys: [...(s.liveKeys || []), event.rowKey], liveReplay: event.replay } : s);
  return { ...session, segments };
}
