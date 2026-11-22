// The journal (journal.json, generated in the horizon repo from merged pull requests, releases, the roadmap and
// the weekly summaries) as #dev-updates shows it, and the compact kanban summary at the top of #dev-updates.
// No Discord, no network: src/features/updates.js fetches and posts.
//
// journal.json: { "entries": [ { "id", "kind", "date", "title", "plain"?, "dev"?, "url"?, "item"?, "item_title"?,
//   "number"?, "tag"?, "shipped_in"?, "post"?, "announce"?, "author"?, "merged_by"?, "labels"? } ] }, newest first. Kinds: "merge" (a merged pull
// request, `item` = its roadmap:<id> label; `author`, `merged_by` (logins) and `labels` are missing on older entries), "release" (a game or launcher release, `tag`), "weekly" (the week's
// summary), "shipped" (a roadmap item that went out, `shipped_in`; `announce` = also on X).
import { plainText } from './hub.js';
import { kind } from './releases.js';

export const KINDS = ['merge', 'release', 'weekly', 'shipped'];
const KEEP = 2000; // ids remembered (the journal holds fewer than that)

export function isJournal(j) {
  return !!j && Array.isArray(j.entries) && j.entries.every((e) => e && typeof e.id === 'string' && typeof e.kind === 'string');
}

// How old an entry may be and still be posted. The journal once grew backwards through the release history and every
// old release came out in #dev-updates as if new (2026-11-02): an entry older than this is remembered, never posted.
export const MAX_AGE_MS = 48 * 3600 * 1000;

// The entries not seen yet, oldest first; unknown kinds and entries older than MAX_AGE_MS are skipped (and remembered,
// so never shown later). `now`: for tests.
export function newEntries(journal, seen = [], now = Date.now()) {
  const known = new Set(seen);
  // An id twice in one journal (it once listed #7154 twice while being regenerated) is shown once.
  const fresh = journal.entries.filter((e) => !known.has(e.id) && (known.add(e.id), true));
  const ids = [...fresh.map((e) => e.id), ...seen].slice(0, KEEP);
  const recent = (e) => now - (Date.parse(e.date) || 0) <= MAX_AGE_MS;
  const entries = fresh.filter((e) => KINDS.includes(e.kind) && recent(e)).sort((a, b) => (Date.parse(a.date) || 0) - (Date.parse(b.date) || 0));
  return { entries, seen: ids };
}

const safeUrl = (u) => (/^https:\/\/(github\.com|playhorizon\.dev)\/[^\s<>()]*$/.test(String(u ?? '')) ? u : null);
const linked = (text, url) => (safeUrl(url) ? `[${text}](<${url}>)` : text);

// Merge groups, in the order a pull request is matched: the first group whose label it has. Without `labels` (older
// entries) the title's prefix decides instead.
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

// One merge: the link line, then (when the journal knows who) the small line with the people. Plain names, no @.
function mergeBlock(m) {
  const title = plainText(cleanTitle(m.plain || m.title), 160);
  const first = m.number ? `${linked(`#${m.number}`, m.url)}  ${title}` : linked(title, m.url);
  const author = plainText(m.author, 40);
  const by = plainText(m.merged_by, 40);
  const who = author && by ? `${author} · merged by ${by}` : author;
  return who ? `${first}\n-# ${who}` : first;
}

// The merges of one refresh as one post: "Merged HH:MM–HH:MM UTC", the roadmap items' groups, then the label groups.
// Past Discord's 2000 characters it is split between entries, never in the middle of one; a group that carries on in
// the next message gets its heading again.
function mergePosts(merges, hubUrl) {
  const times = merges.map((m) => Date.parse(m.date)).filter(Number.isFinite);
  const range = times.length ? [hhmm(Math.min(...times)), hhmm(Math.max(...times))] : [];
  const header = `**Merged${range.length ? ` ${range[0] === range[1] ? range[0] : `${range[0]}–${range[1]}`} UTC` : ''}**`;

  const byItem = new Map();
  const byLabel = new Map();
  for (const m of merges) {
    const into = m.item ? byItem : byLabel;
    const key = m.item ? m.item : groupOf(m);
    into.set(key, [...(into.get(key) ?? []), m]);
  }
  const sections = [];
  for (const [item, list] of byItem) {
    const name = plainText(list[0].item_title ?? item, 100);
    sections.push({ head: `**${linked(name, `${hubUrl}#${encodeURIComponent(item)}`)}**`, list });
  }
  for (const name of [...GROUPS.map((g) => g.name), OTHER]) if (byLabel.has(name)) sections.push({ head: `**${name}**`, list: byLabel.get(name) });

  const posts = [];
  let cur = header;
  for (const { head, list } of sections) {
    const entries = list.slice(0, MAX_LINES).map(mergeBlock);
    if (list.length > MAX_LINES) entries.push(`and ${list.length - MAX_LINES} more on the hub's journal`);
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

// The posts for new entries: all the merges of a refresh in one post (see mergePosts), then releases, shipped items
// and the weekly summary, each its own post. `releases`: the #releases channel id (Kira posts the releases there).
export function feedPosts(entries, { hubUrl, releases = null, titleOf = () => null } = {}) {
  const posts = [];
  const merges = entries.filter((x) => x.kind === 'merge').map((m) => (m.item && !m.item_title ? { ...m, item_title: titleOf(m.item) } : m));
  if (merges.length) posts.push(...mergePosts(merges, hubUrl));
  for (const e of entries) {
    // A launcher release: Kira's release poller already posts it in #dev-updates (src/releases.js releaseChannel).
    if (e.kind === 'release' && kind('horizon', String(e.tag ?? '')) === 'launcher') continue;
    if (e.kind === 'release') {
      const where = releases ? ` (notes in <#${releases}>)` : '';
      posts.push(`**${linked(plainText(e.tag ?? e.title, 60), e.url)}** is out${where}${e.plain ? `: ${plainText(e.plain, 300)}` : ''}`);
    } else if (e.kind === 'shipped') {
      const inRelease = e.shipped_in ? ` in ${plainText(e.shipped_in, 40)}` : '';
      posts.push(`**Shipped${inRelease}: ${linked(plainText(e.item_title ?? e.title, 100), e.url ?? (e.item && `${hubUrl}#${encodeURIComponent(e.item)}`))}**\n${plainText(e.post || e.plain, 400)}`);
    } else if (e.kind === 'weekly') {
      posts.push({ embeds: [{ color: 0xf2a33a, title: plainText(e.title, 200), url: safeUrl(e.url) ?? hubUrl, description: plainText(e.plain, 3800) || 'The week on the hub.' }] });
    }
  }
  return posts.map((p) => ({ ...(typeof p === 'string' ? { content: p.slice(0, LIMIT) } : p), allowedMentions: { parse: [] }, flags: 4096 })); // 4096: silent
}

// The message at the top of #dev-updates, edited after each board refresh: the columns' counts, a few good first
// tasks, the links. `snapshot`: src/board.js's board; `goodFirst`: its cards to show.
export function summaryText(snapshot, goodFirst, hubUrl) {
  const count = (key) => snapshot.columns.find((c) => c.key === key)?.cards.length ?? 0;
  const lines = [
    `🗂️ **The board right now**: 📥 To do **${count('todo')}** · 🔨 In progress **${count('progress')}** · 👀 Review **${count('review')}** · ✅ Done this week **${count('done')}**`,
    goodFirst.length ? `🌱 Good first tasks: ${goodFirst.map((c) => linked(plainText(`#${c.number} ${c.title}`, 70), c.url)).join(' · ')} (\`/claim <number>\`)` : '🌱 No good first tasks labelled right now: `/roadmap` shows what is being built.',
    `Below: merged work grouped by roadmap item, releases and the weekly summary. The full kanban, the roadmap and the journal: <${hubUrl}>`,
  ];
  return { content: lines.join('\n').slice(0, 2000), allowedMentions: { parse: [] } };
}
