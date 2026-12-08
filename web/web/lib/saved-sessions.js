// Past sessions read back from the output folder. Each saved meeting folder holds
// the marker (.leka-meet.json, or leka-meet.json from Firefox downloads) and
// transcript.json (the whole session). After a reinstall the browser's own copy is
// gone, but these files are not, so Past sessions can be filled again from them.
// Shared by web/ and web-firefox/ (keep byte-identical).

import { DATA_APP_ID, APP_FILE } from './brand.js';

export const MARKER_FILES = ['.leka-meet.json', 'leka-meet.json'];
export const SESSION_JSON = 'transcript.json';
const MAX_BYTES = 20 * 1024 * 1024; // a transcript.json larger than this is not ours

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v, max = 400) => (typeof v === 'string' ? v.slice(0, max) : undefined);
const parse = (text) => { try { return JSON.parse(text); } catch { return null; } };

// One saved folder -> a session for the archive, or null when the files aren't ours.
// markerText may be null (older saves); when present it must name the same session.
export function readSavedSession(jsonText, markerText, folder) {
  if (typeof jsonText !== 'string' || jsonText.length > MAX_BYTES) return null;
  const s = parse(jsonText);
  if (!isObj(s) || typeof s.id !== 'string' || !/^[\w.:-]{1,100}$/.test(s.id)) return null;
  if (!Array.isArray(s.segments) && !Array.isArray(s.chat)) return null;
  if (markerText != null) {
    const m = parse(markerText);
    if (!isObj(m) || m.app !== DATA_APP_ID || (m.sessionId && m.sessionId !== s.id)) return null;
  }
  const out = { ...s };
  delete out.captionState; delete out.captionSpeakerHints;
  if (isObj(out.recording)) { const { wavBase64, ...meta } = out.recording; out.recording = meta; }
  out.segments = Array.isArray(s.segments) ? s.segments.filter((x) => isObj(x) && typeof x.text === 'string') : [];
  if (Array.isArray(s.chat)) out.chat = s.chat.filter((x) => isObj(x) && typeof x.text === 'string');
  out.status = 'stopped'; // never recording: it is a past meeting
  if (!isObj(out.post) || !['done', 'error'].includes(out.post.step)) delete out.post; // nothing is running for it now
  out.title = str(s.title); out.meetingCode = str(s.meetingCode, 40);
  if (!str(s.startedAt) || Number.isNaN(Date.parse(s.startedAt))) return null;
  const name = str(folder, 120);
  if (name) out.savedFolder = name;
  out.importedAt = new Date().toISOString();
  return out;
}

// Adds sessions the archive doesn't hold yet (matched by id); newest first, capped.
export function mergeIntoArchive(archive, sessions, max) {
  const have = new Set(archive.map((x) => x.id));
  const fresh = [];
  for (const s of sessions) if (s && !have.has(s.id)) { have.add(s.id); fresh.push(s); }
  if (!fresh.length) return { archive, added: 0 };
  const time = (x) => Date.parse(x.startedAt) || 0;
  const merged = [...archive, ...fresh].sort((a, b) => time(b) - time(a)).slice(0, max);
  const kept = new Set(merged.map((x) => x.id));
  return { archive: merged, added: fresh.filter((x) => kept.has(x.id)).length };
}

// Reads every saved meeting under a folder the user picked with <input webkitdirectory>.
// files: the input's FileList. Only the marker and transcript.json of each subfolder are read.
export async function sessionsFromFiles(files) {
  const byFolder = new Map();
  for (const f of files) {
    const parts = (f.webkitRelativePath || f.name).split('/');
    const name = parts.pop(); const folder = parts.join('/');
    if (name !== SESSION_JSON && !MARKER_FILES.includes(name)) continue;
    const entry = byFolder.get(folder) || {}; entry[name === SESSION_JSON ? 'json' : 'marker'] = f; byFolder.set(folder, entry);
  }
  const out = [];
  for (const [folder, { json, marker }] of byFolder) {
    if (!json || !marker || json.size > MAX_BYTES) continue; // only folders this extension marked as its own
    const s = readSavedSession(await json.text(), await marker.text(), folder.split('/').pop());
    if (s) out.push(s);
  }
  return out;
}

// Same, from a folder handle (Chrome's saved output folder). Needs read permission already.
export async function sessionsFromDirectory(dir) {
  const out = [];
  for await (const [folder, sub] of dir.entries()) {
    if (sub.kind !== 'directory') continue;
    let marker = null;
    for (const name of MARKER_FILES) { try { marker = await (await sub.getFileHandle(name)).getFile(); break; } catch { /* next */ } }
    if (!marker) continue;
    let json;
    try { json = await (await sub.getFileHandle(SESSION_JSON)).getFile(); } catch { continue; }
    if (json.size > MAX_BYTES) continue;
    const s = readSavedSession(await json.text(), await marker.text(), folder);
    if (s) out.push(s);
  }
  return out;
}

// Meetings from .json files: a backup made with "Export all" ({ app, sessions: [...] }),
// a single meeting's transcript.json, or a JSON download of one meeting.
export async function sessionsFromJsonFiles(files) {
  const out = [];
  for (const f of files) {
    if (f.size > MAX_BYTES * 10) continue;
    const data = parse(await f.text());
    const list = Array.isArray(data) ? data : Array.isArray(data?.sessions) ? data.sessions : [data];
    for (const s of list) {
      const one = readSavedSession(JSON.stringify(s), null, isObj(s) ? s.savedFolder : undefined);
      if (one) out.push(one);
    }
  }
  return out;
}

// The "Export all" backup: every meeting in one file (recordings stay out; they are audio).
export function backupFile(sessions, now = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  const day = `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}`;
  return {
    filename: `${APP_FILE}_sessions_${day}.json`,
    text: JSON.stringify({ app: DATA_APP_ID, kind: 'sessions-backup', exportedAt: now.toISOString(), sessions }, null, 2),
  };
}
