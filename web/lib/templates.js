// Summary templates: what the summary of a meeting should contain, section by section.
// A template is a set of named sections, each with an instruction and a format.
// Pure data + helpers; shared by the extension pages and the background, both builds.
import { DATA_APP_ID, APP_FILE } from './brand.js';

export const SECTION_FORMATS = Object.freeze({
  paragraph: 'a short paragraph',
  list: 'a bulleted list',
  line: 'a single line',
});

const s = (title, format, instruction) => ({ title, format, instruction });

export const BUILT_IN_TEMPLATES = Object.freeze([
  {
    id: 'standard', name: 'Standard meeting',
    description: 'Summary, key points, decisions and action items. Fits most meetings.',
    sections: [
      s('Summary', 'paragraph', 'What the meeting was about and how it ended, in two to four sentences.'),
      s('Key points', 'list', 'The main topics and facts discussed.'),
      s('Decisions', 'list', 'Decisions that were made, with the reason when one was given.'),
      s('Action items', 'list', 'Each task, starting with the owner\'s name in bold, then the due date if one was given.'),
    ],
  },
  {
    id: 'standup', name: 'Daily standup',
    description: 'What each person finished, what they are doing next, and what is in the way.',
    sections: [
      s('Done since last standup', 'list', 'One bullet per person, starting with their name in bold.'),
      s('Next', 'list', 'One bullet per person, starting with their name in bold.'),
      s('Blockers', 'list', 'Anything in someone\'s way, who is blocked, and who can help.'),
      s('Notes', 'paragraph', 'Announcements or anything else worth knowing. Write "None." if there were none.'),
    ],
  },
  {
    id: 'project-sync', name: 'Project sync',
    description: 'Status, milestones, risks and next steps for a project check-in.',
    sections: [
      s('Progress', 'paragraph', 'What moved forward since the last check-in.'),
      s('Milestones', 'list', 'Each milestone with its status (on track, at risk, late, done) and expected date.'),
      s('Risks', 'list', 'Each risk with how serious it is, what will be done about it, and who owns it.'),
      s('Decisions', 'list', 'Decisions made in this meeting and why.'),
      s('Action items', 'list', 'Each task, starting with the owner\'s name in bold, then the due date if one was given.'),
    ],
  },
  {
    id: 'retro', name: 'Retrospective',
    description: 'What went well, what did not, and what the team will change.',
    sections: [
      s('Went well', 'list', 'What the team wants to keep.'),
      s('Did not go well', 'list', 'Problems and frustrations that came up.'),
      s('Start doing', 'list', 'New things the team agreed to try.'),
      s('Stop doing', 'list', 'Things the team agreed to drop.'),
      s('Action items', 'list', 'Each agreed change, starting with the owner\'s name in bold, and how the team will know it worked if that came up.'),
    ],
  },
  {
    id: 'client-call', name: 'Client or sales call',
    description: 'The client\'s goals, needs and concerns, what was promised, and next steps.',
    sections: [
      s('Client and context', 'line', 'Who the client is and why this call happened.'),
      s('Goals', 'paragraph', 'What the client wants to achieve and how they will judge success.'),
      s('Needs and pain points', 'list', 'Problems the client described.'),
      s('Concerns and objections', 'list', 'Hesitations, blockers or questions the client raised.'),
      s('Commitments', 'list', 'What each side promised: deliverables, prices, dates or terms mentioned.'),
      s('Next steps', 'list', 'Each follow-up, starting with the owner\'s name in bold, then the due date if one was given.'),
    ],
  },
  {
    id: 'one-on-one', name: 'One-on-one',
    description: 'Topics, feedback and follow-ups from a one-on-one conversation.',
    sections: [
      s('Topics', 'list', 'What was talked about.'),
      s('Feedback', 'list', 'Feedback given in either direction, attributed to who gave it.'),
      s('Goals and growth', 'paragraph', 'Career, learning or personal goals that came up. Write "None." if none did.'),
      s('Follow-ups', 'list', 'Each follow-up, starting with the owner\'s name in bold, then the due date if one was given.'),
    ],
  },
  {
    id: 'interview', name: 'Interview',
    description: 'A job interview: the candidate\'s background, strengths, concerns and next steps.',
    sections: [
      s('Candidate and role', 'line', 'Who was interviewed and for what role, if said.'),
      s('Background', 'list', 'Relevant experience and skills the candidate described.'),
      s('Strengths', 'list', 'Strong points that came across, with the example given.'),
      s('Concerns', 'list', 'Gaps or doubts that came up. Report what was said; do not judge the candidate yourself.'),
      s('Candidate\'s questions', 'list', 'What the candidate asked and the answers given.'),
      s('Next steps', 'list', 'What happens next and who does it.'),
    ],
  },
  {
    id: 'brainstorm', name: 'Brainstorm',
    description: 'The problem, every idea raised, the favourites, and open questions.',
    sections: [
      s('Problem', 'paragraph', 'The question or problem the group was working on.'),
      s('Ideas', 'list', 'Every distinct idea, grouped by theme, with who suggested it when known.'),
      s('Favourites', 'list', 'The ideas the group liked most, and why.'),
      s('Open questions', 'list', 'Questions left unanswered.'),
      s('Next steps', 'list', 'Each follow-up, starting with the owner\'s name in bold, then the due date if one was given.'),
    ],
  },
  {
    id: 'class', name: 'Class or talk',
    description: 'Study notes from a lecture, class, webinar or talk.',
    sections: [
      s('Topic', 'paragraph', 'What the session covered, in two to three sentences.'),
      s('Key ideas', 'list', 'The main ideas and definitions, explained simply.'),
      s('Examples', 'list', 'Examples or cases used to explain them.'),
      s('Questions and answers', 'list', 'Questions asked and the answers given.'),
      s('To review', 'list', 'Homework, readings, deadlines, or things worth going over again.'),
    ],
  },
]);

export const DEFAULT_TEMPLATE_ID = 'standard';
// Generous storage safety caps; the editor shows softer word recommendations.
export const LIMITS = Object.freeze({ name: 120, description: 300, sections: 12, title: 120, instruction: 2000, custom: 30 });

const clip = (x, n) => String(x ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

// Clean up a template someone made (or imported): bounded sizes, known formats only.
export function sanitizeTemplate(t) {
  const sections = (Array.isArray(t?.sections) ? t.sections : [])
    .map((x) => ({ title: clip(x?.title, LIMITS.title), format: typeof x?.format === 'string' && Object.hasOwn(SECTION_FORMATS, x.format) ? x.format : 'list', instruction: clip(x?.instruction, LIMITS.instruction) }))
    .filter((x) => x.title)
    .slice(0, LIMITS.sections);
  return {
    id: typeof t?.id === 'string' && /^custom-[\w-]{1,64}$/.test(t?.id || '') ? t.id : `custom-${crypto.randomUUID()}`,
    name: clip(t?.name, LIMITS.name) || 'My template',
    description: clip(t?.description, LIMITS.description),
    instruction: clip(t?.instruction, LIMITS.instruction),
    sections,
    custom: true,
  };
}

// Apply one editor's change against the latest stored settings.
export function applyTemplateChange(settings, { id, original, value }) {
  const list = (settings.customTemplates || []).slice();
  const at = list.findIndex((t) => t.id === id);
  const stored = at < 0 ? null : sanitizeTemplate(list[at]);
  if (JSON.stringify(stored) !== JSON.stringify(original)) {
    throw new Error('This template changed in another tab. Reopen it to use the latest version.');
  }
  if (value) {
    const template = sanitizeTemplate({ ...value, id });
    if (!template.sections.length) throw new Error('Add at least one section.');
    if (at >= 0) list[at] = template;
    else {
      if (list.length >= LIMITS.custom) throw new Error('You can save up to 30 custom templates.');
      list.push(template);
    }
  } else if (at >= 0) {
    list.splice(at, 1);
    if (settings.summaryTemplate === id) settings.summaryTemplate = DEFAULT_TEMPLATE_ID;
  }
  settings.customTemplates = list;
}

export function allTemplates(custom = []) {
  return [...BUILT_IN_TEMPLATES, ...(Array.isArray(custom) ? custom : []).map(sanitizeTemplate).filter((t) => t.sections.length)];
}

// The template for an id, falling back to the standard one (e.g. a deleted custom template).
export function resolveTemplate(id, custom = []) {
  const all = allTemplates(custom);
  return all.find((t) => t.id === id) || all.find((t) => t.id === DEFAULT_TEMPLATE_ID);
}

// The instructions the AI gets for a template: the template's own instruction first, then the sections.
export function templateInstructions(template) {
  const lines = template.sections.map((x, i) =>
    `${i + 1}. "## ${x.title}" as ${SECTION_FORMATS[x.format] || SECTION_FORMATS.list}${x.instruction ? `: ${x.instruction}` : '.'}`);
  const intro = template.instruction ? `${template.instruction}\n\n` : '';
  return `${intro}Write the notes in markdown with exactly these sections, in this order, each starting with its "## " heading:\n${lines.join('\n')}\n` +
    'If the meeting gave nothing for a section, write "None mentioned." under it. Do not add other sections.';
}

// ---- backup: export the user's own templates, import them after a reinstall ----
const sameContent = (a, b) => JSON.stringify([a.name, a.description, a.instruction, a.sections]) === JSON.stringify([b.name, b.description, b.instruction, b.sections]);

// The "Export" file: { app, kind, exportedAt, default, templates }.
export function templatesBackup(settings, now = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  const day = `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}`;
  const templates = (settings?.customTemplates || []).map(sanitizeTemplate).filter((t) => t.sections.length);
  return {
    filename: `${APP_FILE}_templates_${day}.json`,
    count: templates.length,
    text: JSON.stringify({ app: DATA_APP_ID, kind: 'summary-templates', exportedAt: now.toISOString(), default: settings?.summaryTemplate || DEFAULT_TEMPLATE_ID, templates }, null, 2),
  };
}

// Adds the templates from a backup (or a single template / a list of them) to the user's own.
// Exact copies are skipped; a different template with a taken id or name gets a new id / "(imported)".
// The backup's default is used only when the user still has the built-in default.
// -> { customTemplates, summaryTemplate, added, same, full, found }
export function importTemplates(settings, data) {
  const incoming = Array.isArray(data) ? data : Array.isArray(data?.templates) ? data.templates : (data && typeof data === 'object' && data.sections) ? [data] : [];
  const list = (settings?.customTemplates || []).map(sanitizeTemplate);
  const ids = new Map(); // backup id -> id here
  let added = 0; let same = 0; let full = 0; let found = 0;
  for (const raw of incoming) {
    const t = sanitizeTemplate(raw);
    if (!t.sections.length) continue;
    found++;
    const twin = list.find((x) => sameContent(x, t));
    if (twin) { same++; ids.set(raw?.id, twin.id); continue; }
    if (list.length >= LIMITS.custom) { full++; continue; }
    if (list.some((x) => x.id === t.id)) t.id = `custom-${crypto.randomUUID()}`;
    if (list.some((x) => x.name === t.name)) t.name = clip(`${t.name} (imported)`, LIMITS.name);
    list.push(t); ids.set(raw?.id, t.id); added++;
  }
  let summaryTemplate = settings?.summaryTemplate || DEFAULT_TEMPLATE_ID;
  const wanted = typeof data?.default === 'string' ? data.default : null;
  if (wanted && summaryTemplate === DEFAULT_TEMPLATE_ID) {
    const mapped = ids.get(wanted) || (BUILT_IN_TEMPLATES.some((b) => b.id === wanted) ? wanted : null);
    if (mapped) summaryTemplate = mapped;
  }
  return { customTemplates: list, summaryTemplate, added, same, full, found };
}
