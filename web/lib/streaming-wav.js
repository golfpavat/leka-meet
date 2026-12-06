// Streaming WAV writer over a FileSystemWritableFileStream (File System Access API).
// Writes a 44-byte WAV header up front, appends raw 16-bit PCM as it arrives,
// then patches RIFF/data sizes at close. NOTHING is buffered in chrome.storage.

export function float32ToInt16(f32) {
  const out = new Int16Array(f32.length);
  for (let i = 0; i < f32.length; i++) {
    let s = Math.max(-1, Math.min(1, f32[i]));
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return out;
}

export function wavHeader(sampleRate, dataBytes = 0) {
  const buffer = new ArrayBuffer(44);
  const view = new DataView(buffer);
  const tag = (at, s) => { for (let i = 0; i < s.length; i++) view.setUint8(at + i, s.charCodeAt(i)); };
  tag(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  tag(8, 'WAVE');
  tag(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);          // PCM
  view.setUint16(22, 1, true);          // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  tag(36, 'data');
  view.setUint32(40, dataBytes, true);
  return new Uint8Array(buffer);
}

export function int16ToBase64(int16) {
  const bytes = new Uint8Array(int16.buffer, int16.byteOffset, int16.byteLength);
  let bin = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  return btoa(bin);
}

export function base64ToInt16(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Int16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 2);
}

export async function openStreamingWav(dir, name, sampleRate, mode = 'exclusive') {
  const fileHandle = await dir.getFileHandle(name, { create: true });
  const writable = await fileHandle.createWritable({ mode }); // 'exclusive' = no concurrent writers; truncates temp; swap on close
  await writable.write(wavHeader(sampleRate, 0));     // placeholder header
  return { fileHandle, writable, sampleRate, dataBytes: 0 };
}

export async function appendPcm16(writer, int16) {
  if (!writer || int16.byteLength === 0) return;
  await writer.writable.write(int16);                 // stream; nothing buffered in memory/chrome.storage
  writer.dataBytes += int16.byteLength;
}

export async function closeStreamingWav(writer) {
  if (!writer) return;
  const total = writer.dataBytes;
  // patch sizes: seek(0), rewrite header, truncate to exact length, close
  await writer.writable.seek(0);
  await writer.writable.write(wavHeader(writer.sampleRate, total));
  await writer.writable.truncate(44 + total);
  await writer.writable.close();
}
