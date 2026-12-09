import { meetingSite } from './meeting-sites.js';

// Manifest scripts run on navigation. An ongoing call may predate the install,
// extension reload, or grant of site access. Attach in place on the user's Start.
export async function attachCaptions(api, session, autoEnable) {
  const tabId = session.tabId;
  const message = { type: 'mt:attach-captions', sessionId: session.id, readHistory: session.source === 'meet-captions', on: autoEnable };
  const connect = () => api.tabs.sendMessage(tabId, message, { frameId: 0 });
  if ((await connect().catch(() => null))?.sessionId === session.id) return;

  const tab = await api.tabs.get(tabId);
  const site = meetingSite(tab.url);
  if (!site) throw new Error('Open the Google Meet or Teams call tab and press Start.');
  const files = site.provider === 'Microsoft Teams'
    ? ['content/teams-captions.js', 'content/meet-captions.js']
    : ['content/meet-captions.js', 'content/meet-chat.js'];
  await api.scripting.executeScript({ target: { tabId }, files });
  const reply = await connect();
  if (reply?.sessionId !== session.id) throw new Error('The meeting tab did not respond to Start.');
}

// Take a final history snapshot before archiving, including a pane just opened
// since the last mutation scan. A closed tab simply has no remaining snapshot.
export async function finishTranscript(api, session) {
  if (!session || session.tabId == null || session.status !== 'recording') return [];
  const result = await api.tabs.sendMessage(session.tabId, { type: 'mt:finish-transcript', sessionId: session.id }, { frameId: 0 }).catch(() => null);
  return result?.rows || [];
}
