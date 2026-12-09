// The folder a meeting's files are saved in: its title in lower case, words joined by
// "_", then when it started, e.g. "meet_tdg_egg_digital_iso_presentation_20261208.165900".
// Letters of any language are kept (a Thai title stays readable); everything else
// (spaces, "-", "|", punctuation) becomes one "_". Shared by both builds.

// Meet decorates its tab title on either end. Older sessions may still have those decorations.
export function meetingTitleText(title) {
  return typeof title === 'string'
    ? title.trim().replace(/^Meet\s*[-–]\s*/i, '').replace(/\s*[-|]\s*(?:Google Meet|Microsoft Teams)$/i, '').trim()
    : '';
}

const pad = (n, w = 2) => String(n).padStart(w, '0');

// "Meet - TDG-EGG Digital | ISO Presentation" -> "meet_tdg_egg_digital_iso_presentation"
export function slugTitle(title, max = 80) {
  const slug = String(title || '').normalize('NFKC').toLocaleLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, '_')
    .replace(/^_+|_+$/g, '');
  // cut on a whole character, never inside a combining mark or surrogate pair
  const chars = [...slug];
  return (chars.length > max ? chars.slice(0, max).join('').replace(/\p{M}+$/u, '') : slug).replace(/_+$/, '');
}

// Local start time as yyyymmdd.hhmmss.
export function stamp(when) {
  const d = new Date(when);
  if (Number.isNaN(d.getTime())) return 'undated';
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}.${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

export function meetingFolderName(session) {
  const name = slugTitle(session?.title) || slugTitle(session?.meetingCode) || 'meeting';
  return `${name}_${stamp(session?.startedAt || Date.now())}`;
}
