// Opened by the side panel when the mic prompt can't show there (some Chromium
// browsers, e.g. Vivaldi, don't prompt inside extension side panels).
// Granting here grants it for the whole extension origin, including the
// offscreen recorder.
import { APP_NAME } from '../lib/brand.js';
import { applyStoredTheme } from '../sidepanel/theme.js';

applyStoredTheme();

const btn = document.getElementById('allow');
const result = document.getElementById('result');

async function closeSoon() {
  setTimeout(async () => { try { const t = await chrome.tabs.getCurrent(); if (t?.id) chrome.tabs.remove(t.id); } catch { /* leave open */ } }, 1500);
}

async function ask() {
  btn.dataset.state = 'busy';
  try {
    const s = await navigator.mediaDevices.getUserMedia({ audio: true });
    s.getTracks().forEach((t) => t.stop());
    btn.dataset.state = 'done';
    result.textContent = `Microphone allowed. Go back to ${APP_NAME} and press Start.`;
    closeSoon();
  } catch (err) {
    btn.dataset.state = 'error';
    setTimeout(() => { delete btn.dataset.state; }, 1200);
    result.textContent = /denied|NotAllowed/i.test(String(err?.name || err))
      ? 'The microphone is blocked. Click the icon at the left of the address bar, set Microphone to Allow, then press the button again.'
      : `Couldn't open the microphone: ${err?.message || err}`;
  }
}

btn.addEventListener('click', ask);
// Try straight away: a normal tab can show the prompt without a click.
ask();
