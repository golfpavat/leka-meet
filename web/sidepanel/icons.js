// The extension's icon set: simple outline icons drawn for it (24×24 grid,
// 2px round strokes, colour from the text). Bundled, nothing loaded from the network.
// Mark a button with data-icon="name" and call applyIcons(); its text stays the label.
const SHAPES = {
  record: '<circle cx="12" cy="12" r="6" fill="currentColor" stroke="none"/>',
  stop: '<rect x="6.5" y="6.5" width="11" height="11" rx="2" fill="currentColor" stroke="none"/>',
  history: '<path d="M3.5 12a8.5 8.5 0 1 0 2.5-6"/><path d="M3 4v4h4"/><path d="M12 8v4.5l3 2"/>',
  summary: '<path d="M12 3.5l1.9 4.8 4.6 1.7-4.6 1.8L12 16.5l-1.9-4.7L5.5 10l4.6-1.7z"/><path d="M18.5 15.5l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z"/>',
  clean: '<path d="M4 7h10"/><path d="M4 12h7"/><path d="M4 17h5"/><path d="M14.5 19.5l5.5-5.5-2.5-2.5-5.5 5.5-.5 3z"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h8"/>',
  download: '<path d="M12 4v11"/><path d="M7 10.5l5 5 5-5"/><path d="M5 20h14"/>',
  folder: '<path d="M3 7.5A2.5 2.5 0 0 1 5.5 5H9l2 2h7.5A2.5 2.5 0 0 1 21 9.5v7a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 16.5z"/>',
  trash: '<path d="M4 7h16"/><path d="M9.5 7V4.5h5V7"/><path d="M6.5 7l1 12.5h9l1-12.5"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  alert: '<path d="M12 4l9 16H3z"/><path d="M12 10v4"/><path d="M12 17.2v.3"/>',
  close: '<path d="M6.5 6.5l11 11"/><path d="M17.5 6.5l-11 11"/>',
  busy: '<path d="M12 3.5a8.5 8.5 0 1 1-8.5 8.5"/>',
  plus: '<path d="M12 5v14"/><path d="M5 12h14"/>',
  dash: '<path d="M7 12h10"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/>',
  moon: '<path d="M20.5 14A8.7 8.7 0 0 1 10 3.5 8.8 8.8 0 1 0 20.5 14z"/>',
  settings: '<path d="M4 6h9"/><path d="M17 6h3"/><circle cx="15" cy="6" r="2"/><path d="M4 12h3"/><path d="M11 12h9"/><circle cx="9" cy="12" r="2"/><path d="M4 18h11"/><path d="M19 18h1"/><circle cx="17" cy="18" r="2"/>',
  back: '<path d="M14.5 5.5L8 12l6.5 6.5"/>',
  up: '<path d="M5.5 14.5L12 8l6.5 6.5"/>',
  down: '<path d="M5.5 9.5L12 16l6.5-6.5"/>',
  open: '<path d="M14 4h6v6"/><path d="M20 4l-9 9"/><path d="M19 14v4.5A1.5 1.5 0 0 1 17.5 20h-12A1.5 1.5 0 0 1 4 18.5v-12A1.5 1.5 0 0 1 5.5 5H10"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="M11 12l8.5-8.5"/><path d="M16 7l2.5 2.5"/>',
  edit: '<path d="M4 20h4l10.5-10.5-4-4L4 16z"/><path d="M13 7l4 4"/>',
  people: '<circle cx="9" cy="8.5" r="3.2"/><path d="M3.5 19a5.5 5.5 0 0 1 11 0"/><path d="M15.5 5.6a3 3 0 0 1 0 5.8"/><path d="M17 14a5 5 0 0 1 3.5 5"/>',
  eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/>',
  list: '<path d="M4 6.5h11"/><path d="M4 12h7"/><path d="M4 17.5h5"/><circle cx="16" cy="15" r="3.2"/><path d="M18.4 17.4L21 20"/>',
  upload: '<path d="M12 16V5"/><path d="M7 9.5l5-5 5 5"/><path d="M5 20h14"/>',
  'eye-off': '<path d="M9.9 5.8A9.6 9.6 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a17 17 0 0 1-2.6 3.4"/><path d="M6.6 6.9C3.9 8.7 2.5 12 2.5 12S6 18.5 12 18.5c1.9 0 3.5-.6 4.9-1.5"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/><path d="M3.5 3.5l17 17"/>',
};

export const ICON_NAMES = Object.freeze(Object.keys(SHAPES));

// An <svg> for a named icon; decorative (hidden from screen readers), the text beside it is the label.
export function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  svg.classList.add('icon');
  svg.dataset.iconName = name;
  svg.append(...shapeNodes(name));
  return svg;
}

// Parse the fixed SHAPES markup as SVG (never user text), without assigning innerHTML.
const parsed = new Map();
function shapeNodes(name) {
  if (!parsed.has(name)) {
    const doc = new DOMParser().parseFromString(`<svg xmlns="http://www.w3.org/2000/svg">${SHAPES[name] || ''}</svg>`, 'image/svg+xml');
    parsed.set(name, [...doc.documentElement.childNodes]);
  }
  return parsed.get(name).map((n) => document.importNode(n, true));
}

// Put the icon in front of every [data-icon] element's text (once).
export function applyIcons(root = document) {
  for (const el of root.querySelectorAll('[data-icon]')) {
    const name = el.dataset.icon;
    const have = el.querySelector(':scope > svg.icon');
    if (have?.dataset.iconName === name) continue;
    have?.remove();
    if (SHAPES[name]) el.prepend(icon(name));
  }
}

// Show/hide buttons for secret fields: <button data-reveal="input-id" data-label="API key">.
// An eye icon (eye-off while the text shows); the name says which field it uncovers.
export function wireReveal(root = document) {
  for (const btn of root.querySelectorAll('button[data-reveal]')) {
    const input = document.getElementById(btn.dataset.reveal);
    if (!input || btn.dataset.wired) continue;
    btn.dataset.wired = '1';
    const label = btn.dataset.label || 'password';
    const render = () => {
      const shown = input.type === 'text';
      btn.replaceChildren(icon(shown ? 'eye-off' : 'eye'));
      btn.setAttribute('aria-pressed', String(shown));
      btn.setAttribute('aria-label', `${shown ? 'Hide' : 'Show'} ${label}`);
      btn.title = `${shown ? 'Hide' : 'Show'} ${label}`;
    };
    btn.addEventListener('click', () => { input.type = input.type === 'password' ? 'text' : 'password'; render(); });
    render();
  }
}
