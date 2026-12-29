// #updates (src/dev-updates.js, src/features/updates.js, the board's summary) and the export of the channels it
// replaces (src/archive.js). No Discord connection, no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.KIRA_STATE = join(mkdtempSync(join(tmpdir(), 'kira-updates-')), 'state.json');
process.env.GITHUB_TOKEN = 'test-token-not-used';
const dev = await import('../src/dev-updates.js');
const archive = await import('../src/archive.js');
const core = await import('../src/core.js');
const updates = await import('../src/features/updates.js');
const { GUILD_ID } = await import('../src/config.js');
const NOW = Date.UTC(2026, 11, 12, 12);
const iso = (minutes) => new Date(NOW + minutes * 60_000).toISOString();
const pull = (number, age) => ({ number, title: 'feat: better clouds', user: { login: 'sam' }, labels: [{ name: 'perf' }], merged_at: iso(age), updated_at: iso(age) });

test('merges use GitHub only, seed quietly over old state, ignore unmerged and old PRs and deduplicate across pages, polls and restarts', async () => {
  const sent = [];
  Object.assign(core.state.updates, { seeded: true, seen: ['merge-4'] });
  const calls = [];
  let pages = [[pull(1, -60)]];
  const github = { get: async (path) => {
    calls.push(path);
    return pages[path.endsWith('&page=2') ? 1 : 0];
  } };
  await updates.poll(github, NOW);
  assert.equal(calls.length, 0, 'nothing fetched before the channel exists');
  core.state.channels.updates = '900';
  core.client.channels.cache.set('900', { send: async (m) => { sent.push(m); } });
  await updates.poll({ get: async () => null }, NOW);
  assert.equal(core.state.updates.merges, undefined);
  await updates.poll(github, NOW);
  assert.equal(sent.length, 0);
  assert.match(calls[0], /^\/repos\/horizon-rust\/horizon\/pulls\?state=closed&sort=updated&direction=desc/);
  pages = [[pull(3, 5), ...Array(99).fill({ ...pull(4, 4), merged_at: null })], [pull(3, 5), pull(2, 1), pull(9, -2)]];
  await Promise.all([updates.poll(github, NOW + 600_000), updates.poll(github, NOW + 600_000)]);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].allowedMentions, { parse: [] });
  assert.equal(sent[0].flags, 4096);
  assert.match(sent[0].content, /Performance[\s\S]*Better clouds\n-# sam/);
  assert.deepEqual(sent[0].content.match(/#\d+/g), ['#2', '#3']);
  const saved = JSON.parse(readFileSync(process.env.KIRA_STATE, 'utf8')).updates.merges;
  assert.deepEqual(dev.takeEntries(saved, dev.mergeEntries([pull(3, 5), pull(2, 1)]), NOW + 700_000), []);
  await updates.poll({ get: async () => [pull(12, 6)] }, NOW + 3 * 86400_000);
  assert.equal(sent.length, 1, 'over 48 hours old');
});

test('release history seeds separately, each new nightly id links to the notes once and the launcher stays with the release poller', async () => {
  const sent = [];
  core.state.channels.updates = '900';
  core.state.channels.releases = '42';
  core.save({ setup: true });
  core.client.channels.cache.set('900', { send: async (m) => { sent.push(m); } });
  const release = (id, tag_name, age) => ({ id, tag_name, published_at: iso(age), html_url: `https://github.com/horizon-rust/horizon/releases/tag/${tag_name}` });
  await updates.postReleases([release(11, 'nightly', -5)], [11], NOW);
  const published = [release(11, 'nightly-2026', -5), release(12, 'nightly', 1), release(13, 'launcher@1', 1), release(14, 'unrelated', 2)];
  await updates.postReleases(published, [11, 13, 14], NOW + 180_000);
  assert.equal(sent.length, 0, 'no link to release notes while the game announcement is pending');
  await updates.postReleases(published, [11, 12, 13, 14], NOW + 240_000);
  await updates.postReleases(published, [11, 12, 13, 14], NOW + 300_000);
  assert.equal(sent.length, 1);
  assert.match(sent[0].content, /nightly\]\(<https:\/\/github\.com\/horizon-rust\/horizon\/releases\/tag\/nightly>\).*notes in <#42>/);
  assert.deepEqual(sent[0].allowedMentions, { parse: [] });
});

const PR = (n, title, more = {}) => ({ id: `merge-${n}`, kind: 'merge', date: '2026-11-22T16:40:00Z', number: n, title, url: `https://github.com/horizon-rust/horizon/pull/${n}`, ...more });

test('merge groups: labels decide, the first matching group wins, the title loses its prefix, people on the small line', () => {
  const [p] = dev.feedPosts([
    PR(19605, 'perf(shaders): upload solid sources by slot for packed flat shader packs', { author: 'liqttt', merged_by: 'kacpherek', labels: ['feature', 'perf'], date: '2026-11-22T17:45:00Z' }),
    PR(19830, 'parity(blocks): fire cannot finish a partly filled nether portal', { author: 'angel2rider', merged_by: 'NikitaMGrimm', labels: ['parity', 'bug'] }),
    PR(19831, 'tool: stops lying', { author: 'sam', merged_by: 'kacpherek', labels: ['tooling'] }),
    PR(19832, 'whatever', { author: 'sam', merged_by: null, labels: ['skip-release'] }),
    PR(19833, 'mod loader', { author: 'sam', merged_by: 'kacpherek', labels: ['mods'] }),
  ]);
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
  const [p] = dev.feedPosts([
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
  ]);
  const heads = [...p.content.matchAll(/^\*\*(.+)\*\*$/gm)].map((m) => m[1]);
  assert.deepEqual(heads, ['Merged 16:40 UTC', 'Performance', 'Vanilla parity', 'Fixes', 'Features', 'Tooling', 'Other']);
  assert.match(p.content, /\*\*Fixes\*\*\n\[#2\]\([^)]+\)  A crash\n\[#3\]\([^)]+\)  Other crash\n/);
  assert.match(p.content, /\*\*Other\*\*\n\[#8\]\([^)]+\)  Odd one\n\[#9\]\([^)]+\)  No prefix at all\n/);
  assert.match(p.content, /Note: capital word is not a prefix/);
  assert.doesNotMatch(p.content, /-#/);
  assert.doesNotMatch(p.content, /@/);
});

test('merge authors and titles cannot mention anyone or create masked links', () => {
  const [p] = dev.feedPosts([PR(8, 'feat: [link](https://evil.example) <@123>', { author: '@everyone', merged_by: 'a[b]' })]);
  assert.doesNotMatch(p.content, /@everyone|<@123>|\[link\]\(/);
});

test('merge groups: more than 15 in a group are cut with a line pointing to GitHub', () => {
  const merges = Array.from({ length: 17 }, (_, i) => PR(100 + i, `fix: n${i}`, { labels: ['bug'] }));
  const [p] = dev.feedPosts(merges);
  assert.equal(p.content.match(/^\[#/gm).length, 15);
  assert.match(p.content, /\nand 2 more on \[GitHub\]\(<https:\/\/github\.com\/horizon-rust\/horizon\/pulls/);
});

test('merge post over 2000 characters: split between entries, never in the middle of one, the group heading repeated', () => {
  const merges = Array.from({ length: 24 }, (_, i) => PR(200 + i, `perf: ${'word '.repeat(30)}${i}`, { author: 'someone', merged_by: 'kacpherek', labels: [i < 12 ? 'perf' : 'bug'] }));
  const posts = dev.feedPosts(merges);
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

test('starter tasks link directly to GitHub', () => {
  const s = dev.summaryText([{ number: 12, title: 'Sign glow', url: 'https://github.com/horizon-rust/horizon/issues/12' }]);
  assert.match(s.content, /\[#12 Sign glow\]\(<https:\/\/github\.com/);
  assert.match(s.content, /\/claim/);
  assert.match(dev.summaryText([]).content, /No good first tasks/);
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
  core.state.channels.updates = '900';
  const msgs = new Map();
  let pins = 0;
  core.client.channels.cache.set(core.state.channels.updates, { // the bot's saves keep setup's channel ids as on disk

    send: async (m) => { const msg = { id: `m${msgs.size + 1}`, author: core.client.user, ...m, pin: async () => { pins++; }, edit: async (p) => Object.assign(msg, p) }; msgs.set(msg.id, msg); return msg; },
    messages: { fetch: async (q) => (typeof q === 'string' ? msgs.get(q) ?? Promise.reject(new Error('gone')) : { filter: () => new Map() }) }, // a Collection
  });
  wb._test.setRaw({ repo: 'horizon-rust/horizon', issues: [{ number: 4, title: 'Open one', html_url: 'https://github.com/horizon-rust/horizon/issues/4', state: 'open', labels: [], assignees: [], created_at: '2026-10-20T00:00:00Z', updated_at: '2026-10-20T00:00:00Z' }], pulls: [], branches: [] });
  wb._test.rebuild();
  await wb._test.render();
  msgs.get('m1').content = 'Old board summary';
  await wb._test.render();
  assert.equal(msgs.size, 1);
  assert.equal(pins, 1);
  assert.match(msgs.get('m1').content, /Open issues/);
  assert.equal(wb._test.work.summary, 'm1');
});

test('only recorded Kira roadmap pins are unpinned and edited, retrying transient failures and leaving other messages untouched', async () => {
  const touched = [];
  const message = (id, author, content, embeds = []) => ({
    id, content, embeds, author: { id: author }, pinned: true,
    unpin: async () => touched.push(`unpin ${id}`),
    edit: async (p) => { assert.deepEqual(p.embeds, []); assert.match(p.content, /GitHub/); touched.push(`edit ${id}`); },
  });
  const head = "**Horizon's roadmap**: 77 things planned";
  const messages = {
    a: message('a', 'kira', head),
    b: message('b', 'kira', '', [{ description: '• [Item](https://playhorizon.dev/hub#test)' }]),
    c: message('c', 'member', head),
    d: message('d', 'kira', 'unrelated'),
    e: message('e', 'kira', head),
  };
  core.client.user = { id: 'kira' };
  core.state.channels.updates = '900';
  core.state.roadmapPin = { ids: ['a', 'b', 'c', 'd', 'gone', 'later'] };
  const ch = { guildId: 'other', messages: { fetch: async (id) => {
    if (id === 'gone') throw Object.assign(new Error(), { code: 10008 });
    if (id === 'later' && !messages.later) throw new Error('timeout');
    return messages[id];
  } } };
  core.client.channels.cache.set('900', ch);
  await updates.retirePins();
  assert.deepEqual(touched, []);
  ch.guildId = GUILD_ID;
  await updates.retirePins();
  assert.deepEqual(touched, ['unpin a', 'edit a', 'unpin b', 'edit b']);
  assert.deepEqual(core.state.roadmapPin.ids, ['later']);
  messages.later = message('later', 'kira', head);
  await updates.retirePins();
  await updates.retirePins();
  assert.deepEqual(touched.slice(4), ['unpin later', 'edit later']);
  assert.equal(JSON.parse(readFileSync(process.env.KIRA_STATE)).roadmapPin, undefined);
});
