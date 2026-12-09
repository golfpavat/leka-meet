// Turns a Markdown summary into text that pastes cleanly into Google Chat.
// Chat reads *bold*, _italic_ and ~strike~; it ignores # headings, ** emphasis
// and [label](url) links, so those are rewritten before the summary is copied.
function inline(text) {
  const held = [];
  const hold = (s) => `\u0000${held.push(s) - 1}\u0000`;
  let out = text
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1 ($2)') // Chat auto-links the bare URL
    .replace(/\*\*(.+?)\*\*|__(.+?)__/g, (_, a, b) => hold(`*${a || b}*`));
  out = out.replace(/\*([^*\n]+)\*/g, '_$1_'); // single-asterisk Markdown italic
  out = out.replace(/~~(.+?)~~/g, '~$1~');
  return out.replace(/\u0000(\d+)\u0000/g, (_, i) => held[Number(i)]);
}

export function toGoogleChat(text) {
  if (!text) return '';
  return String(text).split(/\r?\n/).map((line) => {
    const heading = /^\s*#{1,6}\s+(.+?)\s*$/.exec(line);
    if (heading) return `*${heading[1].replace(/[*_~`]/g, '').trim()}*`;
    const out = line
      .replace(/^(\s*)[-*+]\s+/, '$1• ')
      .replace(/^(\s*)>\s?/, '$1› ')
      .replace(/^\s*---+\s*$/, '────────');
    return inline(out);
  }).join('\n');
}
