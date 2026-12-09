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

  const localTracks = new WeakSet(); // our own mic: never counted as meeting audio
  md.getUserMedia = async function getUserMedia(constraints) {
    const stream = await original(constraints);
    try {
      for (const track of stream.getTracks()) localTracks.add(track);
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
  // Meet may also reach WebRTC in ways the constructor wrap above doesn't see, so we
  // also note every media element that is given a MediaStream to play.
  const players = new Set();
  // duck-typed: a stream made in another frame isn't an instance of this window's MediaStream
  const isStream = (v) => !!v && typeof v.getAudioTracks === 'function';
  const srcDesc = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'srcObject');
  if (srcDesc?.set) {
    Object.defineProperty(HTMLMediaElement.prototype, 'srcObject', {
      ...srcDesc,
      set(v) {
        srcDesc.set.call(this, v);
        try { if (isStream(v)) players.add(this); else players.delete(this); } catch { /* never break Meet */ }
      },
    });
  }
  // ...and every stream Meet routes into Web Audio (in case it plays audio that way)
  const graphStreams = new Set();
  const ctxProto = window.AudioContext?.prototype;
  const origMSS = ctxProto?.createMediaStreamSource;
  if (origMSS) {
    ctxProto.createMediaStreamSource = function createMediaStreamSource(stream) {
      const source = Reflect.apply(origMSS, this, arguments);
      try {
        if (this !== cap?.ctx && isStream(stream)) {
          graphStreams.add(stream);
          if (cap) for (const t of stream.getAudioTracks()) if (isRemoteAudio(t)) attach(t);
        }
      } catch { /* never break Meet */ }
      return source;
    };
  }
  document.documentElement.dataset.lekaHook = '1'; // lets the content script know we're here

  const OUT_RATE = 16000;
  const POST_SAMPLES = 4000; // 0.25 s per message
  // a microphone (ours or any other) carries a device group id; tracks received over WebRTC don't
  const isDevice = (t) => { try { return !!t.getSettings?.().groupId; } catch { return false; } };
  const isRemoteAudio = (t) => t?.kind === 'audio' && t.readyState === 'live' && !localTracks.has(t) && !isDevice(t);
  // Every live remote audio track: from Meet's peer connections and from whatever
  // media elements are playing streams (the audio Meet plays), minus our own mic.
  function liveRemoteAudio() {
    const out = new Set();
    const add = (t) => { if (isRemoteAudio(t)) out.add(t); };
    for (const pc of pcs) {
      if (pc.signalingState === 'closed') { pcs.delete(pc); continue; }
      try { for (const r of pc.getReceivers()) add(r.track); } catch { /* closed */ }
    }
    const els = new Set(players);
    try { for (const el of document.querySelectorAll('audio,video')) els.add(el); } catch { /* ignore */ }
    for (const st of [...graphStreams]) {
      const ts = st.getAudioTracks();
      if (!ts.some((t) => t.readyState === 'live')) { graphStreams.delete(st); continue; }
      ts.forEach(add);
    }
    for (const el of els) {
      const so = el.srcObject;
      if (!isStream(so)) { players.delete(el); continue; }
      for (const t of so.getAudioTracks()) add(t);
    }
    return [...out];
  }
  function attach(track) {
    if (!cap || cap.sources.has(track)) return;
    for (const t of cap.sources.keys()) if (t.id === track.id) return; // same track seen twice
    const ms = new MediaStream([track]);
    const src = cap.ctx.createMediaStreamSource(ms);
    src.connect(cap.mix);
    // Chromium only feeds remote WebRTC audio into Web Audio while a media element consumes it
    const el = new Audio(); el.muted = true;
    if (srcDesc?.set) srcDesc.set.call(el, ms); else el.srcObject = ms; // recorder playback is not a player supplied by Meet
    el.play().catch(() => {});
    const ended = () => detach(track);
    cap.sources.set(track, { src, el, ended });
    track.addEventListener('ended', ended, { once: true });
  }
  function detach(track) {
    const s = cap?.sources.get(track); if (!s) return;
    track.removeEventListener('ended', s.ended);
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
    cap.posted++;
  }
  // mono Float32 at the context rate -> 16 kHz int16, posted every POST_SAMPLES
  function consume(c, x) {
    if (cap !== c) return;
    const ratio = c.ctx.sampleRate / OUT_RATE;
    const part = new Int16Array(Math.ceil(x.length / ratio) + 1);
    let n = 0; let p = c.pos;
    for (; p + ratio <= x.length; p += ratio) {
      const a = Math.floor(p); const b = Math.max(a + 1, Math.floor(p + ratio));
      let sum = 0; for (let k = a; k < b; k++) sum += x[k];
      const v = Math.max(-1, Math.min(1, sum / (b - a)));
      part[n++] = v < 0 ? v * 0x8000 : v * 0x7fff;
    }
    c.pos = p - x.length < 0 ? 0 : p - x.length;
    c.out.push(part.subarray(0, n)); c.outLen += n;
    if (c.outLen >= POST_SAMPLES) postPcm();
  }
  // AudioWorklet when the extension's worklet file can be loaded into the page;
  // otherwise the older ScriptProcessorNode (deprecated, but works everywhere).
  async function attachProcessor(c, workletUrl) {
    if (workletUrl && c.ctx.audioWorklet) {
      try {
        await c.ctx.audioWorklet.addModule(workletUrl);
        if (cap !== c) return;
        const node = new AudioWorkletNode(c.ctx, 'leka-page-pcm', { numberOfInputs: 1, numberOfOutputs: 0 });
        node.port.onmessage = (e) => consume(c, e.data);
        c.mix.connect(node); c.node = node; c.kind = 'worklet';
        return;
      } catch { /* blocked by the page or unsupported: fall back */ }
    }
    if (cap !== c) return;
    const node = c.ctx.createScriptProcessor(4096, 1, 1);
    const sink = c.ctx.createGain(); sink.gain.value = 0; // processor must reach the destination to run; stays silent
    c.mix.connect(node); node.connect(sink); sink.connect(c.ctx.destination);
    node.onaudioprocess = (e) => consume(c, e.inputBuffer.getChannelData(0));
    c.node = node; c.kind = 'script-processor';
  }
  function startPageCapture(workletUrl) {
    if (cap) return;
    const ctx = new AudioContext();
    const mix = ctx.createGain();
    cap = { ctx, mix, node: null, kind: '', sources: new Map(), out: [], outLen: 0, pos: 0, posted: 0, status: '', ticks: 0 };
    attachProcessor(cap, workletUrl).then(() => { document.documentElement.dataset.lekaPcm = cap?.kind || ''; });
    ctx.resume().catch(() => {});
    // Meet adds and swaps audio streams as people join and speak; keep the mix current
    const sync = () => {
      if (!cap) return;
      if (cap.ctx.state === 'suspended') cap.ctx.resume().catch(() => {});
      for (const t of liveRemoteAudio()) attach(t);
      for (const t of [...cap.sources.keys()]) if (t.readyState !== 'live') detach(t);
      // what the hook can see of the meeting's audio; the content script passes it on, so the
      // panel can tell a quiet meeting from audio the hook never found
      const seen = { attached: cap.sources.size, pcs: pcs.size, players: players.size, graph: graphStreams.size, ctx: cap.ctx.state, kind: cap.kind };
      const key = JSON.stringify(seen);
      if (key !== cap.status || cap.ticks % 15 === 0) document.documentElement.dataset.lekaAudio = JSON.stringify({ ...seen, posted: cap.posted });
      cap.status = key; cap.ticks++;
    };
    cap.timer = setInterval(sync, 1000);
    sync();
  }
  function stopPageCapture() {
    if (!cap) return;
    postPcm();
    clearInterval(cap.timer);
    for (const t of [...cap.sources.keys()]) detach(t);
    try { cap.node?.disconnect(); cap.ctx.close(); } catch { /* ignore */ }
    cap = null;
    delete document.documentElement.dataset.lekaAudio;
  }
  window.addEventListener('message', (e) => {
    if (e.source !== window || e.data?.__lekaMeet !== 'cmd') return;
    const url = typeof e.data.workletUrl === 'string' && /^chrome-extension:\/\//.test(e.data.workletUrl) ? e.data.workletUrl : '';
    if (e.data.cmd === 'capture-start') startPageCapture(url);
    else if (e.data.cmd === 'capture-stop') {
      stopPageCapture();
      if (e.data.stopId) post({ __lekaMeet: 'stopped', stopId: e.data.stopId });
    }
  });
})();
