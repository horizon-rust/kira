// /kira-setup (src/features/setupcmd.js, setup-plan.js, setup-command-kit.js): who may run which step, the one-use
// confirmation, the lock, the audit line, and that each step writes only its own things, on a mock REST.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Routes } from 'discord.js';

process.env.KIRA_STATE = join(mkdtempSync(join(tmpdir(), 'kira-setupcmd-')), 'state.json');
const { GUILD_ID, GOVERNANCE, AGE, ROLES, RETIRED_ROLES } = await import('../src/config.js');
const kit = await import('../src/setup-command-kit.js');
const { plan, apply, STEPS, planHash } = await import('../src/setup-plan.js');
const core = await import('../src/core.js');
const { _test: cmd } = await import('../src/features/setupcmd.js');

const COUNCIL = GOVERNANCE.roles.council, MANAGER = AGE.extraRoles.servermanager;
const ME = '900000000000000001', CALLER = '900000000000000002', OTHER = '900000000000000003';
const DUCKY = '900000000000000004';
const live = JSON.parse(readFileSync(new URL('./fixtures/live-channels-2026-11-22-v3.json', import.meta.url), 'utf8'));
const FOUNDERS = Object.keys(GOVERNANCE.founding);

// ── a mock guild behind a REST that records every write ─────────────────────────
const PROOFREADER = { id: '1574141586739175787', name: '✍️ Proofreader', color: 1, hoist: false, mentionable: false, permissions: '0' };
const RETIRED = { id: '800000000000000099', name: '🎤 Rapper', color: 0, hoist: false, mentionable: false, permissions: '0' };
function guild() {
  const roles = [
    { id: COUNCIL, name: '🏛️ Council', color: 0, hoist: true, mentionable: false, permissions: '0' },
    PROOFREADER, RETIRED,
    // ROLES as they are, so role-definitions has nothing to do but the one drift below
    ...ROLES.filter((r) => !r.managed).map((r, i) => ({ id: String(700000000000000000n + BigInt(i)), name: r.name, color: r.color, hoist: !!r.hoist, mentionable: !!r.mentionable, permissions: String((r.permissions ?? []).length ? permBits(r.permissions) : 0n) })),
  ];
  roles.find((r) => r.name === ROLES.find((x) => x.key === 'tester').name).color = 123; // one drift: tester's colour
  const members = [
    ...FOUNDERS.map((id) => ({ user: { id, username: GOVERNANCE.founding[id] }, roles: [COUNCIL] })),
    { user: { id: DUCKY, username: 'duckybertduck' }, roles: [MANAGER] },
    { user: { id: CALLER, username: 'caller' }, roles: [PROOFREADER.id] },
    { user: { id: ME, username: 'Kira', bot: true }, roles: [COUNCIL] },
  ];
  return { roles, members, onboarding: { enabled: false, mode: 0, default_channel_ids: [], prompts: [] } };
}
import { PermissionsBitField } from 'discord.js';
const permBits = (names) => new PermissionsBitField(names.map((p) => PermissionsBitField.Flags[p])).bitfield;

function mockRest(g, { failAt = -1 } = {}) {
  const writes = [];
  const gone = () => Object.assign(new Error('Unknown Message'), { code: 10008 });
  const get = async (route) => {
    const path = route.split('?')[0];
    if (path === Routes.guildChannels(GUILD_ID)) return live;
    if (path === Routes.guild(GUILD_ID)) return { id: GUILD_ID, premium_tier: 0 };
    if (path === Routes.guildRoles(GUILD_ID)) return g.roles;
    if (path === Routes.guildMembers(GUILD_ID)) return g.members;
    if (path === Routes.guildOnboarding(GUILD_ID)) return g.onboarding;
    if (path === Routes.guildActiveThreads(GUILD_ID)) return { threads: [] };
    if (/\/threads\/archived\/public$/.test(path)) return { threads: [] };
    if (/\/messages$/.test(path)) return [];
    throw gone();
  };
  const write = (method) => async (route, opts = {}) => {
    if (writes.length === failAt) throw new Error('Missing Permissions');
    writes.push({ method, route, body: opts.body });
    return { id: String(600000000000000000n + BigInt(writes.length)) };
  };
  return { get, post: write('POST'), patch: write('PATCH'), put: write('PUT'), delete: write('DELETE'), writes };
}
function ctxOf(rest, state) {
  return { rest, guildId: GUILD_ID, meId: ME, ownerId: '1', state, save: () => {}, log: { log() {} } };
}
const freshState = (extra = {}) => ({
  channels: {}, messages: {}, ownRoles: {},
  roles: { ...Object.fromEntries(['modder', 'horizon', 'releases', 'mod'].map((k, i) => [k, String(500000000000000000n + BigInt(i))])), rapper: RETIRED.id }, // a retired role's id still in state
  work: { links: { [DUCKY]: 'NikitaMGrimm' }, verified: { [DUCKY]: 'nikitamgrimm' } },
  ...extra,
});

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
  for (const step of ['seats', 'role-definitions']) assert.match(g(step, [MANAGER]), /Only 🏛️ Council may run/, step);
  assert.match(g('roles', [COUNCIL]), /Unknown step/);
  // ids from setup's state win over config, as elsewhere in Kira
  assert.equal(kit.roleIds({ roles: { council: '42' } }).council, '42');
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
    const p = await plan(step, ctxOf(rest, state));
    assert.equal(rest.writes.length, 0, `${step}: planning writes nothing`);
    const out = await apply(p, ctxOf(rest, state));
    assert.equal(out.failed, null, `${step}: ${out.failed?.error}`);
    seen[step] = rest.writes;
    for (const w of rest.writes) {
      assert.ok(!(w.method === 'DELETE' && w.route.startsWith(`/guilds/${GUILD_ID}/roles`)), `${step} deletes a role`);
      assert.ok(!w.route.includes(PROOFREADER.id) && !w.route.includes(RETIRED.id), `${step} touches a role outside ROLES: ${w.route}`);
    }
  }
  for (const step of ['texts', 'onboarding', 'layout']) assert.ok(!seen[step].some((w) => isRoleRoute(w.route)), `${step} writes a role`);
  assert.ok(seen.texts.length > 0 && seen.texts.every((w) => w.route.startsWith('/channels/')), 'texts: messages, pins, threads, forum posts only');
  assert.deepEqual(seen.onboarding.map((w) => `${w.method} ${w.route}`), [`PUT ${Routes.guildOnboarding(GUILD_ID)}`]);
  assert.ok(seen.layout.length > 0 && seen.layout.every((w) => w.route.startsWith('/channels/') || w.route === Routes.guildChannels(GUILD_ID)), 'layout: channels only');
  assert.deepEqual(seen.seats.map((w) => `${w.method} ${w.route}`), [`PUT ${Routes.guildMemberRole(GUILD_ID, DUCKY, COUNCIL)}`]);
  const tester = guild().roles.find((r) => r.color === 123).id;
  assert.deepEqual(seen['role-definitions'].map((w) => `${w.method} ${w.route}`), [`PATCH ${Routes.guildRole(GUILD_ID, tester)}`]);
  assert.deepEqual(seen['role-definitions'][0].body, { color: ROLES.find((r) => r.key === 'tester').color });
});

test('role-definitions: drift reads live → ROLES; a retired role and a hand-made one are left alone', async () => {
  const g = guild();
  const p = await plan('role-definitions', ctxOf(mockRest(g), freshState()));
  assert.deepEqual(p.ops.map((o) => o.line), [`colour of role ${ROLES.find((r) => r.key === 'tester').name}: 123 → ${ROLES.find((r) => r.key === 'tester').color}`]);
  assert.ok(RETIRED_ROLES.includes('rapper'));
  // two live roles of one ROLES name, neither stored: it can't tell which is Kira's
  g.roles.push({ ...g.roles.find((r) => r.color === 123), id: '700000000000009999' });
  await assert.rejects(plan('role-definitions', ctxOf(mockRest(g), freshState())), /two roles are named/);
});

test('seats: one give for the recorded seat, then the registry; plain plan lines', async () => {
  const state = freshState();
  const rest = mockRest(guild());
  const p = await plan('seats', ctxOf(rest, state));
  assert.deepEqual(p.ops.map((o) => o.line), [
    'give 🏛️ Council to duckybertduck (council seat, horizon#17573)',
  ]);
  assert.deepEqual(p.notes, []);
  assert.equal(p.deletes, 0);
  await apply(p, ctxOf(rest, state));
  assert.equal(state.council[DUCKY], 'NikitaMGrimm');
  assert.deepEqual(Object.keys(state.council).sort(), [...FOUNDERS, DUCKY].sort());
  // run again: nothing left to do
  const g2 = guild();
  g2.members.find((m) => m.user.id === DUCKY).roles.push(COUNCIL);
  assert.deepEqual((await plan('seats', ctxOf(mockRest(g2), state))).ops, []);
});

test('seats: removals are listed under their own heading; never a role but Council; waits for a verified login', async () => {
  const g = guild();
  g.members.push({ user: { id: OTHER, username: 'someone' }, roles: [COUNCIL, PROOFREADER.id] });
  const state = freshState({ work: {} });
  const rest = mockRest(g);
  const p = await plan('seats', ctxOf(rest, state));
  assert.deepEqual(p.ops.map((o) => o.line), ['remove 🏛️ Council from someone (not in the council registry)']);
  assert.match(p.notes[0], /council seat of GitHub NikitaMGrimm \(horizon#17573\) waits/);
  const text = kit.planText(p);
  assert.match(text, /\*\*⚠️ REMOVALS \(1\): confirming also does these\*\*\n− remove 🏛️ Council from someone/);
  await apply(p, ctxOf(rest, state));
  assert.deepEqual(rest.writes.map((w) => `${w.method} ${w.route}`), [`DELETE ${Routes.guildMemberRole(GUILD_ID, OTHER, COUNCIL)}`]);
  assert.equal(state.council, undefined, 'no registry change without a seat');
});

test('a failure midway reports what was done and what was not, and nothing is retried', async () => {
  const g = guild();
  g.roles.find((r) => r.name === ROLES.find((x) => x.key === 'sponsor').name).hoist = false;
  const rest = mockRest(g, { failAt: 1 });
  const state = freshState();
  const p = await plan('role-definitions', ctxOf(rest, state));
  assert.equal(p.ops.length, 2);
  const out = await apply(p, ctxOf(rest, state));
  assert.deepEqual(out.done, [p.ops[0].line]);
  assert.deepEqual(out.failed, { line: p.ops[1].line, error: 'Missing Permissions' });
  assert.deepEqual(out.notDone, []);
  assert.equal(rest.writes.length, 1);
});

test('the plan hash covers every line and write', () => {
  const a = planHash('seats', [{ line: 'x', fp: { a: 1 } }]);
  assert.notEqual(a, planHash('seats', [{ line: 'x', fp: { a: 2 } }]));
  assert.notEqual(a, planHash('layout', [{ line: 'x', fp: { a: 1 } }]));
});

// ── the command ────────────────────────────────────────────────────────────────
function interaction({ user = CALLER, roles = [COUNCIL], guildId = GUILD_ID, step, customId } = {}) {
  const said = [];
  return {
    said, user: { id: user }, guildId, customId, member: { roles },
    options: { getString: () => step },
    reply: async (m) => said.push(['reply', m]), deferReply: async () => said.push(['defer']),
    editReply: async (m) => said.push(['edit', m]), update: async (m) => said.push(['update', m]),
  };
}
test('the command: plan first, only the caller confirms, a changed plan is refused, the lock, the audit lines', async () => {
  const logged = [];
  const origLog = console.log;
  console.log = (l) => logged.push(String(l));
  try {
    let g = guild();
    let rest = mockRest(g);
    Object.assign(core.state, freshState());
    cmd.setDeps({ rest: () => rest, meId: () => ME, now: () => 1000 });

    let i = interaction({ roles: [MANAGER], step: 'seats' });
    await cmd.start(i);
    assert.match(i.said[0][1].content, /Only 🏛️ Council may run step seats/);

    i = interaction({ step: 'seats' });
    await cmd.start(i);
    const shown = i.said.at(-1)[1];
    assert.match(shown.content, /give 🏛️ Council to duckybertduck/);
    const id = shown.components[0].components[0].data.custom_id;
    assert.equal(rest.writes.length, 0, 'showing the plan writes nothing');
    assert.match(logged.at(-1), /^🛠️ \/kira-setup plan step=seats by=<@900000000000000002> plan=[0-9a-f]{12} creates=1 edits=0 deletes=0 result=shown$/);

    const other = interaction({ user: OTHER, customId: id });
    await cmd.confirm(other);
    assert.match(other.said[0][1].content, /Only the person/);

    // the server changes before the confirm: refused, the new plan shown, nothing written
    g.members.push({ user: { id: OTHER, username: 'someone' }, roles: [COUNCIL] });
    let c = interaction({ customId: id });
    await cmd.confirm(c);
    assert.match(c.said.at(-1)[1].content, /Nothing applied: the server or Kira's code changed[\s\S]*REMOVALS \(1\)/);
    assert.equal(rest.writes.length, 0);
    assert.match(logged.at(-1), /apply step=seats .* result=refused: plan changed/);
    assert.equal(cmd.busy.busy, null, 'the lock is released');

    // while another step is being applied: refused
    g.members.pop();
    i = interaction({ step: 'seats' });
    await cmd.start(i);
    const id2 = i.said.at(-1)[1].components[0].components[0].data.custom_id;
    cmd.busy.take('someone else');
    c = interaction({ customId: id2 });
    await cmd.confirm(c);
    assert.match(c.said[0][1].content, /being applied right now/);
    cmd.busy.release();

    // that confirmation was used up; a new plan, confirmed by its caller, applies
    i = interaction({ step: 'seats' });
    await cmd.start(i);
    const id3 = i.said.at(-1)[1].components[0].components[0].data.custom_id;
    c = interaction({ customId: id3 });
    await cmd.confirm(c);
    assert.match(c.said.at(-1)[1].content, /\*\*Step seats applied\.\*\*\n✓ give 🏛️ Council to duckybertduck/);
    assert.deepEqual(rest.writes.map((w) => w.method + ' ' + w.route), [`PUT ${Routes.guildMemberRole(GUILD_ID, DUCKY, COUNCIL)}`]);
    assert.match(logged.at(-1), /apply step=seats .* creates=1 edits=0 deletes=0 result=ok \(1 done\)$/);

    // expired
    cmd.setDeps({ now: () => 1000 });
    i = interaction({ step: 'role-definitions' });
    await cmd.start(i);
    const id4 = i.said.at(-1)[1].components[0].components[0].data.custom_id;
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

test('seats refuses an empty registry or a plan that leaves nobody on the council; a seat already holding it is only entered', async () => {
  await assert.rejects(plan('seats', ctxOf(mockRest(guild()), freshState({ council: {} }))), /registry is empty/);
  const g = guild();
  g.members.push({ user: { id: OTHER, username: 'someone' }, roles: [COUNCIL] });
  g.members = g.members.filter((m) => !FOUNDERS.includes(m.user.id)); // the founders left the server
  await assert.rejects(plan('seats', ctxOf(mockRest(g), freshState({ work: {} }))), /leave nobody holding/);
  const g2 = guild();
  g2.members.find((m) => m.user.id === DUCKY).roles.push(COUNCIL);
  const state = freshState();
  const rest = mockRest(g2);
  const p = await plan('seats', ctxOf(rest, state));
  assert.deepEqual(p.ops.map((o) => o.line), ['enter duckybertduck (GitHub NikitaMGrimm) in the council registry (horizon#17573)']);
  await apply(p, ctxOf(rest, state));
  assert.equal(rest.writes.length, 0);
  assert.equal(state.council[DUCKY], 'NikitaMGrimm');
});

test('a plan with nothing to do still shows its notes (a seat waiting for a verified login)', async () => {
  Object.assign(core.state, freshState({ work: {}, council: undefined }));
  delete core.state.council;
  const g = guild();
  g.members = g.members.filter((m) => m.user.id !== DUCKY);
  cmd.setDeps({ rest: () => mockRest(g), meId: () => ME });
  const origLog = console.log;
  console.log = () => {};
  try {
    const i = interaction({ step: 'seats' });
    await cmd.start(i);
    assert.match(i.said.at(-1)[1].content, /nothing to change\.\n! the council seat of GitHub NikitaMGrimm \(horizon#17573\) waits: no member has verified/);
    assert.deepEqual(i.said.at(-1)[1].components, []);
  } finally { console.log = origLog; }
});
