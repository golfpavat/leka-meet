// One local pipe per extension context; callers issue bounded, ordered frames.
const api = globalThis.browser || globalThis.chrome;
const chunkSize = 192 * 1024;
let port,
  pending = [],
  idle;
function request(msg) {
  if (!port) {
    const p = api.runtime.connectNative('com.meet_transcriber.native_host');
    port = p;
    p.onMessage.addListener((reply) => {
      const next = pending.shift();
      if (reply.ok) next?.resolve(reply);
      else next?.reject(Error(reply.error || 'Update the Leka Meet helper to use the library.'));
    });
    p.onDisconnect.addListener(() => {
      const reason = p.error?.message || api.runtime.lastError?.message || 'Library disconnected';
      if (port !== p) return;
      port = null;
      for (const item of pending.splice(0)) item.reject(Error(reason));
    });
  }
  clearTimeout(idle);
  idle = setTimeout(() => {
    if (!pending.length) port?.disconnect();
  }, 60000);
  return new Promise((resolve, reject) => {
    pending.push({ resolve, reject });
    try {
      port.postMessage({ type: 'library', ...msg });
    } catch (e) {
      pending.pop();
      reject(e);
    }
  });
}
export const libraryEnabled = async () => !!(await api.storage.local.get('deviceLibrary')).deviceLibrary;
export const libraryInfo = () => request({ action: 'info' });
export const libraryPage = async (query, before, limit, excerpts) =>
  (await request({ action: 'page', query, before, limit, excerpts })).rows;
export const libraryHas = async (id) => (await request({ action: 'has', id })).has;
export const libraryDelete = (id) => request({ action: 'delete', id });
export const audioInfo = async (id) => (await request({ action: 'audio-info', id })).record;
function encode(bytes) {
  let text = '';
  for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(text);
}
let writing = Promise.resolve();
export function libraryWrite(id, kind, bytes, options = {}) {
  const task = writing.then(async () => {
    await request({ action: 'begin', id, kind });
    let part = 0;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      await request({ action: 'chunk', id, part: part++, bytes: encode(bytes.subarray(i, i + chunkSize)) });
    }
    await request({ action: 'commit', id, parts: part, ...options });
  });
  writing = task.catch(() => {});
  return task;
}
export async function libraryRead(id, kind, info) {
  const chunks = [];
  let size = 0,
    version = info?.version;
  for (let part = 0; ; part++) {
    if (info && size >= info.size) break;
    const result = await request({ action: 'read', id, part, kind, version });
    const { bytes } = result;
    version ??= result.version;
    if (bytes == null) {
      if (info || part) throw Error('This meeting changed while being read. Open it again.');
      return null;
    }
    const data = Uint8Array.from(atob(bytes), (c) => c.charCodeAt(0));
    chunks.push(data);
    size += data.length;
    if (data.length < chunkSize) break;
  }
  const result = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.length;
  }
  return result;
}

// Folder transfers use separate staging from meeting writes in the helper.
export async function folderRequest(message) {
  try {return await request(message);}
  catch(e) {
    if(/native messaging host|native application|unknown library request|unknown message type|host not found/i.test(e.message))
      throw Error('Install or update the Leka Meet helper to sync this folder.');
    throw e;
  }
}
export async function importFolderFile(file) {
  const {token}=await request({action:'folder-import'});
  try {
    for(let offset=0;offset<file.size;offset+=chunkSize) {
      const bytes=new Uint8Array(await file.slice(offset,offset+chunkSize).arrayBuffer());
      await request({action:'folder-write',token,offset,bytes:encode(bytes)});
    }
    return await request({action:'folder-merge',token,size:file.size});
  } finally {await request({action:'folder-close',token}).catch(()=>{});}
}
export async function exportFolderFile(writer) {
  const info=await request({action:'folder-export'});
  try {
    for(let offset=0;offset<info.size;offset+=chunkSize) {
      const {bytes}=await request({action:'folder-read',offset,token:info.token});
      const data=Uint8Array.from(atob(bytes),c=>c.charCodeAt(0));
      if(data.length!==Math.min(chunkSize,info.size-offset))throw Error('Incomplete SQLite snapshot.');
      await writer.write(data);
    }
    return info;
  } finally {await request({action:'folder-close',token:info.token}).catch(()=>{});}
}
