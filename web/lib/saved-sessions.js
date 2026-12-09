// Past sessions read back from the output folder. Each saved meeting folder holds
// the marker (.leka-meet.json, or leka-meet.json from Firefox downloads) and
// transcript.json (the whole session). After a reinstall the browser's own copy is
// gone, but these files are not, so Past sessions can be filled again from them.
// Shared by web/ and web-firefox/ (keep byte-identical).

import { DATA_APP_ID } from './brand.js';

export const MARKER_FILES = ['.leka-meet.json', 'leka-meet.json'];
export const SESSION_JSON = 'transcript.json';

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v, max = 400) => (typeof v === 'string' ? v.slice(0, max) : undefined);
const parse = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

// One saved folder -> a session for the archive, or null when the files aren't ours.
// markerText may be null (older saves); when present it must name the same session.
export function readSavedSession(jsonText, markerText, folder) {
  if (typeof jsonText !== 'string') return null;
  const s = parse(jsonText);
  if (!isObj(s) || typeof s.id !== 'string' || !/^[\w.:-]{1,100}$/.test(s.id)) return null;
  if (!Array.isArray(s.segments) && !Array.isArray(s.chat)) return null;
  if (markerText != null) {
    const m = parse(markerText);
    if (!isObj(m) || m.app !== DATA_APP_ID || (m.sessionId && m.sessionId !== s.id)) return null;
  }
  const out = { ...s };
  delete out.captionState;
  delete out.captionSpeakerHints;
  if (isObj(out.recording)) {
    const { wavBase64, ...meta } = out.recording;
    out.recording = meta;
  }
  out.segments = Array.isArray(s.segments)
    ? s.segments.filter((x) => isObj(x) && typeof x.text === 'string')
    : [];
  if (Array.isArray(s.chat)) out.chat = s.chat.filter((x) => isObj(x) && typeof x.text === 'string');
  out.status = 'stopped'; // never recording: it is a past meeting
  if (!isObj(out.post) || !['done', 'error'].includes(out.post.step)) delete out.post; // nothing is running for it now
  out.title = str(s.title);
  out.meetingCode = str(s.meetingCode, 40);
  if (!str(s.startedAt) || Number.isNaN(Date.parse(s.startedAt))) return null;
  const name = str(folder, 120);
  if (name) out.savedFolder = name;
  out.importedAt = new Date().toISOString();
  return out;
}

// Reads every saved meeting under a folder the user picked with <input webkitdirectory>.
// files: the input's FileList. Only the marker and transcript.json of each subfolder are read.
export async function* sessionsFromFiles(files, onAudio) {
  const byFolder = new Map();
  for (const f of files) {
    const parts = (f.webkitRelativePath || f.name).split('/');
    const name = parts.pop();
    const folder = parts.join('/');
    const audio = /^recording\.(wav|webm|ogg)$/.test(name);
    if (name !== SESSION_JSON && !MARKER_FILES.includes(name) && !audio) continue;
    const entry = byFolder.get(folder) || {};
    entry[audio ? 'audio' : name === SESSION_JSON ? 'json' : 'marker'] = f;
    byFolder.set(folder, entry);
  }
  for (const [folder, { json, marker, audio }] of byFolder) {
    if (!json || !marker) continue; // only folders this extension marked as its own
    const s = readSavedSession(await json.text(), await marker.text(), folder.split('/').pop());
    if (s) {
      yield s;
      if (audio && onAudio) await onAudio(s, audio);
    }
  }
}

// Same, from a folder handle (Chrome's saved output folder). Needs read permission already.
export async function* sessionsFromDirectory(dir, onAudio) {
  for await (const [folder, sub] of dir.entries()) {
    if (sub.kind !== 'directory') continue;
    let marker = null;
    for (const name of MARKER_FILES) {
      try {
        marker = await (await sub.getFileHandle(name)).getFile();
        break;
      } catch {
        /* next */
      }
    }
    if (!marker) continue;
    let json;
    try {
      json = await (await sub.getFileHandle(SESSION_JSON)).getFile();
    } catch {
      continue;
    }

    const s = readSavedSession(await json.text(), await marker.text(), folder);
    if (s) {
      yield s;
      if (onAudio)
        for (const filename of ['recording.wav', 'recording.webm', 'recording.ogg']) {
          let file;
          try {
            file = await (await sub.getFileHandle(filename)).getFile();
          } catch (e) {
            if (e.name === 'NotFoundError') continue;
            throw e;
          }
          await onAudio(s, file);
          break;
        }
    }
  }
}

// Meetings from .json files: a backup made with "Export all" ({ app, sessions: [...] }),
// a single meeting's transcript.json, or a JSON download of one meeting.
export async function* sessionsFromJsonFiles(files) {
  for (const f of files) {
    const data = parse(await f.text());
    const list = Array.isArray(data) ? data : Array.isArray(data?.sessions) ? data.sessions : [data];
    for (const s of list) {
      const one = readSavedSession(JSON.stringify(s), null, isObj(s) ? s.savedFolder : undefined);
      if (one) yield one;
    }
  }
}
