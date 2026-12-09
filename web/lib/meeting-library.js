import * as db from './archive-db.js';
import * as disk from './library-port.js';
import { searchFields, searchQuery, excerpt } from './archive-search.js';
import {
  localRecording,
  recordingBytes,
  pendingAudio,
  pendingAudioCount,
  deleteRecording,
  audioRevision,
  ackAudio
} from './recordings.js';

export function meetingLibrary(api, archiveKey, makeRow, onWrite = () => {}) {
  let migration,
    syncing,
    syncRequested,
    issue = '';
  const encode = (s) => new TextEncoder().encode(JSON.stringify(s));
  const row = (s) => makeRow(s, new Set());
  async function migrate() {
    const old = (await api.storage.local.get(archiveKey))[archiveKey];
    if (!Array.isArray(old)) return;
    for (const session of old) {
      if (!(await db.localSession(session.id))) await db.writeSession(session, row(session), 'add');
      if (!(await db.localSession(session.id))) throw Error('Archive migration did not finish.');
    }
    await api.storage.local.remove(archiveKey);
  }
  const ready = () =>
    (migration ||= migrate().catch((e) => {
      migration = null;
      throw e;
    }));
  async function flush() {
    await ready();
    if (!(await disk.libraryEnabled())) return;
    let wrote=false;
    for (;;) {
      const ids = await db.pendingKeys();
      for (const id of ids) {
        const p = await db.pendingItem(id);
        if (!p) continue;
        if (p.mode === 'delete') {
          await deleteRecording(id);
          await disk.libraryDelete(id);
        } else {
          const s = await db.localSession(id);
          if (!s) continue;
          await disk.libraryWrite(
            id,
            'session',
            encode({ session: s, row: row(s), fields: searchFields(s) }),
            { mode: p.mode }
          );
        }
        wrote=true;
        await db.acknowledge(id, p.rev);
      }
      const [id] = await pendingAudio();
      if (id) {
        const rev = await audioRevision(id),
          rec = await localRecording(id);
        if (rec) {
          const { audio, wav, ...meta } = rec;
          await disk.libraryWrite(id, 'audio', new Uint8Array(recordingBytes(rec).bytes), { meta });
          wrote=true;
          await ackAudio(id, rev);
        }
      }
      if (!ids.length && !id) break;
    }
    if(wrote) onWrite();
  }
  function wake() {
    syncRequested = true;
    if (!syncing) syncing = (async () => {
      try {
        do {
          syncRequested = false;
          await flush();
        } while (syncRequested);
        issue = '';
      } catch (e) {
        issue = e.message;
      } finally {
        syncing = null;
      }
    })();
    return syncing;
  }
  async function load(id) {
    await ready();
    const local = await db.localSession(id);
    if (!(await disk.libraryEnabled()) || (await db.pendingItem(id))) return local;
    try {
      const bytes = await disk.libraryRead(id, 'session');
      return bytes ? JSON.parse(new TextDecoder().decode(bytes)) : null;
    } catch (e) {
      issue = e.message;
      if (local) return local;
      throw e;
    }
  }
  async function put(s, mode = 'put') {
    await ready();
    await db.writeSession(s, row(s), mode);
    void wake();
  }
  async function remove(id) {
    await ready();
    await db.eraseSession(id);
    void wake();
  }
  async function exists(id) {
    await ready();
    if (await db.localSession(id)) return true;
    if (!(await disk.libraryEnabled())) return false;
    try {
      return await disk.libraryHas(id);
    } catch (e) {
      issue = e.message;
      return false;
    }
  }
  async function page(opts = {}) {
    await ready();
    const q = searchQuery(opts.text, opts.filter, opts.day),
      limit = Math.max(1, Math.min(100, opts.limit || 25)),
      before = opts.before;
    let rows;
    if (await disk.libraryEnabled()) {
      try {
        const count = await db.pendingCount();
        if (count) void wake();
        const diskRows = [];
        let cursor = before;
        do {
          const batch = await disk.libraryPage(q, cursor, limit + 1, opts.excerpts);
          const pending = count ? await Promise.all(batch.map((r) => db.pendingItem(r.id))) : [];
          diskRows.push(...batch.filter((r, i) => !pending[i]));
          const last = batch.at(-1);
          cursor = batch.length === limit + 1 ? [Date.parse(last.startedAt) || 0, last.id] : null;
        } while (cursor && diskRows.length < limit + 1);
        const local = count ? await db.localPage(q, before, limit + 1, true) : [];
        const unique = new Map([...diskRows, ...local].map((r) => [r.id, r]));
        rows = [...unique.values()].sort(
          (a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt) || (a.id < b.id ? 1 : -1)
        );
      } catch (e) {
        issue = e.message;
        if (opts.archiveOnly) throw e;
      }
    }
    rows ??= await db.localPage(q, before, limit + 1);
    const more = rows.length > limit;
    rows = rows.slice(0, limit);
    if (q.terms.length && opts.excerpts) {
      for (const r of rows) {
        if ('excerpt' in r) continue;
        const s = await load(r.id);
        if (s) r.excerpt = excerpt(s, q);
      }
    }
    const last = rows.at(-1);
    return { sessions: rows, next: more ? [Date.parse(last.startedAt) || 0, last.id] : null };
  }
  async function status(connect = false) {
    if (connect) {
      await disk.libraryInfo();
      await api.storage.local.set({ deviceLibrary: true });
    }
    const enabled = await disk.libraryEnabled();
    if (enabled) {
      try {
        await disk.libraryInfo();
        void wake();
      } catch (e) {
        issue = e.message;
      }
    }
    return { enabled, pending: enabled ? (await db.pendingCount()) + (await pendingAudioCount()) : 0, issue };
  }
  async function enableAndFlush() {
    if(!await disk.libraryEnabled())await api.storage.local.set({deviceLibrary:true});
    await wake();
    if(issue)throw Error(issue);
  }
  return { enableAndFlush, ready, load, put, remove, exists, page, status, wake, runningIds: db.runningIds };
}
