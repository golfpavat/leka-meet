// Recorded audio, kept per session in IndexedDB (not chrome.storage) so the
// session archive stays small and past meetings can be transcribed later.
// Shared by the service worker and extension pages (same origin, same DB).
//   DB 'leka-meet-recordings' / store 'wav': key = session id,
//   value = { audio: ArrayBuffer, mime, ext, sampleRate, durationMs, at, origin }
// origin: 'recorder' (captured by the extension) | 'file' (loaded from disk by the user).

const DB = 'leka-meet-recordings';
const STORE = 'wav';
export const KEEP_RECORDINGS = 10; // newest sessions that keep their audio; older audio is pruned

function open() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE); };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function run(mode, fn) {
  const db = await open();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const req = fn(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(req?.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
    });
  } finally { db.close(); }
}

export function recordingBytes(rec) {
  return { bytes: rec?.audio ?? rec?.wav, mime: rec?.mime || 'audio/wav', ext: rec?.ext || 'wav' };
}

export async function putRecording(sessionId, bytes, meta = {}) {
  if (!sessionId || !bytes) throw new Error('putRecording: session id and audio bytes required');
  const audio = bytes instanceof ArrayBuffer ? bytes : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const { mime, ext } = recordingBytes(meta);
  await run('readwrite', (s) => s.put({ audio, mime, ext, sampleRate: meta.sampleRate || 0, durationMs: meta.durationMs || 0, at: Date.now(), origin: meta.origin || 'recorder' }, sessionId));
}

export async function getRecording(sessionId) {
  if (!sessionId) return null;
  return (await run('readonly', (s) => s.get(sessionId))) || null;
}

export async function hasRecording(sessionId) {
  if (!sessionId) return false;
  return (await run('readonly', (s) => s.count(sessionId))) > 0;
}

export async function deleteRecording(sessionId) {
  if (!sessionId) return;
  await run('readwrite', (s) => s.delete(sessionId));
}

export async function recordingIds() {
  return (await run('readonly', (s) => s.getAllKeys())) || [];
}

// Delete every stored recording whose session id is not in keepIds.
export async function pruneRecordings(keepIds) {
  const keep = new Set(keepIds);
  const drop = (await recordingIds()).filter((id) => !keep.has(id));
  for (const id of drop) await deleteRecording(id);
  return drop;
}
