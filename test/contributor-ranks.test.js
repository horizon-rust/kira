// Contributor ranks: the rank roles made by the admin route, settled when Kira grants, on a merge and in the sweep,
// one line in #contributors per climb, /ranks and /rank's part, against a fake server and a fake GitHub.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Collection, MessageFlags } from 'discord.js';

process.env.KIRA_STATE = join(mkdtempSync(join(tmpdir(), 'kira-ranks-')), 'state.json');
process.env.GITHUB_TOKEN = 'test-token-not-used';
const { GUILD_ID, CONTRIBUTORS } = await import('../src/config.js');
CONTRIBUTORS.rankRepos = ['horizon'];
CONTRIBUTORS.searchPaceMs = 0;
const core = await import('../src/core.js');
const c = await import('../src/features/contributors.js');
const kit = await import('../src/contributor-kit.js');
const work = c._test.work;
const settled = () => new Promise((ok) => setTimeout(ok, 30));

// Roles: @everyone, Contributor, lvl 50 (the ranks go right above it), Booster.
const roles = new Collection();
const addRole = (id, name, position, extra = {}) => roles.set(id, { id, name, position, ...extra });
addRole('1000', '@everyone', 0); addRole('1001', '🛠️ Contributor', 1); addRole('1002', 'lvl 50', 2); addRole('1003', '💎 Booster', 3);
let nextId = 2000;
const created = [];
const moves = [];
const guildRoles = {
  cache: roles,
  fetch: async () => roles,
  create: async (data) => { const id = String(nextId++); created.push(data); addRole(id, data.name, 1); return roles.get(id); },
  setPositions: async (list) => { moves.push(list); for (const { role, position } of list) roles.get(role).position = position; },
};
const members = new Collection();
const member = (id) => {
  const set = new Set();
  const change = (fn) => async (r) => { for (const x of [r].flat()) fn(x); };
  const m = { id, user: { bot: false, username: id }, displayName: id, permissions: { has: () => false }, roles: { cache: set, add: change((x) => set.add(x)), remove: change((x) => set.delete(x)) }, send: async () => {} };
  members.set(id, m);
  return m;
};
core.client.guilds.cache.set(GUILD_ID, { roles: guildRoles, members: { cache: members, fetch: async (id) => (id ? members.get(id) ?? Promise.reject(new Error('gone')) : members) } });
core.state.roles.contributor = '1001';
core.state.roles.lvl50 = '1002';
core.state.channels.contributors = 'C1';
const lines = [];
core.client.channels.cache.set('C1', { send: async (m) => lines.push(m) });

// GitHub: the Horizon-only count (repo:) and the configured Horizon repository list.
const queries = [];
const hub = { horizon: {}, all: {} };
c._test.setGitHub({
  get: async (path) => {
    const q = decodeURIComponent(path);
    queries.push(q);
    if (path.startsWith('/repos/horizon-rust/horizon/pulls?')) {
      const page = Number(path.match(/[?&]page=(\d+)/)?.[1] ?? 1);
      const rows = Object.entries(hub.all).flatMap(([login, count], memberIndex) => Array.from({ length: count }, (_, n) => ({
        number: memberIndex * 1000 + n + 1,
        user: { id: login, login },
        merged_at: `2026-12-${String((n % 9) + 1).padStart(2, '0')}T00:00:00Z`,
        updated_at: `2026-12-${String((n % 9) + 1).padStart(2, '0')}T00:00:00Z`,
      })));
      return rows.slice((page - 1) * 100, page * 100);
    }
    return null;
  },
  write: async () => ({}),
});
test.afterEach(() => kit.clearRepositoryHistoryCache());
work.links ??= {}; work.verified ??= {};
const verify = (id, login) => { work.links[id] = login; work.verified[id] = login; };
const has = (id, key) => members.get(id).roles.cache.has(core.state.roles[key] ?? work.rankRoles?.[key]);

test('before the rank roles exist, granting gives only 🛠️ Contributor and records no rank', async () => {
  member('a'); verify('a', 'ana'); hub.all.ana = 35;
  await c.afterRefresh({ pulls: [{ merged_at: new Date().toISOString(), user: { login: 'ana' } }] });
  assert.equal(has('a', 'contributor'), true);
  assert.equal(work.ranks?.a, undefined);
  assert.equal(lines.length, 1, 'the welcome line only');
  assert.doesNotMatch(lines[0].content, /Iron/);
  assert.match(c.rankNote('a'), /not counted yet/);
});

test('the admin route: a dry run creates nothing; the real one makes the roles without permissions, above lvl 50, and backfills quietly', async () => {
  const dry = await c.ensureRankRoles();
  assert.deepEqual(dry.roles.map((r) => r.action), ['would create', 'would create', 'would create', 'would create']);
  assert.equal(created.length, 0);
  assert.equal(core.state.roles.iron, undefined);
  const real = await c.ensureRankRoles({ dry: false });
  assert.deepEqual(real.roles.map((r) => r.name), ['⛏️ Iron', '🥇 Gold', '💎 Diamond', '🟪 Netherite']);
  assert.ok(created.every((r) => r.hoist === true && r.mentionable === false && r.permissions.length === 0));
  assert.equal(new Set(created.map((r) => r.colors.primaryColor)).size, 4, 'distinct colours');
  const order = [...roles.values()].sort((x, y) => x.position - y.position).map((r) => r.name);
  assert.deepEqual(order, ['@everyone', '🛠️ Contributor', 'lvl 50', '⛏️ Iron', '🥇 Gold', '💎 Diamond', '🟪 Netherite', '💎 Booster']);
  await settled(); // the sweep it started
  assert.equal(has('a', 'iron'), true, '35 summed: Iron');
  assert.equal(work.ranks.a.key, 'iron');
  assert.equal(lines.length, 1, 'the backfill is not announced');
  assert.equal((await c.ensureRankRoles({ dry: false })).moved, 0, 'a second run finds them in place');
  assert.equal(created.length, 4);
});

test('climbing: the new rank replaces the old one, one line in #contributors with no ping', async () => {
  await settled();
  hub.all.ana = 41;
  work.ranks.a.at = 0;
  kit.clearRepositoryHistoryCache();
  await c.afterRefresh({ pulls: [{ merged_at: new Date().toISOString(), user: { login: 'ana' } }] });
  assert.equal(has('a', 'gold'), true);
  assert.equal(has('a', 'iron'), false);
  assert.equal(has('a', 'contributor'), true, 'the base stays');
  assert.equal(lines.length, 2);
  assert.match(lines[1].content, /<@a> reached \*\*🥇 Gold\*\*: 41 merged pull requests in Horizon core repositories/);
  assert.deepEqual(lines[1].allowedMentions, { parse: [] });
  await c.sweep();
  assert.equal(lines.length, 2, 'the same rank again is not announced');
  hub.all.ana = 150;
  await c.afterRefresh({ pulls: [{ merged_at: '2026-01-01T00:00:00Z', user: { login: 'ana' } }] });
  assert.equal(work.ranks.a.count, 41, 'a merge older than the stored count is not searched again');
});

test('rank changes use one role request at a time with a discord.js-like stale cache', async () => {
  const lineCount = lines.length;
  const cache = new Map([['1001', {}], [work.rankRoles.iron, {}]]);
  const actual = new Set(cache.keys());
  const stale = {
    id: 'stale', user: { bot: false, username: 'stale' }, displayName: 'stale', actual,
    roles: {
      cache,
      remove: async (roles) => {
        if (Array.isArray(roles)) { actual.clear(); for (const id of cache.keys()) if (!roles.includes(id)) actual.add(id); }
        else actual.delete(roles);
      },
      add: async (roles) => {
        if (Array.isArray(roles)) { actual.clear(); for (const id of cache.keys()) actual.add(id); for (const id of roles) actual.add(id); }
        else actual.add(roles);
      },
    },
    send: async () => {},
  };
  members.set('stale', stale);
  work.links.stale = 'stale-gh'; work.verified.stale = 'stale-gh';
  work.ranks.stale = { key: 'iron', login: 'stale-gh', count: 10, at: Date.now(), scope: CONTRIBUTORS.countScope };
  hub.all['stale-gh'] = 40;
  await c.afterRefresh({ pulls: [{ merged_at: new Date().toISOString(), user: { login: 'stale-gh' } }] });
  assert.deepEqual([...actual].sort(), ['1001', work.rankRoles.gold].sort(), 'an array request would restore iron from the stale cache');
  members.delete('stale');
  delete work.links.stale; delete work.verified.stale; delete work.ranks.stale;
  lines.splice(lineCount);
});

test('ranks only go up: a lower count keeps the rank', async () => {
  hub.all.ana = 20;
  kit.clearRepositoryHistoryCache();
  await c.sweep();
  assert.equal(has('a', 'gold'), true);
  assert.equal(work.ranks.a.key, 'gold');
});

test('a fresh verification above the base: the welcome line says the rank, no separate line', async () => {
  member('b'); verify('b', 'bo'); hub.all.bo = 120;
  kit.clearRepositoryHistoryCache();
  await c.afterRefresh({ pulls: [{ merged_at: new Date().toISOString(), user: { login: 'bo' } }] });
  assert.equal(has('b', 'diamond'), true);
  assert.equal(lines.length, 3);
  assert.match(lines[2].content, /Welcome <@b>.*at \*\*💎 Diamond\*\* already/);
});

test('/ranks: the top by count, ephemeral in #contributors too; /rank shows the count and the next rank', async () => {
  const run = async (channelId) => { let out; await c.handlers.ranks({ channelId, reply: async (m) => { out = m; } }); return out; };
  const here = await run('C1');
  assert.equal(here.flags, MessageFlags.Ephemeral, 'private even in #contributors (rdbt)');
  assert.deepEqual(here.allowedMentions, { parse: [] });
  assert.match(here.content, /\*\*1\.\*\* 💎 <@b> · bo · 120\n\*\*2\.\*\* 🥇 <@a> · ana · 20/);
  assert.equal((await run('elsewhere')).flags, MessageFlags.Ephemeral);
  assert.match(c.rankNote('b'), /💎 Diamond.*120 merged pull requests by \*\*bo\*\*.*next: \*\*🟪 Netherite\*\* at 200 \(80 to go\)/);
  assert.equal(c.rankNote('nobody'), '', 'no GitHub link: nothing added to /rank');
});

test('/rank replies ephemerally, in #contributors and elsewhere', async () => {
  const levels = await import('../src/features/levels.js');
  for (const channelId of ['C1', 'elsewhere']) {
    let out;
    await levels.handlers.rank({ channelId, options: { getUser: () => ({ id: 'b', username: 'b', displayAvatarURL: () => 'https://cdn.example/a.png' }) }, user: { id: 'b' }, reply: async (m) => { out = m; } });
    assert.equal(out.flags, MessageFlags.Ephemeral, channelId);
    assert.deepEqual(out.allowedMentions, { parse: [] });
  }
});

test('the ranks read the configured repository directly and never use search', async () => {
  member('d'); verify('d', 'dee'); hub.all.dee = 0;
  await c.sweep();
  assert.ok(queries.some((x) => x.includes('/repos/horizon-rust/horizon/pulls?')), queries.join('\n'));
  assert.ok(queries.every((x) => !x.includes('/search/issues')), 'the count path never uses the search index');
});

test('a change of counting rule raises people quietly: no line for a promotion caused only by the configured scope', async () => {
  // c had a record under the previous counting rule, below Iron. The configured scope later says 12.
  member('c'); verify('c', 'cy'); hub.all.cy = 8;
  kit.clearRepositoryHistoryCache();
  core.state.roles.contributor && members.get('c').roles.cache.add('1001');
  await c.sweep();
  assert.equal(work.ranks.c.key, 'contributor');
  delete work.ranks.c.scope; // the record as the previous deploy wrote it
  const before = lines.length;
  hub.all.cy = 12;
  kit.clearRepositoryHistoryCache();
  await c.sweep();
  assert.equal(has('c', 'iron'), true, 'the role is given');
  assert.equal(work.ranks.c.key, 'iron');
  assert.equal(lines.length, before, 'with no announcement');
  assert.equal(work.ranks.c.scope, CONTRIBUTORS.countScope);
  hub.all.cy = 41; // a real climb under the new rule is announced again
  kit.clearRepositoryHistoryCache();
  await c.sweep();
  assert.equal(lines.length, before + 1);
  assert.match(lines.at(-1).content, /<@c> reached \*\*🥇 Gold\*\*: .*Horizon core repositories/);
});

test('the rank goes with the link: roles removed, the record dropped, off the board', async () => {
  await c.relinked('b');
  assert.equal(has('b', 'diamond'), false);
  assert.equal(work.ranks.b, undefined);
  let out;
  await c.handlers.ranks({ channelId: 'C1', reply: async (m) => { out = m; } });
  assert.doesNotMatch(out.content, /<@b>/);
});
