// Teams can stay on the same app URL from the lobby through hang-up.
const meet = 'https://meet.google.com/';
const teamsCloud = 'https://teams.cloud.microsoft/';
const teamsV2 = 'https://teams.microsoft.com/v2/';
export const meetingTabPatterns = [meet, teamsCloud, teamsV2].map(prefix => prefix + '*');

export function meetingSite(url = '') {
  if (url.startsWith(meet)) {
    const code = /^([a-z]{3}-[a-z]{4}-[a-z]{3})(?:[/?#]|$)/.exec(url.slice(meet.length));
    return { provider: 'Google Meet', meetingCode: code?.[1] || null };
  }
  if (url.startsWith(teamsCloud) || url.startsWith(teamsV2)) {
    return { provider: 'Microsoft Teams', meetingCode: null };
  }
  return null;
}

export function canContinueMeeting(url) {
  const site = meetingSite(url);
  return !!site && (site.provider === 'Microsoft Teams' || !!site.meetingCode);
}
