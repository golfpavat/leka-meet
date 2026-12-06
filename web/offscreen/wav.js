// Float32 PCM -> 16-bit mono WAV (RIFF). Mirrors t3code's speech pipeline.

export function encodeWav(float32, sampleRate) {
  const numSamples = float32.length;
  const buffer = new ArrayBuffer(44 + numSamples * 2);
  const view = new DataView(buffer);
  const tag = (at, s) => { for (let i = 0; i < s.length; i++) view.setUint8(at + i, s.charCodeAt(i)); };

  tag(0, 'RIFF');
  view.setUint32(4, buffer.byteLength - 8, true);
  tag(8, 'WAVE');
  tag(12, 'fmt ');
  view.setUint32(16, 16, true);      // PCM chunk size
  view.setUint16(20, 1, true);       // PCM format
  view.setUint16(22, 1, true);       // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true);       // block align
  view.setUint16(34, 16, true);      // bits per sample
  tag(36, 'data');
  view.setUint32(40, numSamples * 2, true);

  let offset = 44;
  for (let i = 0; i < numSamples; i++) {
    let s = Math.max(-1, Math.min(1, float32[i]));
    s = s < 0 ? s * 0x8000 : s * 0x7fff;
    view.setInt16(offset, s, true);
    offset += 2;
  }
  return buffer;
}

export function bufferToBase64(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  let bin = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

// downmix + (assume already-resampled) concatenate Float32 chunks
export function concatFloat32(chunks) {
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Float32Array(total);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.length; }
  return out;
}


// parse OUR 16-bit mono PCM WAV back to Float32 (round-trip). Returns {pcm, sampleRate}.
export function wavToFloat32(arrayBuffer) {
  const dv = new DataView(arrayBuffer);
  const tag = (o, n) => String.fromCharCode(...new Uint8Array(arrayBuffer, o, n));
  if (tag(0, 4) !== 'RIFF' || tag(8, 4) !== 'WAVE') throw new Error('not a WAV');
  const sampleRate = dv.getUint32(24, true);
  const bitsPerSample = dv.getUint16(34, true);
  const dataBytes = dv.getUint32(40, true);
  if (bitsPerSample !== 16) throw new Error('only 16-bit PCM WAV supported');
  const numSamples = Math.floor(dataBytes / 2);
  const out = new Float32Array(numSamples);
  let off = 44;
  for (let i = 0; i < numSamples; i++) { out[i] = dv.getInt16(off, true) / 0x8000; off += 2; }
  return { pcm: out, sampleRate };
}

export function base64ToBuffer(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes.buffer;
}

// split PCM into <=chunkSeconds pieces
export function chunkPcm(pcm, sampleRate, chunkSeconds) {
  const size = Math.max(1, Math.floor(sampleRate * chunkSeconds));
  const chunks = [];
  for (let off = 0; off < pcm.length; off += size) chunks.push(pcm.subarray(off, Math.min(off + size, pcm.length)));
  return chunks;
}

// Down-mix is already mono; average down to 16 kHz so uploads stay small.
export function to16k(pcm, sampleRate) {
  if (sampleRate === 16000) return { pcm, sampleRate };
  const ratio = sampleRate / 16000;
  const out = new Float32Array(Math.floor(pcm.length / ratio));
  for (let i = 0; i < out.length; i++) {
    const a = Math.floor(i * ratio); const b = Math.min(pcm.length, Math.floor((i + 1) * ratio));
    let sum = 0; for (let j = a; j < b; j++) sum += pcm[j];
    out[i] = b > a ? sum / (b - a) : pcm[a];
  }
  return { pcm: out, sampleRate: 16000 };
}

