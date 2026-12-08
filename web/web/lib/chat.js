// The meeting chat: messages typed in Google Meet's chat, kept apart from what was said.
// Pure functions shared by both builds (background scripts store, Past sessions and the
// exports read). A message: { key, sender, text, at (epoch ms), time (Meet's label) }.

export const CHAT_LIMITS = Object.freeze({ messages: 2000, text: 8000, sender: 120 });

const clip = (s, n) => String(s ?? '').replace(/\s+$/u, '').slice(0, n);
const tidy = (s) => String(s ?? '').replace(/\s+/gu, ' ').trim();
// a preview cut short by Meet ("Can we move the…") vs. the full message
const stem = (t) => tidy(t).replace(/(…|\.\.\.)$/u, '').trim();

// "10:05 AM", "10:05", "22:05" on the day the meeting started -> epoch ms, else null
export function parseTimeLabel(label, startedAt) {
  const m = /^(\d{1,2})[:.](\d{2})(?:\s*([AaPp])\.?\s*[Mm]\.?)?$/u.exec(tidy(label));
  const base = new Date(startedAt);
  if (!m || Number.isNaN(base.getTime())) return null;
  let h = Number(m[1]); const min = Number(m[2]);
  if (m[3]) { const pm = /p/i.test(m[3]); if (h === 12) h = pm ? 12 : 0; else if (pm) h += 12; }
  if (h > 23 || min > 59) return null;
  const d = new Date(base); d.setHours(h, min, 0, 0);
  // a meeting that crosses midnight: a label far before the start belongs to the next day
  if (d.getTime() < base.getTime() - 12 * 3600e3) d.setDate(d.getDate() + 1);
  return d.getTime();
}

// Add messages read from the page to what the session has. Same Meet message id, or the
// same sender + time + text, is one message; a cut-short preview is replaced by the full text.
export function mergeChat(existing = [], incoming = [], startedAt = null) {
  const out = existing.map((m) => ({ ...m }));
  for (const raw of incoming) {
    const sender = clip(tidy(raw?.sender) || 'Unknown', CHAT_LIMITS.sender);
    const text = clip(String(raw?.text ?? '').trim(), CHAT_LIMITS.text);
    if (!text) continue;
    const time = tidy(raw?.time).slice(0, 20);
    const seen = Number.isFinite(raw?.seenAt) ? raw.seenAt : Date.now();
    const key = raw?.id ? `id:${String(raw.id).slice(0, 200)}` : `${sender}|${time}|${tidy(text)}`;
    let hit = out.find((m) => m.key === key);
    if (!hit) {
      // the same message seen earlier as a preview (or later as one): same sender, one text starts the other
      const s = stem(text);
      hit = out.find((m) => m.sender === sender && (!time || !m.time || m.time === time)
        && s.length >= 8 && (stem(m.text).startsWith(s) || s.startsWith(stem(m.text))));
    }
    if (hit) {
      if (stem(text).length > stem(hit.text).length) hit.text = text;
      if (raw?.id && !hit.key.startsWith('id:')) hit.key = key;
      if (!hit.time && time) hit.time = time;
      continue;
    }
    const parsed = time ? parseTimeLabel(time, startedAt) : null;
    // a time label only has minutes: trust the moment we saw it when that is the same minute
    const at = parsed != null && Math.abs(parsed - seen) > 60e3 ? parsed : seen;
    out.push({ key, sender, text, time, at });
  }
  out.sort((a, b) => a.at - b.at);
  return out.slice(-CHAT_LIMITS.messages);
}

export const chatLine = (m) => `[chat] ${m.sender}: ${m.text}`;

// For the AI: the chat as its own block, under the transcript.
export function chatForPrompt(chat = []) {
  if (!chat.length) return '';
  return `\n\nChat messages typed in the meeting (not spoken):\n\n${chat.map((m) => `${m.sender}: ${m.text}`).join('\n')}`;
}

// Plain text: the chat on its own (chat.txt).
export function chatText(chat = []) {
  return chat.map((m) => `${m.time ? `[${m.time}] ` : ''}${m.sender}: ${m.text}`).join('\n');
}

// Transcript lines ({ line, startMs, endMs }) and chat in time order, or the chat after the
// transcript when the lines have no timing (a cleaned transcript).
export function withChat(lines, chat = [], startedAt = null, timed = true) {
  if (!chat.length) return lines.map((l) => l.line);
  if (!timed || !Number.isFinite(Date.parse(startedAt))) return [...lines.map((l) => l.line), '', ...chat.map(chatLine)];
  const t0 = Date.parse(startedAt);
  // caption lines carry the clock time they ended (endMs); audio lines an offset from the start
  const when = (l) => (l.endMs > 1e12 ? l.endMs : t0 + (l.startMs || 0));
  const all = [...lines.map((l, i) => ({ at: when(l), i, line: l.line })),
    ...chat.map((m, i) => ({ at: m.at, i: lines.length + i, line: chatLine(m) }))];
  return all.sort((a, b) => a.at - b.at || a.i - b.i).map((x) => x.line);
}
