// Transcript export. Speaker-labeled. No DOM.

const pad = (n, len = 2) => String(n).padStart(len, '0');

function msToClock(ms, sep) {
  const t = Math.max(0, Math.round(ms || 0));
  const h = Math.floor(t / 3600000);
  const m = Math.floor((t % 3600000) / 60000);
  const s = Math.floor((t % 60000) / 1000);
  const frac = t % 1000;
  return `${pad(h)}:${pad(m)}:${pad(s)}${sep}${pad(frac, 3)}`;
}

const vttEscape = (s) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function toTXT(segments) {
  return segments
    .filter((s) => s.text)
    .map((s) => `${s.speaker || 'Unknown'}: ${s.text}`)
    .join('\n');
}

export function toVTT(segments) {
  const cues = segments
    .filter((s) => s.text)
    .map((s, i) => {
      const start = msToClock(s.startMs, '.');
      let endMs = s.endMs;
      if (!(endMs > (s.startMs || 0))) endMs = (s.startMs || 0) + 2000; // ensure non-empty cue
      const end = msToClock(endMs, '.');
      const speaker = s.speaker ? `<v ${vttEscape(s.speaker)}>` : '';
      return `${i + 1}\n${start} --> ${end}\n${speaker}${vttEscape(s.text)}`;
    });
  return `WEBVTT\n\n${cues.join('\n\n')}\n`;
}

export function toSRT(segments) {
  return segments
    .filter((s) => s.text)
    .map((s, i) => {
      const start = msToClock(s.startMs, ',');
      let endMs = s.endMs;
      if (!(endMs > (s.startMs || 0))) endMs = (s.startMs || 0) + 2000;
      const end = msToClock(endMs, ',');
      const speaker = s.speaker ? `${s.speaker}: ` : '';
      return `${i + 1}\n${start} --> ${end}\n${speaker}${s.text}`;
    })
    .join('\n\n') + '\n';
}
