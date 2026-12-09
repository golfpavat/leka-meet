#!/usr/bin/env bun
/*
 * Chrome native messaging host for Meet Transcriber.
 *
 * Chrome cannot spawn processes; this small Bun host receives length-prefixed
 * JSON from the extension on stdin and writes length-prefixed JSON replies on
 * stdout. Protocol: 4-byte little-endian uint32 length + UTF-8 JSON body.
 *
 * SECURITY MODEL (see native-host/README.md):
 *  - Only an allowlist of CLIs is ever spawned: codex | claude | gemini.
 *  - spawn(command, args, { shell: false }) — never a shell; no argv injection.
 *  - Prompt is delivered on STDIN, never as a shell string; `model` is sanitized.
 *  - CLIs run in a fresh empty temp dir; no tools / read-only sandbox / no MCP /
 *    no hooks / no plugins / no session persistence where supported.
 *  - No API keys are read, stored, or logged here; the CLI uses its own auth.
 *  - Meeting transcripts are UNTRUSTED input; we disable tool use to reduce
 *    prompt-injection blast radius. Residual risk remains (see README).
 *
 * No npm dependencies. Runs on Bun.
 */

'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const NATIVE_HOST_VERSION = '0.3.1'; // 0.2: reveal-folder, trash-folder; 0.2.1: folder names in any language
const ALLOWED_CLI = new Set(['codex', 'claude', 'gemini']);
const MAX_INPUT_BYTES = 8 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 180000;
const MAX_TIMEOUT_MS = 600000;

// ---------------- native messaging framing ----------------

let inputBuffer = Buffer.alloc(0);
let processing = Promise.resolve();

process.stdin.on('data', (chunk) => {
  inputBuffer = Buffer.concat([inputBuffer, chunk]);
  if (inputBuffer.length > MAX_INPUT_BYTES + 4) {
    try { send({ ok: false, error: 'message too large' }); } catch { /* ignore */ }
    process.exitCode = 1; return; // oversized message
  }
  // process all complete frames
  for (;;) {
    if (inputBuffer.length < 4) break;
    const len = inputBuffer.readUInt32LE(0);
    if (len > MAX_INPUT_BYTES) { try { send({ ok: false, error: 'message too large' }); } catch { /* ignore */ } process.exitCode = 1; return; }
    if (inputBuffer.length < 4 + len) break;
    const body = inputBuffer.subarray(4, 4 + len).toString('utf8');
    inputBuffer = inputBuffer.subarray(4 + len);
    let msg;
    try { msg = JSON.parse(body); } catch { msg = null; }
    // serialize handling to keep output ordered
    processing = processing.then(() => handleMessage(msg)).catch(() => {});
  }
});

process.stdin.on('end', () => { /* keep alive until Chrome closes; drain pending work */ });
// keep the Node event loop alive so async handlers finish before exit
try { process.stdin.resume(); } catch { /* ignore */ }
// never silently exit 0 before a response is written
process.on('uncaughtException', (err) => { try { send({ ok: false, error: 'uncaught: ' + String(err && err.message || err) }); } catch { /* ignore */ } process.exitCode = 1; });
process.on('unhandledRejection', (err) => { try { send({ ok: false, error: 'unhandledRejection: ' + String(err && err.message || err) }); } catch { /* ignore */ } process.exitCode = 1; });

function send(obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length, 0);
  process.stdout.write(Buffer.concat([header, body]));
}

// ---------------- CLI spawning ----------------

function sanitizeModel(model) {
  if (!model) return '';
  const m = String(model).trim();
  // prevent flag injection; models are simple slugs
  if (m.startsWith('-') || /[\s\0]/.test(m) || m.includes('..')) return '';
  return m.slice(0, 200);
}

function whichSync(cmd) {
  const paths = (process.env.PATH || '').split(path.delimiter);
  const exts = process.platform === 'win32' ? (process.env.PATHEXT || '.EXE;.CMD;.BAT').split(';') : [''];
  for (const dir of paths) {
    for (const ext of exts) {
      const full = path.join(dir, cmd + ext);
      try { fs.accessSync(full, fs.constants.X_OK); return full; } catch { /* keep looking */ }
    }
  }
  return null;
}

// run a CLI in a temp dir with a timeout; capture stdout/stderr; never a shell
function runCli(command, args, { input = '', timeoutMs = DEFAULT_TIMEOUT_MS, cwd, env } = {}) {
  return new Promise((resolve) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'meet-transcriber-'));
    const workdir = cwd || tmp;
    let child;
    try {
      child = spawn(command, args, {
        cwd: workdir,
        shell: false,
        env: { ...process.env, ...(env || {}) },
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } catch (err) {
      cleanup(tmp);
      resolve({ code: null, stdout: '', stderr: String(err && err.message || err), spawnError: true });
      return;
    }

    let stdout = '';
    let stderr = '';
    let killed = false;
    const cap = 16 * 1024 * 1024;
    child.stdout.on('data', (d) => { if (stdout.length < cap) stdout += d.toString('utf8'); });
    child.stderr.on('data', (d) => { if (stderr.length < cap) stderr += d.toString('utf8'); });

    const timer = setTimeout(() => {
      killed = true;
      try { child.kill('SIGTERM'); } catch { /* ignore */ }
      setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* ignore */ } }, 2000);
    }, Math.min(Math.max(1000, timeoutMs), MAX_TIMEOUT_MS));

    child.on('error', (err) => {
      clearTimeout(timer);
      cleanup(tmp);
      resolve({ code: null, stdout, stderr: stderr + String(err && err.message || err), spawnError: true });
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      const result = { code, stdout, stderr, killed, tmp };
      cleanup(tmp);
      resolve(result);
    });

    // deliver prompt on stdin; NEVER as argv
    try { child.stdin.write(input); } catch { /* ignore */ }
    try { child.stdin.end(); } catch { /* ignore */ }
  });
}

function cleanup(dir) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } }

// ---------------- provider invocations ----------------

async function listCodexMcpServers(codexBin, tmp) {
  try {
    const r = await runCli(codexBin, ['mcp', 'list', '--json'], { timeoutMs: 10000, cwd: tmp });
    if (r.code !== 0) return [];
    const parsed = JSON.parse(r.stdout);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((s) => s && s.enabled !== false && s.name).map((s) => String(s.name));
  } catch { return []; }
}

async function completeCodex({ model, system, prompt, timeoutMs }) {
  const codexBin = whichSync('codex') || 'codex';
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'meet-transcriber-'));
  try {
    const args = ['exec'];
    // disable MCP servers + plugins + apps + hooks for safety
    const mcpNames = await listCodexMcpServers(codexBin, tmp);
    if (mcpNames.length) {
      const table = `mcp_servers={${mcpNames.map((n) => `${JSON.stringify(n)}={enabled=false}`).join(',')}}`;
      args.push('--config', table);
      for (const n of mcpNames) {
        if (!n.includes('.') && !n.includes('=')) args.push('--config', `mcp_servers.${n}.enabled=false`);
      }
    }
    args.push(
      '--config', 'features.connectors=false',
      '--config', 'features.plugins=false',
      '--config', 'features.apps=false',
      '--config', 'features.codex_hooks=false',
      '--config', 'features.hooks=false',
      '--ephemeral',
      '--skip-git-repo-check',
      '-s', 'read-only',           // sandbox: no writes
      '-C', tmp,                    // isolated empty cwd
    );
    const m = sanitizeModel(model);
    if (m) args.push('--model', m);

    const outFile = path.join(tmp, 'last-message.txt');
    args.push('--output-last-message', outFile, '-'); // prompt on stdin

    const fullPrompt = (system ? `${system}\n\n---\n\n` : '') + (prompt || '');
    const r = await runCli(codexBin, args, { input: fullPrompt, timeoutMs, cwd: tmp });

    if (r.spawnError) return { ok: false, error: `failed to spawn codex: ${r.stderr}` };
    if (r.killed) return { ok: false, error: 'codex timed out' };
    if (r.code !== 0) return { ok: false, error: (r.stderr.trim() || r.stdout.trim() || `codex exited ${r.code}`).slice(0, 800) };

    let text = '';
    try { text = fs.readFileSync(outFile, 'utf8'); } catch { text = r.stdout.trim(); }
    return { ok: true, text: text.trim() };
  } finally {
    cleanup(tmp);
  }
}

async function completeClaude({ model, system, prompt, timeoutMs }) {
  const claudeBin = whichSync('claude') || 'claude';
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'meet-transcriber-'));
  try {
    const args = [
      '-p',
      '--output-format', 'json',
      '--tools', '',                 // no tools at all
      '--strict-mcp-config',         // ignore user MCP servers
      '--setting-sources', '',       // ignore user/project settings files
      '--disable-slash-commands',
      '--no-session-persistence',
      '--permission-mode', 'dontAsk',
    ];
    // isolate: no MCP servers from any source
    const mcpFile = path.join(tmp, 'mcp.json');
    fs.writeFileSync(mcpFile, JSON.stringify({ mcpServers: {} }));
    args.push('--mcp-config', mcpFile);
    if (system) args.push('--append-system-prompt', system);
    const m = sanitizeModel(model);
    if (m) args.push('--model', m);

    const r = await runCli(claudeBin, args, { input: prompt || '', timeoutMs, cwd: tmp });

    if (r.spawnError) return { ok: false, error: `failed to spawn claude: ${r.stderr}` };
    if (r.killed) return { ok: false, error: 'claude timed out' };
    if (r.code !== 0) return { ok: false, error: (r.stderr.trim() || r.stdout.trim() || `claude exited ${r.code}`).slice(0, 800) };

    // `claude -p --output-format json` emits a result envelope; also tolerate raw text
    let text = '';
    try {
      const env = JSON.parse(r.stdout);
      if (typeof env.result === 'string') text = env.result;
      else if (typeof env.structured_output !== 'undefined') text = typeof env.structured_output === 'string' ? env.structured_output : JSON.stringify(env.structured_output);
      else if (env.is_error) return { ok: false, error: String(env.result || 'claude error') };
      else text = r.stdout.trim();
    } catch { text = r.stdout.trim(); }
    return { ok: true, text: text.trim() };
  } finally {
    cleanup(tmp);
  }
}

async function completeGemini({ model, system, prompt, timeoutMs }) {
  const geminiBin = whichSync('gemini') || 'gemini';
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'meet-transcriber-'));
  try {
    // NOTE: verified flag names differ across Gemini CLI versions; we avoid
    // enabling any auto-approval (no --yolo). We do NOT pass tools.
    const args = ['-p', (system ? `${system}\n\n---\n\n` : '') + (prompt || ''), '--output-format', 'json'];
    const m = sanitizeModel(model);
    if (m) args.push('-m', m);

    const r = await runCli(geminiBin, args, { input: '', timeoutMs, cwd: tmp });

    if (r.spawnError) return { ok: false, error: `failed to spawn gemini: ${r.stderr}` };
    if (r.killed) return { ok: false, error: 'gemini timed out' };
    if (r.code !== 0) return { ok: false, error: (r.stderr.trim() || r.stdout.trim() || `gemini exited ${r.code}`).slice(0, 800) };

    let text = '';
    try {
      const env = JSON.parse(r.stdout);
      text = typeof env.response === 'string' ? env.response : (typeof env.text === 'string' ? env.text : r.stdout.trim());
    } catch { text = r.stdout.trim(); }
    return { ok: true, text: text.trim() };
  } finally {
    cleanup(tmp);
  }
}

// ---------------- session folders: open / move to Trash ----------------
//
// The extension saves each meeting into <output folder>/<session folder>. Browsers
// never reveal the output folder's absolute path, so the host finds the session
// folder by its exact name under $HOME (the extension caches the base it reports).
// Limits: the folder name must be a plain name (what the extension generates);
// search stays under $HOME; Trash only touches a folder that holds nothing but
// files Leka_Meet writes, and whose marker (if any) names this session.

const SESSION_FILES = new Set([
  '.leka-meet.json', 'leka-meet.json', 'cleaned.txt', 'summary.md', 'chat.txt',
  'transcript.txt', 'transcript.vtt', 'transcript.srt', 'transcript.json',
  'recording.wav', 'recording.webm', 'recording.ogg',
]);
const FOLDER_RE = /^[\p{L}\p{M}\p{N}_.\- ]{1,120}$/u; // letters of any language: Thai titles stay readable

function validFolderName(name) {
  return typeof name === 'string' && FOLDER_RE.test(name) && name !== '.' && name !== '..' && !name.startsWith('.');
}

function isDir(p) { try { return fs.statSync(p).isDirectory(); } catch { return false; } }

function within(child, parent) {
  const rel = path.relative(parent, child);
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}

// Breadth-first search under $HOME for a directory named `name` (skips hidden
// dirs and heavy trees; bounded in entries and time).
function findFolder(name, sessionId) {
  const home = os.homedir();
  const SKIP = new Set(['node_modules', 'snap', '.git', 'proc', '.cache', '.local', '.npm', '.cargo', '.rustup']);
  const queue = [{ dir: home, depth: 0 }];
  const found = [];
  const started = Date.now();
  let seen = 0;
  while (queue.length && seen < 300000 && Date.now() - started < 8000) {
    const { dir, depth } = queue.shift();
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      seen++;
      if (!e.isDirectory() || e.name.startsWith('.') || SKIP.has(e.name)) continue;
      const full = path.join(dir, e.name);
      if (e.name === name) found.push(full);
      else if (depth < 7) queue.push({ dir: full, depth: depth + 1 });
    }
  }
  // the folder whose marker names this session wins; otherwise only an unambiguous match
  const marked = found.filter((f) => sessionId && markerId(f) === sessionId);
  if (marked.length > 1) return { ambiguous: marked.slice(0, 3) };
  if (marked.length) return { dir: marked[0] };
  if (found.length > 1) return { ambiguous: found.slice(0, 3) };
  return found.length ? { dir: found[0] } : null;
}

// '.leka-meet.json' (Chrome writes it) or 'leka-meet.json' (Firefox downloads can't start a name with a dot)
function markerId(dir) {
  for (const name of ['.leka-meet.json', 'leka-meet.json']) {
    try { return JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')).sessionId || null; } catch { /* try the other name */ }
  }
  return null;
}

function locateSessionFolder(msg) {
  const folder = msg.folder;
  if (!validFolderName(folder)) return { error: 'invalid folder name' };
  const home = os.homedir();
  const base = typeof msg.base === 'string' && path.isAbsolute(msg.base) ? path.resolve(msg.base) : null;
  let dir = base && isDir(path.join(base, folder)) ? path.join(base, folder) : null;
  if (dir && msg.type === 'rename-folder' && fs.lstatSync(dir).isSymbolicLink()) {
    return { error: 'The saved folder is a symbolic link.' };
  }
  // the cached shortcut only counts when its marker names this session
  if (dir && markerId(dir) !== msg.sessionId) dir = null;
  if (!dir) {
    const hit = findFolder(folder, msg.sessionId);
    if (hit?.ambiguous) return { error: `several folders are named "${folder}"`, ambiguous: true };
    dir = hit?.dir || null;
  }
  if (!dir) return { notFound: true };
  dir = fs.realpathSync(dir);
  if (!within(dir, home)) return { error: 'folder is outside your home folder' };
  return { dir, base: path.dirname(dir) };
}

function openPath(p) {
  const [cmd, args] = process.platform === 'darwin' ? ['open', [p]]
    : process.platform === 'win32' ? ['explorer.exe', [p]]
      : ['xdg-open', [p]];
  return new Promise((resolve) => {
    let child;
    try { child = spawn(cmd, args, { shell: false, detached: true, stdio: 'ignore', windowsHide: true }); }
    catch (err) { resolve(String(err && err.message || err)); return; }
    child.on('error', (err) => resolve(String(err && err.message || err)));
    child.unref();
    setTimeout(() => resolve(null), 300); // launched (don't wait for the file manager)
  });
}

async function trashPath(p) {
  if (process.platform === 'linux') {
    if (whichSync('gio')) { const r = await runCli('gio', ['trash', '--', p], { timeoutMs: 30000 }); if (r.code === 0) return null; }
    if (whichSync('trash-put')) { const r = await runCli('trash-put', ['--', p], { timeoutMs: 30000 }); if (r.code === 0) return null; }
    if (whichSync('kioclient5')) { const r = await runCli('kioclient5', ['move', p, 'trash:/'], { timeoutMs: 30000 }); if (r.code === 0) return null; }
    return 'no Trash tool found (install gio, trash-cli or kioclient5)';
  }
  if (process.platform === 'darwin') {
    // path is passed as an argument, never inside the script text
    const r = await runCli('osascript', ['-e', 'on run argv', '-e', 'tell application "Finder" to delete (POSIX file (item 1 of argv) as alias)', '-e', 'end run', p], { timeoutMs: 30000 });
    return r.code === 0 ? null : (r.stderr || 'Finder could not move it to the Trash').slice(0, 300);
  }
  if (process.platform === 'win32') {
    const r = await runCli('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      '$ErrorActionPreference = "Stop"; Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($env:LEKA_TRASH_FOLDER, "OnlyErrorDialogs", "SendToRecycleBin")'], { timeoutMs: 30000, env: { LEKA_TRASH_FOLDER: p } });
    return r.code === 0 ? null : (r.stderr || 'could not move it to the Recycle Bin').slice(0, 300);
  }
  return 'unsupported platform';
}

function renameSessionFolder(loc, name) {
  if (!validFolderName(name) || name.length > 120 || name !== name.trim() || name.includes('..') || name.endsWith('.') ||
      Buffer.byteLength(name) > 255 || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) {
    return { ok: false, reason: 'invalid-name', error: 'Use 1–120 letters, numbers, spaces, hyphens, underscores or dots. Avoid leading or trailing dots, double dots and reserved device names.' };
  }
  const dest = path.join(loc.base, name);
  if (dest === loc.dir) return { ok: true, path: dest, base: loc.base };
  try {
    // On POSIX rename() can replace an empty directory. Reserve the new name
    // exclusively first. Windows already refuses an existing directory.
    if (process.platform !== 'win32') fs.mkdirSync(dest, { mode: 0o700 });
    try {
      fs.renameSync(loc.dir, dest);
    } catch (err) {
      if (process.platform !== 'win32') {
        try { fs.rmdirSync(dest); } catch { /* never remove a nonempty directory */ }
      }
      throw err;
    }
  } catch (err) {
    if (fs.lstatSync(dest, { throwIfNoEntry: false })) return { ok: false, reason: 'exists' };
    throw err;
  }
  return { ok: true, path: dest, base: loc.base };
}

async function handleFolderMessage(msg) {
  const loc = locateSessionFolder(msg);
  if (loc.error) return { ok: false, reason: loc.ambiguous ? 'ambiguous' : 'refused', error: loc.error };
  if (loc.notFound) return { ok: false, reason: 'not-found', error: 'folder not found' };
  if (msg.type === 'reveal-folder') {
    const err = await openPath(loc.dir);
    return err ? { ok: false, reason: 'failed', error: err } : { ok: true, path: loc.dir, base: loc.base };
  }
  // A readable marker must prove ownership before moving or renaming the folder.
  if (!msg.sessionId || markerId(loc.dir) !== msg.sessionId) return { ok: false, reason: 'refused', error: 'the folder is not marked as this meeting\'s folder', path: loc.dir };
  if (msg.type === 'rename-folder') return renameSessionFolder(loc, msg.newFolder);
  let entries;
  try { entries = fs.readdirSync(loc.dir, { withFileTypes: true }); } catch (err) { return { ok: false, reason: 'failed', error: String(err.message || err) }; }
  const foreign = entries.filter((e) => !e.isFile() || !SESSION_FILES.has(e.name)).map((e) => e.name);
  if (foreign.length) return { ok: false, reason: 'refused', error: `the folder also holds other files: ${foreign.slice(0, 5).join(', ')}`, path: loc.dir };
  const err = await trashPath(loc.dir);
  return err ? { ok: false, reason: 'failed', error: err, path: loc.dir } : { ok: true, path: loc.dir, base: loc.base };
}

// ---------------- message routing ----------------

async function handleMessage(msg) {
  if (!msg || typeof msg !== 'object') { send({ ok: false, error: 'invalid message' }); return; }

  if (msg.type === 'library') {
    try { send({ok:true,...require('./archive.cjs')(msg)}); }
    catch(error) { send({ok:false,error:String(error.message || error)}); }
    return;
  }

  if (msg.type === 'ping') {
    send({
      ok: true,
      version: NATIVE_HOST_VERSION,
      node: process.version,
      platform: process.platform,
      available: {
        codex: !!whichSync('codex'),
        claude: !!whichSync('claude'),
        gemini: !!whichSync('gemini'),
      },
    });
    return;
  }

  if (msg.type === 'complete') {
    const provider = String(msg.provider || '');
    if (!ALLOWED_CLI.has(provider)) { send({ ok: false, error: `provider not allowed: ${provider}` }); return; }
    const timeoutMs = Math.min(Math.max(1000, Number(msg.timeoutMs) || DEFAULT_TIMEOUT_MS), MAX_TIMEOUT_MS);
    const req = {
      model: sanitizeModel(msg.model),
      system: typeof msg.system === 'string' ? msg.system.slice(0, 100000) : '',
      prompt: typeof msg.prompt === 'string' ? msg.prompt : '',
      timeoutMs,
    };
    // cap prompt size; extension should chunk
    req.prompt = req.prompt.slice(0, MAX_INPUT_BYTES);

    try {
      let res;
      if (provider === 'codex') res = await completeCodex(req);
      else if (provider === 'claude') res = await completeClaude(req);
      else res = await completeGemini(req);
      send(res);
    } catch (err) {
      send({ ok: false, error: String(err && err.message || err).slice(0, 800) });
    }
    return;
  }

  if (msg.type === 'reveal-folder' || msg.type === 'trash-folder' || msg.type === 'rename-folder') {
    try { send(await handleFolderMessage(msg)); }
    catch (err) { send({ ok: false, reason: 'failed', error: String(err && err.message || err).slice(0, 500) }); }
    return;
  }

  send({ ok: false, error: `unknown message type: ${msg.type}` });
}
