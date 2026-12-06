// The result of the last meeting, shown after it stops: it is kept under Past sessions,
// what happened to its files, and how its summary is doing. Shared by both side panels.
import { icon } from './icons.js';
import { friendlyError } from './feedback.js';

const STATE_ICON = { ok: 'check', busy: 'busy', error: 'alert', warn: 'alert', off: 'dash' };
const STEP_TEXT = {
  'waiting-recording': 'Waiting for the recording…',
  transcribing: 'Transcribing…',
  cleaning: 'Cleaning speakers…',
  summarizing: 'Summarizing…',
};

// The summary line, from the session's background work.
export function summaryLine(sess) {
  const post = sess?.post;
  if (!post) return sess?.summary ? { state: 'ok', text: 'Summary ready.' } : { state: 'off', text: 'No summary yet.' };
  if (post.step === 'error') return { state: 'error', text: `Summary couldn't finish: ${friendlyError(post.error).title}.` };
  if (post.step === 'done') return { state: 'ok', text: sess.summary || post.steps?.includes('summarize') ? 'Summary ready.' : 'Transcript ready.' };
  if (post.step === 'transcribing' && post.progress?.total) return { state: 'busy', text: `Transcribing ${post.progress.done} of ${post.progress.total}…` };
  return { state: 'busy', text: STEP_TEXT[post.step] || 'Working…' };
}

export function meetingTitle(sess) {
  const name = sess?.title || sess?.meetingCode || 'Last meeting';
  const ms = sess?.startedAt && sess?.endedAt ? Date.parse(sess.endedAt) - Date.parse(sess.startedAt) : 0;
  const min = Math.round(ms / 60000);
  return ms > 0 ? `${name} · ${min < 1 ? 'under a minute' : `${min} min`}` : name;
}

// Fill one line: <li> with an icon, the text, and an optional action button.
export function setLine(li, { state, text, action = '' }) {
  if (!li) return false;
  const changed = li.dataset.state !== state || li.querySelector('.result-text')?.textContent !== text;
  li.dataset.state = state;
  const want = STATE_ICON[state];
  const have = li.querySelector(':scope > svg.icon');
  if (have?.dataset.iconName !== want) {
    have?.remove();
    if (want) li.prepend(icon(want));
  }
  const t = li.querySelector('.result-text');
  if (t && t.textContent !== text) t.textContent = text;
  const btn = li.querySelector('.result-action');
  if (btn) { btn.hidden = !action; if (action && btn.textContent !== action) btn.textContent = action; }
  return changed;
}
