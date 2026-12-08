// Reads Google Meet's chat for this extension. Runs on meet.google.com next to the caption
// reader; shared as-is by the Chrome and Firefox builds.
//  - While the chat panel is open, and from the pop-up previews Meet shows when it is
//    closed, new messages go to the background as they appear ('mt:chat-event').
//  - At Stop the background asks for a sweep ('mt:chat-sweep'): open the chat panel for a
//    moment if it is closed, read every message, close it again.
// Meet's markup changes over time, so messages are found two ways: message elements Meet
// marks with data attributes, and, around each one, the sender and time shown above it.
(() => {
  'use strict';
  if (globalThis.__lekaMeetChat) return;
  globalThis.__lekaMeetChat = true;
  const api = globalThis.browser?.runtime ? globalThis.browser : globalThis.chrome;
  const tidy = (s) => String(s || '').replace(/\s+/gu, ' ').trim();
  const TIME_RE = /^\d{1,2}[:.]\d{2}(\s*[AaPp]\.?\s*[Mm]\.?)?$/u;
  const SKIP = 'button,[role="button"],[aria-hidden="true"],svg,style,script,[role="tooltip"]';

  // The text a person typed, line breaks kept, minus Meet's buttons and icons.
  function textOf(el) {
    const parts = []; let lastBlock = null;
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const p = n.parentElement;
      if (!p || p.closest(SKIP)) continue;
      const t = n.nodeValue; if (!t.trim()) continue;
      const block = p.closest('div,p,li,pre') || p;
      if (lastBlock && block !== lastBlock && !block.contains(lastBlock) && !lastBlock.contains(block)) parts.push('\n');
      parts.push(t); lastBlock = block;
    }
    return parts.join('').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  }
  // Leaf texts in a message group that are not part of a message: the sender and the time.
  function header(group) {
    let sender = '', time = '';
    for (const el of group.querySelectorAll('*')) {
      if (el.children.length || el.closest('[data-message-id],[data-message-text]') || el.closest(SKIP)) continue;
      const t = tidy(el.textContent); if (!t || t.length > 80) continue;
      if (!time && TIME_RE.test(t)) time = t;
      else if (!sender && !TIME_RE.test(t)) sender = t;
      if (sender && time) break;
    }
    return { sender, time };
  }
  function scrape(root = document) {
    const out = []; const seen = new Set();
    // 1) groups that name their sender in data attributes
    for (const g of root.querySelectorAll('[data-sender-name]')) {
      for (const m of g.querySelectorAll('[data-message-text]')) {
        seen.add(m);
        out.push({ id: m.closest('[data-message-id]')?.getAttribute('data-message-id') || null, sender: g.getAttribute('data-sender-name'),
          time: g.getAttribute('data-formatted-timestamp') || '', text: m.getAttribute('data-message-text') || textOf(m) });
      }
    }
    // 2) messages Meet marks with an id; sender and time come from the group around them
    for (const m of root.querySelectorAll('[data-message-id]')) {
      if (seen.has(m) || [...seen].some((s) => m.contains(s) || s.contains(m))) continue;
      if (m.parentElement?.closest('[data-message-id]')) continue; // the outer element is the message
      let who = { sender: '', time: '' };
      for (let a = m.parentElement, i = 0; a && i < 6 && !(who.sender && who.time); a = a.parentElement, i++) {
        const h = header(a);
        who = { sender: who.sender || h.sender, time: who.time || h.time };
      }
      out.push({ id: m.getAttribute('data-message-id'), sender: who.sender, time: who.time, text: textOf(m) });
    }
    return out.filter((x) => x.text);
  }

  // ---- live: send what is new ----
  const sent = new Map(); // key -> text already sent
  let timer = null;
  function flush() {
    timer = null;
    const now = Date.now(); const fresh = [];
    for (const m of scrape()) {
      const key = m.id || `${m.sender}|${m.time}|${m.text}`;
      if (sent.get(key) === m.text) continue;
      sent.set(key, m.text); fresh.push({ ...m, seenAt: now });
    }
    if (fresh.length) { try { api.runtime.sendMessage({ type: 'mt:chat-event', messages: fresh }).catch?.(() => {}); } catch { /* extension reloaded */ } }
  }
  const schedule = () => { if (!timer) timer = setTimeout(flush, 400); };
  function start() {
    new MutationObserver(schedule).observe(document.body, { subtree: true, childList: true, characterData: true });
    schedule();
  }

  // ---- the chat panel button ----
  function chatButton() {
    const label = (b) => (b.getAttribute('aria-label') || b.getAttribute('data-tooltip') || '').toLowerCase();
    const all = [...document.querySelectorAll('button,[role="button"]')];
    return all.find((b) => /chat with everyone|in-call messages/.test(label(b)))
      || all.find((b) => /\bchat\b|แชท/.test(label(b)) && !/caption|subtitle|close|send/.test(label(b)));
  }
  const isOpen = (b) => b?.getAttribute('aria-pressed') === 'true' || b?.getAttribute('aria-expanded') === 'true';
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  // Open the panel if needed, wait until the message list stops growing, read it, close it again.
  async function sweep() {
    const btn = chatButton();
    const opened = !!btn && !isOpen(btn);
    if (opened) btn.click();
    let last = -1; let stable = 0;
    for (let i = 0; i < 25 && stable < 3; i++) { // up to ~2.5 s
      await sleep(100);
      const n = scrape().length;
      stable = n === last ? stable + 1 : 0; last = n;
    }
    const now = Date.now();
    const messages = scrape().map((m) => ({ ...m, seenAt: now }));
    if (opened && isOpen(chatButton())) chatButton().click();
    return { ok: true, messages, opened, found: !!btn };
  }

  api.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type !== 'mt:chat-sweep') return false;
    sweep().then(sendResponse, (err) => sendResponse({ ok: false, error: String(err?.message || err), messages: scrape() }));
    return true;
  });
  globalThis.__lekaChat = { scrape, sweep }; // for debugging
  if (document.body) start(); else addEventListener('DOMContentLoaded', start, { once: true });
})();
