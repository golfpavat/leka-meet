// Leka_Meet's icon set: simple outline icons drawn for this extension (24×24 grid,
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
  settings: '<path d="M4 6h9"/><path d="M17 6h3"/><circle cx="15" cy="6" r="2"/><path d="M4 12h3"/><path d="M11 12h9"/><circle cx="9" cy="12" r="2"/><path d="M4 18h11"/><path d="M19 18h1"/><circle cx="17" cy="18" r="2"/>',
  back: '<path d="M14.5 5.5L8 12l6.5 6.5"/>',
  open: '<path d="M14 4h6v6"/><path d="M20 4l-9 9"/><path d="M19 14v4.5A1.5 1.5 0 0 1 17.5 20h-12A1.5 1.5 0 0 1 4 18.5v-12A1.5 1.5 0 0 1 5.5 5H10"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="M11 12l8.5-8.5"/><path d="M16 7l2.5 2.5"/>',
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
