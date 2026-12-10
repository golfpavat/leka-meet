// This device library belongs to the OS user. The extension connects only after opt-in.
const { Database } = require('bun:sqlite');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const sync = require('./folder-sync.cjs');
const { excerpt, searchFields } = require(
  fs.existsSync(path.join(__dirname, 'archive-search.js'))
    ? './archive-search.js'
    : '../lib/archive-search.js'
);

let db;
function open() {
  if (db) return db;
  const base =
    process.platform === 'win32'
      ? process.env.LOCALAPPDATA
      : process.platform === 'darwin'
        ? path.join(os.homedir(), 'Library', 'Application Support')
        : process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
  const dir = path.join(base, 'Leka Meet', 'Library');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, 'meetings.sqlite');
  const conn = new Database(file, { create: true });
  try {
    fs.chmodSync(file, 0o600);
    conn.exec(`PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS meetings(id TEXT PRIMARY KEY, time INTEGER, row TEXT, body BLOB);
      CREATE INDEX IF NOT EXISTS meeting_date ON meetings(time DESC,id DESC);
      CREATE VIRTUAL TABLE IF NOT EXISTS words USING fts5(heading,names,summary,transcript,tokenize='trigram',columnsize=0);
      CREATE VIRTUAL TABLE IF NOT EXISTS shorts USING fts5(tokens,columnsize=0);
      CREATE TABLE IF NOT EXISTS recordings(id TEXT PRIMARY KEY,meta TEXT,size INTEGER,version TEXT);
      CREATE TABLE IF NOT EXISTS chunks(id TEXT,part INTEGER,bytes BLOB,PRIMARY KEY(id,part)) WITHOUT ROWID;
      CREATE TEMP TABLE incoming(part INTEGER PRIMARY KEY,bytes BLOB);`);
    if (
      !conn
        .query('PRAGMA table_info(meetings)')
        .all()
        .some((c) => c.name === 'revision')
    )
      conn.exec("ALTER TABLE meetings ADD COLUMN revision TEXT DEFAULT '1'");
    dropColumnSizes(conn);
    conn.exec("PRAGMA trusted_schema=OFF");
    sync.initialize(conn);
    db = conn;
    return db;
  } catch (e) {
    conn.close();
    throw e;
  }
}
// Older libraries kept a size for each FTS column. Nothing here reads it (no bm25 ranking,
// highlight or snippet), and dropping it saves space. FTS options can't change in place, so the
// text is copied into new tables, the old ones are dropped and the new ones take their names,
// all in one transaction: an interrupted migration leaves the library as it was.
function dropColumnSizes(conn) {
  const has = (name) =>
    /columnsize\s*=\s*0/.test(conn.query('SELECT sql FROM sqlite_master WHERE name=?').get(name)?.sql || '');
  if (has('words') && has('shorts')) return;
  conn
    .transaction(() => {
      conn.exec(`CREATE VIRTUAL TABLE words_new USING fts5(heading,names,summary,transcript,tokenize='trigram',columnsize=0);
        CREATE VIRTUAL TABLE shorts_new USING fts5(tokens,columnsize=0);
        INSERT INTO words_new(rowid,heading,names,summary,transcript) SELECT rowid,heading,names,summary,transcript FROM words;
        INSERT INTO shorts_new(rowid,tokens) SELECT rowid,tokens FROM shorts;
        DROP TABLE words; DROP TABLE shorts;
        ALTER TABLE words_new RENAME TO words;
        ALTER TABLE shorts_new RENAME TO shorts;`);
    })
    .immediate();
}

const smallToken = (str) => 'x' + Buffer.from(str).toString('hex');
function shortWords(fields) {
  const keys = new Set();
  for (const field of Object.values(fields)) {
    let last = '';
    for (const c of field) {
      if (/\s/u.test(c)) {
        last = '';
        continue;
      }
      keys.add(smallToken(c));
      if (last) keys.add(smallToken(last + c));
      last = c;
    }
  }
  return [...keys].join(' ');
}
function indexSession(db,key,f) {
  db.query('INSERT INTO main.words(rowid,heading,names,summary,transcript) VALUES(?,?,?,?,?)')
    .run(key,f.heading,f.names,f.summary,f.transcript);
  db.query('INSERT INTO main.shorts(rowid,tokens) VALUES(?,?)').run(key,shortWords(f));
}
function queryPage(db, m) {
  const q = m.query,
    args = [q.from, q.until],
    clauses = ['time>=?', 'time<?'];
  if (m.before) {
    clauses.push('(time,id)<(?,?)');
    args.push(...m.before);
  }
  const long = [],
    short = [];
  for (const [items, field] of [
    [q.terms, ''],
    [q.speakers, 'names:']
  ]) {
    for (const term of items) {
      if (Array.from(term).length >= 3) long.push(field + '"' + term.replaceAll('"', '""') + '"');
      else {
        short.push(smallToken(term));
        if (field) {
          clauses.push('rowid IN (SELECT rowid FROM words WHERE instr(names,?)>0)');
          args.push(term);
        }
      }
    }
  }
  for (const [table, items] of [
    ['words', long],
    ['shorts', short]
  ]) {
    if (items.length) {
      clauses.push('rowid IN (SELECT rowid FROM ' + table + ' WHERE ' + table + ' MATCH ?)');
      args.push(items.join(' AND '));
    }
  }
  const limit = Math.min(101, Math.max(1, m.limit));
  const select = 'SELECT row,id FROM meetings WHERE ';
  const order = ' ORDER BY time DESC,id DESC LIMIT ?';
  let hits;
  // For common terms, stop after the first matching page in date order. For
  // sparse matches, let the inverted index enumerate candidates across history.
  if (long.length || short.length) {
    const dateArgs = m.before ? [q.from, q.until, ...m.before] : [q.from, q.until];
    const recent = db
      .query(
        'SELECT rowid FROM meetings WHERE time>=? AND time<?' +
          (m.before ? ' AND (time,id)<(?,?)' : '') +
          order
      )
      .all(...dateArgs, limit * 2);
    const match = db.query(
      'SELECT row,id FROM meetings WHERE rowid=?' +
        (long.length
          ? ' AND EXISTS (SELECT 1 FROM words WHERE rowid=meetings.rowid AND words MATCH ?)'
          : '') +
        (short.length
          ? ' AND EXISTS (SELECT 1 FROM shorts WHERE rowid=meetings.rowid AND shorts MATCH ?)'
          : '') +
        q.speakers
          .filter((t) => Array.from(t).length < 3)
          .map(() => ' AND EXISTS (SELECT 1 FROM words WHERE rowid=meetings.rowid AND instr(names,?)>0)')
          .join('')
    );
    hits = [];
    const terms = [
      ...(long.length ? [long.join(' AND ')] : []),
      ...(short.length ? [short.join(' AND ')] : []),
      ...q.speakers.filter((t) => Array.from(t).length < 3)
    ];
    for (const r of recent) {
      const hit = match.get(r.rowid, ...terms);
      if (hit) hits.push(hit);
      if (hits.length === limit) break;
    }
    if (hits.length < limit && recent.length === limit * 2) hits = null;
  }
  hits ??= db.query(select + clauses.join(' AND ') + order).all(...args, limit);
  const audio = db.query('SELECT 1 FROM recordings WHERE id=?');
  const get = db.query('SELECT body FROM meetings WHERE id=?');
  return hits.map((hit) => {
    const row = JSON.parse(hit.row);
    row.hasRecording = !!audio.get(hit.id);
    row.libraryAudio = true;
    if (m.excerpts && q.terms.length)
      row.excerpt = excerpt(JSON.parse(Buffer.from(get.get(hit.id).body).toString()), q);
    return row;
  });
}
let upload;
module.exports = function library(m) {
  const db = open(),
    id = m.id;
  if (m.action.startsWith('folder-')) return sync.request(db,m,searchFields,indexSession);
  switch (m.action) {
    case 'info':
      return { file: db.filename, version: 1 };
    case 'page':
      return { rows: queryPage(db, m) };
    case 'has':
      return { has: !!db.query('SELECT 1 FROM meetings WHERE id=?').get(id) };
    case 'audio-info': {
      const rec = db.query('SELECT meta,size,version FROM recordings WHERE id=?').get(id);
      return { record: rec && { ...rec, meta: JSON.parse(rec.meta) } };
    }
    case 'read': {
      // Only a requested chunk crosses the native messaging port.
      const row =
        m.kind === 'audio'
          ? db
              .query(
                'SELECT c.bytes FROM chunks c JOIN recordings r USING(id) WHERE c.id=? AND part=? AND version=?'
              )
              .get(id, m.part, m.version)
          : db
              .query(
                'SELECT substr(body,?,196608) AS bytes,revision FROM meetings WHERE id=? AND (? IS NULL OR revision=?)'
              )
              .get(m.part * 196608 + 1, id, m.version ?? null, m.version ?? null);
      return { version: row?.revision, bytes: row ? Buffer.from(row.bytes).toString('base64') : null };
    }
    case 'begin':
      db.exec('DELETE FROM incoming');
      upload = { id, kind: m.kind, next: 0 };
      return {};
    case 'chunk':
      if (!upload || upload.id !== id || m.part !== upload.next)
        throw Error('Restart the interrupted library write.');
      db.query('INSERT INTO incoming VALUES(?,?)').run(m.part, Buffer.from(m.bytes, 'base64'));
      upload.next++;
      return {};
    case 'commit': {
      if (!upload || upload.id !== id || upload.next !== m.parts) throw Error('Incomplete library write.');
      db.transaction(() => {
        if (upload.kind === 'audio') {
          db.query('DELETE FROM chunks WHERE id=?').run(id);
          db.query('INSERT INTO chunks SELECT ?,part,bytes FROM incoming').run(id);
          db.query(
            'INSERT OR REPLACE INTO recordings VALUES(?,?,(SELECT sum(length(bytes)) FROM incoming),?)'
          ).run(id, JSON.stringify(m.meta), crypto.randomUUID());
        } else {
          const old = db.query('SELECT rowid FROM meetings WHERE id=?').get(id);
          if (old && m.mode === 'add') return;
          const input = JSON.parse(
            Buffer.concat(
              db
                .query('SELECT bytes FROM incoming ORDER BY part')
                .all()
                .map((r) => r.bytes)
            ).toString()
          );
          if (input.session?.id !== id || input.row?.id !== id) throw Error('Invalid archive session.');
          db.query(
            'INSERT INTO meetings(id,time,row,body,revision) VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET time=excluded.time,row=excluded.row,body=excluded.body,revision=excluded.revision'
          ).run(
            id,
            Date.parse(input.session.startedAt) || 0,
            JSON.stringify(input.row),
            Buffer.from(JSON.stringify(input.session)),
            crypto.randomUUID()
          );
          const key = old?.rowid ?? db.query('SELECT rowid FROM meetings WHERE id=?').get(id).rowid;
          if (old)
            for (const table of ['words', 'shorts'])
              db.query('DELETE FROM ' + table + ' WHERE rowid=?').run(key);
          indexSession(db,key,input.fields);
        }
        sync.mark(db,id,upload.kind);
      }).immediate();
      db.exec('DELETE FROM incoming');
      upload = null;
      return {};
    }
    case 'delete':
      db.transaction(() => {
        const hit = db.query('SELECT rowid FROM meetings WHERE id=?').get(id);
        if (hit)
          for (const table of ['words', 'shorts'])
            db.query('DELETE FROM ' + table + ' WHERE rowid=?').run(hit.rowid);
        for (const table of ['meetings', 'recordings', 'chunks'])
          db.query('DELETE FROM ' + table + ' WHERE id=?').run(id);
        sync.mark(db,id,'session',true);
        sync.mark(db,id,'audio',true);
      }).immediate();
      return {};
    default:
      throw Error('Unknown library request.');
  }
};
