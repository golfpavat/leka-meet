// A <select> of summary templates (built-in + the user's own), shared by the side panel
// and the Past sessions page in both builds.
import { allTemplates, resolveTemplate } from '../lib/templates.js';

// Rebuild only when the list or choice changed, so an open dropdown isn't reset.
export function fillTemplateSelect(select, settings, selectedId) {
  if (!select) return null;
  const custom = settings?.customTemplates || [];
  const chosen = resolveTemplate(selectedId || settings?.summaryTemplate, custom);
  const list = allTemplates(custom);
  const sig = JSON.stringify(list.map((t) => [t.id, t.name]));
  if (select.dataset.sig !== sig) {
    const group = (label, items) => {
      const g = document.createElement('optgroup');
      g.label = label;
      g.append(...items.map((t) => new Option(t.name, t.id)));
      return g;
    };
    const mine = list.filter((t) => t.custom);
    select.replaceChildren(group('Built in', list.filter((t) => !t.custom)), ...(mine.length ? [group('Yours', mine)] : []));
    select.dataset.sig = sig;
  }
  if (select.value !== chosen.id) select.value = chosen.id;
  return chosen;
}

export function describeTemplate(settings, id) {
  return resolveTemplate(id, settings?.customTemplates || []).description || '';
}
