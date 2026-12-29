// Discord mentions and the bug report form. No network here.
export const VERBS = ['report', 'suggest', 'claim', 'status'];

// Only a leading mention invokes a command. Unknown verbs get help.
export function parseVerb(content, botId) {
  const m = String(content ?? '').match(new RegExp(`^\\s*<@!?${botId}>[\\s,:]*(\\S*)\\s*([\\s\\S]*)$`));
  if (!m) return null;
  const verb = m[1].toLowerCase().replace(/^\//, '');
  return VERBS.includes(verb) ? { verb, rest: m[2].trim() } : { verb: 'help', rest: '' };
}

// Text people wrote, safe to show in Discord: no pings, no masked links, one paragraph block at most `n` long.
export function plainText(s, n = 1000) {
  const text = String(s ?? '')
    .replace(/@(everyone|here)/gi, '@​$1')
    .replace(/<[@#][!&]?\d+>/g, '')
    .replace(/\\/g, '\\\\').replace(/[[\]]/g, (c) => `\\${c}`)
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return text.length > n ? `${text.slice(0, n - 1)}…` : text;
}

// /report uses the #bugs template.
export const REPORT_FIELDS = [
  { id: 'title', label: 'Title: what is broken, in a few words', style: 'short', max: 100, required: true },
  { id: 'steps', label: 'What did you do? (the steps)', style: 'paragraph', max: 1500, required: true },
  { id: 'happened', label: 'What happened, and what did you expect?', style: 'paragraph', max: 1500, required: true },
  { id: 'version', label: 'Horizon version (release or commit)', style: 'short', max: 60, required: false },
  { id: 'system', label: 'OS, CPU, GPU', style: 'short', max: 150, required: true },
];

// The report's text (the post's first message, after a "Reported by" line, and the issue's quoted text).
export function reportBody(fields) {
  const v = (k, n) => plainText(fields[k], n) || 'not given';
  return [
    `**What I did:**\n${v('steps', 1500)}`,
    `**What happened, and what I expected:**\n${v('happened', 1500)}`,
    `**Horizon version:** ${v('version', 60)}`,
    `**OS, CPU, GPU:** ${v('system', 150)}`,
  ].join('\n').slice(0, 1900);
}

export function helpText() {
  return [
    "I'm Kira, Horizon's front desk. Here’s how I can help.",
    '• `@Kira report` (or `/report`): a bug, which becomes a GitHub issue; you hear back in its post',
    '• `@Kira claim <issue>` (or `/claim`): tell everyone you are working on an issue',
    '• `@Kira status` (or `/status`): your claims and reports; `@Kira status #123`',
    '• an idea: a post in #suggestions, with its template; the maintainers read every one',
    '• `/goodfirst` for starter tasks, `/board` for open work, `/help` for more',
  ].join('\n');
}

// "@Kira suggest …": ideas are posts in #suggestions now (Ludovic, 2026-10-30), so the votes and the talk stay with them.
export function ideasElsewhere(ideasId) {
  const where = ideasId ? `<#${ideasId}>` : '#suggestions';
  return `💡 Ideas go in ${where}: one post per idea, with its template. Others vote 👍 there, and the maintainers read every one.`;
}
