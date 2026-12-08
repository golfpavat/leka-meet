// AudioWorklet for the page-audio fallback (meet-mic-hook.js): collects the mixed
// meeting audio as mono Float32 and posts it in blocks of 4096 samples.
// Replaces the deprecated ScriptProcessorNode. Loaded into Meet's page from a
// web-accessible extension URL.
const BLOCK = 4096;
class LekaPagePcm extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buf = new Float32Array(BLOCK);
    this.n = 0;
    this.port.onmessage = (e) => { if (e.data === 'flush') this.flush(); };
  }
  flush() {
    if (!this.n) return;
    const out = this.buf.slice(0, this.n);
    this.port.postMessage(out, [out.buffer]);
    this.n = 0;
  }
  process(inputs) {
    const input = inputs[0];
    const x = input && input[0];
    if (!x) return true;
    const channels = input.length;
    for (let i = 0; i < x.length; i++) {
      let v = 0;
      for (let ch = 0; ch < channels; ch++) v += input[ch][i];
      this.buf[this.n++] = v / channels;
      if (this.n === BLOCK) this.flush();
    }
    return true;
  }
}
registerProcessor('leka-page-pcm', LekaPagePcm);
