// "Set up the helper" (Local CLI): one command to paste into a terminal, with a Copy button. It
// downloads the helper's installer and runs it, so there is nothing to download or unzip by hand.
// The installer finds unpacked copies in the browser's profiles by itself; the command also
// carries this copy's ID, because a copy loaded with "Load unpacked" gets its ID from its folder
// path, so the ID differs on each computer. Firefox's add-on ID is built into the installer.
// Shared by web/ and web-firefox/ (keep byte-identical).
import { HELPER_INSTALL_SH, HELPER_INSTALL_PS1, HELPER_RELEASES } from '../lib/brand.js';

// os: runtime.getPlatformInfo().os ('win' | 'mac' | 'linux' | …)
export function helperCommand({ os, id = '', firefox = false }) {
  const ids = !firefox && /^[a-p]{32}$/.test(id) ? id : '';
  if (os === 'win') return `${ids ? `$env:HELPER_IDS='${ids}'; ` : ''}irm ${HELPER_INSTALL_PS1} | iex`;
  return `curl -fsSL ${HELPER_INSTALL_SH} | sh${ids ? ` -s -- ${ids}` : ''}`;
}

// How to get Node.js 18+ on each OS. nvm needs no admin rights on Linux.
export function nodeCommand({ os }) {
  if (os === 'win') return 'winget install OpenJS.NodeJS.LTS';
  if (os === 'mac') return 'brew install node';
  return 'curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash && . "$HOME/.nvm/nvm.sh" && nvm install --lts';
}

// The setup box: #helper-setup (a <details>), #helper-where, #helper-command, #copy-helper-command,
// #helper-script (the installer, to read first) and #helper-download (the zip, on the release page).
export function attachHelperSetup({ api, toast, firefox = false }) {
  const $ = (id) => document.getElementById(id);
  const box = $('helper-setup');
  if (!box) return { open() {} };
  const code = $('helper-command'), copy = $('copy-helper-command'), where = $('helper-where'), script = $('helper-script');
  const nodeCode = $('node-command'), nodeCopy = $('copy-node-command');
  $('helper-download').href = HELPER_RELEASES;
  const show = (os) => {
    code.textContent = helperCommand({ os, id: api.runtime.id, firefox });
    nodeCode.textContent = nodeCommand({ os });
    where.textContent = os === 'win' ? 'Open PowerShell' : 'Open a terminal';
    script.href = os === 'win' ? HELPER_INSTALL_PS1 : HELPER_INSTALL_SH;
  };
  show(/Win/i.test(navigator.platform) ? 'win' : ''); // right at once; getPlatformInfo confirms
  Promise.resolve(api.runtime.getPlatformInfo?.()).then((info) => { if (info?.os) show(info.os); }, () => {});
  copy.addEventListener('click', () => {
    navigator.clipboard.writeText(code.textContent)
      .then(() => toast('Command copied'))
      .catch(() => { getSelection()?.selectAllChildren(code); toast('Press Ctrl+C to copy'); });
  });
  nodeCopy.addEventListener('click', () => {
    navigator.clipboard.writeText(nodeCode.textContent)
      .then(() => toast('Command copied'))
      .catch(() => { getSelection()?.selectAllChildren(nodeCode); toast('Press Ctrl+C to copy'); });
  });
  return { open() { box.hidden = false; box.open = true; box.scrollIntoView({ block: 'nearest' }); } };
}
