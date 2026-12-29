// Discord development updates and the optional X release feed. Both use GitHub's immutable ids.
import { plainText } from './intake.js';
import { LINKS } from './config.js';
import { announced, kind } from './releases.js';

const MAX_AGE_MS = 48 * 3600 * 1000;

export function mergeEntries(pulls) {
  return pulls.filter((p) => p.merged_at && Number.isSafeInteger(p.number)).map((p) => ({
    id: `merge-${p.number}`, kind: 'merge', date: p.merged_at, number: p.number, title: p.title,
    url: `${LINKS.horizon}/pull/${p.number}`, author: p.user?.login, merged_by: p.merged_by?.login,
    labels: p.labels?.length ? p.labels.map((l) => l.name) : undefined,
  }));
}

// Input is the release poller's published list. A nightly keeps its id if the tag changes.
export function releaseEntries(published) {
  return published.filter((r) => announced('horizon', r)).map((r) => ({
    id: `release-${r.id}`, kind: 'release', date: r.published_at, tag: r.tag_name, url: r.html_url,
  }));
}

// Each source and destination seeds separately on its first successful read. The cutoff also
// excludes older work that surfaces later, e.g. a comment on a PR that wasn't on the first page.
// Record before sending so a webhook, a concurrent poll or a restart can't repeat a batch.
export function takeEntries(cursor, entries, now = Date.now(), limit = Infinity) {
  const first = cursor.since == null;
  cursor.since ??= now;
  const known = new Set(cursor.seen);
  const fresh = entries.filter((e) => {
    const at = Date.parse(e.date);
    if (!Number.isFinite(at) || at > now || known.has(e.id)) return false;
    known.add(e.id);
    return first || (at >= cursor.since && now - at <= MAX_AGE_MS);
  }).sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
  const batch = first ? fresh : fresh.slice(0, limit);
  cursor.seen = [...batch.map((e) => e.id).reverse(), ...(cursor.seen ?? [])].slice(0, 2000);
  return first ? [] : batch;
}

const safeUrl = (u) => (/^https:\/\/github\.com\/[^\s<>()]*$/.test(String(u ?? '')) ? u : null);
const linked = (text, url) => (safeUrl(url) ? `[${text}](<${url}>)` : text);

// Merge groups, in the order a pull request is matched: the first group whose label it has. Without labels
// the title's prefix decides instead.
const GROUPS = [
  { name: 'Performance', label: 'perf', kinds: ['perf'] },
  { name: 'Vanilla parity', label: 'parity', kinds: ['parity'] },
  { name: 'Fixes', label: 'bug', kinds: ['bug', 'fix'] },
  { name: 'Features', label: 'feature', kinds: ['feature', 'feat'] },
  { name: 'Mods', label: 'mods', kinds: [] },
  { name: 'Tooling', label: 'tooling', kinds: ['tooling'] },
];
const OTHER = 'Other';
const PREFIX = /^([a-z][a-z0-9_-]*)(?:\([^)]*\))?!?:\s+/;

export function groupOf(m) {
  if (Array.isArray(m.labels)) {
    const have = new Set(m.labels.map((l) => String(l).toLowerCase()));
    return GROUPS.find((g) => have.has(g.label))?.name ?? OTHER;
  }
  const kind = PREFIX.exec(String(m.title ?? ''))?.[1];
  return GROUPS.find((g) => g.kinds.includes(kind))?.name ?? OTHER;
}

// "parity(blocks): fire cannot finish..." → "Fire cannot finish..."
export function cleanTitle(t) {
  const s = String(t ?? '').trim().replace(PREFIX, '');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

const hhmm = (ms) => new Date(ms).toISOString().slice(11, 16);
const MAX_LINES = 15;
const LIMIT = 2000;

// One merge: the link line, then (when available) the small line with the people. Plain names, no @.
function mergeBlock(m) {
  const title = plainText(cleanTitle(m.title), 160);
  const first = m.number ? `${linked(`#${m.number}`, m.url)}  ${title}` : linked(title, m.url);
  const author = plainText(m.author, 40);
  const by = plainText(m.merged_by, 40);
  const who = author && by ? `${author} · merged by ${by}` : author;
  return who ? `${first}\n-# ${who}` : first;
}

// The merges of one refresh as one post: "Merged HH:MM–HH:MM UTC", grouped by label.
// Past Discord's 2000 characters it is split between entries, never in the middle of one; a group that carries on in
// the next message gets its heading again.
function mergePosts(merges) {
  const times = merges.map((m) => Date.parse(m.date)).filter(Number.isFinite);
  const range = times.length ? [hhmm(Math.min(...times)), hhmm(Math.max(...times))] : [];
  const header = `**Merged${range.length ? ` ${range[0] === range[1] ? range[0] : `${range[0]}–${range[1]}`} UTC` : ''}**`;

  const byLabel = new Map();
  for (const m of merges) {
    const key = groupOf(m);
    byLabel.set(key, [...(byLabel.get(key) ?? []), m]);
  }
  const sections = [];
  for (const name of [...GROUPS.map((g) => g.name), OTHER]) if (byLabel.has(name)) sections.push({ head: `**${name}**`, list: byLabel.get(name) });

  const posts = [];
  let cur = header;
  for (const { head, list } of sections) {
    const entries = list.slice(0, MAX_LINES).map(mergeBlock);
    if (list.length > MAX_LINES) entries.push(`and ${list.length - MAX_LINES} more on [GitHub](<${LINKS.horizonPulls}?q=is%3Apr+is%3Amerged>)`);
    entries.forEach((entry, i) => {
      const add = i === 0 ? `\n\n${head}\n${entry}` : `\n${entry}`;
      if ((cur + add).length > LIMIT) {
        posts.push(cur);
        cur = `${head}${i ? ' (continued)' : ''}\n${entry}`;
      } else {
        cur += add;
      }
    });
  }
  if (cur) posts.push(cur);
  return posts;
}

// The release poller already posts launcher notes directly in #dev-updates.
export function feedPosts(entries, { releases = null } = {}) {
  const merges = entries.filter((e) => e.kind === 'merge');
  const posts = merges.length ? mergePosts(merges) : [];
  for (const e of entries) {
    if (e.kind !== 'release' || kind('horizon', e.tag) !== 'game') continue;
    const where = releases ? ` (notes in <#${releases}>)` : '';
    posts.push(`**${linked(plainText(e.tag, 60), e.url)}** is out${where}`);
  }
  return posts.map((content) => ({ content, allowedMentions: { parse: [] }, flags: 4096 }));
}

// Edit the existing work board pin in place, keeping starter tasks and the GitHub links.
export function summaryText(goodFirst) {
  const tasks = goodFirst.map((c) => linked(plainText(`#${c.number} ${c.title}`, 70), c.url));
  const lines = [
    `[Open issues](<${LINKS.horizonIssues}>) · [Pull requests](<${LINKS.horizonPulls}>) · \`/board\``,
    tasks.length ? `🌱 Good first tasks: ${tasks.join(' · ')} (\`/claim <number>\`)` : '🌱 No good first tasks labelled right now. Check back with `/goodfirst`.',
  ];
  return { content: lines.join('\n').slice(0, LIMIT), allowedMentions: { parse: [] } };
}
