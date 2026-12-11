// Offscreen document: capture MEETING TAB + MICROPHONE, mix; chunked 16kHz mono WAV + 16 kHz WAV or Opus recording.
//
//  - Tab audio: chrome.tabCapture stream (remote participants + page audio).
//    Re-routed to output so YOU still hear the meeting.
//  - Microphone: navigator.mediaDevices.getUserMedia (your voice; Google Meet does
//    NOT play your own voice back into the tab). Tapped for recording; NOT routed
//    to output (no self-echo / feedback).
//  - Same mic as Google Meet: the Meet tab reports the label of the mic Meet
//    opened (meet-mic-hook.js); device IDs differ per origin, so we match by
//    label here. A manual `micDeviceId` always wins. While Meet is muted, the
//    mic track is disabled (silence) so the recording respects mute.
//
// Two outputs:
//   A) live chunked transcription -> 'mt:audio-chunk' (small WAVs)
//   B) full-session recording    -> 'mt:recording-ready' (format and duration)
//
// Only chrome.runtime messaging + web APIs are available here (no chrome.storage,
// no chrome.tabs, no chrome.downloads). Bridge everything to the service worker.

import { encodeWav, bufferToBase64, concatFloat32, to16k } from './wav.js';
import { float32ToInt16, int16ToBase64, base64ToInt16 } from '../lib/streaming-wav.js';
import { putRecording, getRecording, recordingBytes } from '../lib/recordings.js';

import { MSG } from '../lib/types.js';

const TARGET_SAMPLE_RATE = 16000;

let audioContext = null;
let tabStream = null;
let micStream = null;
let tabSource = null;
let micSource = null;
let workletNode = null;
let sessionId = null;
let chunkSeconds = 10;
let streamLive = true;            // emit live AUDIO_CHUNKs
let pending = [];                 // Float32 chunks not yet flushed
let pendingSamples = 0;
let totalSamplesSent = 0;         // for live offsetMs
let seq = 0;
let flushTimer = null;
let recorded = [];                // full-session PCM (mixed)
let streamToDisk = false;
let recordedSamples = 0;
let nativeChunks = [];
let nativeSamples = 0;
let opusRecorder = null;
let opusChunks = [];
let opusStopped = null;
let opusError = null;
let diskMessages = Promise.resolve();
let diskError = null;
let diskSeq = 0;

function queueDiskChunk(makeMessage) {
  diskMessages = diskMessages.then(async () => {
    if (diskError) return;
    const reply = await send({ ...await makeMessage(), sessionId, seq: diskSeq++ });
    if (!reply?.ok) throw new Error(reply?.error || 'Keep the side panel open while streaming to disk.');
  }).catch(err => { diskError = String(err.message || err); });
}

function flushRecordedWav(final = false) {
  const r = rate();
  if (!nativeSamples || (!final && nativeSamples < r)) return;
  const merged = concatFloat32(nativeChunks);
  // Resample complete seconds so fractional sample positions stay continuous.
  const count = final ? merged.length : r;
  const { pcm } = to16k(merged.subarray(0, count), r);
  nativeChunks = count < merged.length ? [merged.slice(count)] : [];
  nativeSamples = merged.length - count;
  if (!streamToDisk) recorded.push(pcm);
  else {
    const msg = { type: MSG.RECORDING_PCM, sessionId, pcm16Base64: int16ToBase64(float32ToInt16(pcm)), sampleRate: TARGET_SAMPLE_RATE };
    queueDiskChunk(() => msg);
  }
}

function startOpus(destination) {
  const mimeType = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus'].find(type => MediaRecorder.isTypeSupported(type));
  if (!mimeType) throw new Error('This browser cannot record Opus. Select WAV to record.');
  const recorder = new MediaRecorder(destination.stream, { mimeType, audioBitsPerSecond: 24000 });
  recorder.ondataavailable = ({ data }) => {
    if (!data.size) return;
    opusChunks.push(data);
    if (streamToDisk) {
      queueDiskChunk(async () => ({
        type: MSG.RECORDING_OPUS, sessionId, ext: mimeType.includes('webm') ? 'webm' : 'ogg',
        audioBase64: bufferToBase64(await data.arrayBuffer()),
      }));
    }
  };
  recorder.onerror = e => { opusError = e.error?.message || 'Opus encoding failed'; };
  opusStopped = new Promise(resolve => { recorder.onstop = resolve; });
  recorder.start(1000);
  opusRecorder = recorder;
}
let micMuted = false;             // follow Meet's mute
let pageAudio = false;            // meeting audio comes from the Meet page (tab capture refused)
let pageFeeder = null;            // AudioWorkletNode playing that PCM into the mix
let micLabel = null;              // label of the mic we are recording
let micFollowsMeet = false;       // false when the user picked a device manually
let micSwitching = Promise.resolve();
const MIC_CONSTRAINTS = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };

// keepalive port to service worker
let port = null;
try {
  port = chrome.runtime.connect({ name: 'keepalive' });
  setInterval(() => { try { port.postMessage({ type: MSG.KEEPALIVE }); } catch { /* ignore */ } }, 20000);
} catch { /* ignore */ }

// Chrome prefixes the virtual default devices ("Default - X", "Communications - X").
const bareLabel = (l) => (l || '').replace(/^(default|communications)\s*-\s*/i, '').trim().toLowerCase();

// Find our deviceId for the mic Meet uses, by label (IDs are per-origin).
async function deviceIdForLabel(label) {
  if (!label) return '';
  try {
    const mics = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput' && d.label);
    const exact = mics.find((d) => d.label === label);
    if (exact) return exact.deviceId;
    const bare = bareLabel(label);
    const loose = mics.find((d) => d.deviceId !== 'default' && d.deviceId !== 'communications' && bareLabel(d.label) === bare);
    return loose ? loose.deviceId : '';
  } catch { return ''; }
}

function applyMicMute() {
  try { micStream?.getAudioTracks().forEach((t) => { t.enabled = !micMuted; }); } catch { /* ignore */ }
}

function reportMic() {
  const track = micStream?.getAudioTracks()[0];
  micLabel = track?.label || null;
  send({ type: 'mt:mic-selected', deviceId: track?.getSettings?.().deviceId || null, label: micLabel, followsMeet: micFollowsMeet, muted: micMuted });
}

// Set while Stop tears the recorder down: a mic switch that finishes meanwhile must not
// wire a new track in (it would stay live until the browser notices).
let releasingCapture = false;
// A mic switch also belongs to the capture it started in: the offscreen document can outlive
// one recording (a decode job), and a late switch must not replace the next recording's mic.
let captureGeneration = 0;

// Meet switched mic: reopen ours on the same device and re-wire it into the mix.
async function switchMicTo(label) {
  if (!micStream || !audioContext || !workletNode || !label) return;
  if (bareLabel(label) === bareLabel(micLabel)) return;
  const generation = captureGeneration;
  const id = await deviceIdForLabel(label);
  if (!id || generation !== captureGeneration || releasingCapture) return;
  let next;
  try { next = await navigator.mediaDevices.getUserMedia({ audio: { ...MIC_CONSTRAINTS, deviceId: { exact: id } }, video: false }); }
  catch (err) { send({ type: MSG.CAPTURE_ERROR, error: `switching mic to "${label}" failed: ${err?.message || err}` }); return; }
  if (generation !== captureGeneration || releasingCapture || !audioContext || !workletNode) { next.getTracks().forEach((t) => t.stop()); return; } // stopped, or another recording started meanwhile
  try { micSource?.disconnect(); } catch { /* ignore */ }
  try { micStream?.getTracks().forEach((t) => t.stop()); } catch { /* ignore */ }
  micStream = next;
  micSource = audioContext.createMediaStreamSource(micStream);
  micSource.connect(workletNode, 0, 1);
  if (meters?.mic) micSource.connect(meters.mic);
  applyMicMute();
  reportMic();
}

function setMicState({ muted, label }) {
  if (typeof muted === 'boolean' && muted !== micMuted) { micMuted = muted; applyMicMute(); reportMic(); }
  if (micFollowsMeet && label) micSwitching = micSwitching.then(() => switchMicTo(label)).catch(() => {});
}

function send(message) { try { return chrome.runtime.sendMessage(message).catch(() => {}); } catch { return Promise.resolve(); } }

async function startCapture(opts) {
  await stopCapture(); // clean any prior state
  captureGeneration++; // mic switches queued for the old capture are dropped
  sessionId = opts.sessionId;
  chunkSeconds = opts.chunkSeconds || 10;
  streamLive = opts.recordMode !== 'record-only';
  streamToDisk = !!opts.streamToDisk;
  pending = []; pendingSamples = 0; totalSamplesSent = 0; seq = 0;
  recorded = []; recordedSamples = 0; nativeChunks = []; nativeSamples = 0; opusChunks = []; opusError = null; diskMessages = Promise.resolve();
  diskError = null; diskSeq = 0;

  const captureMic = opts.captureMic !== false;   // default: record mic too
  const captureTab = opts.captureTab !== false;   // default: capture meeting tab
  pageAudio = captureTab && !!opts.pageAudio;

  // ---- acquire tab stream ----
  if (captureTab && opts.streamId) {
    try {
      tabStream = await navigator.mediaDevices.getUserMedia({
        audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: opts.streamId } },
        video: false,
      });
    } catch (err) {
      await stopCapture();
      const error = new Error(`tab getUserMedia failed: ${err?.message || err}`);
      error.tabStreamUnavailable = err?.name === 'NotFoundError';
      throw error;
    }
  }

  // ---- acquire microphone stream (same device as Meet if micDeviceId given) ----
  if (captureMic) {
    micFollowsMeet = !opts.micDeviceId;
    micMuted = opts.meetMicMuted === true;
    const deviceId = opts.micDeviceId || await deviceIdForLabel(opts.meetMicLabel);
    const mic = deviceId ? { ...MIC_CONSTRAINTS, deviceId: { exact: deviceId } } : { ...MIC_CONSTRAINTS };
    try {
      micStream = await navigator.mediaDevices.getUserMedia({ audio: mic, video: false });
      applyMicMute();
      reportMic(); // which device we actually got
    } catch (err) {
      const error = `mic getUserMedia failed: ${err?.message || err} (is mic permission granted?)`;
      // continue with tab-only if we have a tab stream
      if (!tabStream && !pageAudio) { await stopCapture(); throw new Error(error); }
      send({ type: MSG.CAPTURE_ERROR, error });
    }
  }

  try {
    // default-rate context: do NOT band-limit re-routed meeting playback.
    // Only the saved WAV is resampled.
    audioContext = new AudioContext();
    await audioContext.resume();
    await audioContext.audioWorklet.addModule(chrome.runtime.getURL('offscreen/pcm-worklet.js'));

    // two-input worklet: input0 = tab, input1 = mic
    workletNode = new AudioWorkletNode(audioContext, 'pcm-recorder', { numberOfInputs: 2, outputChannelCount: [1] });
    if (pageAudio) {
      // page-captured meeting audio → input0 (where a tab stream would go). Not routed to
      // the speakers: the Meet tab still plays its own audio in this mode.
      await audioContext.audioWorklet.addModule(chrome.runtime.getURL('offscreen/pcm-feeder.js'));
      pageFeeder = new AudioWorkletNode(audioContext, 'pcm-feeder', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [1] });
      pageFeeder.connect(workletNode, 0, 0);
    }

    workletNode.port.onmessage = (e) => {
      const mono = e.data;
      recordedSamples += mono.length;
      if (!opusRecorder) {
        nativeChunks.push(mono);
        nativeSamples += mono.length;
        flushRecordedWav();
      }
      // live chunking (only when streaming to a provider; record-only doesn't need `pending`)
      if (streamLive) { pending.push(mono); pendingSamples += mono.length; maybeFlush(); }
    };

    if (tabStream) {
      tabSource = audioContext.createMediaStreamSource(tabStream);
      tabSource.connect(audioContext.destination);   // keep meeting audible
      tabSource.connect(workletNode, 0, 0);          // tap for recording -> input0
    }
    if (micStream) {
      micSource = audioContext.createMediaStreamSource(micStream);
      // CRITICAL: do NOT connect mic to destination (no self-echo/feedback)
      micSource.connect(workletNode, 0, 1);          // tap for recording -> input1
    }
    if (opts.recordFormat === 'opus') {
      const destination = audioContext.createMediaStreamDestination();
      destination.channelCount = 1;
      workletNode.connect(destination);
      startOpus(destination);
    } else {
      const silent = audioContext.createGain();
      silent.gain.value = 0;
      workletNode.connect(silent).connect(audioContext.destination);
    }

  } catch (err) {
    await stopCapture();
    throw new Error(`audio pipeline failed: ${err?.message || err}`);
  }

  // Full chunks go out as audio arrives (maybeFlush). The timer only catches a stalled stream,
  // and never sends a scrap: speech-to-text tends to invent words for near-empty clips.
  if (streamLive) flushTimer = setInterval(() => { if (pendingSamples >= rate() / 2) flush(); }, Math.max(1000, chunkSeconds * 1000));
  startMeters();
  send({ type: 'mt:capture-started', sessionId, capturingMic: !!micStream, capturingTab: !!tabStream || pageAudio, via: pageAudio ? 'page' : 'tab' });
}

const rate = () => audioContext?.sampleRate || TARGET_SAMPLE_RATE;
const samplesPerChunk = () => rate() * chunkSeconds;

function maybeFlush() {
  while (pendingSamples >= samplesPerChunk()) flush(samplesPerChunk());
}

function flush(n = pendingSamples) {
  if (n <= 0 || pendingSamples <= 0) return;
  const merged = concatFloat32(pending);
  const take = Math.min(n, merged.length);
  const slice = merged.subarray(0, take);
  const rest = merged.subarray(take);
  pending = rest.length ? [rest.slice()] : [];
  pendingSamples = rest.length;

  const r = rate();
  const wav = encodeWav(slice, r);
  const offsetMs = Math.round((totalSamplesSent / r) * 1000);
  totalSamplesSent += take;
  seq += 1;

  return send({
    type: MSG.AUDIO_CHUNK,
    sessionId,
    seq,
    wavBase64: bufferToBase64(wav),
    offsetMs,
    durationMs: Math.round((take / r) * 1000),
  });
}

async function flushAll() {
  if (streamLive && pendingSamples > 0) await flush(pendingSamples);
}

// One stop at a time: Stop pressed while the tab closes must not write the WAV twice
// (the second pass would overwrite the recording with an empty one).
let stopping = null;
function stopCapture() {
  if (!stopping) stopping = stopCaptureOnce().finally(() => { stopping = null; });
  return stopping;
}

async function stopCaptureOnce() {
  releasingCapture = true;
  stopMeters();
  if (flushTimer) { clearInterval(flushTimer); flushTimer = null; }
  if (workletNode) workletNode.port.onmessage = null;
  if (opusRecorder && opusRecorder.state !== 'inactive') opusRecorder.stop();
  if (opusRecorder) await opusStopped;
  else flushRecordedWav(true);
  // Release the microphone (and the tab) as soon as nothing more is captured: writing the
  // recording and the last STT request can take long, and the mic indicator would stay on.
  try { tabStream?.getTracks().forEach((t) => t.stop()); } catch { /* ignore */ }
  try { micStream?.getTracks().forEach((t) => t.stop()); } catch { /* ignore */ }
  await diskMessages;
  await flushAll();

  if (sessionId && (recordedSamples || opusChunks.length || opusError)) {
    const mime = opusRecorder ? opusRecorder.mimeType.split(';')[0] : 'audio/wav';
    const meta = {
      mime, ext: mime.split('/')[1], sampleRate: opusRecorder ? 48000 : TARGET_SAMPLE_RATE,
      durationMs: Math.round(recordedSamples / rate() * 1000),
      capturingMic: !!micStream, capturingTab: !!tabStream || pageAudio,
    };
    let stored = false;
    let error = opusError;
    try {
      if (opusRecorder && !opusChunks.length) throw new Error('The Opus encoder produced no audio.');
      if (!error && (opusRecorder || !streamToDisk)) {
        const bytes = opusRecorder ? await new Blob(opusChunks).arrayBuffer() : encodeWav(concatFloat32(recorded), TARGET_SAMPLE_RATE);
        await putRecording(sessionId, bytes, meta);
        stored = true;
      }
    } catch (err) { error = String(err?.message || err); }
    await send({ type: MSG.RECORDING_READY, sessionId, stored, streamed: streamToDisk && !diskError, error: error || (!stored && diskError), ...meta });
  }
  opusRecorder = null; opusStopped = null; opusChunks = []; sessionId = null;

  try { workletNode?.disconnect(); } catch { /* ignore */ }
  try { tabSource?.disconnect(); } catch { /* ignore */ }
  try { micSource?.disconnect(); } catch { /* ignore */ }
  try { pageFeeder?.disconnect(); } catch { /* ignore */ }
  pageFeeder = null; pageAudio = false;
  try { tabStream?.getTracks().forEach((t) => t.stop()); } catch { /* ignore */ }
  try { micStream?.getTracks().forEach((t) => t.stop()); } catch { /* ignore */ }
  try { await audioContext?.close(); } catch { /* ignore */ }
  workletNode = null; tabSource = null; micSource = null; tabStream = null; micStream = null; audioContext = null;
  releasingCapture = false;
  recorded = []; recordedSamples = 0; micLabel = null; micMuted = false;
}

// Keep decoded PCM here. Only one minute of WAV crosses runtime messaging per request.
const decodedRecordings = new Map();
async function decodeRecording({ id, action, seconds, index }) {
  if (action === 'close') { decodedRecordings.delete(id); return { ok: true }; }
  if (action === 'open') {
    const { bytes } = recordingBytes(await getRecording(id));
    const ctx = new OfflineAudioContext(1, 1, TARGET_SAMPLE_RATE);
    const audio = await ctx.decodeAudioData(bytes);
    const pcm = audio.getChannelData(0);
    const size = seconds * TARGET_SAMPLE_RATE;
    decodedRecordings.set(id, { pcm, size });
    return { total: Math.ceil(pcm.length / size) };
  }
  const { pcm, size } = decodedRecordings.get(id);
  const chunk = pcm.subarray(index * size, (index + 1) * size);
  return { wavBase64: bufferToBase64(encodeWav(chunk, TARGET_SAMPLE_RATE)), durationMs: Math.round(chunk.length / TARGET_SAMPLE_RATE * 1000) };
}

let starting = Promise.resolve();
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === MSG.DECODE_RECORDING) {
    decodeRecording(msg).then(sendResponse, err => sendResponse({ error: String(err.message || err) }));
    return true;
  }
  if (msg?.type === MSG.START_CAPTURE) {
    starting = starting.then(() => startCapture(msg)).then(
      () => sendResponse({ ok: true }),
      err => sendResponse({ error: String(err.message || err), tabStreamUnavailable: err.tabStreamUnavailable === true }),
    );
    return true;
  }
  if (msg?.type === 'mt:page-pcm') { // meeting audio from the Meet page (fallback)
    if (pageFeeder && msg.sessionId === sessionId && msg.pcm16Base64) { const i16 = base64ToInt16(msg.pcm16Base64); pageFeeder.port.postMessage(i16, [i16.buffer]); }
    return false;
  }
  if (msg?.type === MSG.SET_MIC_STATE) { setMicState(msg); sendResponse({ ok: true }); return false; }
  if (msg?.type === MSG.STOP_CAPTURE) {
    starting.then(stopCapture).then(() => sendResponse({ ok: true }), err => sendResponse({ error: String(err.message || err) }));
    return true;
  }
  return false;
});

send({ type: MSG.OFFSCREEN_READY });

// ---------- live sound levels, so the panel can show that each input is coming through ----------
// Measures the meeting audio and the microphone separately (before mixing); sends only the
// levels (0–1, or null when that input isn't recorded), never audio.
let meters = null;
function startMeters() {
  stopMeters();
  if (!audioContext) return;
  const tap = (node) => {
    if (!node) return null;
    const a = audioContext.createAnalyser();
    a.fftSize = 1024;
    node.connect(a);
    return a;
  };
  meters = { tab: tap(tabSource || pageFeeder), mic: tap(micSource), buf: new Float32Array(1024) };
  const level = (a) => {
    if (!a) return null;
    a.getFloatTimeDomainData(meters.buf);
    let sum = 0;
    for (const v of meters.buf) sum += v * v;
    const db = 20 * Math.log10(Math.sqrt(sum / meters.buf.length) || 1e-8);
    return Math.max(0, Math.min(1, (db + 60) / 50)); // -60 dB (silence) … -10 dB (loud)
  };
  meters.timer = setInterval(() => {
    if (!meters) return;
    send({ type: MSG.AUDIO_LEVELS, sessionId, tab: level(meters.tab), mic: level(meters.mic), micMuted: !!micMuted });
  }, 250);
}
function stopMeters() {
  if (!meters) return;
  clearInterval(meters.timer);
  for (const a of [meters.tab, meters.mic]) try { a?.disconnect(); } catch { /* ignore */ }
  meters = null;
}
