// A portable snapshot is always closed before a sync client can see it.
// Reconcile records using persistent versions, including versions for deleted records.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { Database } = require('bun:sqlite');
const APP_ID = 0x4c454b41;
const FRAME = 192 * 1024;
const generation = (db) => db.query('SELECT token FROM library_generation').get().token;
const identity = (db) => db.query('SELECT token FROM library_identity').get().token;
const changed = (db) => db.query('UPDATE library_generation SET token=?').run(crypto.randomUUID());

function initialize(db) {
  db.transaction(() => {
    db.exec(`CREATE TABLE IF NOT EXISTS library_generation(token TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS library_identity(token TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS library_versions(id TEXT,kind TEXT,stamp TEXT NOT NULL,deleted INTEGER NOT NULL,
        PRIMARY KEY(id,kind)) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS version_time ON library_versions(stamp);`);
    if (!db.query('SELECT 1 FROM library_identity').get())
      db.query('INSERT INTO library_identity VALUES(?)').run(crypto.randomUUID());
    if (!db.query('SELECT 1 FROM library_generation').get()) {
      db.query('INSERT INTO library_generation VALUES(?)').run(crypto.randomUUID());
      db.exec(`INSERT INTO library_versions SELECT id,'session','0000000000000-'||revision,0 FROM meetings;
        INSERT INTO library_versions SELECT id,'audio','0000000000000-'||version,0 FROM recordings;`);
    }
  }).immediate();
}

function mark(db, id, kind, deleted = false) {
  const last = db.query('SELECT stamp FROM library_versions ORDER BY stamp DESC LIMIT 1').get();
  const millis = Math.max(Date.now(), Number(last?.stamp.slice(0, 13) || 0) + 1);
  const stamp = String(millis).padStart(13, '0') + '-' + crypto.randomUUID();
  db.query('INSERT OR REPLACE INTO library_versions VALUES(?,?,?,?)').run(id, kind, stamp, Number(deleted));
  changed(db);
}

function merge(db, file, fieldsOf, indexSession) {
  let legacy = false;
  const remote = new Database(file, { readonly: true });
  try {
    remote.exec('PRAGMA trusted_schema=OFF');
    const application = remote.query('PRAGMA application_id').get().application_id;
    const format = remote.query('PRAGMA user_version').get().user_version;
    legacy = application === 0 && format === 0;
    if (legacy) {
      // Before portable snapshots, the helper used an untagged working database.
      // Recognize its complete schema before upgrading the private transfer copy.
      const columns = {
        meetings: 'id,time,row,body,revision',
        recordings: 'id,meta,size,version',
        chunks: 'id,part,bytes'
      };
      for (const [name, expected] of Object.entries(columns)) {
        if (
          remote.query('SELECT group_concat(name) AS cols FROM pragma_table_info(?)').get(name).cols !==
          expected
        )
          throw Error('The selected meetings.sqlite belongs to another application.');
      }
      const fts = remote
        .query(
          "SELECT name FROM sqlite_schema WHERE name IN ('words','shorts') AND sql LIKE 'CREATE VIRTUAL TABLE%USING fts5%'"
        )
        .all();
      if (
        fts.length !== 2 ||
        remote.query("SELECT 1 FROM sqlite_schema WHERE type IN ('trigger','view') LIMIT 1").get()
      )
        throw Error('Unrecognized meeting library schema.');
    } else if (application !== APP_ID || (format & 255) !== 1) {
      throw Error('This meetings.sqlite is not a supported Leka Meet folder library.');
    }
    const tables = remote
      .query("SELECT name FROM pragma_table_list WHERE type='table' AND schema='main'")
      .all();
    for (const name of legacy
      ? ['meetings', 'recordings', 'chunks']
      : ['library_versions', 'library_generation', 'meetings', 'recordings', 'chunks'])
      if (!tables.some((t) => t.name === name)) throw Error('Incomplete meeting library.');
    if (remote.query('PRAGMA quick_check(1)').get().quick_check !== 'ok')
      throw Error('Damaged meeting library.');
  } finally {
    remote.close();
  }

  if (legacy) {
    const copy = new Database(file);
    try {
      copy.exec('PRAGMA trusted_schema=OFF');
      initialize(copy);
    } finally {
      copy.close();
    }
  }
  db.query('ATTACH DATABASE ? AS shared').run(file);
  try {
    return db
      .transaction(() => {
        const newer = `SELECT s.* FROM shared.library_versions s LEFT JOIN main.library_versions l USING(id,kind)
        WHERE l.stamp IS NULL OR s.stamp>l.stamp`;
        const differs =
          legacy ||
          !!db
            .query(
              `SELECT 1 FROM main.library_versions l LEFT JOIN shared.library_versions s USING(id,kind)
        WHERE s.stamp IS NULL OR l.stamp>s.stamp LIMIT 1`
            )
            .get();
        db.exec('CREATE TEMP TABLE winners AS ' + newer);
        let imported = 0;
        for (const v of db.query('SELECT * FROM winners').iterate()) {
          if (
            !['audio', 'session'].includes(v.kind) ||
            ![0, 1].includes(v.deleted) ||
            !/^\d{13}-[\w-]+$/.test(v.stamp)
          )
            throw Error('Invalid meeting version.');
          if (v.kind === 'session') {
            const old = db.query('SELECT rowid FROM main.meetings WHERE id=?').get(v.id);
            if (old)
              for (const table of ['words', 'shorts'])
                db.query('DELETE FROM main.' + table + ' WHERE rowid=?').run(old.rowid);
            if (v.deleted) db.query('DELETE FROM main.meetings WHERE id=?').run(v.id);
            else {
              const s = db.query('SELECT time,row,body,revision FROM shared.meetings WHERE id=?').get(v.id);
              if (!s) throw Error('Missing meeting in folder library.');
              const session = JSON.parse(Buffer.from(s.body).toString());
              if (session.id !== v.id || JSON.parse(s.row).id !== v.id)
                throw Error('Invalid meeting in folder library.');
              db.query(
                `INSERT INTO main.meetings(id,time,row,body,revision) VALUES(?,?,?,?,?) ON CONFLICT(id)
              DO UPDATE SET time=excluded.time,row=excluded.row,body=excluded.body,revision=excluded.revision`
              ).run(v.id, s.time, s.row, s.body, s.revision);
              const key = db.query('SELECT rowid FROM main.meetings WHERE id=?').get(v.id).rowid;
              indexSession(db, key, fieldsOf(session));
            }
          } else {
            db.query('DELETE FROM main.chunks WHERE id=?').run(v.id);
            db.query('DELETE FROM main.recordings WHERE id=?').run(v.id);
            if (!v.deleted) {
              const r = db
                .query(
                  'INSERT INTO main.recordings SELECT id,meta,size,version FROM shared.recordings WHERE id=?'
                )
                .run(v.id);
              if (r.changes !== 1) throw Error('Missing audio in folder library.');
              db.query('INSERT INTO main.chunks SELECT id,part,bytes FROM shared.chunks WHERE id=?').run(
                v.id
              );
            }
          }
          db.query('INSERT OR REPLACE INTO main.library_versions VALUES(?,?,?,?)').run(
            v.id,
            v.kind,
            v.stamp,
            v.deleted
          );
          imported++;
        }
        db.exec('DROP TABLE winners');
        if (imported) changed(db);
        return { imported, differs, generation: generation(db) };
      })
      .immediate();
  } finally {
    db.exec('DETACH DATABASE shared');
  }
}

function writeSnapshot(db, file) {
  db.query('VACUUM INTO ?').run(file);
  const snapshot = new Database(file);
  let gen;
  const cookie = (crypto.getRandomValues(new Uint32Array(1))[0] & 0x7fffff) * 256 + 1;
  try {
    snapshot.exec(
      'PRAGMA journal_mode=DELETE; PRAGMA application_id=' + APP_ID + '; PRAGMA user_version=' + cookie
    );
    gen = generation(snapshot);
  } finally {
    snapshot.close();
  }
  fs.chmodSync(file, 0o600);
  return { cookie, generation: gen };
}

// Firefox saves meeting files with downloads.download. Its completed marker gives
// the exact local output path even when Downloads is on a different volume.
function syncDownloads(db, m, fieldsOf, indexSession) {
  const { marker, id, checkpoint } = m;
  if (typeof marker !== 'string' || !path.isAbsolute(marker) || path.basename(marker) !== 'leka-meet.json')
    throw Error('Choose the meeting downloads folder again.');
  const dir = path.dirname(path.dirname(marker)),
    file = path.join(dir, 'meetings.sqlite');
  if (fs.existsSync(marker)) {
    if (!fs.lstatSync(marker).isFile() || fs.statSync(marker).size > 65536)
      throw Error('Invalid meeting marker.');
    const proof = JSON.parse(fs.readFileSync(marker, 'utf8'));
    if (proof.app !== 'Leka_Meet' || proof.sessionId !== id) throw Error('Meeting marker does not match.');
  } else if (!checkpoint || checkpoint.dir !== dir || !fs.existsSync(file)) {
    throw Error('Waiting for the saved meeting folder.');
  }
  const stamp = () => {
    for (const suffix of ['-wal', '-journal']) {
      try {
        if (fs.statSync(file + suffix).size)
          throw Error('Close the SQLite writer and let the folder finish syncing.');
      } catch (e) {
        if (e.code !== 'ENOENT') throw e;
      }
    }
    try {
      const s = fs.lstatSync(file, { bigint: true });
      if (!s.isFile()) throw Error('meetings.sqlite must be a regular file.');
      return [s.ino, s.size, s.mtimeNs].join('-');
    } catch (e) {
      if (e.code === 'ENOENT') return null;
      throw e;
    }
  };
  const before = stamp(),
    prior = checkpoint?.dir === dir ? checkpoint : {};
  if (!before && prior.stamp) throw Error('Waiting for the synced meetings.sqlite file.');
  let gen = generation(db),
    imported = 0;
  const device = identity(db);
  if (before && prior.identity === device && prior.stamp === before && prior.generation === gen)
    return { ...prior, imported };
  if (before && (prior.identity !== device || prior.stamp !== before)) {
    // Merge an immutable local copy, never attach the file managed by the cloud client.
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-leka-import-'));
    try {
      const copy = path.join(scratch, 'incoming.sqlite');
      fs.copyFileSync(file, copy);
      if (stamp() !== before) throw Error('The synced library changed. Retrying shortly.');
      const result = merge(db, copy, fieldsOf, indexSession);
      gen = result.generation;
      imported = result.imported;
      if (!result.differs) return { dir, identity: device, stamp: before, generation: gen, imported };
    } finally {
      fs.rmSync(scratch, { recursive: true, force: true });
    }
  }
  const temp = path.join(dir, '.ai-leka-' + crypto.randomUUID() + '.tmp');
  try {
    const result = writeSnapshot(db, temp);
    if (stamp() !== before) throw Error('The synced library changed. Retrying shortly.');
    const own = fs.statSync(temp, { bigint: true });
    fs.renameSync(temp, file);
    return {
      dir,
      identity: device,
      stamp: [own.ino, own.size, own.mtimeNs].join('-'),
      generation: result.generation,
      imported
    };
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

// Temporary files are private to this native messaging connection.
let transfer;
function close() {
  if (!transfer) return;
  const { fd, dir } = transfer;
  transfer = null;
  try {
    if (fd !== undefined) fs.closeSync(fd);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
process.once('exit', close);
function request(db, m, fieldsOf, indexSession) {
  if (m.action === 'folder-downloads') return syncDownloads(db, m, fieldsOf, indexSession);
  if (m.action === 'folder-generation') return { generation: generation(db), identity: identity(db) };
  if (m.action === 'folder-import' || m.action === 'folder-export') {
    close();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-leka-folder-'));
    const file = path.join(dir, 'snapshot.sqlite');
    transfer = { dir, file, token: crypto.randomUUID(), action: m.action, offset: 0 };
    try {
      if (m.action === 'folder-export') {
        const { generation: gen, cookie } = writeSnapshot(db, file);
        transfer.fd = fs.openSync(file, 'r');
        return { token: transfer.token, size: fs.fstatSync(transfer.fd).size, generation: gen, cookie };
      }
      transfer.fd = fs.openSync(file, 'wx', 0o600);
      return { token: transfer.token };
    } catch (e) {
      close();
      throw e;
    }
  }
  if (!transfer && m.action === 'folder-close') return {};
  if (!transfer || m.token !== transfer.token) throw Error('Folder transfer interrupted. Retry sync.');
  if (m.action === 'folder-close') {
    close();
    return {};
  }
  if (m.action === 'folder-write' && transfer.action === 'folder-import') {
    const buf = Buffer.from(m.bytes, 'base64');
    if (m.offset !== transfer.offset || buf.length > FRAME || !buf.length)
      throw Error('Unexpected folder data.');
    fs.writeFileSync(transfer.fd, buf);
    transfer.offset += buf.length;
    return {};
  }
  if (m.action === 'folder-merge' && transfer.action === 'folder-import' && transfer.offset === m.size) {
    try {
      return merge(db, transfer.file, fieldsOf, indexSession);
    } finally {
      close();
    }
  }
  if (m.action === 'folder-read' && transfer.action === 'folder-export') {
    const buf = Buffer.alloc(FRAME);
    const size = fs.readSync(transfer.fd, buf, 0, FRAME, m.offset);
    return { bytes: buf.subarray(0, size).toString('base64') };
  }
  throw Error('Invalid folder transfer.');
}
module.exports = { initialize, mark, request };
