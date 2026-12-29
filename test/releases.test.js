// Unit tests for the release announcements. No network: the releases are recorded GitHub answers
// (horizon-rust/horizon and kimchi, trimmed to the fields Kira reads).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as rel from '../src/releases.js';
import { releaseFeed } from '../src/feeds.js';
import { makeGitHub } from '../src/github.js';

const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url)));
const horizon = fixture('horizon-releases');
const byTag = (tag) => structuredClone(horizon.find((r) => r.tag_name === tag));
const SINCE = '2026-10-13T00:00:00Z';

test('drafts and releases from before the switch are never announced; pre-releases only for the game', () => {
  const draft = { ...byTag('launcher-v0.1.1'), id: 1, tag_name: 'launcher-v0.1.2', draft: true, published_at: null };
  const pre = { ...byTag('v2026.10.13.1'), id: 2, tag_name: 'v2026.10.13.2', prerelease: true, published_at: '2026-10-14T00:00:00Z' };
  const preLauncher = { ...byTag('launcher-v0.1.1'), id: 3, tag_name: 'launcher@0.2.9', prerelease: true };
  const tags = rel.fresh([draft, pre, preLauncher, ...horizon], [], SINCE).map((r) => r.tag_name);
  assert.deepEqual(tags, ['v2026.10.13', 'launcher-v0.1.1', 'v2026.10.13.1', 'v2026.10.13.2']); // oldest first; 2026.10.12 is older than SINCE
  assert.deepEqual(rel.fresh([pre], [], SINCE, [], 'kimchi'), []); // other repos' pre-releases: never
  // The real cut-over (since 2026-10-23): every release in the fixture is older, so none is posted again.
  assert.deepEqual(rel.fresh(horizon, []).map((r) => r.tag_name), []);
  assert.deepEqual(rel.fresh(horizon, [], '2026-10-13T18:00:00Z').map((r) => r.tag_name), ['v2026.10.13.1']);
});

test('once per release id: a draft that gets published is announced once', () => {
  const draft = { ...byTag('launcher-v0.1.1'), id: 777, tag_name: 'launcher-v0.1.2', draft: true, published_at: null };
  let announced = [];
  assert.equal(rel.fresh([draft], announced, SINCE).length, 0);
  const published = { ...draft, draft: false, published_at: '2026-10-13T19:05:00Z' };
  const now = rel.fresh([published], announced, SINCE);
  assert.deepEqual(now.map((r) => r.id), [777]);
  announced = rel.remember(announced, 777);
  assert.equal(rel.fresh([published], announced, SINCE).length, 0);
  assert.equal(rel.fresh([{ ...published, name: 'renamed', body: 'edited notes' }], announced, SINCE).length, 0);
  assert.deepEqual(rel.remember(rel.remember([], 1), 1), [1]);
  assert.equal(Array.from({ length: 500 }, (_, i) => i).reduce(rel.remember, []).length, rel.KEEP);
  // More ids kept than releases listed (feeds.js: two pages of 100), or a listed release falls out and is posted again.
  assert.ok(rel.KEEP > 200);
});

test('releaseFeed reads the REST API, with or without a token', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, auth: init.headers.Authorization });
    return new Response(JSON.stringify(horizon), { status: 200 });
  };
  const { pending: got } = await releaseFeed(makeGitHub({ fetchImpl }), 'horizon', []);
  assert.deepEqual(got.map((r) => r.tag_name), []); // all older than SINCE
  assert.match(calls[0].url, /^https:\/\/api\.github\.com\/repos\/horizon-rust\/horizon\/releases/);
  assert.equal(calls[0].auth, undefined);
  await releaseFeed(makeGitHub({ token: 't', fetchImpl }), 'horizon', []);
  assert.equal(calls[1].auth, 'Bearer t');
  const missing = makeGitHub({ fetchImpl: async () => new Response('', { status: 404 }) });
  assert.equal(await releaseFeed(missing, 'gone', []), null);
});

test('tag routing: game, launcher, everything else', () => {
  assert.equal(rel.kind('horizon', 'v2026.10.13.1'), 'game');
  assert.equal(rel.kind('horizon', 'launcher-v0.1.2'), 'launcher');
  assert.equal(rel.kind('horizon', 'archive/wip-horizon-mobs-split'), 'generic');
  assert.equal(rel.kind('horizon', 'launcher@0.2.3'), 'launcher'); // the tags from 0.2
  assert.equal(rel.kind('horizon', 'v0.2.3'), 'game');
  assert.equal(rel.kind('horizon', 'launcher-0.2.3'), 'generic');
  assert.equal(rel.kind('lsuite', 'launcher@0.3.0'), 'generic');
  assert.equal(rel.kind('lsuite', 'launcher-v0.3.0'), 'generic'); // lsuite's launcher is not Horizon's
  assert.equal(rel.kind('kimchi', 'v0.10.0'), 'generic');
});

test('a game release: its title, New and Fixed in short, the launcher line and the three links', () => {
  const m = rel.releaseMessage('horizon', byTag('v2026.10.13.1'));
  const [e] = m.embeds;
  assert.equal(e.title, 'Horizon 2026.10.13.1: own menus, graphics settings, faster, many fixes');
  assert.equal(e.url, 'https://github.com/horizon-rust/horizon/releases/tag/v2026.10.13.1');
  assert.equal(e.color, 0xf2a33a);
  assert.match(e.description, /Update from the Horizon launcher: it installs new versions by itself/);
  const field = (n) => e.fields.find((f) => f.name === n).value;
  assert.match(field('New'), /^• \*\*Horizon's own menus:\*\* a new title screen/);
  assert.match(field('New'), /Graphics settings, Simple and Advanced/);
  assert.match(field('Fixed'), /• \*\*No sound on Linux\*\*/);
  assert.match(field('Fixed'), /Missing swing animations/);
  assert.equal(field('Fixed').split('\n').length, 8);
  for (const l of field('New').split('\n')) assert.ok(l.length <= 112, l);
  assert.match(field('Links'), /\(https:\/\/github\.com\/horizon-rust\/horizon\/releases\/tag\/v2026\.10\.13\.1\)/);
  assert.match(field('Links'), /\(https:\/\/playhorizon\.dev\)/);
  assert.match(field('Links'), /\(https:\/\/github\.com\/horizon-rust\/horizon\/releases\?q=launcher&expanded=true\)/);
  assert.match(m.content, /^\*\*Horizon 2026\.10\.13\.1/);
});

test('a launcher release: plain #dev-updates format with New/Fixed sections, boilerplate stripped, and compact empty fallback', () => {
  const mixed = rel.releaseMessage('horizon', {
    ...byTag('launcher-v0.1.1'),
    tag_name: 'launcher@0.2.108',
    html_url: 'https://github.com/horizon-rust/horizon/releases/tag/launcher%400.2.108',
    body: [
      '### New',
      '- Feature one (#1)',
      '- Feature two (#2)',
      '- Feature three (#3)',
      '- Feature four (#4)',
      '- Feature five (#5)',
      '',
      '### Fixed',
      '- **Downloads resume** after a dropped connection.',
      '- The window remembers its size.',
      '',
      '### Contributors',
      'Thanks to @alice.',
      '',
      'Your launcher updates itself. New here? Download it.',
    ].join('\n'),
  });
  assert.equal(mixed.embeds, undefined);
  assert.equal(mixed.flags, 4096 | 4);
  assert.deepEqual(mixed.allowedMentions, { parse: [], roles: [] });
  assert.match(mixed.content, /^\*\*Launcher \[0\.2\.108\]\(<https:\/\/github\.com\/horizon-rust\/horizon\/releases\/tag\/launcher%400\.2\.108>\)\*\* shipped\n\n\*\*New\*\*/);
  assert.match(mixed.content, /• Feature four \(#4\)\n• …and 1 more/);
  assert.match(mixed.content, /\*\*Fixed\*\*\n• \*\*Downloads resume\*\*\n• The window remembers its size\./);
  assert.match(mixed.content, /-# Auto-updates in place · \[Release notes\]\(<https:\/\/github\.com\/horizon-rust\/horizon\/releases\/tag\/launcher%400\.2\.108>\)$/);
  assert.ok(mixed.content.length <= 2000);

  // Single section allows up to 6 bullets before truncating
  const fixedOnly = rel.releaseMessage('horizon', {
    ...byTag('launcher-v0.1.1'),
    tag_name: 'launcher@0.2.109',
    body: '### Fixed\n' + Array.from({ length: 8 }, (_, i) => `- Fix ${i + 1}`).join('\n'),
  });
  assert.match(fixedOnly.content, /• Fix 6\n• …and 2 more/);

  // Free-form body strips Contributors (only until the next heading) & boilerplate before applying line/char limits
  const boilerplateOnly = rel.releaseMessage('horizon', {
    ...byTag('launcher-v0.1.1'),
    tag_name: 'launcher@0.2.110',
    body: '### Contributors\nThanks to @bob.\n\nYour launcher updates itself.\n---\nNot an official Minecraft product.',
  });
  assert.equal(boilerplateOnly.content, '**Launcher [0.2.110](<https://github.com/horizon-rust/horizon/releases/tag/launcher-v0.1.1>)** shipped\n-# Auto-updates in place · [Release notes](<https://github.com/horizon-rust/horizon/releases/tag/launcher-v0.1.1>)');

  const afterContributorsAndBoilerplate = rel.releaseMessage('horizon', {
    ...byTag('launcher-v0.1.1'),
    tag_name: 'launcher@0.2.111',
    body: [
      `Your launcher updates itself. ${'x'.repeat(600)}`,
      '### Contributors',
      'Thanks to @bob.',
      '### Compatibility',
      'Windows on ARM builds are now signed.',
    ].join('\n'),
  });
  assert.match(afterContributorsAndBoilerplate.content, /Windows on ARM builds are now signed\./);
  assert.doesNotMatch(afterContributorsAndBoilerplate.content, /Thanks to @bob|Your launcher updates itself/);

  // Empty notes: compact 2-line post
  const empty = rel.releaseMessage('horizon', byTag('launcher-v0.1.1'));
  assert.equal(empty.embeds, undefined);
  assert.match(empty.content, /^\*\*Launcher \[0\.1\.1\]\(<https:\/\/github\.com\/horizon-rust\/horizon\/releases\/tag\/launcher-v0\.1\.1>\)\*\* shipped\n-# Auto-updates in place/);
});

test('launcher versions go to #dev-updates, silent and never pinging; the game stays in #releases', () => {
  const launcher = { ...byTag('launcher-v0.1.1'), tag_name: 'launcher@0.2.9' };
  assert.equal(rel.releaseChannel('horizon', launcher), 'updates');
  assert.equal(rel.releaseChannel('horizon', byTag('v2026.10.13.1')), 'releases');
  assert.equal(rel.releaseChannel('horizon', { tag_name: 'nightly' }), 'releases');
  const m = rel.releaseMessage('horizon', launcher);
  assert.equal(m.flags, 4096 | 4, '#dev-updates posts are silent and suppress link-preview embeds');
  assert.equal(m.embeds, undefined);
  assert.deepEqual(m.allowedMentions, { parse: [], roles: [] });
  assert.doesNotMatch(m.content, /<@&/);
});

test('a launcher post that fails stays pending; the game release after it still goes out', async () => {
  const launcher = { ...byTag('launcher-v0.1.1'), id: 501, tag_name: 'launcher@0.2.9', published_at: '2026-11-22T10:00:00Z' };
  const nightly = { ...byTag('v2026.10.13.1'), id: 502, tag_name: 'nightly', prerelease: true, published_at: '2026-11-22T11:00:00Z' };
  const state = { releases: {} };
  const sent = [], errors = [];
  const send = async (key, m) => { if (key === 'updates') throw new Error('no #updates'); sent.push([key, m.content]); return { id: 'm1' }; };
  await rel.deliver('horizon', [launcher, nightly], { state, send, save: () => {}, log: { log: () => {}, error: (...a) => errors.push(a.join(' ')) } });
  assert.deepEqual(sent.map(([k]) => k), ['releases']);
  assert.deepEqual(state.releases.horizon, [502], 'only the failed launcher is left pending');
  assert.match(errors[0], /launcher@0\.2\.9 no #updates/);
  // next poll: the channel is back, the launcher goes out once, in #dev-updates
  const again = [];
  await rel.deliver('horizon', [launcher], { state, send: async (key) => { again.push(key); return { id: 'm2' }; }, save: () => {}, log: { log: () => {}, error: () => {} } });
  assert.deepEqual(again, ['updates']);
  assert.deepEqual(state.releases.horizon, [501, 502]);
});

test('the launcher route: state first, else the pinned #dev-updates, only in Kira\'s guild', () => {
  const cache = new Map([['1563944017610408096', { id: '1563944017610408096', guildId: 'G' }]]);
  const args = { cache, pinnedId: '1563944017610408096', guildId: 'G' };
  const fromState = { id: 's' };
  assert.equal(rel.launcherChannel({ ...args, fromState }), fromState);
  assert.equal(rel.launcherChannel({ ...args, fromState: undefined }).id, '1563944017610408096', 'no state entry: the pinned id');
  assert.equal(rel.launcherChannel({ ...args, fromState: undefined, guildId: 'OTHER' }), null, 'another guild: never');
  assert.equal(rel.launcherChannel({ ...args, fromState: undefined, cache: new Map() }), null, 'not visible: nothing');
  // bot.js uses it for the launcher route only. core-channel.test.js checks the updates binding.
  const bot = readFileSync(new URL('../src/bot.js', import.meta.url), 'utf8');
  assert.equal(bot.match(/launcherChannel\(/g).length, 1);
  assert.match(bot, /key === 'updates'\r?\n\s+\? launcherChannel/);
});

test('a launcher post that keeps failing is given up after 5 tries, with one warning', async () => {
  const launcher = { ...byTag('launcher-v0.1.1'), id: 601, tag_name: 'launcher@0.3.0', published_at: '2026-11-22T10:00:00Z' };
  const state = { releases: {} };
  const warns = [], errors = [];
  const log = { log: () => {}, error: (...a) => errors.push(a), warn: (m) => warns.push(m) };
  const send = async () => { throw new Error('Missing Access'); };
  for (let i = 1; i <= 4; i++) {
    await rel.deliver('horizon', [launcher], { state, send, save: () => {}, log });
    assert.equal(state.releaseFailures[601], i);
    assert.ok(!(state.releases.horizon ?? []).includes(601));
  }
  await rel.deliver('horizon', [launcher], { state, send, save: () => {}, log });
  assert.equal(rel.GIVE_UP_AFTER, 5);
  assert.deepEqual(state.releases.horizon, [601], 'handled: not tried again');
  assert.equal(state.releaseFailures[601], undefined);
  assert.equal(warns.length, 1);
  assert.match(warns[0], /given up after 5 failed posts: horizon launcher@0\.3\.0 \(601\): Missing Access/);
  assert.equal(errors.length, 4);
  // a success clears the count
  const s2 = { releases: {}, releaseFailures: { 602: 3 } };
  await rel.deliver('horizon', [{ ...launcher, id: 602 }], { state: s2, send: async () => ({ id: 'm' }), save: () => {}, log });
  assert.equal(s2.releaseFailures[602], undefined);
});

test('a game release is never given up: after 5 failed sends it is still pending, and goes out once sends work', async () => {
  const nightly = { ...byTag('v2026.10.13.1'), id: 701, tag_name: 'nightly', prerelease: true, published_at: '2026-11-22T12:00:00Z' };
  const state = { releases: {} };
  const warns = [];
  const log = { log: () => {}, error: () => {}, warn: (m) => warns.push(m) };
  for (let i = 1; i <= 6; i++) await rel.deliver('horizon', [nightly], { state, send: async () => { throw new Error('Missing Access'); }, save: () => {}, log });
  assert.ok(!(state.releases.horizon ?? []).includes(701), 'still pending');
  assert.equal(warns.length, 0);
  const sent = [];
  await rel.deliver('horizon', [nightly], { state, send: async (key) => { sent.push(key); return { id: 'm' }; }, save: () => {}, log });
  assert.deepEqual(sent, ['releases']);
  assert.deepEqual(state.releases.horizon, [701]);
  assert.equal(state.releaseFailures[701], undefined);
});

test('other repos: a simple embed driven by the API', () => {
  const [k] = fixture('kimchi-releases');
  const m = rel.releaseMessage('kimchi', k);
  assert.equal(m.embeds[0].title, 'kimchi v0.10.0');
  assert.equal(m.embeds[0].url, k.html_url);
  assert.ok(m.embeds[0].description.length <= 700);
  assert.match(m.embeds[0].description, /^• \*\*lsuite AI/);
  assert.equal(rel.releaseMessage('lsuite', { tag_name: 'v1', name: 'lsuite 1.0', html_url: 'u', body: '' }).embeds[0].title, 'lsuite 1.0');
});

test('notes trimming: Discord limits, "…and N more", first lines without headings', () => {
  const many = Array.from({ length: 60 }, (_, i) => `**Fix number ${i}** with some words`);
  const v = rel.bulletField(many);
  assert.ok(v.length <= 1024);
  assert.match(v, /\n…and \d+ more$/);
  assert.equal(rel.bulletField(['a', 'b']), '• a\n• b');
  assert.equal(rel.bulletField([]), '');
  const body = `## Title\n\n<!-- hidden -->\nLine one.\n\nLine two.\n---\n${'x'.repeat(2000)}`;
  const first = rel.firstLines(body, 100);
  assert.ok(first.startsWith('Line one.\nLine two.\nxxx'));
  assert.ok(first.length <= 100);
  assert.ok(first.endsWith('…'));
  assert.deepEqual(rel.bullets('### New\n- **A:** ' + 'y'.repeat(300) + '\n### Fixed\n- b', 'New').map((b) => b.length <= 110), [true]);
  assert.deepEqual(rel.bullets('nothing here', 'New'), []);
  const game = rel.releaseMessage('horizon', { tag_name: 'v9', name: 'v9', html_url: 'u', body: 'Just a line.' }).embeds[0];
  assert.match(game.description, /^Just a line\.\n\nUpdate from the Horizon launcher/);
  assert.ok(game.description.length <= 4096 && game.title.length <= 256);
});

test('no release post mentions anyone', () => {
  for (const [repo, r] of [...horizon.map((h) => ['horizon', h]), ['horizon', { ...horizon[0], tag_name: 'nightly' }], ['kimchi', fixture('kimchi-releases')[0]]]) {
    const m = rel.releaseMessage(repo, r);
    assert.deepEqual(m.allowedMentions, { parse: [], roles: [] });
    assert.doesNotMatch(m.content, /<@/);
  }
});

test('one-off announcements: unique keys, within Discord limits, no ping or the Big news role only', async () => {
  const { ONE_OFFS } = await import('../src/config.js');
  assert.equal(new Set(ONE_OFFS.map((p) => p.key)).size, ONE_OFFS.length);
  for (const p of ONE_OFFS) {
    assert.ok(p.role === undefined || p.role === 'horizon');
    assert.ok(p.embed.title.length <= 256 && p.embed.description.length <= 4096);
    for (const f of p.embed.fields ?? []) assert.ok(f.value.length <= 1024 && f.name.length <= 256);
    const total = p.embed.title.length + p.embed.description.length + (p.embed.fields ?? []).reduce((n, f) => n + f.name.length + f.value.length, 0);
    assert.ok(total <= 6000);
  }
});

test('the agents announcement: one endpoint value, the three setups, only once /agent connect is open', async () => {
  const { ONE_OFFS, MCP_URL, agentSnippets } = await import('../src/config.js');
  const posts = ONE_OFFS.filter((p) => p.when === 'agents');
  assert.deepEqual(posts.map((p) => [p.channel, p.editable, !!p.pin]), [['announcements', true, false]]);
  for (const p of posts) {
    const d = p.embed.description;
    assert.ok(d.length <= 4096 && p.embed.title.length <= 256);
    assert.ok(d.includes(`claude mcp add --transport http kira ${MCP_URL} --header "Authorization: Bearer <your token>"`));
    assert.ok(d.includes(`[mcp_servers.kira]\nurl = "${MCP_URL}"\nbearer_token_env_var = "KIRA_TOKEN"`));
    assert.ok(d.includes(`"kira": { "url": "${MCP_URL}", "headers": { "Authorization": "Bearer \${env:KIRA_TOKEN}" } }`));
    assert.match(d, /\/agent connect/);
    assert.match(d, /\/agent revoke/);
    assert.match(d, /90 days/);
    assert.match(d, /8 claimed issues at a time/);
    assert.doesNotMatch(`${p.content} ${d}`, /@everyone|@here/);
    assert.equal(p.role, undefined);
  }
  assert.ok(agentSnippets('https://x/mcp', 'kira_t').includes('Bearer kira_t'));
});

const NOTES = '### New\n- **Zoom:** hold C to zoom in, like OptiFine does.\n### Fixed\n- Composters take items.';
const game = (id, tag, at, extra = {}) => ({ id, tag_name: tag, name: `Horizon ${tag.slice(1)}: Zoom`, prerelease: false, draft: false,
  published_at: at, html_url: `https://github.com/horizon-rust/horizon/releases/tag/${tag}`, body: NOTES, ...extra });

test('#releases posts are not @silent; #dev-updates launcher posts are', () => {
  assert.equal(rel.releaseMessage('horizon', game(2, 'v0.2.21', '2026-10-24T20:10:00Z')).flags, undefined);
  const launcher = rel.releaseMessage('horizon', { ...game(3, 'launcher@0.2.4', '2026-10-24T20:10:00Z'), body: '### New\n- A logs button.' });
  assert.equal(launcher.flags, 4096 | 4);
});

test('no channel words and no dates in any post', () => {
  const at = '2026-10-24T20:05:00Z';
  const posts = [rel.releaseMessage('horizon', game(1, 'v0.2.20', at)),
    rel.releaseMessage('horizon', game(2, 'v0.2.21', at, { prerelease: true })),
    rel.releaseMessage('horizon', { ...game(3, 'launcher@0.2.4', at), body: '### Fixed\n- A fix.' }),
    ...horizon.map((r) => rel.releaseMessage('horizon', r))];
  for (const m of posts) {
    const text = JSON.stringify(m);
    assert.doesNotMatch(text, /\balpha\b|\bstable\b|nightly|\bbeta\b|about once a day/i, text);
    if (m.embeds?.[0]) assert.equal(m.embeds[0].timestamp, undefined);
    assert.doesNotMatch((m.content ?? '') + (m.embeds?.[0]?.description ?? ''), /2026-10-/);
  }
});

test('one post per release id, across restarts; the old Alpha posts are never posted again', () => {
  const at = (h, m) => `2026-10-23T${h}:${m}:00Z`;
  const oldAlpha = game(11, 'v0.2.5', at('10', '00'), { prerelease: true });
  const newer = game(12, 'v0.2.13', at('12', '10'));
  const launcher = game(13, 'launcher@0.2.2', at('12', '05'));
  const earlier = [11]; // state.nightlies: posted as Alpha before the single channel
  const tags = (list, posted) => rel.fresh(list, posted, SINCE, earlier).map((r) => r.tag_name);
  assert.deepEqual(tags([newer, launcher, oldAlpha], []), ['launcher@0.2.2', 'v0.2.13']);
  let posted = [13, 12].reduce(rel.remember, []);
  assert.deepEqual(tags([newer, launcher, oldAlpha], posted), []);
  // an old Alpha edited into a release (same id) is not posted a second time
  assert.deepEqual(tags([{ ...oldAlpha, prerelease: false, body: '### New\n- rewritten' }, newer], posted), []);
  // a game pre-release made after the switch (by hand) is posted once
  const pre = game(14, 'v0.3.0-rc.1', at('13', '00'), { prerelease: true });
  assert.deepEqual(tags([pre, newer], posted), ['v0.3.0-rc.1']);
  posted = rel.remember(posted, 14);
  assert.deepEqual(tags([{ ...pre, prerelease: false }, newer], posted), []);
});

test('releaseFeed reads a second page when the first is full, and skips the old Alpha ids', async () => {
  const mk = (n, off) => Array.from({ length: n }, (_, i) => game(1000 + off + i, `v0.2.${off + i}`, `2026-10-23T10:${String(i % 60).padStart(2, '0')}:00Z`, { prerelease: true }));
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(url);
    return new Response(JSON.stringify(url.endsWith('page=2') ? [{ ...mk(1, 200)[0], prerelease: false }] : mk(100, 0)), { status: 200 });
  };
  const gh = makeGitHub({ fetchImpl });
  const { pending: got } = await releaseFeed(gh, 'horizon', [], []);
  assert.equal(urls.length, 2);
  assert.match(urls[0], /releases\?per_page=100$/);
  assert.match(urls[1], /releases\?per_page=100&page=2$/);
  assert.equal(got.length, 101);
  assert.equal(got.filter((r) => !r.prerelease).length, 1);
  urls.length = 0;
  const { published, pending } = await releaseFeed(gh, 'horizon', [1002], [1000, 1001]);
  assert.equal(published.length, 101);
  assert.equal(pending.length, 98);
  assert.equal((await releaseFeed(gh, 'horizon', [])).pending.length, 101);
  assert.equal((await releaseFeed(gh, 'kimchi', [], [])).pending.filter((r) => r.prerelease).length, 0);
});

test('no repost cascade: a listed stable release stays announced while newer ones are posted', () => {
  // 200 stable releases listed (two pages), all after SINCE, then 150 new ones posted one by one.
  const at = (i) => new Date(Date.parse(rel.SINCE) + (i + 1) * 60_000).toISOString();
  const listed = Array.from({ length: 200 }, (_, i) => ({ id: i + 1, tag_name: `v0.2.${i}`, prerelease: false, draft: false, published_at: at(i) }));
  let announced = listed.map((r) => r.id).reduce(rel.remember, []);
  for (let i = 200; i < 350; i++) {
    const list = [{ id: i + 1, tag_name: `v0.2.${i}`, prerelease: false, draft: false, published_at: at(i) }, ...listed.slice(i - 199)];
    const now = rel.fresh(list, announced);
    assert.deepEqual(now.map((r) => r.id), [i + 1]);
    announced = rel.remember(announced, i + 1);
    listed.push(list[0]);
  }
});

test('the Nightly is the game\'s release: posted once, like a release', () => {
  const at = '2026-10-28T20:40:00Z';
  const nightly = { id: 900, tag_name: 'nightly', name: 'Nightly 2026-10-28 · 9b772b2', prerelease: true, draft: false,
    published_at: at, html_url: 'https://github.com/horizon-rust/horizon/releases/tag/nightly',
    body: 'Nightly 2026-10-28 · 9b772b2: main (8a2a31e).\n\n### Fixed\n- Water flows (#2)\n\n### Not merged yet (1)\n- Pistons (#3) by dev3, at abc1234, picked by kacpherek' };
  const dated = { ...nightly, id: 899, tag_name: 'nightly-2026-10-27', name: 'Nightly 2026-10-27 · 7954902' };
  assert.deepEqual(rel.fresh([nightly, dated], []).map((r) => r.tag_name), ['nightly']);
  const m = rel.releaseMessage('horizon', nightly);
  assert.match(m.content, /\*\*Nightly 2026-10-28 · 9b772b2\*\* is out/);
  const fields = Object.fromEntries(m.embeds[0].fields.map((f) => [f.name, f.value]));
  assert.equal(fields.Fixed, '• Water flows (#2)');
  assert.match(fields['Picked by the Team, not merged yet'], /Pistons \(#3\)/);
});

test('release history starts quietly and a release on two pages is announced only once', async () => {
  const page = Array.from({ length: 100 }, (_, id) => game(id, 'nightly', '2026-12-01T10:00:00Z'));
  const github = { get: async (path) => path.endsWith('page=2') ? [page.at(-1)] : page };
  const first = await releaseFeed(github, 'horizon');
  assert.equal(first.published.length, 100);
  assert.deepEqual(first.pending, []);
  const next = await releaseFeed(github, 'horizon', first.published.slice(0, -1).map((r) => r.id));
  assert.deepEqual(next.pending.map((r) => r.id), [99]);
});
