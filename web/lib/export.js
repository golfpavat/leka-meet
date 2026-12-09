// Transcript export. Speaker-labeled. No DOM.
import { segmentStartMs } from './captions.js';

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

// Caption rows only know when a line finished, so give them a short cue ending there;
// corrections can change that time, so sort cues before writing either subtitle format.
function timedSegments(segments, startedAt) {
  return segments
    .filter((s) => s.text)
    .map((s) => {
      const from = segmentStartMs(s, startedAt);
      const end = Number(s.endMs) || 0;
      if (Number.isFinite(end) && end > 1e12) {
        const startMs = Math.max(0, from - 2000);
        return { s, startMs, endMs: Math.max(from, startMs + 2000) };
      }
      return { s, startMs: from, endMs: Number.isFinite(end) && end > from ? end : from + 2000 };
    })
    .sort((a, b) => a.startMs - b.startMs);
}

export function toVTT(segments, startedAt) {
  const cues = timedSegments(segments, startedAt).map(({ s, startMs, endMs }, i) => {
    const start = msToClock(startMs, '.');
    const end = msToClock(endMs, '.');
    const speaker = s.speaker ? `<v ${vttEscape(s.speaker)}>` : '';
    return `${i + 1}\n${start} --> ${end}\n${speaker}${vttEscape(s.text)}`;
  });
  return `WEBVTT\n\n${cues.join('\n\n')}\n`;
}

export function toSRT(segments, startedAt) {
  return timedSegments(segments, startedAt)
    .map(({ s, startMs, endMs }, i) => {
      const start = msToClock(startMs, ',');
      const end = msToClock(endMs, ',');
      const speaker = s.speaker ? `${s.speaker}: ` : '';
      return `${i + 1}\n${start} --> ${end}\n${speaker}${s.text}`;
    })
    .join('\n\n') + '\n';
}
