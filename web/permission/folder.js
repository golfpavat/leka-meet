// Opened by the side panel when the folder picker or the folder permission
// prompt can't show there (Vivaldi's side panel never opens them). The folder
// handle is stored in the extension's IndexedDB, which the side panel reads.
// ?allow=1: the folder is already chosen; only ask to allow it again.
import { APP_NAME } from '../lib/brand.js';
import { applyStoredTheme } from '../sidepanel/theme.js';

applyStoredTheme();

const IDB_NAME = 'leka-meet';
const allowOnly = new URLSearchParams(location.search).get('allow') === '1';
const btn = document.getElementById('go');
const result = document.getElementById('result');

function idbOpen() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => { try { req.result.createObjectStore('handles'); } catch { /* ignore */ } };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function idb(mode, fn) {
  const db = await idbOpen();
  try {
    return await new Promise((res, rej) => { const r = fn(db.transaction('handles', mode).objectStore('handles')); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  } finally { db.close(); }
}

function done(text) {
  btn.dataset.state = 'done';
  result.textContent = text;
  try { chrome.runtime.sendMessage({ type: 'mt:folder-ready' }); } catch { /* panel closed */ }
  setTimeout(async () => { try { const t = await chrome.tabs.getCurrent(); if (t?.id) chrome.tabs.remove(t.id); } catch { /* leave open */ } }, 1500);
}

async function choose() {
  const dir = await showDirectoryPicker({ mode: 'readwrite', id: 'leka-meet-output' });
  await idb('readwrite', (s) => s.put(dir, 'saveDir'));
  try { await navigator.storage.persist(); } catch { /* ignore */ }
  done(`Folder “${dir.name}” chosen. Go back to ${APP_NAME}.`);
}
async function allow() {
  const dir = await idb('readonly', (s) => s.get('saveDir'));
  if (!dir) return choose();
  if ((await dir.requestPermission({ mode: 'readwrite' })) !== 'granted') throw new Error('The folder was not allowed. Press the button again and choose Allow.');
  done(`Folder “${dir.name}” allowed. Go back to ${APP_NAME} and press Save now.`);
}

if (allowOnly) {
  document.getElementById('heading').textContent = 'Allow the saving folder';
  document.getElementById('intro').textContent = `Your browser asks once in a while before ${APP_NAME} can write to the folder again.`;
  btn.textContent = 'Allow folder';
}
btn.addEventListener('click', async () => {
  btn.dataset.state = 'busy'; result.textContent = '';
  try { await (allowOnly ? allow() : choose()); } catch (err) {
    delete btn.dataset.state;
    if (err?.name !== 'AbortError') result.textContent = err?.message || String(err);
  }
});
