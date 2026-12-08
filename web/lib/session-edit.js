import { APP_NAME } from './brand.js';
import { applyCorrections } from './corrections.js';

function renameError(reply, folder) {
  switch (reply?.reason) {
    case 'no-helper': return 'Install the ' + APP_NAME + ' helper to rename a saved folder.';
    case 'old-helper': return 'Update the ' + APP_NAME + ' helper to rename a saved folder.';
    case 'not-found': return `Couldn’t find “${folder}” on disk. Check whether it was moved or deleted.`;
    case 'exists': return 'That folder name is already in use. Choose another name.';
    default: return reply?.error || 'The helper could not rename the folder.';
  }
}

// The same save lock is held by both sidebars while writing meeting files.
// updateSession also serializes changes to the active and archived copies.
export function createSessionEditor({ updateSession, busy, renameFolder }) {
  return async function editSession(id, edit = {}, rename) {
    async function save() {
      let changed;
      let moved;
      try {
        const updated = await updateSession(id, async (target) => {
          if (target.status === 'recording') throw new Error('This meeting is still recording. Press Stop first.');
          if (busy(target)) throw new Error('This meeting is being processed. Wait for it to finish, then save your edits.');

          const result = applyCorrections(target, edit || {});
          const next = result.session;
          changed = result.changed;
          if (edit && Object.hasOwn(edit, 'title')) {
            const title = typeof edit.title === 'string' && edit.title.trim();
            if (!title || title.length > 400) throw new Error('Use a session name between 1 and 400 characters.');
            next.title = title;
          }
          if (rename) {
            if (!target.savedFolder) throw new Error('This session has no saved folder.');
            if (target.savedFolder !== rename.folder) throw new Error('The saved folder changed. Reopen the editor to see its current name.');
            const reply = await renameFolder(target, rename.newFolder);
            if (!reply?.ok) throw new Error(renameError(reply, target.savedFolder));
            moved = { folder: rename.newFolder, base: reply.base };
            next.savedFolder = moved.folder;
            next.folderRenamed = true;
            // Firefox download IDs still refer to paths under the old name.
            if (next.savedDownloads) next.savedDownloads = [];
          }
          Object.assign(target, next);
        });
        if (!updated) throw new Error('Session not found. It may have been deleted.');
      } catch (err) {
        if (moved) {
          // Storage failed after the single filesystem rename. Restore the original name.
          let back;
          try { back = await renameFolder({ id, savedFolder: moved.folder }, rename.folder, moved.base); } catch { /* report both names below */ }
          if (!back?.ok) throw new Error(`The folder was renamed to “${moved.folder}”, but the session could not be saved. Check the folder on disk and restore its original name “${rename.folder}”.`);
        }
        throw err;
      }
      return { ok: true, changed };
    }
    return rename ? navigator.locks.request(`leka-meet-save:${id}`, save) : save();
  };
}
