// /kira-setup (src/features/setupcmd.js, setup-plan.js, setup-command-kit.js): who may run which step, the one-use
// confirmation, the lock, the audit line, and that each step writes only its own things, on a mock REST.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { Routes, PermissionsBitField } from 'discord.js';

process.env.KIRA_STATE = join(mkdtempSync(join(tmpdir(), 'kira-setupcmd-')), 'state.json');
const { GUILD_ID, GOVERNANCE, AGE, ROLES, RETIRED_ROLES, LAYOUT, HOWTO, MOD_TIERS } = await import('../src/config.js');
const kit = await import('../src/setup-command-kit.js');
const { plan, apply, STEPS, planHash } = await import('../src/setup-plan.js');
const { findChannel, findCategory, layoutDiff } = await import('../src/layout-diff.js');
const contributorKit = await import('../src/contributor-kit.js');
const { safeError } = await import('../src/safe-error.js');
const core = await import('../src/core.js');
const { _test: cmd, commands } = await import('../src/features/setupcmd.js');

const COUNCIL = GOVERNANCE.roles.council, MANAGER = AGE.extraRoles.servermanager;
const ME = '900000000000000001', CALLER = '900000000000000002', OTHER = '900000000000000003';
const DUCKY = '900000000000000004', SECOND = '900000000000000005';
const KIRA_ROLE = '900000000000000010';
const SEAT = GOVERNANCE.seats[0];
const live = JSON.parse(readFileSync(new URL('./fixtures/live-channels-2026-11-22-v3.json', import.meta.url), 'utf8'));
const FOUNDERS = Object.keys(GOVERNANCE.founding);
const permBits = (names) => new PermissionsBitField(names.map((p) => PermissionsBitField.Flags[p])).bitfield;

// What setup recorded on the host: every LAYOUT channel and category bound by id (here: found in the fixture).
const BOUND = {};
for (const group of LAYOUT) {
  const cat = findCategory(group, live, { channels: {} });
  if (cat) BOUND['cat:' + group.key] = cat.id;
  for (const spec of group.channels) {
    const ch = findChannel(spec, live, { channels: {} });
    if (ch) BOUND[spec.key] = ch.id;
  }
}

// ── a mock guild behind a REST that records every write ─────────────────────────
const PROOFREADER = { id: '1574141586739175787', name: '✍️ Proofreader', color: 1, hoist: false, mentionable: false, permissions: '0', position: 50 };
const RETIRED = { id: '800000000000000099', name: '🎤 Rapper', color: 0, hoist: false, mentionable: false, permissions: '0', position: 51 };
const MANAGER_PERMISSIONS = permBits(['ManageChannels', 'ManageRoles', 'ViewAuditLog']);
// The moderator tiers are bound by their pinned ids (src/mod-tiers-kit.js); the other roles get made-up ones.
const roleId = (key) => MOD_TIERS.roles[key] ?? String(700000000000000000n + BigInt(ROLES.findIndex((r) => r.key === key)));
function guild() {
  const roles = [
    { id: GUILD_ID, name: '@everyone', color: 0, hoist: false, mentionable: false, permissions: '0', position: 0 },
    { id: KIRA_ROLE, name: 'Kira', color: 0, hoist: false, mentionable: false, permissions: '8', position: 100, managed: true, tags: { bot_id: ME } },
    { id: COUNCIL, name: '🏛️ Council', color: 0, hoist: true, mentionable: false, permissions: '0', position: 90 },
    { id: MANAGER, name: '🔧 Server Manager', permissions: String(MANAGER_PERMISSIONS), position: 89 },
    PROOFREADER, RETIRED,
    // ROLES as they are, so role-definitions has nothing to do but the one drift below
    ...ROLES.filter((r) => !r.managed).map((r) => ({ id: roleId(r.key), name: r.name, color: r.color, hoist: !!r.hoist, mentionable: !!r.mentionable, permissions: String(permBits(r.permissions ?? [])), position: 10 + ROLES.indexOf(r) })),
  ];
  roles.find((r) => r.id === roleId('tester')).color = 123; // one drift: tester's colour
  const members = [
    ...FOUNDERS.map((id) => ({ user: { id, username: GOVERNANCE.founding[id] }, roles: [COUNCIL] })),
    { user: { id: DUCKY, username: 'duckybertduck' }, roles: [MANAGER] },
    { user: { id: ME, username: 'Kira', bot: true }, roles: [KIRA_ROLE] },
  ];
  return { roles, members, callers: { [CALLER]: [COUNCIL] }, messages: {}, threads: {}, onboarding: { enabled: false, mode: 0, default_channel_ids: [], prompts: [] } };
}

// A discord.js-like error: its request URL holds an interaction token.
const apiError = () => Object.assign(new Error('Missing Permissions'), { name: 'DiscordAPIError', status: 403, code: 50013, url: `https://discord.com/api/v10/interactions/1/${'t'.repeat(70)}/callback`, requestBody: { json: { secret: 'x' } } });
function mockRest(g, { failAt = -1 } = {}) {
  const writes = [];
  const gone = () => Object.assign(new Error('Unknown Message'), { code: 10008 });
  const get = async (route) => {
    const path = route.split('?')[0];
    if (path === Routes.guildChannels(GUILD_ID)) return live;
    if (path === Routes.guild(GUILD_ID)) return { id: GUILD_ID, premium_tier: 0 };
    if (path === Routes.guildRoles(GUILD_ID)) return g.roles;
    if (path === Routes.guildAutoModerationRules(GUILD_ID)) return g.automod ?? [];
    if (path === Routes.guildMembers(GUILD_ID)) return g.members;
    const member = path.match(/^\/guilds\/\d+\/members\/(\d+)$/);
    if (member) {
      const m = g.members.find((x) => x.user.id === member[1]);
      if (m) return m;
      if (g.callers[member[1]]) return { user: { id: member[1] }, roles: g.callers[member[1]] };
      throw Object.assign(new Error('Unknown Member'), { code: 10007 });
    }
    if (path === Routes.guildOnboarding(GUILD_ID)) return g.onboarding;
    if (path === Routes.guildActiveThreads(GUILD_ID)) return { threads: [] };
    if (/\/threads\/archived\/public$/.test(path)) return { threads: [] };
    const chan = path.match(/^\/channels\/(\d+)$/);
    if (chan && live.some((c) => c.id === chan[1])) return live.find((c) => c.id === chan[1]);
    if (g.messages[path]) return g.messages[path];
    if (g.threads[path]) return g.threads[path];
    if (/\/messages$/.test(path)) return [];
    throw gone();
  };
  const write = (method) => async (route, opts = {}) => {
    if (writes.length === failAt) throw apiError();
    writes.push({ method, route, body: opts.body });
    if (method === 'PATCH' && route === Routes.guildRole(GUILD_ID, MANAGER)) {
      return Object.assign(g.roles.find((r) => r.id === MANAGER), opts.body);
    }
    if (method === 'PATCH' && route.startsWith(Routes.guildAutoModerationRules(GUILD_ID) + '/')) {
      return Object.assign(g.automod.find((rule) => route.endsWith('/' + rule.id)), opts.body);
    }
    return { id: String(600000000000000000n + BigInt(writes.length)) };
  };
  return { get, post: write('POST'), patch: write('PATCH'), put: write('PUT'), delete: write('DELETE'), writes };
}
// A decisions log on a file of its own (src/decisions-kit.js openLog), as the host has it: `entries` written first.
const { openLog } = await import('../src/decisions-kit.js');
const { writeFileSync, existsSync } = await import('node:fs');
let logs = 0;
function memoryLog(entries = []) {
  const file = join(dirname(process.env.KIRA_STATE), `decisions-${++logs}.json`);
  writeFileSync(file, JSON.stringify({ decisions: entries }));
  const log = openLog(file);
  return Object.defineProperty(log, 'entries', { get: () => log.all() });
}
function ctxOf(rest, state, decisions = memoryLog(), save = () => {}) {
  return { rest, guildId: GUILD_ID, meId: ME, ownerId: '1', state, save, log: { log() {} }, decisions };
}
const proved = (id, login) => ({ links: { [id]: login }, verified: { [id]: login }, proof: { [id]: 'code' } });
const freshState = (extra = {}) => ({
  channels: { ...BOUND }, messages: {}, ownRoles: {},
  roles: { ...Object.fromEntries(ROLES.filter((r) => !r.managed).map((r) => [r.key, roleId(r.key)])), rapper: RETIRED.id }, // a retired role's id still in state
  work: proved(DUCKY, 'NikitaMGrimm'),
  ...extra,
});
const routes = (rest) => rest.writes.map((w) => `${w.method} ${w.route}`);

// ── who may run what ───────────────────────────────────────────────────────────
test('permission matrix: non-staff refused, Server Manager only for texts/onboarding/layout, other guild and DMs refused', () => {
  const ids = kit.roleIds({ roles: {} });
  assert.deepEqual(ids, { council: COUNCIL, servermanager: MANAGER });
  const g = (step, roles, guildId = GUILD_ID) => kit.gate({ step, guildId, wantGuild: GUILD_ID, memberRoles: roles, ids });
  for (const step of STEPS) {
    assert.match(g(step, []), /^Only /, `${step}: nobody`);
    assert.match(g(step, [PROOFREADER.id, '1559242168864997537']), /^Only /, `${step}: a hand-made role and 🛡️ Mod are not enough`);
    assert.equal(g(step, [COUNCIL]), null, `${step}: council`);
    assert.match(g(step, [COUNCIL], '123456789012345678'), /Not in this server/);
    assert.match(g(step, [COUNCIL], null), /not in DMs/);
  }
  for (const step of ['texts', 'onboarding', 'layout']) assert.equal(g(step, [MANAGER]), null, step);
  for (const step of ['seats', 'role-definitions', 'migration']) assert.match(g(step, [MANAGER]), /Only 🏛️ Council may run/, step);
  assert.match(g('roles', [COUNCIL]), /Unknown step/);
  // ids from setup's state win over config, as elsewhere in Kira
  assert.equal(kit.roleIds({ roles: { council: '42' } }).council, '42');
  const stale = { step: 'role-definitions', roleId: MANAGER, guildId: GUILD_ID, wantGuild: GUILD_ID, ids: { council: MANAGER } };
  assert.match(kit.gate({ ...stale, memberRoles: [MANAGER] }), /Only 🏛️ Council may run/);
  assert.equal(kit.gate({ ...stale, memberRoles: [COUNCIL] }), null);
});

test('a confirmation is one use, the caller\'s own, and expires after 5 minutes', () => {
  const p = kit.pendings();
  const n = p.put({ user: CALLER, step: 'layout', hash: 'h', now: 0 });
  assert.match(p.take(n, { user: OTHER, now: 1 }).why, /Only the person/);
  assert.equal(p.take(n, { user: CALLER, now: 1 }).ok, true, 'a wrong user did not use it up');
  assert.match(p.take(n, { user: CALLER, now: 2 }).why, /no longer waiting/);
  const late = p.put({ user: CALLER, step: 'layout', hash: 'h', now: 0 });
  assert.match(p.take(late, { user: CALLER, now: kit.CONFIRM_MS }).why, /expired/);
});

test('the lock: one step at a time', () => {
  const l = kit.lock();
  assert.equal(l.take('a'), true);
  assert.equal(l.take('b'), false);
  l.release();
  assert.equal(l.take('b'), true);
});

test('the audit line', () => {
  assert.equal(kit.auditLine({ phase: 'apply', step: 'seats', user: CALLER, hash: 'abcdef0123456789', counts: { creates: 1, edits: 0, deletes: 2 }, result: 'ok (3 done)' }),
    `🛠️ /kira-setup apply step=seats by=<@${CALLER}> plan=abcdef012345 creates=1 edits=0 deletes=2 result=ok (3 done)`);
});

// ── each step's writes ─────────────────────────────────────────────────────────
const isRoleRoute = (r) => r.startsWith(`/guilds/${GUILD_ID}/roles`) || /\/members\/\d+\/roles\//.test(r);
test('each step writes only its own things; no step deletes a role or touches one outside ROLES', async () => {
  const seen = {};
  for (const step of STEPS) {
    const g = guild();
    const rest = mockRest(g);
    const state = freshState();
    const p = await plan(step, ctxOf(rest, state), step === 'migration' ? { migration: 'mod-tier-automod' } : {});
    assert.equal(rest.writes.length, 0, `${step}: planning writes nothing`);
    const out = await apply(p, ctxOf(rest, state));
    assert.equal(out.failed, null, `${step}: ${out.failed?.error}`);
    seen[step] = rest.writes;
    for (const w of rest.writes) {
      assert.ok(w.method !== 'DELETE' || !isRoleRoute(w.route), `${step} deletes a role or takes one from a member`);
      for (const id of [PROOFREADER.id, RETIRED.id, KIRA_ROLE, GUILD_ID + '/roles/' + GUILD_ID]) assert.ok(!w.route.includes(`/roles/${id}`), `${step} touches a role outside ROLES: ${w.route}`);
    }
  }
  for (const step of ['texts', 'onboarding', 'layout']) assert.ok(!seen[step].some((w) => isRoleRoute(w.route)), `${step} writes a role`);
  assert.ok(seen.texts.length > 0 && seen.texts.every((w) => w.route.startsWith('/channels/')), 'texts: messages, pins, threads, forum posts only');
  assert.deepEqual(routes({ writes: seen.onboarding }), [`PUT ${Routes.guildOnboarding(GUILD_ID)}`]);
  assert.ok(seen.layout.length > 0 && seen.layout.every((w) => w.route.startsWith('/channels/') || w.route === Routes.guildChannels(GUILD_ID)), 'layout: channels only');
  assert.deepEqual(seen.layout.filter((w) => w.method === 'DELETE').map((w) => w.route), [Routes.channel('1559251825683730614')], 'layout: the one channel the owner asked to delete');
  assert.deepEqual(routes({ writes: seen.seats }), [`PUT ${Routes.guildMemberRole(GUILD_ID, DUCKY, COUNCIL)}`]);
  assert.deepEqual(routes({ writes: seen['role-definitions'] }), [`PATCH ${Routes.guildRole(GUILD_ID, roleId('tester'))}`]);
  assert.deepEqual(seen['role-definitions'][0].body, { color: ROLES.find((r) => r.key === 'tester').color });
});

test('role-definitions with a configured grant: only patches the selected role and refuses stale permissions', async () => {
  const g = guild();
  const rest = mockRest(g);
  const ctx = ctxOf(rest, freshState());
  const manager = g.roles.find((r) => r.id === MANAGER);
  const pending = await plan('role-definitions', ctx, { roleId: MANAGER });
  manager.permissions = String(MANAGER_PERMISSIONS | PermissionsBitField.Flags.ViewChannel);
  assert.match((await apply(pending, ctx)).failed.error, /permissions changed/);
  assert.deepEqual(rest.writes, []);
  await assert.rejects(plan('role-definitions', { ...ctx, guildId: '123456789012345678' }, { roleId: MANAGER }), /only applies to Horizon/);
  await assert.rejects(plan('layout', ctx, { roleId: MANAGER }), /role option is only/);
  const next = await plan('role-definitions', ctx, { roleId: MANAGER });
  assert.equal((await apply(next, ctx)).failed, null);
  assert.equal(manager.permissions, String(MANAGER_PERMISSIONS | PermissionsBitField.Flags.ViewChannel | PermissionsBitField.Flags.ManageGuild));
  assert.deepEqual(rest.writes, [{ method: 'PATCH', route: Routes.guildRole(GUILD_ID, MANAGER), body: { permissions: manager.permissions } }]);
  assert.deepEqual((await plan('role-definitions', ctx, { roleId: MANAGER })).ops, []);
  manager.id = OTHER;
  await assert.rejects(plan('role-definitions', ctx, { roleId: MANAGER }), /role is missing/);
  assert.equal(rest.writes.length, 1);
});

test('role-definitions scoped to a managed role previews its drift only and never recreates it', async () => {
  const g = guild();
  const rest = mockRest(g);
  const ctx = ctxOf(rest, freshState());
  const id = roleId('tester');
  g.roles.find((r) => r.id === roleId('sponsor')).color = 123;
  const p = await plan('role-definitions', ctx, { roleId: id });
  assert.deepEqual(p.ops.map((o) => o.id), [id]);
  g.roles = g.roles.filter((r) => r.id !== id);
  assert.deepEqual((await plan('role-definitions', ctx, { roleId: id })).ops, []);
});

// ── layout: only what is bound by id ───────────────────────────────────────────
test('existing Onboarding keeps member choices, role grants and defaults through plan, apply and re-plan', async () => {
  const g = guild();
  const general = '1559227979559731353', retired = '1559242412121919620';
  const oldDefaults = ['1565382416787312804', '1559242405603967016', '1559242386897375326', '1563700249724461168'];
  const languages = ['русский', 'português', 'español', 'français', 'deutsch', 'polski', 'türkçe', '中文', '日本語', 'italiano', 'nederlands'];
  const groups = ['Modding', 'Shaders and rendering', 'Performance', 'Horizon GUI', 'Server', 'Translations', 'Website', 'Vanilla accuracy'];
  let n = 800000000000000000n;
  const id = () => String(++n);
  const prompt = (title, names) => ({
    id: id(), type: 1, title, single_select: false, required: true, in_onboarding: false,
    options: names.map((name) => ({ id: id(), title: name, role_ids: [id()], channel_ids: [id()], description: null, emoji: { id: id(), name: 'server_emoji', animated: true } })),
  });
  const player = prompt('What brings you to Horizon?', ['Playing it']);
  player.options[0].channel_ids = [retired];
  const pings = prompt('Want to be pinged?', ['Big news', 'Every release', 'New videos']);
  const livePrompts = [player, pings, prompt('Languages', languages), prompt('Want to help with something?', groups)];
  const keepDefaults = [general, id()];
  g.onboarding = { enabled: true, mode: 1, prompts: livePrompts, default_channel_ids: [...keepDefaults, ...oldDefaults] };
  const rest = mockRest(g), ctx = ctxOf(rest, freshState());
  const p = await plan('onboarding', ctx);
  assert.equal(p.ops.length, 1);
  await apply(p, ctx);
  const [write] = rest.writes;
  assert.equal(write.route, Routes.guildOnboarding(GUILD_ID));
  const body = write.body;
  assert.deepEqual(body.default_channel_ids, keepDefaults);
  assert.equal(body.enabled, true);
  assert.equal(body.mode, 1);
  const expected = structuredClone(livePrompts);
  expected[0].options[0].channel_ids = [general];
  expected[1].options.pop();
  expected[1].options.push({
    id: String(1n << 40n),
    title: 'New strings to translate',
    description: 'Pinged in #translations when new strings land on Crowdin (at most weekly)',
    role_ids: [roleId('translator')],
    channel_ids: [BOUND.translations],
    emoji: { id: undefined, name: '🌐', animated: undefined },
  });
  // Normalize PUT's emoji fields to the representation returned by GET.
  const prompts = body.prompts.map((p) => ({ ...p, options: p.options.map(({ emoji_id, emoji_name, emoji_animated, ...o }) => ({
    ...o, emoji: { id: emoji_id, name: emoji_name, animated: emoji_animated },
  })) }));
  assert.deepEqual(prompts, expected);
  g.onboarding = { ...body, prompts };
  assert.deepEqual((await plan('onboarding', ctx)).ops, []);
});

test('layout never edits, moves or re-permissions a channel or category it only found by name', async () => {
  const pinned = new Set(LAYOUT.flatMap((g) => g.channels.map((c) => c.id)).filter(Boolean));
  const rest = mockRest(guild());
  const p = await plan('layout', ctxOf(rest, freshState({ channels: {} })));
  assert.ok(p.notes.some((n) => /^category ".+" found by name, not adopted; not changed$/.test(n)), p.notes.join('\n'));
  assert.ok(p.notes.some((n) => /^#.+ found by name, not adopted; not changed$/.test(n)));
  for (const o of p.ops) {
    if (o.do === 'patch') assert.ok(pinned.has(o.id), `patches ${o.id}, bound by name only: ${o.line}`);
    if (o.do === 'positions') for (const x of o.body) assert.ok(pinned.has(x.id), `moves ${x.id}, bound by name only`);
    if (o.do === 'createChannel') assert.equal(o.parent, null, `makes ${o.line} inside a category found by name`);
  }
  await apply(p, ctxOf(rest, freshState({ channels: {} })));
  const asked = new Set((await import('../src/config.js')).DELETE_CHANNELS.map((c) => c.id)); // named by the owner: a delete, not an adoption
  const named = live.filter((c) => !pinned.has(c.id) && !asked.has(c.id)).map((c) => c.id);
  assert.ok(!rest.writes.some((w) => named.some((id) => w.route === Routes.channel(id))), 'no write to a channel found by name');
  // the command-line setup's diff is as before: it adopts by name
  assert.ok(!layoutDiff({ layout: LAYOUT, live, state: { channels: {} } }).some((l) => /not adopted/.test(l)));
});

test('layout apply refuses a category ACL write if an unbound Team-only room moved there after planning', async () => {
  const g = guild();
  const everyone = g.roles.find((r) => r.id === GUILD_ID);
  everyone.permissions = String(permBits(['ViewChannel']));
  const rest = mockRest(g);
  const ctx = ctxOf(rest, freshState());
  const get = rest.get;
  const categoryId = BOUND['cat:general'];
  const drifted = live.map((c) => c.id === categoryId ? {
    ...c, permission_overwrites: [{ id: GUILD_ID, type: 0, allow: '0', deny: String(permBits(['SendMessages'])) }],
  } : c);
  rest.get = async (route) => route === Routes.guildChannels(GUILD_ID) ? drifted : get(route);
  const p = await plan('layout', ctx);
  const category = p.ops.find((o) => o.id === categoryId && o.body?.permission_overwrites);
  assert.ok(category);
  everyone.permissions = '0';
  rest.get = async (route) => route === Routes.guildChannels(GUILD_ID)
    ? [...drifted, {
      id: '900000000000000509', type: 0, name: 'a-hand-made-team-archive', parent_id: category.id,
      // @everyone has no guild-level View. Team can see through its base role, while a different role is denied here.
      permission_overwrites: [{ id: '900000000000000510', type: 0, allow: '0', deny: String(permBits(['ViewChannel'])) }],
    }]
    : get(route);
  const result = await apply({ ...p, ops: [category] }, ctx);
  assert.match(result.failed.error, /now affects a reserved channel or category/);
  assert.deepEqual(rest.writes, []);
});

// ── role-definitions: only what is bound by id, and only roles Kira may define ─────
test('role-definitions: drift reads live → ROLES; a retired role and a hand-made one are left alone', async () => {
  const p = await plan('role-definitions', ctxOf(mockRest(guild()), freshState()));
  const tester = ROLES.find((r) => r.key === 'tester');
  assert.deepEqual(p.ops.map((o) => o.line), [`colour of role ${tester.name}: 123 → ${tester.color}`]);
  assert.ok(RETIRED_ROLES.includes('rapper'));
  assert.deepEqual(p.notes, []);
});

test('role-definitions: a role found by name only, @everyone, a managed role, one above Kira, one outside ROLES: reported, not changed', async () => {
  const g = guild();
  const name = (key) => ROLES.find((r) => r.key === key).name;
  // found by name only (no stored id): reported; nothing made, nothing edited
  const byName = await plan('role-definitions', ctxOf(mockRest(g), freshState({ roles: {} })));
  assert.equal(byName.ops.filter((o) => o.do === 'patchRole').length, 0);
  assert.ok(byName.notes.includes(`role ${name('tester')} found by name, not adopted; not changed`));
  // a stored id that points at a role Kira may not define
  g.roles.find((r) => r.id === roleId('sponsor')).position = 120; // above Kira
  const roles = { ...freshState().roles, tester: GUILD_ID, contributor: KIRA_ROLE, modder: COUNCIL };
  const p = await plan('role-definitions', ctxOf(mockRest(g), freshState({ roles })));
  assert.deepEqual(p.ops, []);
  assert.deepEqual(p.notes.sort(), [
    `role ${name('sponsor')} (sponsor): it is not below Kira's highest role; not changed`,
    'binding for modder points at council; not changed',
    'role @everyone (tester): it is @everyone; not changed',
    'role Kira (contributor): Discord or an integration manages it; not changed',
  ].sort());
});

// ── seats ──────────────────────────────────────────────────────────────────────
test('texts: #start-here with hand-written posts and no stored Kira welcome is left alone', async () => {
  const g = guild();
  g.messages[Routes.channelMessages(BOUND.welcome)] = [{ id: '999001', type: 0, author: { id: '424242424242424242' }, content: 'Custom welcome post', embeds: [], components: [] }];
  const rest = mockRest(g);
  const p = await plan('texts', ctxOf(rest, freshState()));
  assert.ok(!p.ops.some((o) => o.key === 'welcome'), 'does not post a duplicate welcome');
  assert.ok(p.notes.some((n) => /hand-written welcome posts/.test(n)), p.notes.join('\n'));
});

test('texts: a stored message or guide that is not Kira\'s is reported and left alone', async () => {
  const g = guild();
  const state = freshState({ messages: { rules: '111111111111111111', 'howto:horizonbugs': '222222222222222222' } });
  g.messages[Routes.channelMessage(BOUND.rules, '111111111111111111')] = { id: '111111111111111111', author: { id: OTHER }, content: 'someone else', embeds: [], components: [] };
  g.threads[Routes.channel('222222222222222222')] = { id: '222222222222222222', parent_id: BOUND.horizonbugs, owner_id: OTHER, name: HOWTO.name, thread_metadata: { archived: true, locked: false }, flags: 0 };
  const rest = mockRest(g);
  const p = await plan('texts', ctxOf(rest, state));
  assert.ok(p.notes.includes(`the stored message rules in <#${BOUND.rules}> is not Kira's: not changed`), p.notes.join('\n'));
  assert.ok(p.notes.some((n) => /^the stored guide of #.+ is not Kira's ".+" post in that forum: not changed$/.test(n)));
  assert.ok(!p.ops.some((o) => o.key === 'rules' || o.id === '111111111111111111' || o.id === '222222222222222222' || o.channel === '222222222222222222'));
  await apply(p, ctxOf(rest, state));
  assert.ok(!rest.writes.some((w) => /111111111111111111|222222222222222222/.test(w.route)));
});

// ── failures ───────────────────────────────────────────────────────────────────
test('a failure midway reports what was done and what was not; a post that went up but whose pin failed says so', async () => {
  const state = freshState();
  const rest = mockRest(guild(), { failAt: 1 });
  const p = { ops: [
    { line: 'post faq in #faq, pinned', do: 'post', key: 'faq', channel: '333', body: {}, pin: true },
    { line: 'edit rules', do: 'editMessage', key: 'rules', channel: '333', id: '444', body: {} },
  ] };
  const out = await apply(p, ctxOf(rest, state));
  assert.deepEqual(out.done, ['post faq in #faq, pinned: posted message 600000000000000001', "post faq in #faq, pinned: message 600000000000000001 saved in Kira's state as faq"]);
  assert.deepEqual(out.failed, { line: 'post faq in #faq, pinned: pinned', error: 'DiscordAPIError status 403 code 50013: Missing Permissions' });
  assert.deepEqual(out.notDone, ['edit rules']);
  assert.equal(state.messages.faq, '600000000000000001', 'the post that went up is recorded');
  // a plain step
  const g = guild();
  g.roles.find((r) => r.id === roleId('sponsor')).hoist = false;
  const rest2 = mockRest(g, { failAt: 1 });
  const p2 = await plan('role-definitions', ctxOf(rest2, freshState()));
  const out2 = await apply(p2, ctxOf(rest2, freshState()));
  assert.deepEqual(out2.done, [p2.ops[0].line]);
  assert.equal(out2.failed.line, p2.ops[1].line);
  assert.equal(rest2.writes.length, 1);
});

test('errors are logged and shown without their URL, body or token', () => {
  const line = safeError(apiError());
  assert.equal(line, 'DiscordAPIError status 403 code 50013: Missing Permissions');
  const odd = safeError(new Error(`failed POST https://discord.com/api/v10/interactions/9/${'a'.repeat(70)}/callback body ${'b'.repeat(60)}`));
  assert.doesNotMatch(odd, /https|aaaa|bbbb|interactions/);
  // the interaction paths: the shared slash-command catch in bot.js, and all of setupcmd.js
  const bot = readFileSync(new URL('../src/bot.js', import.meta.url), 'utf8');
  const shared = bot.slice(bot.indexOf("client.on('interactionCreate'"), bot.indexOf("client.on('interactionCreate'") + 900);
  for (const [f, src] of [['bot.js (slash commands)', shared], ['setupcmd.js', readFileSync(new URL('../src/features/setupcmd.js', import.meta.url), 'utf8')]]) {
    assert.match(src, /safeError\(e\)/, f);
    assert.doesNotMatch(src, /console\.error\([^)]*,\s*e\)/, `${f} logs a whole error`);
    assert.doesNotMatch(src, /\$\{e\.message\}/, `${f} shows a raw message`);
  }
});

test('the plan hash covers every line and write', () => {
  const a = planHash('seats', [{ line: 'x', fp: { a: 1 } }]);
  assert.notEqual(a, planHash('seats', [{ line: 'x', fp: { a: 2 } }]));
  assert.notEqual(a, planHash('layout', [{ line: 'x', fp: { a: 1 } }]));
});

// ── the command ────────────────────────────────────────────────────────────────
function interaction({ user = CALLER, roles = [COUNCIL], guildId = GUILD_ID, step, roleId, migration, undo, customId } = {}) {
  const said = [];
  return {
    said, user: { id: user }, guildId, customId, member: { roles },
    options: { getString: (key) => (key === 'step' ? step : migration), getRole: () => (roleId ? { id: roleId } : null), getBoolean: () => undo },
    reply: async (m) => said.push(['reply', m]), deferReply: async () => said.push(['defer']),
    editReply: async (m) => said.push(['edit', m]), update: async (m) => said.push(['update', m]),
  };
}
const button = (i) => i.said.at(-1)[1].components[0].components[0].data.custom_id;
test('role-definitions confirmation keeps the selected role', async () => {
  const rest = mockRest(guild());
  Object.assign(core.state, freshState());
  cmd.setDeps({ rest: () => rest, meId: () => ME, now: () => 1000, decisions: () => memoryLog() });
  const preview = interaction({ step: 'role-definitions', roleId: MANAGER });
  await cmd.start(preview);
  assert.match(preview.said.at(-1)[1].content, /add Manage Server/);
  assert.equal(rest.writes.length, 0);
  await cmd.confirm(interaction({ customId: button(preview), roleId: OTHER }));
  assert.deepEqual(routes(rest), [`PATCH ${Routes.guildRole(GUILD_ID, MANAGER)}`]);
});

test('migration confirmation keeps the selected operation and refuses unsupported undo', async () => {
  const options = commands[0].toJSON().options;
  assert.deepEqual(options.find((o) => o.name === 'step').choices.map((c) => c.value), [
    'texts', 'onboarding', 'layout', 'seats', 'role-definitions', 'migration',
  ]);
  const g = guild();
  const rule = { id: OTHER, name: 'Test rule', exempt_roles: [MOD_TIERS.legacy] };
  g.automod = [rule];
  const rest = mockRest(g);
  Object.assign(core.state, freshState());
  cmd.setDeps({ rest: () => rest, meId: () => ME, now: () => 1000, decisions: () => memoryLog() });
  const migration = 'mod-tier-automod';
  const unselected = interaction({ step: 'migration' });
  await cmd.start(unselected);
  assert.match(unselected.said.at(-1)[1].content, /choose a configured migration/);
  const invalid = interaction({ step: 'migration', migration, undo: true });
  await cmd.start(invalid);
  assert.match(invalid.said.at(-1)[1].content, /no undo action/);
  const preview = interaction({ step: 'migration', migration });
  await cmd.start(preview);
  assert.match(preview.said.at(-1)[1].content, /step:migration migration:mod-tier-automod/);
  assert.equal(rest.writes.length, 0);
  await cmd.confirm(interaction({ customId: button(preview), migration: 'mod-tiers', undo: true }));
  assert.deepEqual(routes(rest), [`PATCH ${Routes.guildAutoModerationRule(GUILD_ID, OTHER)}`]);
  assert.deepEqual(rule.exempt_roles, Object.values(MOD_TIERS.roles).sort());
});
test('the command: plan first, only the caller confirms, a changed plan is refused, roles checked fresh, the lock, the audit lines', async () => {
  const logged = [];
  const origLog = console.log;
  console.log = (l) => logged.push(String(l));
  try {
    const g = guild();
    const rest = mockRest(g);
    const commandLog = memoryLog();
    Object.assign(core.state, freshState());
    cmd.setDeps({ rest: () => rest, meId: () => ME, now: () => 1000, decisions: () => commandLog });

    let i = interaction({ roles: [MANAGER], step: 'seats' });
    await cmd.start(i);
    assert.match(i.said[0][1].content, /Only 🏛️ Council may run step seats/);

    i = interaction({ step: 'seats' });
    await cmd.start(i);
    assert.match(i.said.at(-1)[1].content, /give 🏛️ Council to duckybertduck/);
    const id = button(i);
    assert.equal(rest.writes.length, 0, 'showing the plan writes nothing');
    assert.match(logged.at(-1), /^🛠️ \/kira-setup plan step=seats by=<@900000000000000002> plan=[0-9a-f]{12} creates=1 edits=0 deletes=0 result=shown$/);

    const other = interaction({ user: OTHER, customId: id });
    await cmd.confirm(other);
    assert.match(other.said[0][1].content, /Only the person/);

    // the server changes before the confirm: refused, the new plan shown, nothing written
    g.members.push({ user: { id: OTHER, username: 'someone' }, roles: [COUNCIL] });
    let c = interaction({ customId: id });
    await cmd.confirm(c);
    assert.match(c.said.at(-1)[1].content, /Nothing applied: the server or Kira's code changed[\s\S]*! someone holds 🏛️ Council/);
    assert.equal(rest.writes.length, 0);
    assert.match(logged.at(-1), /apply step=seats .* result=refused: plan changed/);
    assert.equal(cmd.busy.busy, null, 'the lock is released');
    g.members.pop();

    // while another step is being applied: refused
    i = interaction({ step: 'seats' });
    await cmd.start(i);
    const id2 = button(i);
    cmd.busy.take('someone else');
    c = interaction({ customId: id2 });
    await cmd.confirm(c);
    assert.match(c.said[0][1].content, /being applied right now/);
    cmd.busy.release();

    // the caller lost 🏛️ Council since: the fresh read refuses before any write
    i = interaction({ step: 'seats' });
    await cmd.start(i);
    g.callers[CALLER] = [MANAGER];
    c = interaction({ customId: button(i) }); // the interaction still carries the old roles
    await cmd.confirm(c);
    assert.match(c.said.at(-1)[1].content, /^Nothing applied: Only 🏛️ Council may run step seats/);
    assert.equal(rest.writes.length, 0);
    assert.match(logged.at(-1), /result=refused: Only 🏛️ Council/);
    g.callers[CALLER] = [COUNCIL];

    // a new plan, confirmed by its caller, applies
    i = interaction({ step: 'seats' });
    await cmd.start(i);
    c = interaction({ customId: button(i) });
    await cmd.confirm(c);
    assert.match(c.said.at(-1)[1].content, /\*\*Step seats applied\.\*\*\n✓ give 🏛️ Council to duckybertduck/);
    assert.deepEqual(routes(rest), [`PUT ${Routes.guildMemberRole(GUILD_ID, DUCKY, COUNCIL)}`]);
    assert.match(logged.at(-1), /apply step=seats .* creates=1 edits=0 deletes=0 result=ok \(1 done\)$/);

    // expired
    i = interaction({ step: 'role-definitions' });
    await cmd.start(i);
    const id4 = button(i);
    cmd.setDeps({ now: () => 1000 + kit.CONFIRM_MS });
    c = interaction({ customId: id4 });
    await cmd.confirm(c);
    assert.match(c.said[0][1].content, /expired/);

    // another server's button
    c = interaction({ customId: id4, guildId: '123456789012345678' });
    await cmd.confirm(c);
    assert.match(c.said[0][1].content, /Not in this server/);
  } finally {
    console.log = origLog;
    cmd.setDeps({ now: () => Date.now() });
  }
});

test('a long result comes whole as a file; the reply keeps the failure', () => {
  const out = { done: Array.from({ length: 80 }, (_, n) => `post message number ${n} in #somewhere: a long enough line`), failed: { line: 'pin x: pinned', error: 'DiscordAPIError status 403 code 50013: Missing Permissions' }, notDone: ['edit y'] };
  const r = cmd.applyReply('texts', out);
  assert.ok(r.content.length <= 2000);
  assert.match(r.content, /stopped at a failure[\s\S]*✗ pin x: pinned[\s\S]*80 done, 1 failed, 1 not done: the whole result is in the file/);
  const text = r.files[0].attachment.toString('utf8');
  assert.match(text, /✓ post message number 79/);
  assert.match(text, /… not done: edit y/);
  assert.deepEqual(cmd.applyReply('texts', { done: ['a'], failed: null, notDone: [] }).files, []);
});

test('importing setup.js runs nothing', async () => {
  const m = await import('../src/setup.js');
  assert.deepEqual(Object.keys(m), ['main']);
});

test('the store: /kira-setup takes setup\'s ids fresh from disk and its saves keep the ids it made', async () => {
  const store = await import('../src/store.js');
  const { writeFileSync } = await import('node:fs');
  const state = store.load();
  writeFileSync(process.env.KIRA_STATE, JSON.stringify({ ...state, channels: { fromCli: '1' } }));
  store.reloadSetup();
  assert.deepEqual(state.channels, { fromCli: '1' });
  state.channels.made = '2';
  store.save(); // an ordinary bot save takes setup's keys from disk…
  assert.equal(state.channels.made, undefined);
  state.channels.made = '2';
  store.save({ setup: true }); // …a /kira-setup save keeps its own
  assert.deepEqual(JSON.parse(readFileSync(process.env.KIRA_STATE, 'utf8')).channels, { fromCli: '1', made: '2' });
});

test('the audit goes to #staff-log only when it is in this server and Kira may post there, else #mod-log', async () => {
  const { SETUP_COMMAND } = await import('../src/config.js');
  const sent = [];
  const fake = (guildId, can) => ({ id: SETUP_COMMAND.staffLog, guildId, permissionsFor: () => ({ has: () => can }), send: async (m) => sent.push(m.content) });
  const origLog = console.log;
  console.log = () => {};
  core.client.user = { id: ME };
  delete core.state.channels.stafflog;
  try {
    core.client.channels.cache.set(SETUP_COMMAND.staffLog, fake('123456789012345678', true));
    assert.equal(await cmd.audit('line a'), 'modlog');
    core.client.channels.cache.set(SETUP_COMMAND.staffLog, fake(GUILD_ID, false));
    assert.equal(await cmd.audit('line b'), 'modlog');
    core.client.channels.cache.set(SETUP_COMMAND.staffLog, fake(GUILD_ID, true));
    assert.equal(await cmd.audit('line c'), 'stafflog');
    assert.deepEqual(sent, ['line c']);
  } finally {
    console.log = origLog;
    core.client.channels.cache.delete(SETUP_COMMAND.staffLog);
    core.client.user = null;
  }
});

test('a plan with nothing to do still shows its notes (a seat waiting for a verified login)', async () => {
  Object.assign(core.state, freshState({ work: {} }));
  delete core.state.council;
  delete core.state.seats;
  const g = guild();
  g.members = g.members.filter((m) => m.user.id !== DUCKY);
  cmd.setDeps({ rest: () => mockRest(g), meId: () => ME, decisions: () => memoryLog() });
  const origLog = console.log;
  console.log = () => {};
  try {
    const i = interaction({ step: 'seats' });
    await cmd.start(i);
    assert.match(i.said.at(-1)[1].content, /nothing to change\.\n! the council seat of GitHub NikitaMGrimm \(horizon#17573\) waits: no member has proved/);
    assert.deepEqual(i.said.at(-1)[1].components, []);
  } finally { console.log = origLog; }
});

// ── second review ──────────────────────────────────────────────────────────────
test('layout: a stale binding pointing at another key\'s pinned or kept channel is reported and written nothing', async () => {
  const modding = LAYOUT.flatMap((g) => g.channels).find((c) => c.key === 'modding');
  assert.ok(modding.id && modding.keep);
  const rest = mockRest(guild());
  const state = freshState({ channels: { ...BOUND, botcommands: modding.id } });
  const p = await plan('layout', ctxOf(rest, state));
  assert.ok(p.notes.includes('binding for botcommands points at modding; not changed'), p.notes.join('\n'));
  assert.ok(!p.ops.some((o) => o.id === modding.id || (o.body ?? []).some?.((x) => x.id === modding.id)), 'no op on #modding');
  await apply(p, ctxOf(rest, state));
  // (other topics may mention <#modding>: a mention, not a write to it)
  assert.ok(!rest.writes.some((w) => w.route === Routes.channel(modding.id) || (Array.isArray(w.body) && w.body.some((x) => x.id === modding.id))));
  assert.ok(!p.ops.some((o) => o.line.includes('#🤖・bot-commands') || o.line.includes('#🧩・modding')), 'nothing planned for bot-commands or modding');
  // two keys bound to one id in state: both are left alone
  const p2 = await plan('layout', ctxOf(mockRest(guild()), freshState({ channels: { ...BOUND, rules: BOUND.faq } })));
  assert.ok(p2.notes.includes('binding for rules points at faq; not changed') && p2.notes.includes('binding for faq points at rules; not changed'), p2.notes.join('\n'));
  assert.ok(!p2.ops.some((o) => o.id === BOUND.faq));
});

test('role-definitions: a stale binding pointing at another role (support → Horizon Team) is reported and written nothing', async () => {
  const g = guild();
  const team = GOVERNANCE.roles.team;
  g.roles.push({ id: team, name: '🌌 Horizon Team', color: 1, hoist: true, mentionable: false, permissions: '0', position: 60 });
  const roles = { ...freshState().roles, support: team };
  delete roles.team; // the team key has no stored id: protection follows the target id, from config
  const rest = mockRest(g);
  const p = await plan('role-definitions', ctxOf(rest, freshState({ roles })));
  assert.ok(p.notes.includes('binding for support points at team; not changed'), p.notes.join('\n'));
  assert.ok(!p.ops.some((o) => o.id === team));
  await apply(p, ctxOf(rest, freshState({ roles })));
  assert.ok(!rest.writes.some((w) => w.route.includes(team)));
});

test('texts: the old roles message is deleted only after a start post with working role buttons', async () => {
  const OLD = '555555555555555555';
  const setup = () => {
    const g = guild();
    g.messages[Routes.channelMessage(BOUND.welcome, OLD)] = { id: OLD, author: { id: ME }, content: 'Pick your roles', embeds: [], components: [] };
    return g;
  };
  // the start post is written in this apply, then the old message goes
  let g = setup();
  let state = freshState({ messages: { roles: OLD } });
  let rest = mockRest(g);
  let p = await plan('texts', ctxOf(rest, state));
  const del = p.ops.find((o) => o.do === 'deleteMessage');
  assert.equal(del.after, 'welcome');
  assert.ok(p.ops.findIndex((o) => o.key === 'welcome') < p.ops.indexOf(del));
  await apply(p, ctxOf(rest, state));
  assert.ok(rest.writes.some((w) => w.method === 'DELETE' && w.route === Routes.channelMessage(BOUND.welcome, OLD)));
  // …and not if that write did not happen in this apply
  rest = mockRest(setup());
  const out = await apply({ ops: [del] }, ctxOf(rest, freshState({ messages: { roles: OLD } })));
  assert.match(out.failed.error, /the welcome message was not written in this apply, so the old roles message stays/);
  assert.equal(rest.writes.length, 0);
  // the stored start post is not Kira's: no deletion, and a note says why
  g = setup();
  g.messages[Routes.channelMessage(BOUND.welcome, '666666666666666666')] = { id: '666666666666666666', author: { id: OTHER }, content: 'x', embeds: [], components: [] };
  p = await plan('texts', ctxOf(mockRest(g), freshState({ messages: { roles: OLD, welcome: '666666666666666666' } })));
  assert.ok(!p.ops.some((o) => o.do === 'deleteMessage'));
  assert.ok(p.notes.includes("the old roles message is kept: the start post is not Kira's or not bound, so nothing replaces its buttons"), p.notes.join('\n'));
  // the start post's buttons would not work (no ids for the roles): no deletion
  const noRoles = Object.fromEntries(Object.entries(freshState().roles).filter(([k]) => !ROLES.find((r) => r.key === k)?.self));
  p = await plan('texts', ctxOf(mockRest(setup()), freshState({ roles: noRoles, messages: { roles: OLD } })));
  assert.ok(!p.ops.some((o) => o.do === 'deleteMessage'));
  assert.ok(p.notes.includes('the old roles message is kept: the start post has no working role buttons'));
});

test('a failed read reaches the reply, audit and log without its URL or token', async () => {
  const rest = mockRest(guild());
  rest.get = async () => { throw apiError(); };
  await assert.rejects(plan('layout', ctxOf(rest, freshState())), (e) => {
    assert.equal(e.message, "could not read the server's channels (DiscordAPIError status 403 code 50013: Missing Permissions): nothing planned");
    return true;
  });
  const src = readFileSync(new URL('../src/setup-plan.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /\$\{e\.message\}|e\.message\b(?! \?\?)/, 'setup-plan.js builds a string from a raw error message');
});

test('a Discord write that worked and a save that failed: one done with the id written, one failed', async () => {
  const state = freshState();
  const rest = mockRest(guild());
  const failing = () => { throw new Error('EACCES: permission denied, rename state.json.tmp'); };
  const p = { ops: [{ line: 'create role 🧪 Horizon Tester', do: 'createRole', key: 'tester', body: {} }, { line: 'next', do: 'record', key: 'x', id: '1' }] };
  const out = await apply(p, ctxOf(rest, state, memoryLog(), failing));
  assert.deepEqual(out.done, ['create role 🧪 Horizon Tester: created role 600000000000000001']);
  assert.equal(out.failed.line, "create role 🧪 Horizon Tester: role 600000000000000001 saved in Kira's state as tester");
  assert.match(out.failed.error, /EACCES/);
  assert.deepEqual(out.notDone, ['next']);
  assert.equal(rest.writes.length, 1);
});

// ── seats: the decisions log first, no retry ───────────────────────────────────
const seatLine = 'give 🏛️ Council to duckybertduck (council seat, horizon#17573)';
test('seats: the decision is logged first, then the role, then the registry; the plan is one line', async () => {
  const state = freshState();
  const rest = mockRest(guild());
  const log = memoryLog();
  const p = await plan('seats', ctxOf(rest, state, log));
  assert.deepEqual(p.ops.map((o) => o.line), [seatLine]);
  assert.deepEqual(p.notes, []);
  assert.equal(p.deletes, 0);
  let logged = null;
  const watched = { ...log, file: log.file, all: log.all, append: (e) => { assert.equal(rest.writes.length, 0, 'logged before any Discord write'); logged = log.append(e); return logged; } };
  const out = await apply(p, ctxOf(rest, state, watched));
  assert.equal(out.failed, null);
  assert.equal(out.done[0], `${seatLine} (decision D1 logged: seat horizon#17573 to ${DUCKY}; role given; entered in the council registry)`);
  assert.deepEqual(routes(rest), [`PUT ${Routes.guildMemberRole(GUILD_ID, DUCKY, COUNCIL)}`]);
  const { type, of, member, login, action } = log.all()[0];
  assert.deepEqual({ type, of, member, login, action }, { type: 'council', of: SEAT.ref, member: DUCKY, login: 'NikitaMGrimm', action: 'add' });
  assert.deepEqual(JSON.parse(readFileSync(log.file, 'utf8')).decisions.map((d) => d.id), ['D1'], 'written to the file');
  assert.equal(state.council[DUCKY], 'NikitaMGrimm');
  assert.deepEqual(state.seats[SEAT.ref], { id: DUCKY, login: 'NikitaMGrimm', decision: 'D1', at: state.seats[SEAT.ref].at });
  // run again: in place, nothing to do or say
  const g2 = guild();
  g2.members.find((m) => m.user.id === DUCKY).roles.push(COUNCIL);
  const again = await plan('seats', ctxOf(mockRest(g2), state, log));
  assert.deepEqual([again.ops, again.notes], [[], []]);
});

test('seats: once the log has the seat, it is never granted again, to anyone: role failed, taken away, or state lost', async () => {
  const g = guild();
  g.members.push({ user: { id: SECOND, username: 'second' }, roles: [] });
  const entry = { id: 'D1', type: 'council', of: SEAT.ref, member: DUCKY, login: 'NikitaMGrimm', action: 'add', by: 'kira-setup', at: 1 };
  const note = `seat ${SEAT.ref} is in the decision history (D1, <@${DUCKY}>): /kira-setup never grants it again. Give 🏛️ Council by hand (Manage Roles), or add a new seat entry`;
  for (const work of [proved(DUCKY, 'NikitaMGrimm'), proved(SECOND, 'NikitaMGrimm')]) {
    for (const extra of [{}, { council: { ...GOVERNANCE.founding, [DUCKY]: 'NikitaMGrimm' } }]) {
      const p = await plan('seats', ctxOf(mockRest(g), freshState({ work, ...extra }), memoryLog([entry])));
      assert.deepEqual(p.ops, []);
      assert.deepEqual(p.notes, [note]);
    }
  }
});

test('seats: the role grant fails after the log entry: the report says the seat is used and the role is given by hand', async () => {
  const state = freshState();
  const rest = mockRest(guild(), { failAt: 0 });
  const log = memoryLog();
  const p = await plan('seats', ctxOf(rest, state, log));
  const out = await apply(p, ctxOf(rest, state, log));
  assert.deepEqual(out.done, [`${seatLine}: decision D1 logged: seat horizon#17573 to ${DUCKY}`]);
  assert.equal(out.failed.line, `${seatLine}: role given`);
  assert.equal(out.failed.error, `DiscordAPIError status 403 code 50013: Missing Permissions. Seat horizon#17573 is used (decision D1): /kira-setup never grants it again. Someone with Manage Roles gives 🏛️ Council to <@${DUCKY}> by hand, or a new seat entry is added`);
  assert.equal(state.council, undefined, 'no registry entry without the role');
  // a second run: no retry
  const again = await plan('seats', ctxOf(mockRest(guild()), state, log));
  assert.deepEqual(again.ops, []);
  assert.match(again.notes[0], /^seat horizon#17573 is in the decision history \(D1/);
});

test('seats on a host with no decisions log: its seat append makes it, as a first poll would; one that appears later is refused', async () => {
  const { unlinkSync } = await import('node:fs');
  const file = join(dirname(process.env.KIRA_STATE), `decisions-new-${++logs}.json`);
  assert.equal(existsSync(file), false);
  const log = openLog(file); // no file when Kira started
  const state = freshState();
  const rest = mockRest(guild());
  const p = await plan('seats', ctxOf(rest, state, log));
  assert.deepEqual(p.ops.map((o) => o.line), [seatLine]);
  assert.equal(existsSync(file), false, 'planning writes nothing');
  const out = await apply(p, ctxOf(rest, state, log));
  assert.equal(out.failed, null);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).decisions.map((d) => [d.id, d.type, d.member]), [['D1', 'council', DUCKY]]);
  assert.deepEqual(routes(rest), [`PUT ${Routes.guildMemberRole(GUILD_ID, DUCKY, COUNCIL)}`]);
  // a file that turns up after a start without one is not this process's: refused, untouched
  const other = join(dirname(process.env.KIRA_STATE), `decisions-new-${++logs}.json`);
  const late = openLog(other);
  writeFileSync(other, '{"decisions": []}');
  await assert.rejects(plan('seats', ctxOf(mockRest(guild()), freshState(), late)), /a decisions log appeared since Kira started/);
  assert.equal(readFileSync(other, 'utf8'), '{"decisions": []}');
  // and one made at plan time but gone before the write: nothing granted
  const third = join(dirname(process.env.KIRA_STATE), `decisions-new-${++logs}.json`);
  const log3 = openLog(third);
  const rest3 = mockRest(guild());
  const p3 = await plan('seats', ctxOf(rest3, freshState(), log3));
  writeFileSync(third, '{"decisions": []}');
  const out3 = await apply(p3, ctxOf(rest3, freshState(), log3));
  assert.match(out3.failed.error, /a decisions log appeared since Kira started/);
  assert.equal(rest3.writes.length, 0);
  unlinkSync(third);
});

test('seats: the log append fails: nothing granted', async () => {
  const state = freshState();
  const rest = mockRest(guild());
  const log = memoryLog();
  const p = await plan('seats', ctxOf(rest, state, log));
  const broken = { file: log.file, all: log.all, append: () => { throw new Error('ENOSPC: no space left on device'); } };
  const out = await apply(p, ctxOf(rest, state, broken));
  assert.deepEqual(out.done, []);
  assert.equal(out.failed.line, seatLine);
  assert.match(out.failed.error, /ENOSPC/);
  assert.doesNotMatch(out.failed.error, /used/);
  assert.equal(rest.writes.length, 0);
});

test('seats refuses when the decision history is not readable, and never creates or rewrites it', async () => {
  const { unlinkSync } = await import('node:fs');
  const cases = [
    ['gone after it existed', (f) => unlinkSync(f), /the decisions log is gone since Kira last wrote it/],
    ['not JSON', (f) => writeFileSync(f, '{"decisions": ['), /not valid JSON/],
    ['no list', (f) => writeFileSync(f, '{}'), /no decisions list/],
    ['a bad entry', (f) => writeFileSync(f, JSON.stringify({ decisions: [{ id: 'D2', type: 'poll', at: 1 }] })), /entry 1 is not a valid decision/],
    ['changed since start', (f) => writeFileSync(f, JSON.stringify({ decisions: [{ id: 'D1', type: 'poll', at: 1 }] })), /changed on disk since Kira last read or wrote it/],
  ];
  for (const [name, spoil, why] of cases) {
    const log = memoryLog();
    spoil(log.file);
    const before = existsSync(log.file) ? readFileSync(log.file, 'utf8') : null;
    await assert.rejects(plan('seats', ctxOf(mockRest(guild()), freshState(), log)), (e) => {
      assert.match(e.message, /^decision history is not readable \(.*\); nothing granted$/, name);
      assert.match(e.message, why, name);
      return true;
    });
    assert.equal(existsSync(log.file) ? readFileSync(log.file, 'utf8') : null, before, `${name}: the file is untouched`);
  }
  // and at apply time: the log spoiled between the plan and the write
  const log = memoryLog();
  const rest = mockRest(guild());
  const p = await plan('seats', ctxOf(rest, freshState(), log));
  writeFileSync(log.file, '{');
  const out = await apply(p, ctxOf(rest, freshState(), log));
  assert.match(out.failed.error, /not valid JSON/);
  assert.equal(rest.writes.length, 0);
  assert.equal(readFileSync(log.file, 'utf8'), '{');
});

test('seats: preflight refuses when Kira\'s highest role is not above Council', async () => {
  const g = guild();
  g.roles.find((r) => r.id === KIRA_ROLE).position = 80; // Council is 90
  await assert.rejects(plan('seats', ctxOf(mockRest(g), freshState(), memoryLog())), /Kira's highest role is not above 🏛️ Council; nothing granted/);
});

test('seats is grant only: a holder the lists do not name, a registry that replaced the founders: notes, never a removal', async () => {
  const g = guild();
  g.members.push({ user: { id: OTHER, username: 'someone' }, roles: [COUNCIL, PROOFREADER.id] });
  const state = freshState({ council: { [FOUNDERS[0]]: 'ludovic111' } });
  const rest = mockRest(g);
  const log = memoryLog();
  const p = await plan('seats', ctxOf(rest, state, log));
  assert.deepEqual(p.ops.map((o) => o.line), [seatLine]);
  assert.equal(p.deletes, 0);
  for (const id of [...FOUNDERS.slice(1), OTHER]) {
    const who = g.members.find((m) => m.user.id === id).user.username;
    assert.ok(p.notes.includes(`${who} holds 🏛️ Council but is not in the council registry: not changed by this command`), who);
  }
  assert.doesNotMatch(kit.planText(p), /remove|DELETIONS/);
  await apply(p, ctxOf(rest, state, log));
  assert.ok(!rest.writes.some((w) => w.method === 'DELETE'));
});

test('seats: the login under another Discord id in the council list stops the grant', async () => {
  const g = guild();
  g.members.push({ user: { id: SECOND, username: 'second' }, roles: [] });
  const p = await plan('seats', ctxOf(mockRest(g), freshState({ council: { ...GOVERNANCE.founding, [DUCKY]: 'NikitaMGrimm' }, work: proved(SECOND, 'NikitaMGrimm') }), memoryLog()));
  assert.ok(!p.ops.some((o) => o.member === SECOND));
  assert.ok(p.notes.includes(`seat ${SEAT.ref}: GitHub NikitaMGrimm is already on the council as <@${DUCKY}>; not given to <@${SECOND}>`), p.notes.join('\n'));
});

test('a seat needs the owner\'s own proof: a mod-verified or config login waits, and the reply says so', async () => {
  const work = { links: {}, verified: {} };
  contributorKit.markVerified(work, DUCKY, 'NikitaMGrimm'); // by a mod
  assert.equal(work.proof[DUCKY], 'mod');
  assert.equal(contributorKit.selfProved(work, DUCKY), false);
  const g = guild();
  const p = await plan('seats', ctxOf(mockRest(g), freshState({ work }), memoryLog()));
  assert.deepEqual(p.ops, []);
  assert.match(p.notes[0], /^the council seat of GitHub NikitaMGrimm \(horizon#17573\) waits: that login was verified by a mod or set in config, not proved by its owner/);
  contributorKit.markVerified(work, DUCKY, 'NikitaMGrimm', { by: 'code' });
  assert.equal(contributorKit.selfProved(work, DUCKY), true);
  assert.equal((await plan('seats', ctxOf(mockRest(g), freshState({ work }), memoryLog()))).ops.length, 1);
  contributorKit.markVerified(work, SECOND, 'NikitaMGrimm'); // a moved link loses the proof
  assert.equal(contributorKit.selfProved(work, DUCKY), false);
  const src = readFileSync(new URL('../src/features/contributors.js', import.meta.url), 'utf8');
  assert.equal(src.match(/markVerified\(work, id, login, \{ by: 'code', githubId: identity\?\.id, nodeId: identity\?\.nodeId \}\)/g)?.length, 1);
  assert.match(src, /async function verifyByHand[\s\S]*?kit\.markVerified\(work, target\.id, login, \{ githubId: identity\.id, nodeId: identity\.nodeId \}\);/);
  const none = await plan('seats', ctxOf(mockRest(g), freshState({ work: {} }), memoryLog()));
  assert.match(none.notes[0], /waits: no member has proved that GitHub login/);
});

test('seats: a seat holder who has the role already: logged and entered, no Discord write', async () => {
  const g = guild();
  g.members.find((m) => m.user.id === DUCKY).roles.push(COUNCIL);
  const state = freshState();
  const rest = mockRest(g);
  const log = memoryLog();
  const p = await plan('seats', ctxOf(rest, state, log));
  assert.deepEqual(p.ops.map((o) => o.line), ['log seat horizon#17573 for duckybertduck (GitHub NikitaMGrimm) and enter them in the council registry; they hold 🏛️ Council already']);
  await apply(p, ctxOf(rest, state, log));
  assert.equal(rest.writes.length, 0);
  assert.equal(log.all().length, 1);
  assert.equal(state.council[DUCKY], 'NikitaMGrimm');
});

// ── third review ───────────────────────────────────────────────────────────────
test('texts: the start post and the old roles message being one message: never deleted', async () => {
  const SAME = '777777777777777777';
  const g = guild();
  g.messages[Routes.channelMessage(BOUND.welcome, SAME)] = { id: SAME, author: { id: ME }, content: 'old', embeds: [], components: [] };
  const state = freshState({ messages: { welcome: SAME, roles: SAME } });
  const rest = mockRest(g);
  const p = await plan('texts', ctxOf(rest, state));
  assert.ok(!p.ops.some((o) => o.do === 'deleteMessage'));
  assert.ok(p.notes.includes('the old roles message is the start post itself (the same message): not deleted'), p.notes.join('\n'));
  await apply(p, ctxOf(rest, state));
  assert.ok(!rest.writes.some((w) => w.method === 'DELETE'));
  // at apply time too: the replacement must be another message
  for (const op of [{ after: null, replacement: SAME }, { after: 'welcome', replacement: null }]) {
    const r = mockRest(g);
    const made = { line: 'delete the old roles message', do: 'deleteMessage', channel: BOUND.welcome, id: SAME, ...op };
    const ops = op.after ? [{ line: 'edit welcome', do: 'editMessage', key: 'welcome', channel: BOUND.welcome, id: SAME, body: {} }, made] : [made];
    const out = await apply({ ops }, ctxOf(r, freshState({ messages: { roles: SAME } })));
    assert.match(out.failed.error, /the old roles message is the start post itself, so it stays/);
    assert.ok(!r.writes.some((w) => w.method === 'DELETE'));
  }
});

test('texts: a channel or forum found by name only gets no post and no guideline change', async () => {
  const pinned = new Set(LAYOUT.flatMap((g) => g.channels.map((c) => c.id)).filter(Boolean));
  const rest = mockRest(guild());
  const state = freshState({ channels: {} });
  const p = await plan('texts', ctxOf(rest, state));
  assert.ok(p.notes.includes('#📜・rules found by name, not adopted; not changed (no rules)'), p.notes.join('\n'));
  assert.ok(p.notes.some((n) => /found by name, not adopted; not changed \(no post guidelines or guide\)$/.test(n)));
  await apply(p, ctxOf(rest, state));
  for (const w of rest.writes) {
    const ch = w.route.match(/^\/channels\/(\d+)/)?.[1];
    assert.ok(pinned.has(ch), `writes to ${w.route}, a channel bound by name only`);
  }
});

test('texts: a copy of Kira\'s message without a stored id is not adopted, and no second copy is posted', async () => {
  const { WELCOME } = await import('../src/config.js');
  const g = guild();
  g.messages[Routes.channelMessages(BOUND.welcome)] = [{ id: '888888888888888888', author: { id: ME }, content: '', embeds: [{ title: WELCOME.title }], components: [] }];
  const rest = mockRest(g);
  const p = await plan('texts', ctxOf(rest, freshState()));
  assert.ok(p.notes.includes(`Kira's welcome message found in <#${BOUND.welcome}> without a stored id: not adopted; not changed, nothing posted`), p.notes.join('\n'));
  assert.ok(!p.ops.some((o) => o.key === 'welcome' || o.channel === BOUND.welcome && o.do === 'post'));
});

test('a role id another key names stops layout, onboarding and seats: no overwrite or grant goes to the wrong role', async () => {
  const roles = (extra) => ({ ...freshState().roles, ...extra });
  await assert.rejects(plan('layout', ctxOf(mockRest(guild()), freshState({ roles: roles({ mod: GOVERNANCE.roles.team }) }))), /binding for role mod points at team: the layout/);
  await assert.rejects(plan('onboarding', ctxOf(mockRest(guild()), freshState({ roles: roles({ modder: COUNCIL }) }))), /binding for role modder points at council: the Onboarding not planned/);
  await assert.rejects(plan('seats', ctxOf(mockRest(guild()), freshState({ roles: roles({ council: roleId('juniormod') }) }), memoryLog())), /binding for role council points at juniormod: seats not planned/);
});

// ── fourth review ──────────────────────────────────────────────────────────────
test('the normal sequence on one log: a poll, its outcome, a council change, then the seat', async () => {
  const log = memoryLog();
  log.append({ type: 'poll', poll: 'P1', kind: 'member-add', result: { passed: true } }, 1); // what /poll writes on close
  log.append({ type: 'council', of: 'D1', member: CALLER, action: 'add' }, 2); // the registry change it applied
  log.append({ type: 'applied', of: 'D1', member: CALLER, role: 'council', action: 'add', ok: true, error: null }, 3);
  const state = freshState({ council: { ...GOVERNANCE.founding, [CALLER]: '' } });
  const g = guild();
  g.members.push({ user: { id: CALLER, username: 'caller' }, roles: [COUNCIL] });
  const rest = mockRest(g);
  const p = await plan('seats', ctxOf(rest, state, log));
  assert.deepEqual(p.ops.map((o) => o.line), [seatLine]);
  const out = await apply(p, ctxOf(rest, state, log));
  assert.equal(out.failed, null);
  assert.deepEqual(JSON.parse(readFileSync(log.file, 'utf8')).decisions.map((d) => `${d.id} ${d.type}`), ['D1 poll', 'D2 council', 'D3 applied', 'D4 council']);
  assert.equal(log.append({ type: 'poll', poll: 'P2' }, 5).id, 'D5', 'the next poll appends after the seat');
});

test('a registry give checks the history again right before its write', async () => {
  const g = guild();
  g.members.find((m) => m.user.id === FOUNDERS[0]).roles = []; // a founder without the role: a registry give
  const state = freshState({ work: {} });
  // the plan sees a clean history…
  let log = memoryLog();
  let rest = mockRest(g);
  let p = await plan('seats', ctxOf(rest, state, log));
  assert.deepEqual(p.ops.map((o) => o.do), ['giveRole']);
  // …then the history names that member as seated by this command
  log.append({ type: 'council', of: 'horizon#1', member: FOUNDERS[0], login: 'x', action: 'add', by: 'kira-setup' }, 1);
  let out = await apply(p, ctxOf(rest, state, log));
  assert.match(out.failed.error, /the decision history names <@\d+> as seated by this command \(D1, seat horizon#1\): not given again/);
  assert.equal(rest.writes.length, 0);
  // …or can no longer be read
  log = memoryLog();
  rest = mockRest(g);
  p = await plan('seats', ctxOf(rest, state, log));
  writeFileSync(log.file, '{');
  out = await apply(p, ctxOf(rest, state, log));
  assert.match(out.failed.error, /not valid JSON/);
  assert.equal(rest.writes.length, 0);
});

test('the seat\'s binding is checked again with the append: a link that moved since the plan writes nothing', async () => {
  const g = guild();
  g.members.push({ user: { id: SECOND, username: 'second' }, roles: [] });
  const state = freshState();
  const log = memoryLog();
  const rest = mockRest(g);
  const p = await plan('seats', ctxOf(rest, state, log));
  assert.deepEqual(p.ops.map((o) => o.line), [seatLine]);
  for (const work of [proved(SECOND, 'NikitaMGrimm'), {}, { ...proved(DUCKY, 'NikitaMGrimm'), proof: { [DUCKY]: 'mod' } }]) {
    state.work = work; // moved, gone, or now only a mod's word
    const out = await apply(p, ctxOf(rest, state, log));
    assert.match(out.failed.error, /the seat's binding changed since the plan \(GitHub NikitaMGrimm is now proved by .+, not <@900000000000000004>\): nothing written; run \/kira-setup step:seats again/);
    assert.deepEqual(log.all(), []);
    assert.equal(rest.writes.length, 0);
  }
  // another id took the login on the council meanwhile
  state.work = proved(DUCKY, 'NikitaMGrimm');
  state.council = { ...GOVERNANCE.founding, [SECOND]: 'NikitaMGrimm' };
  const out = await apply(p, ctxOf(rest, state, log));
  assert.match(out.failed.error, /binding changed since the plan \(GitHub NikitaMGrimm is on the council as <@900000000000000005>\)/);
  assert.deepEqual(log.all(), []);
});

test('a seat Kira\'s state records as given is used too: a state moved to a host without its log grants nothing again', async () => {
  const g = guild();
  g.members.push({ user: { id: SECOND, username: 'second' }, roles: [] });
  const given = { 'horizon#17573': { id: DUCKY, login: 'NikitaMGrimm', decision: 'D1', at: '2026-11-22T00:00:00.000Z' } };
  // the old host's state, a new host with no decisions log, the login now proved by a second account
  const state = freshState({ seats: given, work: proved(SECOND, 'NikitaMGrimm') });
  const p = await plan('seats', ctxOf(mockRest(g), state, memoryLog()));
  assert.ok(!p.ops.some((o) => o.do === 'seat' || o.member === SECOND), JSON.stringify(p.ops));
  assert.ok(p.notes.includes(`seat horizon#17573 is recorded as given in Kira's state (D1, <@${DUCKY}>): /kira-setup never grants it again. Give 🏛️ Council by hand (Manage Roles), or add a new seat entry`), p.notes.join('\n'));
  // and at the write: recorded between the plan and the confirm
  const fresh = freshState();
  const rest = mockRest(guild());
  const log = memoryLog();
  const p2 = await plan('seats', ctxOf(rest, fresh, log));
  assert.deepEqual(p2.ops.map((o) => o.line), [seatLine]);
  fresh.seats = given;
  const out = await apply(p2, ctxOf(rest, fresh, log));
  assert.equal(out.failed.error, "Error: seat horizon#17573 is recorded as given in Kira's state already (D1); nothing granted");
  assert.equal(rest.writes.length, 0);
  assert.deepEqual(log.all(), []);
});

test('a layout plan that deletes a channel is confirmed by the owner alone, through the real handlers', async () => {
  const { OWNER_ID } = await import('../src/config.js');
  const VOICE = '1559251825683730614';
  const run = async (user) => {
    const g = guild();
    g.callers[user] = [MANAGER]; // 🔧 Server Manager may run the layout step
    const rest = mockRest(g);
    Object.assign(core.state, freshState());
    cmd.setDeps({ rest: () => rest, meId: () => ME, now: () => 1000, decisions: () => memoryLog() });
    const i = interaction({ user, roles: [MANAGER], step: 'layout' });
    await cmd.start(i);
    return { i, rest };
  };
  // a Server Manager who is not the owner: the plan is shown with the delete, but no Confirm button
  let { i, rest } = await run(CALLER);
  assert.match(i.said.at(-1)[1].content, /only the owner can confirm/);
  assert.deepEqual(i.said.at(-1)[1].components, []);
  // a confirmation forged for them (same plan, their own nonce) is refused before any write
  const nonce = cmd.pending.put({ user: CALLER, step: 'layout', selection: {}, hash: (await plan('layout', ctxOf(rest, core.state))).hash, now: 1000 });
  const c = interaction({ user: CALLER, roles: [MANAGER], customId: `kira-setup:ok:${nonce}` });
  await cmd.confirm(c);
  assert.match(c.said.at(-1)[1].content, /^Nothing applied: This plan deletes a channel: only the owner/);
  assert.equal(rest.writes.length, 0);
  // the owner confirms: the channel is deleted
  ({ i, rest } = await run(OWNER_ID));
  const ok = interaction({ user: OWNER_ID, roles: [MANAGER], customId: button(i) });
  await cmd.confirm(ok);
  assert.ok(rest.writes.some((w) => w.method === 'DELETE' && w.route === Routes.channel(VOICE)), ok.said.at(-1)[1].content);
  // bound in Kira's state by setup or by name: not planned
  for (const key of ['channels', 'ownChannels']) {
    const g = guild(), r = mockRest(g);
    Object.assign(core.state, freshState());
    core.state[key] = { ...(core.state[key] ?? {}), someKey: VOICE };
    const p = await plan('layout', ctxOf(r, core.state));
    assert.ok(!p.ops.some((o) => o.do === 'deleteChannel'), `${key}: bound`);
    delete core.state[key].someKey;
  }
});

test('a refreshed plan that gains a channel delete shows a non-owner no Confirm button', async () => {
  const VOICE = '1559251825683730614';
  const at = live.findIndex((c) => c.id === VOICE);
  const [voice] = live.splice(at, 1); // the channel is gone when the plan is first shown
  try {
    const g = guild();
    g.callers[CALLER] = [MANAGER];
    const rest = mockRest(g);
    Object.assign(core.state, freshState());
    cmd.setDeps({ rest: () => rest, meId: () => ME, now: () => 1000, decisions: () => memoryLog() });
    // the server changes: the channel is back, so the plan now deletes it
    live.splice(at, 0, voice);
    const nonce = cmd.pending.put({ user: CALLER, step: 'layout', selection: {}, hash: 'stale-plan-hash', now: 1000 });
    const c = interaction({ user: CALLER, roles: [MANAGER], customId: `kira-setup:ok:${nonce}` });
    await cmd.confirm(c);
    const out = c.said.at(-1)[1];
    assert.match(out.content, /Nothing applied: the server or Kira's code changed/);
    assert.match(out.content, /only the owner can confirm/);
    assert.deepEqual(out.components, [], 'no Confirm button for a non-owner');
    assert.equal(rest.writes.length, 0);
  } finally {
    if (!live.some((c) => c.id === VOICE)) live.splice(at, 0, voice);
  }
});

test('#💚・sponsors synced to Start here between plan and apply: the apply refuses to write the category', async () => {
  const START = '1559242374948061214', SPONSORS = '1564991842863419537';
  const category = live.find((c) => c.id === START), sponsors = live.find((c) => c.id === SPONSORS);
  const saved = [category.permission_overwrites, sponsors.permission_overwrites];
  try {
    category.permission_overwrites = [{ id: GUILD_ID, type: 0, allow: '1024', deny: '0' }];
    sponsors.permission_overwrites = [];
    const rest = mockRest(guild());
    Object.assign(core.state, freshState());
    core.state.channels['cat:start'] = START;
    // the plan as it was made (the category's overwrites to be replaced); the channel is synced to the category only now
    const patch = { line: 'category Start here: permission overwrites differ', kind: 'edit', do: 'patch', id: START, body: { permission_overwrites: [] } };
    sponsors.permission_overwrites = structuredClone(category.permission_overwrites);
    const out = await apply({ ops: [patch] }, ctxOf(rest, core.state));
    assert.match(out.failed?.error ?? '', /kept and synced/);
    assert.ok(!rest.writes.some((w) => w.route === Routes.channel(START)), 'Start here is not patched');
  } finally {
    [category.permission_overwrites, sponsors.permission_overwrites] = saved;
  }
});
