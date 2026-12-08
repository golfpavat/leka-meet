// Applies the side panel's theme setting. Shared by both builds (keep identical).
// 'auto' (or anything else) follows the system via the CSS media query; 'light' and 'dark'
// override it with the data-theme attribute on <html>.
export function applyTheme(theme) {
  const root = document.documentElement;
  if (theme === 'light' || theme === 'dark') root.dataset.theme = theme;
  else delete root.dataset.theme;
}
