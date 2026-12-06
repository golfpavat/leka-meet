// Runs in Google Meet's own page (MAIN world) at document_start, before Meet's
// scripts. Watches which microphone Meet opens via getUserMedia and reports its
// label to the isolated content script (meet-captions.js) with postMessage.
// Device IDs are salted per origin, so the label is what the extension can match.
// Read-only: the stream Meet gets back is untouched.
(() => {
  'use strict';
  const md = navigator.mediaDevices;
  if (!md || typeof md.getUserMedia !== 'function' || md.__lekaMicHook) return;
  const original = md.getUserMedia.bind(md);
  // posted to this same window only (the content script checks e.source === window)
  const post = (data) => { try { window.postMessage({ __lekaMeet: 'mic', ...data }, '*'); } catch { /* ignore */ } };

  md.getUserMedia = async function getUserMedia(constraints) {
    const stream = await original(constraints);
    try {
      for (const track of stream.getAudioTracks()) {
        post({ label: track.label || '' });
        track.addEventListener('ended', () => post({ label: '', ended: track.label || '' }));
      }
    } catch { /* never break Meet */ }
    return stream;
  };
  Object.defineProperty(md, '__lekaMicHook', { value: true });

  // ---- meeting audio from Meet's own WebRTC connections ----
  // Fallback when the browser refuses tab capture (Vivaldi: "extension has not
  // been invoked for the current page"). On request we mix the remote audio
  // tracks Meet receives (the audio Meet plays), downsample to 16 kHz mono and
  // post int16 PCM to the content script. Meet's own playback is untouched.
  const pcs = new Set();
  const NativePC = window.RTCPeerConnection;
  let cap = null;
  if (NativePC) {
    const Wrapped = function RTCPeerConnection(...args) {
      const pc = new NativePC(...args);
      pcs.add(pc);
      pc.addEventListener('track', (e) => { if (e.track.kind === 'audio' && cap) attach(e.track); });
      pc.addEventListener('connectionstatechange', () => { if (pc.connectionState === 'closed') pcs.delete(pc); });
      return pc;
    };
    Wrapped.prototype = NativePC.prototype;
    Object.setPrototypeOf(Wrapped, NativePC); // static methods (generateCertificate)
    window.RTCPeerConnection = Wrapped;
    if (window.webkitRTCPeerConnection) window.webkitRTCPeerConnection = Wrapped;
  }
  document.documentElement.dataset.lekaHook = '1'; // lets the content script know we're here

  const OUT_RATE = 16000;
  const POST_SAMPLES = 4000; // 0.25 s per message
  function liveRemoteAudio() {
    const out = [];
    for (const pc of pcs) for (const r of pc.getReceivers()) if (r.track?.kind === 'audio' && r.track.readyState === 'live') out.push(r.track);
    return out;
  }
  function attach(track) {
    if (!cap || cap.sources.has(track)) return;
    const ms = new MediaStream([track]);
    const src = cap.ctx.createMediaStreamSource(ms);
    src.connect(cap.mix);
    // Chromium only feeds remote WebRTC audio into Web Audio while a media element consumes it
    const el = new Audio(); el.muted = true; el.srcObject = ms; el.play().catch(() => {});
    cap.sources.set(track, { src, el });
    track.addEventListener('ended', () => detach(track), { once: true });
  }
  function detach(track) {
    const s = cap?.sources.get(track); if (!s) return;
    try { s.src.disconnect(); } catch { /* ignore */ }
    s.el.srcObject = null; cap.sources.delete(track);
  }
  function postPcm() {
    if (!cap?.outLen) return;
    const i16 = new Int16Array(cap.outLen);
    let o = 0; for (const part of cap.out) { i16.set(part, o); o += part.length; }
    cap.out = []; cap.outLen = 0;
    const u8 = new Uint8Array(i16.buffer); let bin = '';
    for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    post({ __lekaMeet: 'pcm', pcm16Base64: btoa(bin) });
  }
  function startPageCapture() {
    if (cap) return;
    const ctx = new AudioContext();
    const mix = ctx.createGain();
    const node = ctx.createScriptProcessor(4096, 1, 1);
    const sink = ctx.createGain(); sink.gain.value = 0; // processor must reach the destination to run; stays silent
    mix.connect(node); node.connect(sink); sink.connect(ctx.destination);
    const ratio = ctx.sampleRate / OUT_RATE;
    cap = { ctx, mix, node, sources: new Map(), out: [], outLen: 0, pos: 0 };
    node.onaudioprocess = (e) => {
      const x = e.inputBuffer.getChannelData(0);
      const part = new Int16Array(Math.ceil(x.length / ratio) + 1);
      let n = 0; let p = cap.pos;
      for (; p + ratio <= x.length; p += ratio) {
        const a = Math.floor(p); const b = Math.max(a + 1, Math.floor(p + ratio));
        let sum = 0; for (let k = a; k < b; k++) sum += x[k];
        const v = Math.max(-1, Math.min(1, sum / (b - a)));
        part[n++] = v < 0 ? v * 0x8000 : v * 0x7fff;
      }
      cap.pos = p - x.length < 0 ? 0 : p - x.length;
      cap.out.push(part.subarray(0, n)); cap.outLen += n;
      if (cap.outLen >= POST_SAMPLES) postPcm();
    };
    ctx.resume().catch(() => {});
    for (const t of liveRemoteAudio()) attach(t);
  }
  function stopPageCapture() {
    if (!cap) return;
    postPcm();
    for (const t of [...cap.sources.keys()]) detach(t);
    try { cap.node.disconnect(); cap.ctx.close(); } catch { /* ignore */ }
    cap = null;
  }
  window.addEventListener('message', (e) => {
    if (e.source !== window || e.data?.__lekaMeet !== 'cmd') return;
    if (e.data.cmd === 'capture-start') startPageCapture();
    else if (e.data.cmd === 'capture-stop') stopPageCapture();
  });
})();
