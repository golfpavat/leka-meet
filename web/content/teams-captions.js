// Teams uses Fluent message components for both captions and ordinary chats.
// Only accept generic message bodies inside a dedicated caption panel.
(() => {
  const markedText = '[data-tid="closed-caption-text"], [data-tid="closed-caption-v2-text"]';
  const messageBody = '.fui-ChatMessageCompact__body, .fui-ChatMessage__body, .ui-chat__message__content';
  const text = markedText + ', ' + messageBody;
  const messageRow = '.fui-ChatMessageCompact, .fui-ChatMessage, .ui-chat__message, [role="listitem"]';
  const author = '[data-tid="author"], [data-tid="closed-caption-author"], [data-tid="caption-speaker-name"], .fui-ChatMessageCompact__author, .fui-ChatMessage__author, .ui-chat__message__author';
  const notice = '[role="alert"], [data-tid*="system-message"], [data-tid*="systemMessage"]';
  const transcriptionStarted = /^Transcription has started\. Captions will now continue to display all upcoming conversation\.?$/i;
  const norm = value => (value || '').replace(/\s+/g, ' ').trim();
  const panels = [
    '[data-tid="closed-caption-renderer-wrapper"]',
    '[data-tid="closed-caption-v2-window-wrapper"]',
    '[data-tid="closed-captions-renderer"]',
    '[data-tid="closed-captions-v2-items-renderer"]',
    '[role="region"][aria-label*="caption" i]',
    '[role="log"][aria-label*="caption" i]',
  ].join(',');
  const visible = el => el.getClientRects().length > 0 && el.ownerDocument.defaultView.getComputedStyle(el).visibility !== 'hidden';

  // The top-level reader owns the session even when Teams places the call UI
  // inside a same-origin frame or an open shadow root. Cache host discovery
  // between polls so caption mutations do not trigger another full DOM walk.
  const cache = new WeakMap();
  function embeddedRoots(root) {
    const cached = cache.get(root);
    if (cached && Date.now() - cached.at < 1000) return cached.roots;
    const roots = [];
    for (const el of root.querySelectorAll('*')) {
      if (el.shadowRoot) roots.push(el.shadowRoot);
      if (el.localName === 'iframe' && el.contentDocument) roots.push(el.contentDocument);
    }
    cache.set(root, { at: Date.now(), roots });
    return roots;
  }

  function findRegion(documents) {
    const roots = [...documents];
    let empty = null;
    for (const root of roots) {
      for (const panel of root.querySelectorAll(panels)) {
        if (!visible(panel)) continue;
        if (Array.from(panel.querySelectorAll(text)).some(visible)) return panel;
        empty ??= panel;
      }
      // Some layouts expose caption text markers without a known panel wrapper.
      if (Array.from(root.querySelectorAll(markedText)).some(visible)) return root;
      roots.push(...embeddedRoots(root));
    }
    return empty;
  }

  const transcriptPanel = [
    '[data-tid*="transcri" i][data-tid*="pane" i]', '[data-tid*="transcri" i][data-tid*="list" i]',
    '[role="region"][aria-label*="transcript" i]', '[role="complementary"][aria-label*="transcript" i]',
    '[role="log"][aria-label*="transcript" i]', '[aria-label="Transcript" i]:not(button):not([role="button"])',
  ].join(',');
  const clock = /^\d{1,2}[:.]\d{2}(?::\d{2})?(?:\s*[ap]\.?m\.?)?$/i;

  function timeLabels(panel) {
    return Array.from(panel.querySelectorAll('time,span,div,[data-tid*="timestamp" i]')).filter(el =>
      !el.childElementCount && clock.test(norm(el.textContent)) && visible(el) && !el.closest('button,[role="button"]'));
  }

  function findHistory(documents) {
    const roots = [...documents];
    for (const root of roots) {
      for (const panel of root.querySelectorAll(transcriptPanel)) {
        if (visible(panel) && timeLabels(panel).length) return panel;
      }
      // Some side panes expose a title and no accessible name on their container.
      for (const heading of root.querySelectorAll('h1,h2,h3,[role="heading"],[data-tid*="title" i],button')) {
        if (!visible(heading) || !/^(transcript|switch to live captions)$/i.test(norm(heading.textContent))) continue;
        if (heading.matches('button') && !/^switch to live captions$/i.test(norm(heading.textContent))) continue;
        for (let p = heading.parentElement; p && p !== heading.ownerDocument.body; p = p.parentElement) {
          if (p.matches('main,[role="main"]') || p.querySelector('main,[role="main"],[role="navigation"],#hangup-button,[data-tid="hangup-main-btn"]')) break;
          if (timeLabels(p).length) return p;
        }
      }
      roots.push(...embeddedRoots(root));
    }
    return null;
  }

  function historyRows(panel) {
    const times = timeLabels(panel);
    const rows = [];
    const counts = new Map();
    const timeSet = new Set(times);
    for (const time of times) {
      // Walk just this entry: adjacent speakers can have the very same minute.
      for (let entry = time.parentElement; entry && entry !== panel.parentElement; entry = entry.parentElement) {
        const otherTime = Array.from(entry.querySelectorAll('time,span,div')).some(el => el !== time && timeSet.has(el));
        if (otherTime) break;
        const range = entry.ownerDocument.createRange();
        range.selectNodeContents(entry);
        range.setEndBefore(time);
        const before = range.cloneContents();
        before.querySelectorAll('button,svg,[aria-hidden="true"],[role="img"],.fui-Avatar').forEach(el => el.remove());
        const label = before.querySelector(author);
        const leaves = Array.from(before.querySelectorAll('*')).filter(el => !el.childElementCount && norm(el.textContent));
        const speaker = norm(label?.textContent || leaves.at(-1)?.textContent || before.textContent);
        if (!speaker || speaker.length > 100) continue;
        range.selectNodeContents(entry);
        range.setStartAfter(time);
        const after = range.cloneContents();
        after.querySelectorAll('button,[role="button"],[role="alert"],svg,[aria-hidden="true"]').forEach(el => el.remove());
        // Teams may group several utterances below a single name and timestamp.
        const paragraphs = Array.from(after.querySelectorAll('p,[data-tid="transcript-text"]')).filter(el =>
          !el.querySelector('p,[data-tid="transcript-text"]'));
        const parts = (paragraphs.length ? paragraphs.map(el => norm(el.textContent)) : [norm(after.textContent)]).filter(Boolean);
        if (!parts.length) continue;
        const stamp = time.closest('time')?.getAttribute('datetime') || norm(time.textContent);
        const holder = entry.closest('[data-entry-id],[data-item-id],[data-message-id],[data-item-index],[data-index],[aria-posinset]');
        const id = holder && ['data-entry-id','data-item-id','data-message-id','data-item-index','data-index','aria-posinset'].map(attr => holder.getAttribute(attr)).find(Boolean);
        parts.forEach((text, i) => {
          const base = JSON.stringify(id ? [id, i, stamp] : [stamp, speaker, text]);
          const occurrence = counts.get(base) || 0;
          counts.set(base, occurrence + 1);
          rows.push({ key: base + '#' + occurrence, speaker, text, stamp });
        });
        break;
      }
    }
    return rows;
  }

  // Virtual lists may only mount the slice around the scroll position. Walk
  // overlapping viewports once on open; leave the reader where they were.
  async function visitHistory(panel, active, save) {
    const times = timeLabels(panel);
    if (!times.length) return;
    let list = times[0].parentElement;
    while (list && panel.contains(list)) {
      if (list.clientHeight && list.scrollHeight > list.clientHeight + 2 &&
          /auto|scroll/.test(list.ownerDocument.defaultView.getComputedStyle(list).overflowY)) break;
      list = list.parentElement;
    }
    if (!list || !panel.contains(list)) return;
    const top = list.getBoundingClientRect().top - list.scrollTop;
    const size = Number(list.querySelector('[aria-setsize]')?.getAttribute('aria-setsize')) || 0;
    if (size <= times.length && times[0].getBoundingClientRect().top - top < list.clientHeight &&
        top + list.scrollHeight - times.at(-1).getBoundingClientRect().bottom < list.clientHeight) return;

    const original = list.scrollTop;
    let interrupted = false;
    const interrupt = () => { interrupted = true; };
    const inputs = ['wheel', 'touchstart', 'pointerdown', 'keydown'];
    for (const e of inputs) list.addEventListener(e, interrupt, true);
    try {
      const end = list.scrollHeight - list.clientHeight;
      let position = 0;
      while (active() && !interrupted && list.isConnected) {
        list.scrollTop = position;
        await new Promise(resolve => setTimeout(resolve, 200));
        if (!active() || interrupted || !list.isConnected) break;
        if (!await save(historyRows(panel))) break;
        if (position >= end || !list.clientHeight) break;
        position = Math.min(end, position + Math.max(1, Math.floor(list.clientHeight * 0.8)));
      }
    } finally {
      for (const e of inputs) list.removeEventListener(e, interrupt, true);
      if (!interrupted && list.isConnected) list.scrollTop = original;
    }
  }

  // After Teams dismisses captions on return from PiP, open an existing
  // transcript through the call menu. Only explicit view actions qualify.
  async function reopenTranscript(active) {
    const controls = 'button,[role="button"],[role^="menuitem"]';
    const action = pattern => Array.from(document.querySelectorAll(controls)).find(el =>
      visible(el) && !el.matches(':disabled,[aria-disabled="true"]') &&
      pattern.test(norm(el.getAttribute('aria-label') || el.textContent)));
    const show = /^(show|view) transcript$/i;
    const direct = action(show);
    if (direct && active()) { direct.click(); return 'opened'; }
    const more = document.querySelector('button[data-tid="more-button"],button#callingButtons-showMoreBtn');
    if (!active() || !more || !visible(more)) return 'waiting';
    if (more.getAttribute('aria-expanded') === 'true') return 'interrupted';
    let interrupted = false;
    const interrupt = e => { if (e.isTrusted) interrupted = true; };
    document.addEventListener('pointerdown', interrupt, true);
    document.addEventListener('keydown', interrupt, true);
    let opened = false;
    try {
      more.click();
      let submenu;
      for (let n = 0; n < 15; n++) {
        await new Promise(resolve => setTimeout(resolve, 100));
        if (interrupted || !active()) break;
        const item = action(show);
        if (item) { item.click(); opened = true; break; }
        const group = action(/^(record and transcribe|record & transcribe|transcribing)$/i);
        if (!submenu && group?.hasAttribute('aria-haspopup')) {
          submenu = group;
          group.click();
        }
      }
    } finally {
      if (!opened && !interrupted && more.getAttribute('aria-expanded') === 'true') more.click();
      document.removeEventListener('pointerdown', interrupt, true);
      document.removeEventListener('keydown', interrupt, true);
    }
    if (interrupted) return 'interrupted';
    return opened ? 'opened' : 'unavailable';
  }

  function scrapeRows(region) {
    // Outside a known caption panel, only Teams' explicit speech markers count.
    const unwrapped = region.nodeType !== Node.ELEMENT_NODE;
    const candidates = Array.from(region.querySelectorAll(unwrapped ? markedText : text)).filter(visible);
    // Prefer the inner speech element when a Fluent body wraps both author and speech.
    const bodies = candidates.filter(el => !candidates.some(other => other !== el && el.contains(other)));
    const rows = [];
    for (const body of bodies) {
      const row = body.closest(messageRow);
      const boundary = row || (unwrapped ? body.parentElement?.parentElement : region);
      let label = null;
      for (let scope = body; scope; scope = scope.parentElement) {
        if (scope === body.ownerDocument.body) break;
        if (bodies.some(other => other !== body && scope.contains(other))) break;
        label = Array.from(scope.querySelectorAll(author)).find(el =>
          !el.contains(body) && el.closest(messageRow) === row && (norm(el.textContent) || el.getAttribute('aria-label')));
        if (label || scope === boundary || scope === region) break;
      }
      // In layouts without an author marker, the header is a separate bold
      // block above the speech. Keep inline emphasis within the utterance.
      if (!label) {
        const container = body.closest(messageBody) || row || body;
        const header = container?.firstElementChild;
        if (header && !header.contains(body) && header.nextElementSibling && !norm(header.previousSibling?.textContent)) {
          const leaf = header.querySelector('strong, b') || header;
          const weight = leaf.ownerDocument.defaultView.getComputedStyle(leaf).fontWeight;
          const separateLine = header.getBoundingClientRect().bottom <= header.nextElementSibling.getBoundingClientRect().top + 1;
          if ((Number(weight) >= 600 || separateLine) && norm(leaf.textContent) === norm(header.textContent)) label = leaf;
        }
      }
      let name = norm(label?.textContent) || norm(label?.getAttribute('aria-label'));
      let speech;
      if (label && body.contains(label)) {
        // Read the DOM after the name, preserving a spoken repetition of that name.
        const range = body.ownerDocument.createRange();
        range.selectNodeContents(body);
        range.setStartAfter(label);
        speech = norm(range.toString());
      } else {
        speech = norm(body.textContent);
      }
      // Teams can expose the display name and speech in adjacent text nodes
      // even when it omits the usual author class.
      if (!name) {
        const walker = body.ownerDocument.createTreeWalker(body, NodeFilter.SHOW_TEXT);
        let firstText;
        do { firstText = walker.nextNode(); } while (firstText && !norm(firstText.textContent));
        const first = firstText?.parentElement;
        if (first && first !== body && norm(first.textContent) === norm(firstText.textContent)) {
          const rest = body.ownerDocument.createRange();
          rest.selectNodeContents(body);
          rest.setStartAfter(first);
          const header = norm(first.textContent);
          const words = norm(rest.toString());
          const style = first.ownerDocument.defaultView.getComputedStyle(first);
          const separateLine = norm(body.innerText?.split('\n')[0]) === header;
          const namedHeader = /^[\p{L}\p{M}.'’-]+(?: [\p{L}\p{M}.'’-]+){1,4}$/u.test(header);
          const latinNameBeforeThai = namedHeader && /[a-z]$/i.test(header) && /^\p{Script=Thai}/u.test(words);
          if (header && header.length <= 100 && words && (Number(style.fontWeight) >= 600 || separateLine || latinNameBeforeThai)) {
            name = header;
            speech = words;
          }
        }
        const numbered = !name && /^(Speaker\s+\d+)\s*[:：]?\s*(?=[^\d\s:：])/iu.exec(speech);
        if (numbered) { name = numbered[1]; speech = norm(speech.slice(numbered[0].length)); }
      }
      if (!speech) continue;
      if (!name && (body.closest(notice) || transcriptionStarted.test(speech))) continue;
      rows.push({ speaker: name || 'Unknown', text: speech, el: body });
    }
    return rows;
  }

  globalThis.lekaTeams = {
    findRegion, scrapeRows, findHistory, historyRows, visitHistory, reopenTranscript, visible,
    leave: '#hangup-button, [data-tid="hangup-main-btn"], [data-tid="hangup-button"], [data-tid="anon-hangup-button"], [data-tid="hangup-leave-button"]',
    captionsOff: '[data-tid="closed-captions-button-off"], [role="menuitem"][aria-label="Show live captions" i]',
  };
})();
