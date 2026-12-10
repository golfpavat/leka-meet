// "Set up the helper": one command to paste into a terminal, with Copy buttons. It downloads
// the helper's installer and runs it, so there is nothing to download or unzip by hand. The
// installer finds unpacked copies in the browser's profiles by itself; the command also carries
// this copy's ID, because a copy loaded with "Load unpacked" gets its ID from its folder path,
// so the ID differs on each computer. Firefox's add-on ID is built into the installer.
// Every [data-helper-setup] box on the page (a <details>) is wired, so the same block can be
// shown under the AI provider, with the saved-meeting library, and in Past sessions.
// Shared by web/ and web-firefox/ (keep byte-identical).
import { HELPER_INSTALL_SH, HELPER_INSTALL_PS1, HELPER_RELEASES } from '../lib/brand.js';

// os: runtime.getPlatformInfo().os ('win' | 'mac' | 'linux' | …)
export function helperCommand({ os, id = '', firefox = false }) {
  const ids = !firefox && /^[a-p]{32}$/.test(id) ? id : '';
  if (os === 'win') return `${ids ? `$env:HELPER_IDS='${ids}'; ` : ''}irm ${HELPER_INSTALL_PS1} | iex`;
  return `curl -fsSL ${HELPER_INSTALL_SH} | sh${ids ? ` -s -- ${ids}` : ''}`;
}

function runtimeCommand({ os }) {
  if (os === 'win') return 'winget install Oven-sh.Bun';
  if (os === 'mac') return 'brew install oven-sh/bun/bun';
  return 'curl -fsSL https://bun.com/install | bash';
}

// The parts of a box: data-helper="where|command|node-command|copy-command|copy-node|script|download".
export function attachHelperSetup({ api, toast, firefox = false }) {
  const boxes = [...document.querySelectorAll('[data-helper-setup]')];
  const part = (box, name) => box.querySelector(`[data-helper="${name}"]`);
  const fill = (name, value) => {
    for (const box of boxes) {
      const el = part(box, name);
      if (!el) continue;
      if (name === 'script' || name === 'download') el.href = value;
      else el.textContent = value;
    }
  };
  for (const box of boxes) {
    for (const [button, code] of [['copy-command', 'command'], ['copy-node', 'node-command']]) {
      const b = part(box, button), c = part(box, code);
      if (!b || !c) continue;
      b.addEventListener('click', () => {
        navigator.clipboard.writeText(c.textContent)
          .then(() => toast('Command copied'))
          .catch(() => { getSelection()?.selectAllChildren(c); toast('Press Ctrl+C to copy'); });
      });
    }
  }
  const show = (os) => {
    fill('command', helperCommand({ os, id: api.runtime.id, firefox }));
    fill('node-command', runtimeCommand({ os }));
    fill('where', os === 'win' ? 'Open PowerShell' : 'Open a terminal');
    fill('script', os === 'win' ? HELPER_INSTALL_PS1 : HELPER_INSTALL_SH);
    fill('download', HELPER_RELEASES);
  };
  show(/Win/i.test(navigator.platform) ? 'win' : ''); // right at once; getPlatformInfo confirms
  Promise.resolve(api.runtime.getPlatformInfo?.()).then((info) => { if (info?.os) show(info.os); }, () => {});
  return {
    open() {
      for (const box of boxes) { box.hidden = false; box.open = true; }
      boxes[0]?.scrollIntoView({ block: 'nearest' });
    },
  };
}
