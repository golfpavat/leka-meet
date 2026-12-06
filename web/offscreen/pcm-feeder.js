// AudioWorklet source: plays 16 kHz int16 PCM pushed from the Meet page (port
// messages), resampled to the context rate. Page-captured meeting audio thus
// enters the same mix as a tab stream would. A small jitter buffer (0.3 s)
// avoids crackle; if more than 2 s piles up, it skips ahead to stay live.
const IN_RATE = 16000;
class PcmFeeder extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buf = new Float32Array(0);
    this.pos = 0;              // read position in buf (fractional, input samples)
    this.step = IN_RATE / sampleRate;
    this.started = false;
    this.port.onmessage = (e) => {
      const i16 = e.data;
      const next = new Float32Array(this.buf.length + i16.length);
      next.set(this.buf);
      for (let i = 0; i < i16.length; i++) next[this.buf.length + i] = i16[i] / 32768;
      this.buf = next;
      const ahead = this.buf.length - this.pos;
      if (ahead > IN_RATE * 2) this.pos = this.buf.length - IN_RATE * 0.3; // too far behind: catch up
    };
  }
  process(_inputs, outputs) {
    const out = outputs[0][0];
    if (!this.started && this.buf.length - this.pos >= IN_RATE * 0.3) this.started = true;
    for (let i = 0; i < out.length; i++) {
      const idx = Math.floor(this.pos);
      if (!this.started || idx + 1 >= this.buf.length) { out[i] = 0; this.started = false; continue; } // starved: silence, rebuffer
      const f = this.pos - idx;
      out[i] = this.buf[idx] + (this.buf[idx + 1] - this.buf[idx]) * f;
      this.pos += this.step;
    }
    const drop = Math.floor(this.pos);
    if (drop > 8192) { this.buf = this.buf.slice(drop); this.pos -= drop; }
    return true;
  }
}
registerProcessor('pcm-feeder', PcmFeeder);
