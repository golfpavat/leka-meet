#!/usr/bin/env node
// Prints the IDs of every copy of this extension that a Chrome-family browser loaded with
// "Load unpacked". Chrome gives such a copy an ID made from its folder path, so the ID
// differs on each computer. The installers add these IDs to the helper's allowed list.
// A copy is recognised by the helper's host name in its lib/types.js, which stays the same
// when the app is renamed.
// Usage: node find-extension-ids.js [--host <name>] <browser user-data dir> [...]
// Reads only the profiles' Preferences files and each listed folder's manifest.json and lib/types.js.
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const argv = process.argv.slice(2);
let host = 'com.meet_transcriber.native_host';
const at = argv.indexOf('--host');
if (at >= 0) { host = argv[at + 1] || host; argv.splice(at, 2); }

const ids = new Set();
const readText = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch { return null; } };
const readJson = (file) => { try { return JSON.parse(readText(file)); } catch { return null; } };
const isOurs = (dir) => {
  const manifest = readJson(path.join(dir, 'manifest.json'));
  return !!manifest && (manifest.permissions || []).includes('nativeMessaging')
    && (readText(path.join(dir, 'lib', 'types.js')) || '').includes(host);
};

for (const root of argv) {
  let profiles = [];
  try { profiles = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch { continue; }
  for (const profile of profiles) {
    for (const file of ['Preferences', 'Secure Preferences']) {
      const settings = readJson(path.join(root, profile, file))?.extensions?.settings;
      if (!settings || typeof settings !== 'object') continue;
      for (const [id, ext] of Object.entries(settings)) {
        if (!/^[a-p]{32}$/.test(id) || typeof ext?.path !== 'string' || !path.isAbsolute(ext.path)) continue;
        if (isOurs(ext.path)) ids.add(id);
      }
    }
  }
}
process.stdout.write([...ids].join(' '));
