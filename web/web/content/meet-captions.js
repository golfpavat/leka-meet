// Content script for Google Meet. Scrapes the live-caption region and emits
// speaker-labeled utterances. Robust to Google's obfuscated/rotating class names:
// tries known selectors first, then a generic structure heuristic, and always
// falls back to "Unknown" speaker rather than guessing wrong.
//
// NOTE: Google Meet's DOM is not a public API and class names rotate. This file
// is deliberately defensive; verify selectors against your Meet version.

(() => {
  'use strict';

  const MSG = {
    CAPTION_EVENT: 'mt:caption-event',
    CAPTIONS_STATUS: 'mt:captions-status',
    MEETING_INFO: 'mt:meeting-info',
    MEETING_ENDED: 'mt:meeting-ended',
    MEET_MIC_STATE: 'mt:meet-mic-state',
    CONTENT_READY: 'mt:content-ready',
    KEEPALIVE: 'mt:keepalive',
  };

  // ---- caption region discovery (multiple strategies) ----
  const REGION_SELECTORS = [
    '[role="region"][aria-label*="caption" i]',
    '[aria-label*="captions" i][role="region"]',
    '[role="region"][aria-label*="subtitle" i]',
    '[jsname="dsyhDe"]',
    '[jsname="tgaKEf"]',
    '.a4cQT',
  ];
  // known speaker-name / caption-text classes (obfuscated; may rotate)
  const SPEAKER_SELECTORS = ['.NWpY1d', '.zs7s8d', '[class*="speaker" i]', '[data-sender-name]'];
  const TEXT_SELECTORS = ['.ygicle', '.iTTPOb', '[class*="caption-text" i]'];

  const norm = (s) => (s || '').replace(/\s+/g, ' ').trim();

  // Switching tabs can make Chrome move Meet's call (tiles, captions, controls) into a
  // picture-in-picture window. Look there too, so the meeting carries on.
  function pipDocument() {
    try { return globalThis.documentPictureInPicture?.window?.document || null; } catch { return null; }
  }
  function meetDocuments() { const pip = pipDocument(); return pip ? [document, pip] : [document]; }

  function findCaptionRegion() {
    const docs = meetDocuments();
    for (const doc of docs) {
      for (const sel of REGION_SELECTORS) {
        const el = doc.querySelector(sel);
        if (el) return el;
      }
    }
    // heuristic: an aria-live region inside the meeting that isn't the chat
    for (const doc of docs) {
      const live = Array.from(doc.querySelectorAll('[aria-live]')).find(
        (el) => !el.closest('[aria-label*="chat" i]') && norm(el.textContent).length > 0,
      );
      if (live) return live;
    }
    return null;
  }

  function speakerOf(block) {
    for (const sel of SPEAKER_SELECTORS) {
      const el = block.querySelector(sel);
      if (el && norm(el.textContent)) {
        const name = el.getAttribute('data-sender-name') || norm(el.textContent);
        if (name && name.length <= 80) return name;
      }
    }
    // generic: first short child element whose text isn't the caption text
    const kids = Array.from(block.children).filter((c) => norm(c.textContent));
    if (kids.length >= 2) {
      const first = norm(kids[0].textContent);
      const rest = norm(kids.slice(1).map((k) => k.textContent).join(' '));
      if (first && first.length <= 60 && !rest.startsWith(first) && first !== rest) return first;
    }
    return 'Unknown';
  }

  function textOf(block, speaker) {
    for (const sel of TEXT_SELECTORS) {
      const el = block.querySelector(sel);
      if (el && norm(el.textContent)) return norm(el.textContent);
    }
    let text = norm(block.textContent);
    // strip the speaker label off the front if present
    if (speaker && speaker !== 'Unknown' && text.startsWith(speaker)) {
      text = norm(text.slice(speaker.length));
    }
    return text;
  }

  // Buttons and icon glyphs that Meet puts inside the caption region
  // (e.g. "Jump to bottom" with an `arrow_downward` material icon) — never captions.
  const CONTROL_SELECTOR = 'button, [role="button"], [aria-hidden="true"], i, svg, [class*="material-icons" i], [class*="material-symbols" i]';
  function isControl(el, region) {
    const c = el.closest(CONTROL_SELECTOR);
    return !!c && region.contains(c);
  }

  function nameOf(el) {
    const name = el.getAttribute('data-sender-name') || norm(el.textContent);
    return name && name.length <= 80 ? name : '';
  }

  function dedupeRows(rows) {
    // de-dupe identical rows produced by nested wrappers, keep last (most current)
    const out = [];
    const seen = new Set();
    for (const r of rows.slice().reverse()) {
      const key = `${r.speaker}\u0000${r.text}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(r);
    }
    return out.reverse();
  }

  // Strategy A: each caption entry = a speaker-name element + a caption-text
  // element under a common ancestor. The speaker is taken from the nearest
  // ancestor that still holds only this one text element, so a name never
  // leaks across entries and the name/text sub-nodes are never rows of their own.
  function scrapeStructured(region) {
    const textEls = Array.from(region.querySelectorAll(TEXT_SELECTORS.join(',')))
      .filter((el) => norm(el.textContent) && !isControl(el, region));
    const outer = textEls.filter((el) => !textEls.some((o) => o !== el && o.contains(el)));
    const rows = [];
    for (const tEl of outer) {
      let speaker = 'Unknown';
      for (let p = tEl.parentElement; p; p = p.parentElement) {
        if (outer.some((o) => o !== tEl && p.contains(o))) break; // spans several entries
        let found = '';
        for (const sel of SPEAKER_SELECTORS) {
          const sEl = Array.from(p.querySelectorAll(sel)).find((e) => !tEl.contains(e) && !e.contains(tEl) && nameOf(e));
          if (sEl) { found = nameOf(sEl); break; }
        }
        if (found) { speaker = found; break; }
        if (p === region) break;
      }
      rows.push({ speaker, text: norm(tEl.textContent), el: tEl });
    }
    return rows;
  }

  // Strategy B (selectors rotated): generic leaf-ish block heuristic.
  function scrapeHeuristic(region) {
    let rows = [];
    // candidate blocks: elements containing text whose text isn't fully contained
    // in a single child element (i.e. real leaf-ish blocks)
    const all = Array.from(region.querySelectorAll('*'));
    const blocks = all.filter((el) => {
      if (isControl(el, region)) return false;
      const t = norm(el.textContent);
      if (!t) return false;
      // skip wrappers that just contain another element with identical full text
      const kids = Array.from(el.children).filter((c) => norm(c.textContent));
      if (kids.length === 1 && norm(kids[0].textContent) === t) return false;
      return true;
    });

    for (const block of blocks) {
      const speaker = speakerOf(block);
      const text = textOf(block, speaker);
      if (!text) continue;
      // skip pure speaker-name-only nodes
      if (text === speaker) continue;
      rows.push({ speaker, text, block });
    }
    // A wrapper around several entries (e.g. the caption list) is not an entry:
    // drop any block that contains a smaller block with a real speaker.
    const labeled = rows.filter((r) => r.speaker !== 'Unknown');
    rows = rows.filter((r) => !labeled.some((l) => l.block !== r.block && r.block.contains(l.block)));
    // An "Unknown" row is usually a sub-node of a labeled entry: the bare name
    // label ("You") or the bare caption text. Drop those.
    const named = rows.filter((r) => r.speaker !== 'Unknown');
    const names = new Set(named.map((r) => r.speaker));
    return rows
      .filter((r) => r.speaker !== 'Unknown'
        || (!names.has(r.text) && !named.some((n) => n.text.includes(r.text))))
      .map(({ speaker, text }) => ({ speaker, text }));
  }

  function scrapeRows(region) {
    const structured = scrapeStructured(region);
    return dedupeRows(structured.length ? structured : scrapeHeuristic(region));
  }

  // ---- per-row utterance tracking ----
  const tracker = new Map(); // rowKey -> { speaker, lastText, stableSince, committedText }
  const STABLE_MS = 700;     // emit 'final' after text unchanged this long

  let region = null;
  let observer = null;
  let regionPoll = null;
  let scanTimer = null;
  let snapshot = []; // last scraped rows (for diffing + debugging)

  // Key a row by its own element, not its position: Meet drops the oldest caption line,
  // which shifts every position and would re-save each remaining line.
  const rowIds = new WeakMap();
  const pageLoad = Math.random().toString(36).slice(2, 8); // keys stay unique if the page reloads
  let nextRowId = 0;
  function rowKeyFor(r, i) {
    const el = r.el || r.block;
    if (!el) return `${r.speaker}#${i}`;
    if (!rowIds.has(el)) rowIds.set(el, ++nextRowId);
    return `${r.speaker}#${pageLoad}-${rowIds.get(el)}`;
  }

  function scan() {
    // A visible "Turn on captions" button means captions are OFF: don't trust
    // the aria-live fallback (Meet has other live regions with text).
    region = findCaptionsToggle() ? null : findCaptionRegion();
    if (!region) { emitCaptionsStatus(false); return; }
    emitCaptionsStatus(true);

    const rows = scrapeRows(region);
    snapshot = rows;

    // group rows by speaker order; track each row index independently
    const now = Date.now();
    const currentKeys = new Set();

    rows.forEach((r, i) => {
      const key = rowKeyFor(r, i);
      currentKeys.add(key);
      let st = tracker.get(key);
      if (!st) {
        st = { speaker: r.speaker, lastText: '', stableSince: now, committedText: '', stableRow: !!(r.el || r.block) };
        tracker.set(key, st);
      }
      if (norm(r.text) !== norm(st.lastText)) {
        st.lastText = norm(r.text);
        st.stableSince = now;
        // provisional update for live UI
        emit({ kind: 'provisional', speaker: st.speaker, text: st.lastText, rowKey: key, stableRow: st.stableRow });
      }
      // final when stable
      if (st.lastText && st.lastText !== st.committedText && now - st.stableSince >= STABLE_MS) {
        st.committedText = st.lastText;
        emit({ kind: 'final', speaker: st.speaker, text: st.lastText, rowKey: key, stableRow: st.stableRow, endMs: now });
      }
    });

    // rows that disappeared: flush any uncommitted text as final
    for (const [key, st] of tracker) {
      if (currentKeys.has(key)) continue;
      if (st.lastText && st.lastText !== st.committedText) {
        st.committedText = st.lastText;
        emit({ kind: 'final', speaker: st.speaker, text: st.lastText, rowKey: key, stableRow: st.stableRow, endMs: now });
      }
      tracker.delete(key);
    }
  }

  function scheduleScan() {
    if (scanTimer) return;
    scanTimer = setTimeout(() => { scanTimer = null; scan(); }, 120); // debounce; don't block main thread
  }

  function emit(event) {
    try { chrome.runtime.sendMessage({ type: MSG.CAPTION_EVENT, event }); } catch { /* SW asleep; it'll re-pull */ }
  }

  let captionsOn = null;
  function emitCaptionsStatus(on) {
    if (on === captionsOn) return;
    captionsOn = on;
    try { chrome.runtime.sendMessage({ type: MSG.CAPTIONS_STATUS, on }); } catch { /* ignore */ }
  }

  // ---- enable captions ----
  // Click Meet's own "Turn on captions" button from the page. findCaptionsToggle()
  // only returns it while captions are OFF, so this never turns them off; we never
  // press `c` (a toggle). Meet may ignore a click that isn't real input; then the
  // panel's caption status tells the user to press CC. If recording starts in the
  // lobby, keep trying until the call UI appears.
  function captionsRegionPresent() { return !!findCaptionRegion(); }
  let wantCaptions = false;
  let captionClicks = 0;
  let lastCaptionClick = 0;
  let wantCaptionsSince = 0;
  const CAPTION_WAIT_MS = 10 * 60 * 1000;
  async function ensureCaptions(on) {
    wantCaptions = !!on; captionClicks = 0; lastCaptionClick = 0; wantCaptionsSince = Date.now();
    tryEnableCaptions();
  }
  function tryEnableCaptions() {
    if (!wantCaptions || endedSent) return;
    if (Date.now() - wantCaptionsSince > CAPTION_WAIT_MS) { wantCaptions = false; return; }
    const btn = findCaptionsToggle();
    if (!btn) { if (captionClicks > 0 || Date.now() - wantCaptionsSince > 5000) { if (region) wantCaptions = false; } return; }
    if (captionClicks >= 3 || Date.now() - lastCaptionClick < 3000) return;
    lastCaptionClick = Date.now(); captionClicks++;
    try { btn.click(); } catch { /* ignore */ }
  }

  function findCaptionsToggle() {
    const btns = Array.from(document.querySelectorAll('button,[role="button"]'));
    const labelOf = (b) => ((b.getAttribute('aria-label') || b.getAttribute('title') || b.textContent || '').toLowerCase());
    // Material icon ligature: `closed_caption_off` = captions are off (any UI language)
    const iconOf = (b) => norm(b.querySelector('i')?.textContent);
    const candidates = btns.filter((b) => {
      const icon = iconOf(b);
      if (icon === 'closed_caption_off') return b.getAttribute('aria-pressed') !== 'true';
      if (icon === 'closed_caption') return false; // already on
      const l = labelOf(b);
      if (!l.includes('caption') && !l.includes('subtitle')) return false;
      if (l.includes('turn off') || l.includes('hide')) return false;
      if (l.includes('translate') || l.includes('setting') || l.includes('language')) return false;
      if (b.getAttribute('aria-pressed') === 'true') return false;
      // must clearly be the "turn ON" control; never guess (could be caption settings)
      return /turn on|enable|show/.test(l) || b.getAttribute('aria-pressed') === 'false';
    });
    return candidates[0] || null;
  }

  // ---- meeting info ----
  // A participant tile's text is mostly UI (icon names like "more_vert", "Reframe",
  // "Backgrounds and effects"…). Take the name from a reliable spot, never textContent.
  const UI_WORDS = /^(you|reframe|pin|unpin|mute|unmute|close|devices|more options|backgrounds and effects|others might still see your full video\.?|presentation|dial-in:?|pin:?)$/i;
  function looksLikeName(t) {
    return !!t && t.length <= 60 && !/[_:\n]|https?:/.test(t) && t.split(' ').length <= 6 && !UI_WORDS.test(t) && /\p{L}/u.test(t);
  }
  function participantName(tile) {
    const self = tile.getAttribute('data-self-name') || tile.querySelector('[data-self-name]')?.getAttribute('data-self-name');
    if (looksLikeName(norm(self))) return norm(self);
    for (const el of [tile, ...tile.querySelectorAll('[aria-label]')]) {
      const m = /^More options for (.+)$/i.exec(norm(el.getAttribute('aria-label')));
      if (m && looksLikeName(m[1])) return m[1];
    }
    // the name is the leaf text repeated most often in the tile
    const counts = new Map();
    for (const el of tile.querySelectorAll('span, div')) {
      if (el.children.length) continue;
      const t = norm(el.textContent);
      if (looksLikeName(t)) counts.set(t, (counts.get(t) || 0) + 1);
    }
    let best = null; let n = 0;
    for (const [t, c] of counts) if (c > n) { best = t; n = c; }
    return best;
  }
  function sendMeetingInfo() {
    const m = location.pathname.match(/\/([a-z]{3}-[a-z]{4}-[a-z]{3})/);
    const title = norm(document.title.replace(/\s*[-|]\s*Google Meet\s*$/i, '')) || null;
    const participants = [...new Set(Array.from(document.querySelectorAll('[data-participant-id]'))
      .map(participantName)
      .filter(Boolean))]
      .slice(0, 100);
    try {
      chrome.runtime.sendMessage({ type: MSG.MEETING_INFO, info: { meetingCode: m ? m[1] : null, title, participants } });
    } catch { /* ignore */ }
  }

  // ---- call-end detection ----
  // We only report an end after we have seen the in-call UI (the red hang-up
  // button). Once it is gone and Meet shows its "you left / call ended" screen,
  // or it stays gone for END_GRACE_MS while you're looking at the tab, the meeting is
  // over. Text is English-only; the grace timeout covers other UI languages. A hidden tab
  // or a picture-in-picture call never ends the meeting on missing controls alone: Meet may
  // move or drop them there (closing the tab or leaving the call page still ends it).
  const LEAVE_SELECTORS = ['[aria-label*="leave call" i]', '[aria-label*="leave meeting" i]', '[aria-label*="hang up" i]'];
  const ENDED_TEXT = /you left the meeting|you've left the meeting|you have left the meeting|the call has ended|meeting has ended|this call has ended|you've been removed|you have been removed|call ended/i;
  const END_GRACE_MS = 5000;
  let wasInCall = false;
  let leaveGoneSince = 0;
  let endedSent = false;

  function inCallUi() {
    return meetDocuments().some((doc) => LEAVE_SELECTORS.some((s) => doc.querySelector(s))
      // the hang-up button's material icon ligature is language-independent
      || Array.from(doc.querySelectorAll('button i, [role="button"] i')).some((i) => norm(i.textContent) === 'call_end'));
  }

  // commit any caption text still waiting for STABLE_MS before the session closes
  function flushPending() {
    const now = Date.now();
    for (const [key, st] of tracker) {
      if (st.lastText && st.lastText !== st.committedText) {
        st.committedText = st.lastText;
        emit({ kind: 'final', speaker: st.speaker, text: st.lastText, rowKey: key, stableRow: st.stableRow, endMs: now });
      }
    }
  }

  function reportEnded(reason) {
    if (endedSent || !wasInCall) return;
    endedSent = true;
    try { scan(); } catch { /* DOM may be half torn down */ }
    flushPending();
    try { chrome.runtime.sendMessage({ type: MSG.MEETING_ENDED, reason }); } catch { /* ignore */ }
  }

  function checkCallEnded() {
    if (endedSent) return;
    if (inCallUi()) { wasInCall = true; leaveGoneSince = 0; return; }
    if (!wasInCall) return; // still in the lobby / pre-join screen
    if (ENDED_TEXT.test((document.body?.innerText || '').slice(0, 4000))) { reportEnded('call-ended'); return; }
    // reading email in another tab, or the call in picture-in-picture: not an end
    if (document.visibilityState !== 'visible' || pipDocument()) { leaveGoneSince = 0; return; }
    if (!leaveGoneSince) leaveGoneSince = Date.now();
    if (Date.now() - leaveGoneSince >= END_GRACE_MS) reportEnded('call-ui-gone');
  }

  // ---- Meet microphone (label + muted), for tab-audio recording ----
  // label: from meet-mic-hook.js (MAIN world, sees Meet's getUserMedia), or from
  // Meet's audio settings menu while it is open. muted: Meet's mic button.
  const meetMic = { hookLabel: null, uiLabel: null, muted: null };
  let lastMicSent = '';
  let lastMicSentAt = 0;
  window.addEventListener('message', (e) => {
    if (e.source !== window || e.data?.__lekaMeet !== 'mic') return;
    // Meet just opened a mic: newer than whatever the settings menu showed earlier
    if (typeof e.data.label === 'string' && e.data.label) { meetMic.hookLabel = e.data.label; meetMic.uiLabel = null; reportMicState(true); }
  });

  const labelText = (el) => (el.getAttribute('aria-label') || el.getAttribute('data-tooltip') || '').toLowerCase();
  function readMeetMuted() {
    const btns = Array.from(document.querySelectorAll('button, [role="button"]'));
    // 1) Meet's toolbar mic button carries data-is-muted (camera has it too: skip that)
    for (const b of btns) {
      if (!b.hasAttribute('data-is-muted')) continue;
      const icon = norm(b.querySelector('i')?.textContent);
      const l = labelText(b);
      if (icon.startsWith('videocam') || l.includes('camera')) continue;
      if (icon.startsWith('mic') || l.includes('microphone') || l.includes('mic ')) return b.getAttribute('data-is-muted') === 'true';
    }
    // 2) label only ("Turn on microphone" = currently muted)
    for (const b of btns) {
      const l = labelText(b);
      if (/turn on (the )?microphone|unmute microphone/.test(l)) return true;
      if (/turn off (the )?microphone|mute microphone/.test(l)) return false;
    }
    return null;
  }

  function readMeetMicFromSettingsUi() {
    for (const box of document.querySelectorAll('[role="menu"], [role="listbox"], [role="radiogroup"]')) {
      const l = labelText(box);
      if (!l.includes('microphone')) continue;
      const sel = box.querySelector('[aria-checked="true"], [aria-selected="true"]');
      if (!sel) continue;
      const clone = sel.cloneNode(true);
      clone.querySelectorAll('i, svg, [aria-hidden="true"]').forEach((x) => x.remove());
      const name = norm(clone.textContent);
      if (name && name.length <= 120) return name;
    }
    return null;
  }

  function reportMicState(force = false) {
    const ui = readMeetMicFromSettingsUi();
    if (ui) meetMic.uiLabel = ui;
    meetMic.muted = readMeetMuted();
    const state = { label: meetMic.uiLabel || meetMic.hookLabel || null, muted: meetMic.muted };
    const key = JSON.stringify(state);
    // resend every 15s too: the service worker may have restarted and lost it
    if (!force && key === lastMicSent && Date.now() - lastMicSentAt < 15000) return;
    if (state.label == null && state.muted == null) return;
    lastMicSent = key; lastMicSentAt = Date.now();
    try { chrome.runtime.sendMessage({ type: MSG.MEET_MIC_STATE, ...state }); } catch { /* ignore */ }
  }

  // ---- page audio relay (fallback when tab capture is refused) ----
  // meet-mic-hook.js posts the meeting's audio as 16 kHz PCM; pass it to the recorder.
  let pageCaptureSession = null;
  window.addEventListener('message', (e) => {
    if (e.source !== window || e.data?.__lekaMeet !== 'pcm' || !pageCaptureSession) return;
    try { chrome.runtime.sendMessage({ type: 'mt:page-pcm', sessionId: pageCaptureSession, pcm16Base64: e.data.pcm16Base64 }); } catch { /* ignore */ }
  });

  // ---- keepalive port (helps keep MV3 worker warm during a meeting) ----
  let port = null;
  function startKeepalive() {
    try {
      port = chrome.runtime.connect({ name: 'keepalive' });
      setInterval(() => { try { port.postMessage({ type: MSG.KEEPALIVE }); } catch { /* reconnect next tick */ } }, 20000);
      port.onDisconnect.addListener(() => { port = null; });
    } catch { /* ignore */ }
  }

  // follow captions into a picture-in-picture call window too
  let observedPip = null;
  function watchPip() {
    const pip = pipDocument();
    if (!pip?.body || pip === observedPip) return;
    observedPip = pip;
    try { observer?.observe(pip.body, { subtree: true, childList: true, characterData: true }); } catch { /* window closing */ }
  }

  function boot() {
    try { chrome.runtime.sendMessage({ type: MSG.CONTENT_READY }); } catch { /* ignore */ }
    startKeepalive();
    sendMeetingInfo();

    // observe DOM for caption changes once a region exists
    observer = new MutationObserver(scheduleScan);
    observer.observe(document.body, { subtree: true, childList: true, characterData: true });

    // poll to attach/reattach as Meet re-renders
    regionPoll = setInterval(() => { watchPip(); scan(); sendMeetingInfo(); checkCallEnded(); reportMicState(); tryEnableCaptions(); }, 1000);
    // tab closed / reloaded / navigated away mid-call
    addEventListener('pagehide', () => reportEnded('page-closed'));
    scan();
    setInterval(scan, STABLE_MS); // re-evaluate stability for 'final'
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type === 'mt:ensure-captions') { ensureCaptions(msg.on !== false); sendResponse({ ok: true }); return true; }
    if (msg?.type === 'mt:page-capture') {
      // the page hook must have loaded with the page (document_start); old tabs need a reload
      if (msg.on && document.documentElement.dataset.lekaHook !== '1') { sendResponse({ ok: false, error: 'page audio hook missing: reload the Meet tab' }); return true; }
      pageCaptureSession = msg.on ? msg.sessionId : null;
      window.postMessage({ __lekaMeet: 'cmd', cmd: msg.on ? 'capture-start' : 'capture-stop', workletUrl: chrome.runtime.getURL('content/page-pcm-worklet.js') }, '*');
      sendResponse({ ok: true }); return true;
    }
    if (msg?.type === 'mt:get-mic-state') { reportMicState(true); sendResponse({ label: meetMic.uiLabel || meetMic.hookLabel || null, muted: meetMic.muted }); return true; }
    if (msg?.type === 'mt:get-caption-snapshot') { scan(); sendResponse({ rows: snapshot, regionFound: !!region }); return true; }
    if (msg?.type === 'mt:captions-state') {
      scan(); const b = findCaptionsToggle();
      const all = Array.from(document.querySelectorAll('button,[role="button"]'));
      const lbl = (x) => ((x.getAttribute('aria-label') || x.textContent || '').toLowerCase());
      const ccBtn = all.find((x) => (lbl(x).includes('caption') || lbl(x).includes('subtitle')) && !lbl(x).includes('translate'));
      sendResponse({ regionFound: !!region, togglePressed: ccBtn?.getAttribute('aria-pressed') ?? null, toggleLabel: ccBtn ? lbl(ccBtn) : null, canTurnOn: !!b });
      return true;
    }
    if (msg?.type === 'mt:find-captions-toggle') {
      const b = findCaptionsToggle();
      if (!b) { sendResponse(null); return true; }
      const r = b.getBoundingClientRect();
      sendResponse({ x: r.left + r.width / 2, y: r.top + r.height / 2, width: r.width, height: r.height,
        label: (b.getAttribute('aria-label') || b.textContent || '').trim(), pressed: b.getAttribute('aria-pressed'), regionFound: !!region });
      return true;
    }
    return false;
  });

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
  else boot();

  // expose for debugging/calibration (not used by the extension itself)
  globalThis.__meetTranscriber = { scan, scrapeRows, findCaptionRegion, snapshot: () => snapshot };
})();
