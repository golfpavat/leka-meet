// Stream a portable text-and-audio backup one meeting at a time.
import { MSG } from './types.js';
import { getRecording, recordingBytes, putRecording, hasRecording } from './recordings.js';
import { readSavedSession } from './saved-sessions.js';
const header = { app: 'Leka Meet', format: 'meeting-library', version: 1 };

export async function exportLibrary(send) {
  const filename = 'ai_leka_library_' + new Date().toISOString().slice(0, 10) + '.jsonl';
  let dir, temp, file;
  if (window.showSaveFilePicker) file = await window.showSaveFilePicker({ suggestedName: filename });
  else {
    dir = await navigator.storage.getDirectory();
    temp = 'backup-' + crypto.randomUUID();
    file = await dir.getFileHandle(temp, { create: true });
  }
  const writer = await file.createWritable(),
    line = (obj) => writer.write(JSON.stringify(obj) + '\n');
  let count = 0,
    before;
  try {
    await line(header);
    do {
      const page = await send(MSG.LIST_SESSIONS, { options: { archiveOnly: true, before, limit: 50 } });
      for (const row of page.sessions) {
        const { session } = await send(MSG.GET_SESSION, { id: row.id });
        await line({ session });
        const rec = await getRecording(row.id);
        if (rec) {
          const { audio, wav, ...meta } = rec,
            bytes = new Uint8Array(recordingBytes(rec).bytes);
          await line({ record: row.id, meta, size: bytes.length });
          for (let i = 0; i < bytes.length; i += 49152) {
            const data = bytes.subarray(i, i + 49152);
            await line({ chunk: btoa(String.fromCharCode(...data)) });
          }
          await line({ end: row.id });
        }
        count++;
      }
      before = page.next;
    } while (before);
    await line({ complete: count });
    await writer.close();
  } catch (e) {
    await writer.abort().catch(() => {});
    if (dir) await dir.removeEntry(temp);
    throw e;
  }
  if (dir) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(await file.getFile());
    a.download = filename;
    a.click();
    setTimeout(() => {
      URL.revokeObjectURL(a.href);
      dir.removeEntry(temp).catch(() => {});
    }, 60000);
  }
  return count;
}

async function* lines(file) {
  const reader = file.stream().pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += value;
      const parts = buffer.split('\n');
      buffer = parts.pop();
      for (const part of parts) if (part.trim()) yield JSON.parse(part);
    }
    if (buffer.trim()) yield JSON.parse(buffer);
  } finally {
    reader.releaseLock();
  }
}

export async function restoreLibrary(file, send) {
  let started = false,
    complete = false,
    count = 0,
    lastId,
    record = null;
  for await (const row of lines(file)) {
    if (complete) throw Error('Unexpected data after the end of the backup.');
    if (!started) {
      if (row.format !== header.format || row.app !== header.app || row.version !== 1)
        throw Error('Unsupported meeting backup.');
      started = true;
    } else if (row.session && !record) {
      const session = readSavedSession(JSON.stringify(row.session), null, row.session.savedFolder);
      if (!session) throw Error('Invalid meeting in backup.');
      await send(MSG.IMPORT_SESSIONS, { sessions: [session] });
      lastId = session.id;
      count++;
    } else if (
      row.record &&
      row.record === lastId &&
      !record &&
      Number.isSafeInteger(row.size) &&
      row.size >= 0
    ) {
      record = { ...row, chunks: [], received: 0, skip: await hasRecording(row.record) };
    } else if (typeof row.chunk === 'string' && record) {
      const data = Uint8Array.from(atob(row.chunk), (c) => c.charCodeAt(0));
      record.received += data.length;
      if (record.received > record.size) throw Error('Unexpected recording size.');
      if (!record.skip) record.chunks.push(data);
    } else if (record && row.end === record.record && record.received === record.size) {
      if (!record.skip) await putRecording(row.end, await new Blob(record.chunks).arrayBuffer(), record.meta);
      record = null;
    } else if (row.complete === count && !record) complete = true;
    else throw Error('Incomplete or unrecognized meeting backup data.');
  }
  if (!complete)
    throw Error('Backup ended early. Completed meetings were kept. Import the complete backup to resume.');
  return count;
}
