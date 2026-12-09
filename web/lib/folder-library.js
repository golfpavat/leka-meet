// The browser grants a directory handle, not its native path. Stream closed SQLite
// snapshots through that handle so the folder can be on any mounted volume.
import { folderRequest, importFolderFile, exportFolderFile } from './library-port.js';

async function handles(mode, use) {
  const db = await new Promise((resolve, reject) => {
    const req = indexedDB.open('leka-meet', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('handles');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  try {
    const tx = db.transaction('handles', mode);
    const req = use(tx.objectStore('handles'));
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onabort = tx.onerror = () => reject(tx.error);
    });
    return req.result;
  } finally {
    db.close();
  }
}
const get = (key) => handles('readonly', (store) => store.get(key));
const save = (record) => handles('readwrite', (store) => store.put(record, 'folderLibraryCheckpoint'));
const filename = 'meetings.sqlite';

async function inspect(dir) {
  for (const suffix of ['-wal', '-journal']) {
    try {
      const sidecar = await (await dir.getFileHandle(filename + suffix)).getFile();
      if (sidecar.size) throw Error('Close the SQLite writer and let the folder finish syncing.');
    } catch (e) {
      if (e.name !== 'NotFoundError') throw e;
    }
  }
  try {
    const handle = await dir.getFileHandle(filename);
    const file = await handle.getFile();
    const head = new Uint8Array(await file.slice(0, 100).arrayBuffer());
    const cookie = head.length === 100 ? new DataView(head.buffer).getUint32(60) : null;
    const stamp = [file.size, file.lastModified, ...head.slice(24, 28), cookie].join('-');
    return { handle, file, stamp, cookie };
  } catch (e) {
    if (e.name === 'NotFoundError') return { stamp: null };
    throw e;
  }
}

async function syncDirectory(dir, prepare, notify, working) {
  if ((await dir.queryPermission({ mode: 'readwrite' })) !== 'granted')
    throw Error('Allow access to the auto-save folder to sync meetings.sqlite.');
  let previous = await get('folderLibraryCheckpoint');
  if (previous && !(await dir.isSameEntry(previous.dir))) previous = null;
  await prepare();
  const { generation, identity } = await folderRequest({ action: 'folder-generation' });
  const current = await inspect(dir);
  if (
    previous?.identity === identity &&
    current.stamp === previous.stamp &&
    generation === previous.generation
  )
    return;
  await working();
  if (!current.file && previous?.stamp)
    throw Error('Waiting for meetings.sqlite to return. Check that the folder is mounted and synced.');
  if (current.file && (current.stamp !== previous?.stamp || previous?.identity !== identity)) {
    // Empty files can be left behind by a failed first createWritable().
    if (current.file.size || !previous?.creating) {
      const merged = await importFolderFile(current.file);
      if (merged.imported) notify();
      if (!merged.differs) {
        await save({ dir, identity, stamp: current.stamp, generation: merged.generation });
        return;
      }
    }
  }
  if (!current.handle) await save({ dir, creating: true });
  const handle = current.handle || (await dir.getFileHandle(filename, { create: true }));
  const baseline = current.handle ? current.stamp : (await inspect(dir)).stamp;
  if (!current.handle && (await handle.getFile()).size)
    throw Error('A synced library just arrived. Retrying shortly.');
  const writer = await handle.createWritable({ mode: 'exclusive' });
  try {
    const exported = await exportFolderFile(writer);
    if ((await inspect(dir)).stamp !== baseline || !(await dir.isSameEntry(await get('saveDir'))))
      throw Error('The folder library changed during sync. Retrying shortly.');
    await writer.close();
    // Store the signature of the snapshot we wrote. A remote replacement in this
    // window must be imported on the next pass even if it is the same length.
    const result = await inspect(dir);
    if (!result.file || result.file.size !== exported.size || result.cookie !== exported.cookie)
      throw Error('Another device updated the folder. Retrying shortly.');
    await save({ dir, identity, stamp: result.stamp, generation: exported.generation });
  } catch (e) {
    await writer.abort().catch(() => {});
    throw e;
  }
}

export function folderLibrary(api, library, notify) {
  let run, timer;
  async function report(state) {
    const { folderLibraryStatus: old } = await api.storage.local.get('folderLibraryStatus');
    if (JSON.stringify(old) !== JSON.stringify(state))
      await api.storage.local.set({ folderLibraryStatus: state });
  }
  async function attempt() {
    const dir = await get('saveDir');
    if (!dir) return;
    try {
      await syncDirectory(
        dir,
        async () => {
          await folderRequest({ action: 'folder-generation' }); // verifies the helper supports folder sync
          await library.enableAndFlush();
        },
        notify,
        () => report({folder:dir.name,busy:true})
      );
      await report({ folder: dir.name, ok: true });
    } catch (e) {
      await report({ folder: dir.name, ok: false, error: e.message });
    }
  }
  function sync() {
    return (run ||= attempt().finally(() => {
      run = null;
    }));
  }
  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(() => sync().catch(console.warn), 1500);
  }
  return { sync, schedule };
}
