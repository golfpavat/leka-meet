// Interaction feedback for the side panel:
//   - act(button, fn): press → busy (spinner after 150 ms, so fast actions never
//     flash) → done (check, 0.9 s) or error (red edge, 1.2 s) + error card.
//   - toast(text): a quiet confirmation for setting changes, copy, download.
//   - showError(err, { near }): a plain-language card (title, 1–3 steps, raw details folded),
//     shown where the problem is: under the field it is about (scrolled to, marked invalid,
//     focused; cleared when you edit it), else under the button that was pressed, else at
//     the top of the page.
// Motion rules for this UI live in sidepanel/MOTION.md. Browser-API free, so the
// Chrome (web/) and Firefox (web-firefox/) panels share this file verbatim.
import { APP_NAME } from '../lib/brand.js';

const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
// Motion is a nicety: no Web Animations API (or reduced motion) → no animation, same result.
const canAnimate = (el) => !reduced() && typeof el?.animate === 'function';
const EASE_OUT = 'cubic-bezier(0.23, 1, 0.32, 1)';
const DONE_MS = 900;
const ERROR_MS = 1200;

// Raw error text → what happened + what to do. First match wins.
const RULES = [
  [/^Could not attach to this meeting/i, 'Couldn’t connect to the meeting', ['Allow this extension access to the meeting site, then press Start again in the call tab.']],
  [/not been invoked|activeTab|cannot capture a tab|chrome pages cannot be captured|getMediaStreamId/i,
    "Can't capture the meeting tab", ['Reload the meeting tab, then press Start.', `Still failing? Click the ${APP_NAME} toolbar icon on the meeting tab, then Start.`]],
  [/active stream/i, 'This tab is already being recorded', ['Press Stop, then Start again.']],
  [/reload the meeting tab|Receiving end does not exist|Could not establish connection/i, 'Reload the meeting tab', ['Reload the meeting tab (the extension was added after it opened), then press Start.']],
  [/NotFoundError|Requested device not found|OverconstrainedError|Could not start audio source/i,
    'Microphone not found', ['Set Microphone to “Same as meeting”, then press Start.']],
  [/mic(rophone)? (permission|getUserMedia)|NotAllowedError|Permission denied|Permission dismissed/i,
    'Microphone is blocked', [`Allow the microphone for ${APP_NAME}, then press Start.`, 'Or untick “Record my microphone too”.']],
  [/Open a Google Meet or Teams tab/i, 'No meeting tab', ['Open your meeting in this window, then press Start.']],
  [/No API key/i, 'API key missing', ['Add your key under AI provider or Speech-to-text, then Save.']],
  [/\b40[13]\b|invalid.?api.?key|unauthori[sz]ed|incorrect api key/i, 'API key rejected', ['Paste the key again, then Save.']],
  [/\b429\b|rate limit/i, 'Rate limit reached', ['Wait a minute. Recording continues and retries.']],
  [/\b404\b|model.{0,40}(not found|does not exist)|decommissioned/i, 'Model not found', ['Check the model name, or clear it to use the default.']],
  [/can'?t transcribe|cannot transcribe|LLM-only|no audio transcription/i,
    "This provider can't transcribe audio", ['Under Speech-to-text, pick Groq (or another provider), then Save.']],
  [/Failed to fetch|NetworkError|net::ERR_|Load failed/i, "Can't reach the provider", ['Check your connection and the base URL.', 'Press Save once to allow access to it.']],
  [/not (been )?granted/i, 'Access not allowed', ['Press Save again and choose Allow.']],
  // Chrome: the helper's manifest exists but doesn't list this copy's ID (a copy loaded
  // with "Load unpacked" gets a new ID on each computer)
  [/native messaging host is forbidden/i, `The helper doesn't allow this copy of ${APP_NAME}`,
    ['Under AI provider, open Set up the helper and run its command. It adds this copy’s ID.', 'Quit the browser completely and open it again.']],
  [/Native host has exited|Failed to start native messaging host|communicating with the native messaging host/i, "The helper didn't start",
    ['Check that Node.js 18 or newer is installed.', 'Run the command under Set up the helper again, then reopen the browser.']],
  [/native messaging host|native host|nativeMessaging|native application/i, 'Local CLI helper not installed',
    ['Under AI provider, open Set up the helper and follow its steps.', 'Quit the browser completely and open it again.']],
  [/offscreen|audio pipeline/i, "The recorder didn't start", ['Reload the extension, then press Start again.']],
  [/No recording/i, 'No recording yet', ['Record with “Microphone + tab audio”, then try again.']],
  [/No active session|Nothing to summarize/i, 'Nothing to work on yet', ['Start a recording first.']],
  [/clipboard|Document is not focused/i, "Couldn't copy", ['Click inside the panel, then press Copy again.']],
];

export function friendlyError(err) {
  if (err?.feedback) return { detail: '', ...err.feedback };
  const raw = String(err?.message || err || '').trim();
  for (const [re, title, steps] of RULES) if (re.test(raw)) return { title, steps, detail: raw };
  return { title: 'Something went wrong', steps: ['Try again. If it keeps happening, share the details below.'], detail: raw };
}

// An Error that already carries its friendly text (title + steps).
// field: the input (element or id) the problem is about; the card is shown under it.
export function feedbackError(title, steps, detail = '', { field = null } = {}) {
  const e = new Error(title); e.feedback = { title, steps, detail, field }; return e;
}

// fieldFor(friendly, err) → the input (element or id) an error is about, or null. Lets a page
// point e.g. "API key missing" at its key field.
export function createFeedback({ errorsEl, announce = () => {}, fieldFor = () => null }) {
  const timers = new WeakMap();
  let current = null; // { card, field, onEdit }
  const byId = (x) => (typeof x === 'string' ? document.getElementById(x) : x) || null;
  const shown = (el) => !!el?.isConnected && el.getClientRects().length > 0;

  function setState(btn, state, ms) {
    if (!btn) return;
    clearTimeout(timers.get(btn));
    if (!state) { delete btn.dataset.state; btn.removeAttribute('aria-busy'); return; }
    btn.dataset.state = state;
    btn.setAttribute('aria-busy', String(state === 'busy'));
    if (ms) timers.set(btn, setTimeout(() => setState(btn, null), ms));
  }

  function clearError() {
    const was = current;
    current = null;
    const card = was?.card || errorsEl.firstElementChild;
    if (was?.field) {
      was.field.removeAttribute('aria-invalid');
      const ids = (was.field.getAttribute('aria-describedby') || '').split(' ').filter((x) => x && x !== card?.id);
      if (ids.length) was.field.setAttribute('aria-describedby', ids.join(' ')); else was.field.removeAttribute('aria-describedby');
      for (const t of ['input', 'change']) was.field.removeEventListener(t, was.onEdit);
    }
    if (!card) return;
    if (!canAnimate(card)) { card.remove(); return; }
    // exits are quicker than entrances
    card.animate([{ opacity: 1 }, { opacity: 0, transform: 'translateY(-4px)' }], { duration: 120, easing: 'ease-in' })
      .finished.then(() => card.remove(), () => card.remove());
  }

  // Put the card where the problem is. Returns the field it is about (if any).
  function place(card, f, err, near) {
    const field = [f.field, fieldFor(f, err)].map(byId).find(shown) || null;
    const button = shown(near) ? near : null;
    if (field) {
      (field.closest('.field, .row-item, label') || field).after(card);
      field.setAttribute('aria-invalid', 'true');
      field.setAttribute('aria-describedby', [field.getAttribute('aria-describedby'), card.id].filter(Boolean).join(' '));
      return field;
    }
    if (button) (button.closest('.row, .actions') || button).after(card);
    else errorsEl.replaceChildren(card);
    return null;
  }

  let cardSeq = 0;
  function showError(err, { near = null } = {}) {
    clearError();
    const f = friendlyError(err);
    const card = document.createElement('div');
    card.className = 'error-card';
    card.id = `error-card-${++cardSeq}`;
    const head = document.createElement('div'); head.className = 'error-head';
    const title = document.createElement('strong'); title.textContent = f.title;
    const close = document.createElement('button');
    close.type = 'button'; close.className = 'error-close'; close.setAttribute('aria-label', 'Dismiss'); close.textContent = '×';
    close.addEventListener('click', clearError);
    head.append(title, close);
    card.append(head);
    if (f.steps?.length === 1) { const p = document.createElement('p'); p.textContent = f.steps[0]; card.append(p); }
    else if (f.steps?.length) {
      const ol = document.createElement('ol');
      for (const s of f.steps) { const li = document.createElement('li'); li.textContent = s; ol.append(li); }
      card.append(ol);
    }
    if (f.detail && f.detail !== f.title) {
      const d = document.createElement('details'); const s = document.createElement('summary'); s.textContent = 'Details';
      const code = document.createElement('code'); code.textContent = f.detail.slice(0, 400);
      d.append(s, code); card.append(d);
    }
    const field = place(card, f, err, near);
    if (card.parentElement !== errorsEl) card.classList.add('inline');
    if (canAnimate(card)) {
      card.animate([{ opacity: 0, transform: 'translateY(-4px) scale(0.98)' }, { opacity: 1, transform: 'none' }], { duration: 180, easing: EASE_OUT });
    }
    const behavior = reduced() ? 'auto' : 'smooth';
    if (field) {
      // show the field with its card, and put the cursor in it; editing it clears the error
      (field.closest('.field, .row-item, label') || field).scrollIntoView?.({ block: 'center', behavior });
      field.focus?.({ preventScroll: true });
      const onEdit = () => { if (current?.field === field) clearError(); };
      for (const t of ['input', 'change']) field.addEventListener(t, onEdit);
      current = { card, field, onEdit };
    } else {
      card.scrollIntoView?.({ block: 'nearest', behavior });
      current = { card, field: null, onEdit: null };
    }
    announce(`${f.title}. ${(f.steps || []).join(' ')}`);
  }

  // Run an action from a button with busy / done / error feedback.
  // fn may return false to mean "nothing happened" (no check mark).
  async function act(btn, fn) {
    if (btn?.dataset.state === 'busy') return undefined;
    clearError();
    setState(btn, 'busy');
    try {
      const r = await fn();
      if (r === false) setState(btn, null); else setState(btn, 'done', DONE_MS);
      return r;
    } catch (err) {
      if (err?.name === 'AbortError') { setState(btn, null); return undefined; } // user cancelled a picker
      setState(btn, 'error', ERROR_MS);
      showError(err, { near: btn });
      return undefined;
    }
  }

  let toastEl = null; let toastTimer = null;
  function toast(text) {
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.className = 'toast'; toastEl.setAttribute('role', 'status'); toastEl.setAttribute('aria-live', 'polite');
      document.body.append(toastEl);
    }
    toastEl.textContent = text;
    toastEl.dataset.show = 'true';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { delete toastEl.dataset.show; }, 1600);
  }

  // Fade a status line in when its text changes (a state changed).
  function pulseText(el) {
    if (!canAnimate(el)) return;
    el.animate([{ opacity: 0.35 }, { opacity: 1 }], { duration: 160, easing: EASE_OUT });
  }

  return { act, showError, clearError, toast, pulseText, setState };
}
