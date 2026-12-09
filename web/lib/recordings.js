// Keep original audio separately from meeting text and search indexes.
import { audioInfo, libraryEnabled, libraryRead } from './library-port.js';
const STORE = 'wav',
  DIRTY = 'library-writes';
let opening;
function open() {
  if (!opening)
    opening = new Promise((resolve, reject) => {
      const req = indexedDB.open('leka-meet-recordings', 2);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
        const dirty = db.createObjectStore(DIRTY);
        const scan = req.transaction.objectStore(STORE).openKeyCursor();
        scan.onsuccess = () => {
          const c = scan.result;
          if (c) {
            dirty.put(crypto.randomUUID(), c.key);
            c.continue();
          }
        };
      };
      req.onsuccess = () => {
        req.result.onversionchange = () => {
          req.result.close();
          opening = null;
        };
        resolve(req.result);
      };
      req.onerror = () => {
        opening = null;
        reject(req.error);
      };
    });
  return opening;
}
async function run(stores, mode, fn) {
  const tx = (await open()).transaction(stores, mode),
    req = fn(tx);
  await new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
  return req?.result;
}
export function recordingBytes(rec) {
  return { bytes: rec?.audio ?? rec?.wav, mime: rec?.mime || 'audio/wav', ext: rec?.ext || 'wav' };
}
export async function putRecording(id, bytes, meta = {}) {
  if (!id || !bytes) throw Error('Session id and audio bytes required');
  const audio =
    bytes instanceof ArrayBuffer
      ? bytes
      : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const { mime, ext } = recordingBytes(meta);
  await run([STORE, DIRTY], 'readwrite', (tx) => {
    tx.objectStore(STORE).put(
      {
        audio,
        mime,
        ext,
        sampleRate: meta.sampleRate || 0,
        durationMs: meta.durationMs || 0,
        at: Date.now(),
        origin: meta.origin || 'recorder'
      },
      id
    );
    tx.objectStore(DIRTY).put(crypto.randomUUID(), id);
  });
  (globalThis.browser || chrome).runtime.sendMessage({ type: 'mt:library-wake' }).catch(() => {});
}
export const localRecording = (id) => run(STORE, 'readonly', (tx) => tx.objectStore(STORE).get(id));
export const pendingAudio = () => run(DIRTY, 'readonly', (tx) => tx.objectStore(DIRTY).getAllKeys(null, 1));
export const pendingAudioCount = () => run(DIRTY, 'readonly', (tx) => tx.objectStore(DIRTY).count());
export const audioRevision = (id) => run(DIRTY, 'readonly', (tx) => tx.objectStore(DIRTY).get(id));
export const ackAudio = (id, rev) =>
  run(DIRTY, 'readwrite', (tx) => {
    const store = tx.objectStore(DIRTY),
      req = store.get(id);
    req.onsuccess = () => {
      if (req.result === rev) store.delete(id);
    };
  });
export async function getRecording(id) {
  if (!id) return null;
  if (!await libraryEnabled() || await audioRevision(id)) return await localRecording(id) || null;
  try {
    const record = await audioInfo(id);
    return record ? { ...record.meta, audio: (await libraryRead(id,'audio',record)).buffer } : null;
  } catch(error) {
    const cached = await localRecording(id);
    if(cached) return cached;
    throw error;
  }
}
export async function hasRecording(id) {
  if (!id) return false;
  if(await libraryEnabled() && !await audioRevision(id)) {
    try {return !!await audioInfo(id);} catch { /* show cached audio while the helper is unavailable */ }
  }
  return !!await run(STORE,'readonly',tx=>tx.objectStore(STORE).count(id));
}
export async function deleteRecording(id) {
  if (id)
    await run([STORE, DIRTY], 'readwrite', (tx) => {
      tx.objectStore(STORE).delete(id);
      tx.objectStore(DIRTY).delete(id);
    });
}
