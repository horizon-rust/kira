// #updates (src/journal.js, src/features/updates.js, the board's summary) and the export of the channels it
// replaces (src/archive.js). No Discord connection, no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.KIRA_STATE = join(mkdtempSync(join(tmpdir(), 'kira-updates-')), 'state.json');
process.env.GITHUB_TOKEN = 'test-token-not-used';
const journal = await import('../src/journal.js');
const archive = await import('../src/archive.js');
const core = await import('../src/core.js');
const updates = await import('../src/features/updates.js');
const hubFeature = await import('../src/features/hub.js');

const HUB = 'https://playhorizon.dev/hub';
// Minutes before now, as the journal would date them: the feature posts only entries under 48 h old.
const ago = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();
const J = { entries: [
  { id: 'weekly-2026-43', kind: 'weekly', date: ago(180), title: 'The week of 19 October', plain: 'Faster frames, server dialogs.', url: 'https://playhorizon.dev/hub#journal' },
  { id: 'release-v0.2.61', kind: 'release', date: ago(960), tag: 'v0.2.61', title: 'v0.2.61', plain: 'Smoother frames.', url: 'https://github.com/horizon-rust/horizon/releases/tag/v0.2.61' },
  { id: 'shipped-smooth', kind: 'shipped', date: ago(959), item: 'smooth-frames', title: 'Steady frames', plain: 'Smooth at 32 chunks.', post: 'Horizon now keeps steady frames at 32 chunks.', shipped_in: 'v0.2.61', announce: true },
  { id: 'merge-1760', kind: 'merge', date: ago(1560), item: 'smooth-frames', number: 1760, title: 'Free structure starts', plain: 'Worlds generate without queueing.', url: 'https://github.com/horizon-rust/horizon/pull/1760' },
  { id: 'merge-1778', kind: 'merge', date: ago(1500), item: 'smooth-frames', number: 1778, title: 'Leave one core', url: 'https://github.com/horizon-rust/horizon/pull/1778' },
  { id: 'merge-1800', kind: 'merge', date: ago(1440), number: 1800, title: 'Fix a typo', url: 'https://evil.example/x' },
  { id: 'odd-1', kind: 'tweet', date: ago(1440), title: '?' },
] };

const NOW = Date.now();

test('new entries: oldest first, each once, unknown kinds remembered and never shown', () => {
  const a = journal.newEntries(J, [], NOW);
  assert.deepEqual(a.entries.map((e) => e.id), ['merge-1760', 'merge-1778', 'merge-1800', 'release-v0.2.61', 'shipped-smooth', 'weekly-2026-43']);
  assert.ok(a.seen.includes('odd-1'));
  const b = journal.newEntries(J, a.seen, NOW);
  assert.deepEqual(b.entries, []);
  // The same entry twice in one journal: one line, one remembered id.
  const twice = journal.newEntries({ entries: [J.entries[3], J.entries[3]] }, [], NOW);
  assert.deepEqual(twice.entries.map((e) => e.id), ['merge-1760']);
  assert.deepEqual(twice.seen, ['merge-1760']);
  assert.equal(journal.isJournal({ entries: [{ id: 1 }] }), false);
  // An old release the journal only now lists (it once grew back through the history): remembered, not posted.
  const old = { id: 'release-v0.2.49', kind: 'release', date: ago(6 * 24 * 60), tag: 'v0.2.49', title: 'v0.2.49' };
  const late = journal.newEntries({ entries: [old, ...J.entries] }, a.seen, NOW);
  assert.deepEqual(late.entries, []);
  assert.ok(late.seen.includes('release-v0.2.49'));
});

test('the feed: one merge post with the groups, a release points to #releases, shipped and the week; no emojis, silent, no pings', () => {
  // a launcher release in the journal: posted by the release poller in #dev-updates, not a second time here
  const launcherOnly = journal.feedPosts([{ kind: 'release', tag: 'launcher@0.2.9', title: 'Launcher 0.2.9', url: 'https://github.com/horizon-rust/horizon/releases/tag/launcher%400.2.9' }], { hubUrl: HUB, releases: '42' });
  assert.deepEqual(launcherOnly, []);
  assert.equal(journal.feedPosts([{ kind: 'release', tag: 'nightly', title: 'Nightly', url: 'https://github.com/horizon-rust/horizon/releases/tag/nightly' }], { hubUrl: HUB, releases: '42' }).length, 1, 'the game still is');
  const posts = journal.feedPosts(journal.newEntries(J, []).entries, { hubUrl: HUB, releases: '42', titleOf: (id) => (id === 'smooth-frames' ? 'Steady frames at long render distances' : null) });
  assert.equal(posts.length, 4);
  assert.match(posts[0].content, /^\*\*Merged \d\d:\d\d–\d\d:\d\d UTC\*\*\n\n\*\*\[Steady frames at long render distances\]\(<https:\/\/playhorizon\.dev\/hub#smooth-frames>\)\*\*\n/);
  assert.match(posts[0].content, /#1760\]\(<https:\/\/github\.com\/horizon-rust\/horizon\/pull\/1760>\)  Worlds generate without queueing[\s\S]*#1778\]\(<[^>]+>\)  Leave one core/, 'plain words first, the title when there are none');
  assert.match(posts[0].content, /\n\n\*\*Other\*\*\n#1800  Fix a typo$/, 'a link outside GitHub or the site is dropped; no labels and no kind prefix: Other');
  assert.match(posts[1].content, /^\*\*\[v0\.2\.61\]\(<https:\/\/github\.com\/horizon-rust\/horizon\/releases\/tag\/v0\.2\.61>\)\*\* is out \(notes in <#42>\): Smoother frames\./);
  assert.match(posts[2].content, /^\*\*Shipped in v0\.2\.61: \[Steady frames\]\(<https:\/\/playhorizon\.dev\/hub#smooth-frames>\)\*\*\nHorizon now keeps steady frames/);
  assert.equal(posts[3].embeds[0].title, 'The week of 19 October');
  for (const p of posts) {
    assert.deepEqual(p.allowedMentions, { parse: [] });
    assert.equal(p.flags, 4096);
    assert.doesNotMatch(p.content ?? p.embeds[0].title, /\p{Extended_Pictographic}/u);
  }
});

const PR = (n, title, more = {}) => ({ id: `merge-${n}`, kind: 'merge', date: '2026-11-22T16:40:00Z', number: n, title, url: `https://github.com/horizon-rust/horizon/pull/${n}`, ...more });

test('merge groups: labels decide, the first matching group wins, the title loses its prefix, people on the small line', () => {
  const [p] = journal.feedPosts([
    PR(19605, 'perf(shaders): upload solid sources by slot for packed flat shader packs', { author: 'liqttt', merged_by: 'kacpherek', labels: ['feature', 'perf'], date: '2026-11-22T17:45:00Z' }),
    PR(19830, 'parity(blocks): fire cannot finish a partly filled nether portal', { author: 'angel2rider', merged_by: 'NikitaMGrimm', labels: ['parity', 'bug'] }),
    PR(19831, 'tool: stops lying', { author: 'sam', merged_by: 'kacpherek', labels: ['tooling'] }),
    PR(19832, 'whatever', { author: 'sam', merged_by: null, labels: ['skip-release'] }),
    PR(19833, 'mod loader', { author: 'sam', merged_by: 'kacpherek', labels: ['mods'] }),
  ], { hubUrl: HUB });
  assert.equal(p.content, [
    '**Merged 16:40–17:45 UTC**',
    '',
    '**Performance**',
    '[#19605](<https://github.com/horizon-rust/horizon/pull/19605>)  Upload solid sources by slot for packed flat shader packs',
    '-# liqttt · merged by kacpherek',
    '',
    '**Vanilla parity**',
    '[#19830](<https://github.com/horizon-rust/horizon/pull/19830>)  Fire cannot finish a partly filled nether portal',
    '-# angel2rider · merged by NikitaMGrimm',
    '',
    '**Mods**',
    '[#19833](<https://github.com/horizon-rust/horizon/pull/19833>)  Mod loader',
    '-# sam · merged by kacpherek',
    '',
    '**Tooling**',
    '[#19831](<https://github.com/horizon-rust/horizon/pull/19831>)  Stops lying',
    '-# sam · merged by kacpherek',
    '',
    '**Other**',
    '[#19832](<https://github.com/horizon-rust/horizon/pull/19832>)  Whatever',
    '-# sam',
  ].join('\n'));
});

test('merge groups: no labels in the entry → the title prefix decides; no author → no small line; one time when all equal', () => {
  const [p] = journal.feedPosts([
    PR(1, 'perf(mesher): faster'),
    PR(2, 'fix(ui): a crash'),
    PR(3, 'bug: other crash'),
    PR(4, 'feat(hud): a thing'),
    PR(5, 'feature: another'),
    PR(6, 'parity: same as vanilla'),
    PR(7, 'tooling(ci): cheaper'),
    PR(8, 'extra(map): odd one'),
    PR(9, 'no prefix at all'),
    PR(10, 'Note: capital word is not a prefix'),
  ], { hubUrl: HUB });
  const heads = [...p.content.matchAll(/^\*\*(.+)\*\*$/gm)].map((m) => m[1]);
  assert.deepEqual(heads, ['Merged 16:40 UTC', 'Performance', 'Vanilla parity', 'Fixes', 'Features', 'Tooling', 'Other']);
  assert.match(p.content, /\*\*Fixes\*\*\n\[#2\]\([^)]+\)  A crash\n\[#3\]\([^)]+\)  Other crash\n/);
  assert.match(p.content, /\*\*Other\*\*\n\[#8\]\([^)]+\)  Odd one\n\[#9\]\([^)]+\)  No prefix at all\n/);
  assert.match(p.content, /Note: capital word is not a prefix/);
  assert.doesNotMatch(p.content, /-#/);
  assert.doesNotMatch(p.content, /@/);
});

test('merge groups: a roadmap item keeps its own group before the label groups; names cannot ping', () => {
  const [p] = journal.feedPosts([
    PR(7, 'perf: something', { labels: ['perf'] }),
    PR(8, 'feat: item work', { item: 'smooth-frames', item_title: 'Steady frames', author: '@everyone', merged_by: 'a[b]', labels: ['feature'] }),
  ], { hubUrl: HUB });
  assert.match(p.content, /^\*\*Merged 16:40 UTC\*\*\n\n\*\*\[Steady frames\]\(<https:\/\/playhorizon\.dev\/hub#smooth-frames>\)\*\*\n\[#8\][^\n]+  Item work\n-# @\u200Beveryone · merged by a\\\[b\\\]\n\n\*\*Performance\*\*/);
});

test('merge groups: more than 15 in a group are cut with a line pointing to the journal', () => {
  const merges = Array.from({ length: 17 }, (_, i) => PR(100 + i, `fix: n${i}`, { labels: ['bug'] }));
  const [p] = journal.feedPosts(merges, { hubUrl: HUB });
  assert.equal(p.content.match(/^\[#/gm).length, 15);
  assert.match(p.content, /\nand 2 more on the hub's journal$/);
});

test('merge post over 2000 characters: split between entries, never in the middle of one, the group heading repeated', () => {
  const merges = Array.from({ length: 24 }, (_, i) => PR(200 + i, `perf: ${'word '.repeat(30)}${i}`, { author: 'someone', merged_by: 'kacpherek', labels: [i < 12 ? 'perf' : 'bug'] }));
  const posts = journal.feedPosts(merges, { hubUrl: HUB });
  assert.ok(posts.length >= 2);
  const all = posts.map((p) => p.content);
  for (const c of all) assert.ok(c.length <= 2000);
  assert.match(all[0], /^\*\*Merged/);
  assert.doesNotMatch(all[1], /^\*\*Merged/);
  assert.match(all[1], /^\*\*(Performance|Fixes)\*\*( \(continued\))?\n\[#/);
  const text = all.join('\n');
  assert.equal(text.match(/^\[#\d+\]/gm).length, 24, 'every entry is there once');
  for (const c of all) for (const [i, line] of c.split('\n').entries()) if (line.startsWith('-# ')) assert.match(c.split('\n')[i - 1], /^\[#/, 'a people line stays under its entry');
});

test('the board summary: counts, a few good first tasks, the hub', () => {
  const snap = { columns: [{ key: 'todo', cards: [1, 2, 3] }, { key: 'progress', cards: [1] }, { key: 'review', cards: [] }, { key: 'done', cards: [1, 2] }] };
  const s = journal.summaryText(snap, [{ number: 12, title: 'Sign glow', url: 'https://github.com/horizon-rust/horizon/issues/12' }], HUB);
  assert.match(s.content, /To do \*\*3\*\* · 🔨 In progress \*\*1\*\* · 👀 Review \*\*0\*\* · ✅ Done this week \*\*2\*\*/);
  assert.match(s.content, /\[#12 Sign glow\]\(<https:\/\/github\.com/);
  assert.match(s.content, /<https:\/\/playhorizon\.dev\/hub>/);
  assert.match(journal.summaryText(snap, [], HUB).content, /No good first tasks/);
});

test('#updates: the first look only records; then each new entry is posted once; no channel yet → nothing recorded', async () => {
  hubFeature._test.setFetch(async () => null);
  let data = { entries: J.entries.slice(3) };
  updates._test.setFetch(async () => data);
  await updates.poll(); // no #updates yet
  assert.equal(updates._test.state.seeded, undefined);
  const sent = [];
  core.state.channels.updates = '900';
  core.client.channels.cache.set('900', { send: async (m) => { sent.push(m); return m; } });
  await updates.poll();
  assert.equal(sent.length, 0, 'first look: seeded quietly');
  data = J;
  await updates.poll();
  await updates.poll();
  assert.equal(sent.length, 3);
  assert.match(sent[0].content, /^\*\*\[v0\.2\.61\]/);
  assert.match(sent[1].content, /^\*\*Shipped/);
  assert.match(sent[2].embeds[0].title, /^The week/);
});

test('the export before a channel is deleted: every page, oldest first, JSON and Markdown', async () => {
  const msgs = Array.from({ length: 230 }, (_, i) => ({ id: String(1000 + i), createdTimestamp: Date.UTC(2026, 9, 1) + i * 1000, author: { id: '7', username: 'kira', bot: true }, content: `line ${i}`, embeds: i === 5 ? [{ title: 'To do', description: 'cards' }] : [], attachments: new Map(), pinned: i === 5 }));
  const calls = [];
  const channel = { id: '55', messages: { fetch: async ({ limit, before }) => {
    calls.push(before ?? null);
    const older = msgs.filter((m) => !before || BigInt(m.id) < BigInt(before)).sort((a, b) => Number(b.id) - Number(a.id)).slice(0, limit);
    return new Map(older.map((m) => [m.id, m]));
  } } };
  const dir = mkdtempSync(join(tmpdir(), 'kira-export-'));
  assert.equal(await archive.exportChannel(channel, 'dev-log', dir), 230);
  assert.equal(calls.length, 3);
  const saved = JSON.parse(readFileSync(join(dir, 'dev-log.json'), 'utf8'));
  assert.equal(saved.messages[0].content, 'line 0');
  assert.equal(saved.messages.at(-1).content, 'line 229');
  const md = readFileSync(join(dir, 'dev-log.md'), 'utf8');
  assert.match(md, /^# #dev-log\n\n230 messages/);
  assert.match(md, /pinned\n\nline 5\n\n\*\*To do\*\*\ncards/);
});

test('the export keeps the attachments as files (Discord\'s links expire); one that never downloads fails the export', async () => {
  const att = new Map([['a1', { name: 'my shot.png', url: 'https://cdn.discordapp.com/x/my shot.png?ex=1' }]]);
  const msgs = [{ id: '2000', createdTimestamp: Date.UTC(2026, 9, 30), author: { id: '8', username: 'sam', bot: false }, content: 'look', embeds: [], attachments: att, pinned: false }];
  const channel = { id: '56', messages: { fetch: async () => new Map(msgs.map((m) => [m.id, m])) } };
  const dir = mkdtempSync(join(tmpdir(), 'kira-export-'));
  let tries = 0;
  const get = async () => { if (tries++ === 0) throw new Error('timeout'); return Buffer.from('PNG'); }; // one retry
  assert.equal(await archive.exportChannel(channel, 'off-topic', dir, get), 1);
  const saved = JSON.parse(readFileSync(join(dir, 'off-topic.json'), 'utf8'));
  assert.equal(saved.messages[0].attachments[0].file, join('off-topic-files', '2000-0-my_shot.png'));
  assert.equal(readFileSync(join(dir, saved.messages[0].attachments[0].file), 'utf8'), 'PNG');
  assert.match(readFileSync(join(dir, 'off-topic.md'), 'utf8'), /\[my shot\.png\]\(off-topic-files\/2000-0-my_shot\.png\)/);
  const broken = mkdtempSync(join(tmpdir(), 'kira-export-'));
  await assert.rejects(archive.exportChannel(channel, 'off-topic', broken, async () => { throw new Error('HTTP 404'); }), /attachment my shot\.png of message 2000: HTTP 404/);
});

test('the board summary at the top of #updates: posted and pinned once, then edited in place', async () => {
  const wb = await import('../src/features/workboard.js');
  core.client.user = { id: 'kira' };
  const msgs = new Map();
  let pins = 0;
  core.client.channels.cache.set(core.state.channels.updates, { // the bot's saves keep setup's channel ids as on disk

    send: async (m) => { const msg = { id: `m${msgs.size + 1}`, ...m, pin: async () => { pins++; }, edit: async (p) => Object.assign(msg, p) }; msgs.set(msg.id, msg); return msg; },
    messages: { fetch: async (q) => (typeof q === 'string' ? msgs.get(q) ?? Promise.reject(new Error('gone')) : { filter: () => new Map() }) }, // a Collection
  });
  wb._test.setRaw({ repo: 'horizon-rust/horizon', issues: [{ number: 4, title: 'Open one', html_url: 'https://github.com/horizon-rust/horizon/issues/4', state: 'open', labels: [], assignees: [], created_at: '2026-10-20T00:00:00Z', updated_at: '2026-10-20T00:00:00Z' }], pulls: [], branches: [] });
  wb._test.rebuild();
  await wb._test.render();
  await wb._test.render();
  assert.equal(msgs.size, 1);
  assert.equal(pins, 1);
  assert.match(msgs.get('m1').content, /To do \*\*1\*\*/);
  assert.equal(wb._test.work.summary, 'm1');
});

test('the pinned roadmap in #updates: posted and pinned once (the pin list in the roadmap\'s order), edited in place when the roadmap changes, a deleted message posted again', async () => {
  const real = JSON.parse(readFileSync(new URL('./fixtures/roadmap.json', import.meta.url), 'utf8'));
  let roadmapNow = real;
  hubFeature._test.setFetch(async () => roadmapNow);
  core.client.user = { id: 'kira' };
  const msgs = new Map();
  const pinned = [];
  const log = [];
  let made = 0;
  const channel = {
    send: async (m) => {
      const msg = { id: `r${++made}`, ...m, pinned: false, type: 0, author: { id: 'kira' },
        pin: async () => { msg.pinned = true; pinned.push(msg.id); }, edit: async (p) => { log.push(`edit ${msg.id}`); return Object.assign(msg, p); }, delete: async () => { msgs.delete(msg.id); } };
      msgs.set(msg.id, msg);
      return msg;
    },
    messages: { fetch: async (q) => {
      if (typeof q !== 'string') return { filter: () => new Map() };
      if (!msgs.has(q)) throw Object.assign(new Error('Unknown Message'), { code: 10008 });
      return msgs.get(q);
    } },
  };
  core.client.channels.cache.set(core.state.channels.updates, channel);
  const before = JSON.stringify(Object.keys(core.state).sort());

  await updates.syncRoadmap();
  const ids = [...core.state.roadmapPin.ids];
  assert.equal(ids.length, 2, 'the real roadmap is two messages');
  assert.deepEqual(pinned, [ids[1], ids[0]], 'pinned last to first');
  assert.equal(msgs.get(ids[0]).embeds.length + msgs.get(ids[1]).embeds.length, 12);
  assert.deepEqual(msgs.get(ids[0]).allowedMentions, { parse: [] });
  assert.equal(msgs.get(ids[1]).flags, 4096);
  assert.equal(JSON.stringify(Object.keys(core.state).sort()), before, 'no other key of the state is added');

  await updates.syncRoadmap(); // unchanged: no call at all
  assert.deepEqual(log, []);
  assert.equal(msgs.size, 2);

  updates._test.forgetVerified(); // after a restart: checked, edited in place, never posted again
  await updates.syncRoadmap();
  assert.deepEqual(log, [`edit ${ids[0]}`, `edit ${ids[1]}`]);
  assert.equal(msgs.size, 2);

  roadmapNow = { ...real, items: real.items.map((i) => (i.id === 'smooth-frames' ? { ...i, title: 'Steady frames, renamed', status: 'shipped' } : i)) };
  hubFeature._test.setFetch(async () => roadmapNow);
  log.length = 0;
  await updates.syncRoadmap();
  assert.equal(log.length, 2);
  assert.deepEqual(core.state.roadmapPin.ids, ids);
  assert.doesNotMatch(msgs.get(ids[0]).embeds[0].description, /Steady frames at long render distances/);
  assert.equal(pinned.length, 2, 'already pinned: not pinned again');

  msgs.delete(ids[1]); // a moderator deleted one: noticed at the next start or change
  updates._test.forgetVerified();
  await updates.syncRoadmap();
  assert.equal(msgs.size, 2);
  assert.notEqual(core.state.roadmapPin.ids[1], ids[1]);
  assert.equal(core.state.roadmapPin.ids[0], ids[0]);
  assert.equal(pinned.length, 3, 'the new one is pinned');
  assert.equal(JSON.parse(readFileSync(process.env.KIRA_STATE, 'utf8')).roadmapPin.ids.length, 2, 'saved');
});
