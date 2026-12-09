// Applies the side panel's theme setting. Shared by both builds (keep identical).
// 'auto' (or anything else) follows the system via the CSS media query; 'light' and 'dark'
// override it with the data-theme attribute on <html>.
import { icon } from './icons.js';
import { MSG, MIN_SUMMARY_TEXT_SIZE, MAX_SUMMARY_TEXT_SIZE, summaryTextSize } from '../lib/types.js';

export function applyTheme(theme) {
  const root = document.documentElement;
  if (theme === 'light' || theme === 'dark') root.dataset.theme = theme;
  else delete root.dataset.theme;
}

export function applySummaryTextSize(value) {
  const size = summaryTextSize(value);
  document.documentElement.style.setProperty('--summary-text-size', (size / 16) + 'rem');
  const output = document.getElementById('summary-text-size');
  if (!output) return;
  const label = size + ' px';
  if (output.value !== label) output.value = label;
  document.getElementById('summary-size-down').disabled = size <= MIN_SUMMARY_TEXT_SIZE;
  document.getElementById('summary-size-up').disabled = size >= MAX_SUMMARY_TEXT_SIZE;
}

// Both switches and the header shortcut edit the same three-valued preference.
export function bindPanelTheme(save, showError) {
  const dark = document.getElementById('theme');
  const system = document.getElementById('theme-system');
  const shortcut = document.getElementById('theme-shortcut');
  const media = matchMedia('(prefers-color-scheme: dark)');
  let preference = 'auto';
  function render(theme) {
    preference = theme || 'auto';
    applyTheme(preference);
    system.checked = preference === 'auto';
    dark.checked = system.checked ? media.matches : preference === 'dark';
    shortcut.setAttribute('aria-checked', String(dark.checked));
    shortcut.title = dark.checked ? 'Switch to light mode' : 'Switch to dark mode';
    const name = dark.checked ? 'moon' : 'sun';
    if (shortcut.firstElementChild?.dataset.iconName !== name) shortcut.replaceChildren(icon(name));
    shortcut.dataset.icon = name;
  }
  async function change(theme) {
    const previous = preference;
    render(theme);
    try { await save(theme); }
    catch (error) { render(previous); showError(error); }
  }
  dark.addEventListener('change', () => change(dark.checked ? 'dark' : 'light'));
  shortcut.addEventListener('click', () => change(dark.checked ? 'light' : 'dark'));
  system.addEventListener('change', () => change(system.checked ? 'auto' : dark.checked ? 'dark' : 'light'));
  media.addEventListener('change', () => render(preference));
  render(preference);
  return render;
}

// For pages with no settings UI (the permission tabs): read the saved choice once,
// and follow it if the side panel changes it while the page is open.
export async function applyStoredTheme() {
  const api = globalThis.browser || chrome;
  api.storage?.onChanged?.addListener((changes, area) => {
    if (area === 'local' && changes.settings) applyTheme(changes.settings.newValue?.theme);
  });
  try {
    const reply = await api.runtime.sendMessage({ type: MSG.GET_STATE });
    applyTheme(reply?.settings?.theme);
  } catch { /* no state yet: the system preference still applies via CSS */ }
}
