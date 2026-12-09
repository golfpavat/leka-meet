import { searchFields, indexKeys, matches, grams } from './archive-search.js';

let opening;
function open() {
  if (!opening)
    opening = new Promise((resolve, reject) => {
      const req = indexedDB.open('ai-leka-library', 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        db.createObjectStore('meetings');
        const rows = db.createObjectStore('rows', { keyPath: 'id' });
        rows.createIndex('date', ['time', 'id']);
        rows.createIndex('terms', 'tokens', { multiEntry: true });
        rows.createIndex('running', 'running');
        db.createObjectStore('pending');
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => {
        opening = null;
        reject(req.error);
      };
    });
  return opening;
}
async function transaction(stores, mode, work) {
  const tx = (await open()).transaction(stores, mode);
  const result = work(tx);
  await new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onabort = tx.onerror = () => reject(tx.error);
  });
  return result?.result;
}
const read = (store, key) => transaction(store, 'readonly', (tx) => tx.objectStore(store).get(key));
export const localSession = (id) => read('meetings', id);
export const pendingItem = (id) => read('pending', id);
export const pendingCount = () =>
  transaction('pending', 'readonly', (tx) => tx.objectStore('pending').count());
export const pendingKeys = () =>
  transaction('pending', 'readonly', (tx) => tx.objectStore('pending').getAllKeys(null, 32));
export const runningIds = () =>
  transaction('rows', 'readonly', (tx) => tx.objectStore('rows').index('running').getAllKeys(1));

export async function writeSession(s, row, mode = 'put') {
  const fields = searchFields(s),
    time = Date.parse(s.startedAt) || 0;
  const record = {
    id: s.id,
    time,
    row,
    fields,
    tokens: indexKeys(fields).map((t) => [t, time, s.id]),
    running: ['cleaning', 'summarizing', 'transcribing', 'waiting-recording'].includes(s.post?.step) ? 1 : 0
  };
  await transaction(['meetings', 'rows', 'pending'], 'readwrite', (tx) => {
    tx.objectStore('meetings').put(s, s.id);
    tx.objectStore('rows').put(record);
    tx.objectStore('pending').put({ mode, rev: crypto.randomUUID() }, s.id);
  });
}
export async function eraseSession(id) {
  await transaction(['meetings', 'rows', 'pending'], 'readwrite', (tx) => {
    tx.objectStore('meetings').delete(id);
    tx.objectStore('rows').delete(id);
    tx.objectStore('pending').put({ mode: 'delete', rev: crypto.randomUUID() }, id);
  });
}
export async function acknowledge(id, rev) {
  await transaction('pending', 'readwrite', (tx) => {
    const store = tx.objectStore('pending'),
      read = store.get(id);
    read.onsuccess = () => {
      if (read.result?.rev === rev) store.delete(id);
    };
  });
}
export async function localPage(q, before, limit, onlyPending = false) {
  if (q.until <= q.from) return [];
  const word = [...q.terms, ...q.speakers]
    .flatMap((s) => s.split(/\s+/u))
    .sort((a, b) => b.length - a.length)[0];
  const prefix = word ? [grams(word)[0]] : [];
  const upper = before && before[0] < q.until ? [...prefix, ...before] : [...prefix, q.until, ''];
  if (upper[prefix.length] < q.from) return [];
  const range = IDBKeyRange.bound([...prefix, q.from, ''], upper, false, true);
  const found = [];
  await transaction(onlyPending ? ['rows', 'pending'] : ['rows'], 'readonly', (tx) => {
    const cursor = tx
      .objectStore('rows')
      .index(word ? 'terms' : 'date')
      .openCursor(range, 'prev');
    cursor.onsuccess = () => {
      const c = cursor.result;
      if (!c) return;
      if (!matches(c.value.fields, q)) {
        c.continue();
        return;
      }
      if (onlyPending) {
        const pending = tx.objectStore('pending').getKey(c.value.id);
        pending.onsuccess = () => {
          if (pending.result) found.push(c.value.row);
          if (found.length < limit) c.continue();
        };
      } else {
        found.push(c.value.row);
        if (found.length < limit) c.continue();
      }
    };
  });
  return found;
}
