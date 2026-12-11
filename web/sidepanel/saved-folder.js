import { APP_NAME } from '../lib/brand.js';
import { MSG } from '../lib/types.js';
import { feedbackError } from './feedback.js';

// The background resolves this session's folder using its saved downloads or the native helper.
export async function openSavedFolder(session) {
  if (!session?.savedFolder) return false;
  const api = globalThis.browser || chrome;
  const reply = await api.runtime.sendMessage({ type: MSG.REVEAL_FOLDER, id: session.id })
    .catch(err => ({ error: err.message }));
  if (reply?.ok) return true;

  const manual = `Open your output folder and look for “${session.savedFolder}”.`;
  if (reply?.reason === 'no-helper' || reply?.reason === 'old-helper') {
    const title = reply.reason === 'old-helper' ? `Update the ${APP_NAME} helper` : `Opening folders needs the ${APP_NAME} helper`;
    throw feedbackError(title, ['Open Settings › Set up the helper and run its command.', manual], reply.error);
  }
  if (reply?.reason === 'not-found') {
    throw feedbackError('Folder not found', ['It may have been moved, renamed or deleted.', 'You can download the files from Past sessions.'], reply.error);
  }
  throw feedbackError("Couldn't open the folder", [manual], reply?.error);
}
