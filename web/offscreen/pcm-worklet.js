// AudioWorklet: mix available inputs (input0 = tab, input1 = mic) to mono and
// forward Float32 samples. Clipping is handled at WAV encode time.
class PcmRecorder extends AudioWorkletProcessor {
  process(inputs, outputs) {
    // determine frame count from any present input
    let frames = 0;
    for (const input of inputs) {
      if (input && input.length && input[0]) { frames = input[0].length; break; }
    }
    if (frames === 0) return true;

    const mono = new Float32Array(frames);
    let activeInputs = 0;
    for (const input of inputs) {
      if (!input || input.length === 0) continue;
      activeInputs++;
      const channels = input.length;
      // average channels of THIS input to mono first, then mix inputs
      const inputMono = new Float32Array(frames);
      for (let ch = 0; ch < channels; ch++) {
        const data = input[ch];
        if (!data) continue;
        for (let i = 0; i < frames && i < data.length; i++) inputMono[i] += data[i];
      }
      if (channels > 1) { for (let i = 0; i < frames; i++) inputMono[i] /= channels; }
      for (let i = 0; i < frames; i++) mono[i] += inputMono[i];
    }
    // normalize by number of active inputs to reduce clipping; WAV still clamps
    if (activeInputs > 1) { const n = activeInputs; for (let i = 0; i < frames; i++) mono[i] /= n; }

    outputs[0][0].set(mono);
    this.port.postMessage(mono, [mono.buffer]);
    return true;
  }
}
registerProcessor('pcm-recorder', PcmRecorder);
