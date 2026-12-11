// The side panel's moments and views, shared by both builds:
//   ready     → the next meeting, a big Start, your setup as chips, recent meetings
//   recording → a pinned bar (timer + Stop) and the live transcript
//   stopped   → the result card, transcript, cleanup/summary and saved files
// plus a Settings view (⚙) that replaces the meeting view until you go back.
import { PROVIDER_DEFAULTS, SOURCE, isAudioSource } from '../lib/types.js';
import { resolveTemplate } from '../lib/templates.js';
import { meetingTitleText } from '../lib/naming.js';
import { meetingSite, meetingTabPatterns } from '../lib/meeting-sites.js';
import { applyIcons } from './icons.js';

const $ = (id) => document.getElementById(id);
const el = (tag, text, cls) => { const n = document.createElement(tag); if (text != null) n.textContent = text; if (cls) n.className = cls; return n; };

export function elapsed(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`;
}

// api: chrome or browser. getState(): { session, settings, hasKey }.
// savingLabel: what "automatic saving on" means in this build.
export function createViews({ api, getState, send, MSG, openHistory, savingLabel, onViewChange, onTargetChange, hasSourceSetting = true, allowBackgroundMeet = false }) {
  let timer = null;
  let timerStart;

  // ---------- phase ----------
  function phaseOf(session) {
    if (!session) return 'ready';
    return session.status === 'recording' ? 'recording' : 'stopped';
  }
  function render() {
    const { session } = getState();
    const phase = phaseOf(session);
    if (document.body.dataset.phase !== phase) {
      const focused = document.activeElement;
      document.body.dataset.phase = phase;
      if (focused === $('stop') || focused?.closest('#setup-card, #ready-card, #recent, .session-only, .stopped-only')) {
        // The caller enables the new phase's buttons later in this same state update.
        queueMicrotask(() => {
          if (document.activeElement !== focused && document.activeElement !== document.body) return;
          if (!focused.getClientRects().length) {
            (settingsOpen() ? $('close-settings') : phase === 'recording' ? $('stop') : $('start')).focus();
          }
        });
      }
      if (phase !== 'recording') refreshRecent();
    }
    const folder = session?.savedFolder || '';
    if ($('saved-folder').textContent !== folder) {
      $('saved-folder').textContent = folder;
      $('saved-location-label').textContent = folder ? 'Saved in:' : 'No folder saved yet.';
    }
    $('open-folder').disabled = !folder;
    $('rec-bar').hidden = phase !== 'recording';
    if (phase !== 'recording' || timerStart !== session.startedAt) {
      clearInterval(timer);
      timer = null;
    }
    if (phase === 'recording' && timer === null) {
      timerStart = session.startedAt;
      const started = Date.parse(session.startedAt) || Date.now();
      const tick = () => { $('rec-timer').textContent = elapsed(Date.now() - started); };
      tick(); timer = setInterval(tick, 1000);
    }
    renderChips();
  }

  // ---------- your setup, as chips that open the right settings ----------
  function renderChips() {
    const { settings = {}, hasKey = {} } = getState();
    const provider = settings.provider;
    const d = PROVIDER_DEFAULTS[provider] || {};
    const needsKey = provider && !d.cli && provider !== 'openai-compatible' && !hasKey[provider];
    const mic = settings.captureMic !== false;
    const tab = settings.captureTab !== false;
    const audioLabel = mic && tab ? 'Mic + meeting audio' : mic ? 'Mic' : tab ? 'Meeting audio' : 'No audio inputs';
    const streaming = hasSourceSetting && isAudioSource(settings.source) && settings.streamToDisk;
    const chips = [
      hasSourceSetting && { text: settings.source === SOURCE.MIC ? 'In-person: microphone' : settings.source === SOURCE.TAB_AUDIO ? audioLabel : 'Live captions', goto: 'settings-transcription' },
      { text: needsKey ? `${d.label || 'AI'}: add key` : (d.label || 'AI provider'), goto: 'provider-form', warn: needsKey },
      { text: resolveTemplate(settings.summaryTemplate, settings.customTemplates).name, goto: 'settings-summaries' },
      { text: settings.autoSave ? savingLabel : streaming ? 'Saving recording to folder' : 'Not saving files', goto: 'settings-saving' },
    ].filter(Boolean);
    const sig = JSON.stringify(chips);
    const list = $('setup-chips');
    if (list.dataset.sig === sig) return;
    list.dataset.sig = sig;
    list.replaceChildren(...chips.map((c) => {
      const li = el('li');
      const b = el('button', c.text, `chip${c.warn ? ' warn' : ''}`);
      b.type = 'button';
      b.addEventListener('click', () => openSettings(c.goto));
      li.append(b);
      return li;
    }));
  }

  // ---------- which meeting Start will transcribe ----------
  async function meetingTarget() {
    let [tab] = await api.tabs.query({ active: true, currentWindow: true });
    if (!meetingSite(tab?.url)) {
      if (!allowBackgroundMeet) return null;
      [tab] = await api.tabs.query({ url: meetingTabPatterns });
    }
    const site = meetingSite(tab?.url);
    if (!site) return null;
    const title = meetingTitleText(tab.title);
    return { tabId: tab.id, ...site, title: title || site.provider };
  }
  let targetRequest = 0;
  let targetTabId;
  async function refreshTarget() {
    const request = ++targetRequest;
    // an in-person meeting records the microphone: no tab is needed or looked at
    const mic = getState().settings?.source === SOURCE.MIC;
    const target = mic ? null : await meetingTarget().catch(() => null);
    if (request !== targetRequest) return;
    const changed = target?.tabId !== targetTabId;
    targetTabId = target?.tabId;
    if (changed) onTargetChange?.(target);
    const { title, meetingCode } = target || {};
    const name = title && title !== meetingCode && !/^meet$/i.test(title) ? title : meetingCode ? `Meet ${meetingCode}` : target?.provider;
    $('meeting-target').textContent = mic ? 'In-person meeting' : target ? name : 'Open your Google Meet or Teams tab';
    $('ready-card').dataset.onMeet = String(mic || !!target);
  }
  api.tabs?.onActivated?.addListener(refreshTarget);
  api.tabs?.onUpdated?.addListener((id, info, tab) => {
    if ((info.url || info.title) && (tab.active || id === targetTabId || (allowBackgroundMeet && meetingSite(info.url)))) refreshTarget();
  });
  if (allowBackgroundMeet) {
    api.tabs?.onRemoved?.addListener((id) => { if (id === targetTabId) refreshTarget(); });
    api.tabs?.onCreated?.addListener((tab) => { if (meetingSite(tab.url)) refreshTarget(); });
  }

  // ---------- recent meetings ----------
  let recentRequest = 0;
  async function refreshRecent() {
    if (document.body.dataset.phase === 'recording') return;
    const request = ++recentRequest;
    let sessions;
    try { sessions = (await send(MSG.LIST_SESSIONS)).sessions || []; } catch { return; }
    if (request !== recentRequest) return;
    const recent = sessions.filter((s) => s.status !== 'recording').slice(0, 3);
    const list = $('recent-list');
    const focusId = list.contains(document.activeElement) ? document.activeElement.dataset.sessionId : null;
    $('recent').hidden = !recent.length;
    list.replaceChildren(...recent.map((s) => {
      const li = el('li');
      const b = el('button', null, 'recent-item');
      b.type = 'button';
      b.dataset.sessionId = s.id;
      const when = s.startedAt ? new Date(s.startedAt).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' }) : '';
      const what = s.status === 'error' || s.post?.step === 'error' ? "Couldn't finish" : s.hasSummary ? 'Summary ready' : s.segmentCount ? 'Transcript' : 'No transcript';
      b.append(el('strong', s.title || s.meetingCode || 'Meeting'), el('small', [when, what].filter(Boolean).join(' · ')));
      b.addEventListener('click', () => openHistory(s.id));
      li.append(b);
      return li;
    }));
    if (focusId) {
      const button = [...list.querySelectorAll('button')].find((b) => b.dataset.sessionId === focusId);
      (button || (recent.length ? $('all-sessions') : $('start'))).focus({ preventScroll: true });
    }
  }
  $('all-sessions')?.addEventListener('click', () => openHistory());

  // ---------- Settings view ----------
  function settingsOpen() { return document.body.dataset.view === 'settings'; }
  function openSettings(sectionId = null, { focus = true } = {}) {
    if (!settingsOpen()) {
      document.body.dataset.view = 'settings';
      onViewChange?.();
      $('meeting-view').hidden = true;
      $('settings-view').hidden = false;
      $('open-settings').setAttribute('aria-expanded', 'true');
    }
    const target = sectionId && $(sectionId);
    if (target) {
      target.scrollIntoView({ block: 'start' });
      if (focus) (target.querySelector('select, input, textarea') || target).focus?.({ preventScroll: true });
    } else {
      window.scrollTo(0, 0);
      if (focus) $('settings-heading').focus({ preventScroll: true });
    }
  }
  function closeSettings() {
    if (!settingsOpen()) return;
    document.body.dataset.view = 'meeting';
    $('settings-view').hidden = true;
    $('meeting-view').hidden = false;
    onViewChange?.();
    $('open-settings').setAttribute('aria-expanded', 'false');
    window.scrollTo(0, 0);
    $('open-settings').focus();
  }
  const fromHistory = new URLSearchParams(location.search).get('from') === 'history';
  function leaveSettings() {
    if (!fromHistory) return closeSettings();
    const sessions = new URL('../history/history.html', location.href);
    if (history.length > 1 && document.referrer.split(/[?#]/)[0] === sessions.href) history.back();
    else location.replace(sessions.href + location.hash);
  }
  if (fromHistory) openSettings();

  $('open-settings').addEventListener('click', () => (settingsOpen() ? leaveSettings() : openSettings()));
  $('close-settings').addEventListener('click', leaveSettings);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && settingsOpen() && !e.defaultPrevented) leaveSettings(); });

  applyIcons();
  refreshTarget();
  refreshRecent();
  return { render, refreshRecent, refreshTarget, meetingTarget, openSettings, closeSettings, settingsOpen };
}
