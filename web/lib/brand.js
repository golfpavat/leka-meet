// Made by scripts/apply-release.mjs from release.json. Change the name there, not here.
// Shared by web/ and web-firefox/ (keep byte-identical). Pages get the name from that script too
// (data-app-name, data-app-folder, data-app-text and data-app-label in the HTML).
export const APP_NAME = "Leka Meet";
export const APP_FOLDER = "Leka Meet"; // Firefox saves meetings to Downloads/<this>
export const APP_FILE = "leka_meet"; // start of backup file names
// The helper's one-line installers (a GitHub release, or release/ on the branch) and the release page
export const HELPER_INSTALL_SH = "https://github.com/golfpavat/leka-meet/releases/download/helper-main-0.2.38/install-helper.sh";
export const HELPER_INSTALL_PS1 = "https://github.com/golfpavat/leka-meet/releases/download/helper-main-0.2.38/install-helper.ps1";
export const HELPER_RELEASES = "https://github.com/golfpavat/leka-meet/releases/";
// Not the name: marks saved folders and backups as this app's, and was the Downloads folder
// before the name came from release.json. It never changes, so older files keep loading.
export const DATA_APP_ID = "Leka_Meet";
