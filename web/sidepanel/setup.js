// First-run setup: a few skippable steps on the panel until they're finished or skipped.
// A step can borrow a real Settings section (the AI provider form, Saving): it is moved into
// the card while its step shows, then put back, so there is one form and one save path.
// Shared by both side panels; each passes its own steps.
const $ = (id) => document.getElementById(id);

// steps: [{ title, lead, choices?, move?: element id, onEnter?(), onNext?() → false to stay }]
// act: the panel's feedback act(button, fn) (busy state, errors near the button).
export function createSetup({ getState, send, MSG, steps, act }) {
  let index = 0;
  let active = false;  // once shown, stays until finished or skipped (step 2 saves a key)
  let revision = 0;
  let forced = false;  // "Run the setup again" from Settings
  let moved = null;    // { el, parent, next } borrowed section

  const anyKey = () => Object.values(getState().hasKey || {}).some(Boolean);
  // decide only from the saved settings (state.loaded), never from the defaults the panel starts with
  const firstRun = () => { const s = getState(); return !!s.loaded && !!s.settings && s.settings.setupDone !== true && !anyKey(); };

  function restore() {
    if (!moved) return;
    moved.el.classList.remove('in-setup');
    moved.parent.insertBefore(moved.el, moved.next);
    moved = null;
  }
  function syncSection() {
    if (!active || document.body.dataset.view === 'settings') { restore(); return; }
    const step = steps[index];
    if (step.move && !moved) {
      const el = $(step.move);
      moved = { el, parent: el.parentNode, next: el.nextSibling };
      el.classList.add('in-setup');
      $('setup-slot').append(el);
    }
  }
  function show(i, { focus = false } = {}) {
    restore();
    revision++;
    index = i;
    const step = steps[i];
    $('setup-progress').textContent = `${i + 1} of ${steps.length}`;
    $('setup-title').textContent = step.title;
    $('setup-lead').textContent = step.lead || '';
    $('setup-choices').hidden = !step.choices;
    syncSection();
    $('setup-back').hidden = i === 0;
    $('setup-next').textContent = i === steps.length - 1 ? 'Done' : 'Next';
    step.onEnter?.();
    if (focus) $('setup-title').focus();
  }
  function render() {
    const { session, settings } = getState();
    $('rerun-setup').disabled = !!session;
    const on = !session && (forced || (settings?.setupDone !== true && (active || firstRun())));
    if (on && !active) { active = true; show(0); }
    if (!on && active) { active = false; forced = false; revision++; restore(); }
    $('setup-card').hidden = !on;
    document.body.dataset.setup = on ? 'on' : 'off';
  }
  async function finish() {
    revision++;
    await send(MSG.SET_SETTINGS, { patch: { setupDone: true } });
    active = false; forced = false;
    restore();
    $('setup-card').hidden = true;
    document.body.dataset.setup = 'off';
    if (!getState().session && document.body.dataset.view !== 'settings') $('start')?.focus();
  }
  function restart() { forced = true; active = false; render(); $('setup-title').focus(); }

  $('setup-next').addEventListener('click', () => act($('setup-next'), async () => {
    // onNext runs first, with nothing awaited before it: it may need this click (permission prompts)
    const current = revision;
    const ok = await steps[index].onNext?.();
    if (ok === false || !active || revision !== current) return false;
    if (index < steps.length - 1) show(index + 1, { focus: true });
    else await finish();
    return true;
  }));
  $('setup-back').addEventListener('click', () => { if (index > 0) show(index - 1, { focus: true }); });
  $('setup-skip').addEventListener('click', () => act($('setup-skip'), finish));

  return { render, restart, syncSection, isActive: () => active };
}

// What the user can see in a form, so a step can tell whether anything changed.
// Typed secrets count as a change on their own (they are never shown back).
export function formSnapshot(form) {
  return JSON.stringify([...form.elements].filter((el) => el.id && el.type !== 'submit' && el.type !== 'button')
    .map((el) => [el.id, el.type === 'checkbox' ? el.checked : el.type === 'password' ? !!el.value.trim() : el.value]));
}

// Save the (borrowed) AI provider form when something in it changed; resolves true when saved.
// Call synchronously from a click: the form's submit asks for site access first.
export function saveProviderForm(form, changed) {
  if (!changed) return Promise.resolve(true);
  const done = new Promise((resolve) => {
    const ok = () => { off(); resolve(true); };
    const fail = () => { off(); resolve(false); };
    const off = () => { form.removeEventListener('provider-saved', ok); form.removeEventListener('provider-save-failed', fail); };
    form.addEventListener('provider-saved', ok);
    form.addEventListener('provider-save-failed', fail);
  });
  form.requestSubmit();
  return done;
}
