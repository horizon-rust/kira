// The moderator tiers (owner, 2026-11-23): 🛡️ Mod, 🛡️ Senior Mod and 🛡️ Chief of Mods replace the retired
// 🛡️ Mod. Pinned ids, the junior-only refusals, /kira-setup step:migration migration:mod-tiers and its undo, the retired binding's removal.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PermissionFlagsBits as P, PermissionsBitField, Routes } from 'discord.js';

const dir = mkdtempSync(join(tmpdir(), 'kira-modtiers-'));
process.env.KIRA_STATE = join(dir, 'state.json');
// A state written before 2026-11-23: it still binds the retired role.
writeFileSync(process.env.KIRA_STATE, JSON.stringify({ roles: { mod: '1559242168864997537', team: '1564768999655481485' } }));

const { HORIZON_GUILD_ID, MOD_TIERS, GOVERNANCE, ELECTIONS, UNMANAGED_CHANNEL_IDS, ARCHIVE_CATEGORY_ID, AGE, TEAMS, ORG } = await import('../src/config.js');
const kit = await import('../src/mod-tiers-kit.js');
const store = await import('../src/store.js');
const { plan, apply, STEPS } = await import('../src/setup-plan.js');
const { WHO } = await import('../src/setup-command-kit.js');
const { decideRefusal, MC_OPS } = await import('../src/modcase-kit.js');
const { _test: modcases } = await import('../src/features/modcases.js');

const LEGACY = MOD_TIERS.legacy;
const { juniormod: JMOD, seniormod: SMOD, chiefmod: CHIEF } = MOD_TIERS.roles;
const TEAM = GOVERNANCE.roles.team, COUNCIL = GOVERNANCE.roles.council;
const G = HORIZON_GUILD_ID;
const bits = (...flags) => String(flags.reduce((a, f) => a | f, 0n));
const ow = (id, allow = '0', deny = '0', type = 0) => ({ id, type, allow, deny });

test('the tiers are bound by their pinned ids on Horizon\'s server; setup\'s state cannot point them elsewhere; never the retired role', () => {
  assert.deepEqual(MOD_TIERS.roles, { juniormod: '1574263454804746270', seniormod: '1574263940219928696', chiefmod: '1566825954792181864' });
  assert.equal(LEGACY, '1559242168864997537');
  assert.deepEqual(kit.tierIds({ juniormod: '1', seniormod: LEGACY, mod: LEGACY }, G), MOD_TIERS.roles);
  // a copy of Kira: setup's state, but the retired id is never a tier
  assert.deepEqual(kit.tierIds({ juniormod: '1', seniormod: LEGACY }, '42'), { juniormod: '1', seniormod: null, chiefmod: null });
  for (const ids of [GOVERNANCE.roles, ORG.roles]) assert.ok(!Object.values(ids).includes(LEGACY), 'no config names the retired role');
  assert.ok(!TEAMS.staffRoles.includes(LEGACY) && !TEAMS.staffRoles.includes(JMOD), '/team: Senior Mods, the Chief and the server owner');
  for (const k of ['juniormod', 'seniormod', 'chiefmod']) assert.ok(AGE.roles.includes(k), `${k} needs the 18+ declaration`);
});

test('the retired binding is dropped when Kira reads, reloads and saves her state; nothing else in it changes', () => {
  const s = store.load();
  assert.equal(s.roles.mod, undefined);
  assert.equal(s.roles.team, '1564768999655481485');
  store.reloadSetup();
  assert.equal(s.roles.mod, undefined, 'a reload from disk drops it again');
  store.save();
  assert.equal(JSON.parse(readFileSync(process.env.KIRA_STATE, 'utf8')).roles.mod, undefined, 'and the file loses it');
});

test('review 1: the senior gate is positive by role; the retired role, the first rank and a Discord permission never pass it', async () => {
  const { isSeniorStaff, isStaff } = await import('../src/core.js');
  const OWNER = (await import('../src/config.js')).OWNER_ID;
  const m = (roles, perms = [], { guild = G, id = '5' } = {}) => ({ id, guild: { id: guild }, roles: { cache: new Map(roles.map((r) => [r, {}])) }, permissions: new PermissionsBitField(perms) });
  const junior = [P.ManageMessages, P.ModerateMembers, P.ManageThreads, P.ViewAuditLog];
  const legacyPerms = [...junior, P.KickMembers, P.BanMembers, P.ManageChannels, P.ManageRoles];
  const opts = { roles: {}, guildId: G, ownerId: OWNER };
  // during the coexistence, and after the retired role is removed
  assert.equal(kit.isSenior(m([LEGACY], legacyPerms), opts), false, 'the retired role alone, with every permission it had');
  assert.equal(kit.isSenior(m([JMOD, LEGACY], legacyPerms), opts), false, 'a Mod who still holds the retired role (and its Ban Members)');
  assert.equal(kit.isSenior(m([JMOD], junior), opts), false, 'a Mod after the retired role is gone');
  assert.equal(kit.isSenior(m([JMOD], [...junior, P.BanMembers, P.Administrator]), opts), false, 'Ban Members or Administrator from anywhere else');
  // a higher role, alone or with the first rank or the retired one
  for (const r of [SMOD, CHIEF, TEAM, COUNCIL]) {
    assert.equal(kit.isSenior(m([r]), opts), true, r);
    assert.equal(kit.isSenior(m([JMOD, LEGACY, r], junior), opts), true, `${r} with the Mod and the retired role`);
  }
  assert.equal(kit.isSenior(m([], [], { id: OWNER }), opts), true, 'the configured owner');
  // on another server: nothing, whatever the roles
  for (const r of [SMOD, CHIEF, TEAM, COUNCIL]) assert.equal(kit.isSenior(m([r], legacyPerms, { guild: '999' }), opts), false, `${r} elsewhere`);
  assert.equal(kit.isSenior(m([], [], { id: OWNER, guild: '999' }), opts), false, 'the owner elsewhere');
  assert.equal(kit.isSenior(m([SMOD], [], { guild: null }), opts), false, 'no server at all');
  // a copy of Kira: setup's state; never the retired id, even if the state names it
  const copy = { roles: { seniormod: '11', team: LEGACY }, guildId: '42' };
  assert.equal(kit.isSenior(m(['11'], [], { guild: '42' }), copy), true);
  assert.equal(kit.isSenior(m([LEGACY], [], { guild: '42' }), copy), false);
  // core: staff (Manage Messages) and senior by role, both
  assert.equal(isSeniorStaff(m([SMOD], junior)), true);
  assert.equal(isSeniorStaff(m([SMOD], [])), false, 'a Senior Mod role without Manage Messages is not staff');
  for (const roles of [[LEGACY], [JMOD, LEGACY], [JMOD]]) assert.equal(isSeniorStaff(m(roles, legacyPerms)), false, String(roles));
  assert.equal(isStaff(m([JMOD], junior)), true, 'a Mod keeps the day-to-day');
});

test('appeals: a Mod decides the appeals of timeouts only', () => {
  const c = (action) => ({ n: 1, action, by: 'x' });
  assert.equal(decideRefusal(c('timeout'), 'me', { isMod: true, junior: true }), null);
  for (const a of ['quarantine', 'ban', 'kick']) assert.match(decideRefusal(c(a), 'me', { isMod: true, junior: true }), /timeout appeals only/, a);
  for (const a of ['timeout', 'quarantine', 'ban']) assert.equal(decideRefusal(c(a), 'me', { isMod: true }), null, a);
});

test('appeal decisions require the Discord permission for their effect and are bound to the stored thread', () => {
  const mod = (roles, permissions, user = 'decider') => ({
    guildId: G, channelId: 'thread', user: { id: user },
    member: { id: user, guild: { id: G }, permissions: new PermissionsBitField(P.ManageMessages), roles: { cache: new Map(roles.map((r) => [r, {}])) } },
    memberPermissions: new PermissionsBitField(permissions),
  });
  const a = { threadId: 'thread', status: 'open' };
  const c = (action) => ({ n: 1, action, by: 'someone-else' });
  const refusal = modcases.decisionRefusal;
  for (const decision of ['lift', 'shorten']) {
    assert.match(refusal(mod([SMOD], P.ManageMessages), a, c('ban'), decision), /Ban Members/);
    assert.equal(refusal(mod([SMOD], P.BanMembers), a, c('ban'), decision), null);
    assert.match(refusal(mod([JMOD], P.ManageMessages), a, c('timeout'), decision), /Timeout Members/);
    assert.equal(refusal(mod([JMOD], P.ModerateMembers), a, c('timeout'), decision), null);
    assert.match(refusal(mod([SMOD], P.ManageMessages), a, c('quarantine'), decision), /Timeout Members/);
    assert.equal(refusal(mod([], 0n, MC_OPS[0]), a, c('mcban'), decision), null);
  }
  assert.match(refusal(mod([SMOD], P.ManageMessages), a, c('quarantine'), 'ban'), /Ban Members/);
  assert.match(refusal(mod([JMOD], P.BanMembers), a, c('quarantine'), 'ban'), /timeout appeals only/);
  assert.equal(refusal(mod([SMOD], 0n), a, c('ban'), 'uphold'), null);
  const senior = mod([SMOD], P.BanMembers);
  assert.match(refusal(senior, {}, c('ban'), 'lift'), /appeal's own thread/);
  assert.match(refusal({ ...senior, channelId: 'other' }, a, c('ban'), 'lift'), /appeal's own thread/);
  assert.match(refusal({ ...senior, guildId: 'other' }, a, c('ban'), 'lift'), /appeal's own thread/);
});

// ── /kira-setup step:migration migration:mod-tiers ─────────────────────────────────────────────────
const VIEW_SEND = bits(P.ViewChannel, P.SendMessages);
const live = () => [
  // the staff category and a staff channel: everyone hidden, the old role sees and writes
  { id: '901', name: 'Staff', type: 4, position: 0, permission_overwrites: [ow(G, '0', bits(P.ViewChannel)), ow(LEGACY, VIEW_SEND), ow(TEAM, VIEW_SEND)] },
  { id: '902', name: 'mod-chat', type: 0, parent_id: '901', position: 1, permission_overwrites: [ow(G, '0', bits(P.ViewChannel)), ow(LEGACY, VIEW_SEND), ow(TEAM, VIEW_SEND)] },
  // a read-only channel where the old role could post
  { id: '903', name: 'server-chat', type: 0, position: 2, permission_overwrites: [ow(G, '0', bits(P.SendMessages)), ow(LEGACY, bits(P.SendMessages))] },
  // a language chat (hand-made, not in LAYOUT): the old role sees it
  { id: '904', name: 'deutsch', type: 0, position: 3, permission_overwrites: [ow(G, '0', bits(P.ViewChannel)), ow(LEGACY, bits(P.ViewChannel)), ow('777', bits(P.ViewChannel))] },
  // never touched: #council, #horizon-team, the retired Team-only channels and a channel only the Team sees
  { id: GOVERNANCE.channels.council, name: 'council', type: 0, position: 4, permission_overwrites: [ow(G, '0', bits(P.ViewChannel)), ow(LEGACY, VIEW_SEND), ow(COUNCIL, VIEW_SEND)] },
  { id: ELECTIONS.channels.team, name: 'horizon-team', type: 0, position: 5, permission_overwrites: [ow(LEGACY, bits(P.ViewChannel))] },
  { id: ARCHIVE_CATEGORY_ID, name: 'Archive', type: 4, position: 6, permission_overwrites: [ow(LEGACY, bits(P.ViewChannel))] },
  { id: '905', name: 'in-archive', type: 0, parent_id: ARCHIVE_CATEGORY_ID, position: 7, permission_overwrites: [ow(LEGACY, bits(P.ViewChannel))] },
  { id: GOVERNANCE.channels.polls, name: 'council-votes', type: 0, position: 7, permission_overwrites: [ow(LEGACY, bits(P.ViewChannel))] },
  { id: [...UNMANAGED_CHANNEL_IDS][0], name: 'horizon-chat', type: 0, position: 7, permission_overwrites: [ow(LEGACY, bits(P.ViewChannel))] },
  { id: '906', name: 'team-only', type: 0, position: 8, permission_overwrites: [ow(G, '0', bits(P.ViewChannel)), ow(TEAM, bits(P.ViewChannel)), ow(LEGACY, '0', bits(P.SendMessages))] },
  // an old grant beyond any tier: Manage Webhooks; and a tier that already has its own, different overwrite
  { id: '907', name: 'hooks', type: 0, position: 9, permission_overwrites: [ow(LEGACY, bits(P.ViewChannel, P.ManageWebhooks))] },
  { id: '908', name: 'pinned-by-hand', type: 0, position: 10, permission_overwrites: [ow(LEGACY, bits(P.ViewChannel)), ow(SMOD, '0', bits(P.ViewChannel))] },
  // no overwrite for the old role, not read-only: nothing
  { id: '909', name: 'general', type: 0, position: 11, permission_overwrites: [ow(G, '0', bits(P.EmbedLinks))] },
  // public read-only without the old role: a Senior Mod and the Chief get posting, the Mod nothing
  { id: '910', name: 'announcements', type: 5, position: 12, permission_overwrites: [ow(G, '0', bits(P.SendMessages))] },
  // Read-only stage and a voice channel with a legacy overwrite. Neither gets tier writes.
  { id: '911', name: 'stage', type: 13, position: 13, permission_overwrites: [ow(G, '0', bits(P.SendMessages))] },
  { id: '917', name: 'voice', type: 2, position: 13, permission_overwrites: [ow(LEGACY, bits(P.ViewChannel, P.Connect))] },
  // a category whose channel the Team is granted (private): the category and that channel are left alone
  { id: '912', name: 'Mixed', type: 4, position: 14, permission_overwrites: [ow(LEGACY, bits(P.ViewChannel))] },
  { id: '913', name: 'team-room', type: 0, parent_id: '912', position: 15, permission_overwrites: [ow(G, '0', bits(P.ViewChannel)), ow(TEAM, bits(P.ViewChannel)), ow(LEGACY, bits(P.ViewChannel))] },
  // #appeal, read-only by mistake: no posting exception there
  { id: '914', name: 'appeal', type: 0, position: 16, permission_overwrites: [ow(G, '0', bits(P.SendMessages))] },
  // a Senior Mod's posting already there by hand (the same): only the Chief's is written
  { id: '915', name: 'rules', type: 0, position: 17, permission_overwrites: [ow(G, '0', bits(P.SendMessages)), ow(SMOD, bits(P.SendMessages, P.SendMessagesInThreads))] },
  // a language chat as LAYOUT makes it: hidden, its language role and the Team see it: the language's room, copied
  { id: '916', name: 'nederlands', type: 0, position: 18, permission_overwrites: [ow(G, '0', bits(P.ViewChannel)), ow('888', bits(P.ViewChannel)), ow(TEAM, bits(P.ViewChannel)), ow(LEGACY, bits(P.ViewChannel))] },
];

// A server over REST: the channels, @everyone with View Channel, PUT and DELETE of one overwrite. `fail`: an error the
// next PUT or DELETE throws (before or after it changed the channel).
function mockRest(channels, { everyoneView = true } = {}) {
  const writes = [];
  const byId = (id) => channels.find((c) => c.id === id);
  const rest = {
    writes, fail: null,
    get: async (route) => {
      if (route === Routes.guildChannels(G)) return structuredClone(channels);
      if (route === Routes.guildRoles(G)) return [{ id: G, permissions: everyoneView ? bits(P.ViewChannel, P.SendMessages) : '0' }];
      throw Object.assign(new Error('Unknown'), { code: 10003 });
    },
    put: async (route, { body }) => {
      const f = rest.fail; rest.fail = null;
      if (f && !f.after) throw f.error;
      writes.push({ method: 'PUT', route, body, record: structuredClone(rest.state?.modTiers?.records ?? {}) });
      const [, ch, role] = route.match(/^\/channels\/(\d+)\/permissions\/(\d+)$/);
      const c = byId(ch);
      c.permission_overwrites = [...c.permission_overwrites.filter((o) => o.id !== role), { id: role, type: 0, allow: body.allow, deny: body.deny }];
      if (f) throw f.error;
    },
    delete: async (route) => {
      const f = rest.fail; rest.fail = null;
      if (f && !f.after) throw f.error;
      writes.push({ method: 'DELETE', route, record: structuredClone(rest.state?.modTiers?.records ?? {}) });
      const [, ch, role] = route.match(/^\/channels\/(\d+)\/permissions\/(\d+)$/);
      const c = byId(ch);
      c.permission_overwrites = c.permission_overwrites.filter((o) => o.id !== role);
      if (f) throw f.error;
    },
    post: async () => { throw new Error('no POST in this step'); },
    patch: async () => { throw new Error('no PATCH in this step'); },
  };
  return rest;
}
const ctxOf = (rest, state, save = () => {}) => { rest.state = state; return { rest, guildId: G, meId: '1', ownerId: '2', state, save, log: { log() {} }, decisions: null }; };
const freshState = () => ({ roles: { team: TEAM }, channels: { 'cat:staff': '901', modchat: '902', appeal: '914' }, messages: {} });
const planModMigration = (ctx) => plan('migration', ctx, { migration: 'mod-tiers' });
const planModUndo = (ctx) => plan('migration', ctx, { migration: 'mod-tiers', undo: true });
const planAutomodMigration = (ctx) => plan('migration', ctx, { migration: 'mod-tier-automod' });
const timeout = () => Object.assign(new Error('timed out'), { name: 'AbortError' });
const http = (status) => Object.assign(new Error(`HTTP ${status}`), { status });

test('role definitions and migrations are the council\'s alone', () => {
  for (const s of ['role-definitions', 'migration']) { assert.ok(STEPS.includes(s)); assert.deepEqual(WHO[s], ['council'], s); }
});

test('mod-tiers: the old role\'s overwrites go to the tiers, one overwrite per write; Mod no posting where members can\'t; Senior and Chief post in public read-only channels; protected rooms are notes', async () => {
  const channels = live();
  const p = await planModMigration(ctxOf(mockRest(channels), freshState()));
  const by = Object.fromEntries(p.ops.map((o) => [`${o.channel}:${o.tier}`, o.body]));
  // the staff category and channel (hidden, the Team sees them too: staff rooms): all three tiers get exactly the old role's
  for (const ch of ['901', '902']) for (const t of ['juniormod', 'seniormod', 'chiefmod']) assert.deepEqual(by[`${ch}:${t}`], { type: 0, allow: VIEW_SEND, deny: '0' }, `${ch} ${t}`);
  // read-only: no posting for Mod (nothing left to write), Senior and Chief post and post in threads
  const SENIOR_SEND = { type: 0, allow: bits(P.SendMessages, P.SendMessagesInThreads), deny: '0' };
  assert.equal(by['903:juniormod'], undefined);
  for (const t of ['seniormod', 'chiefmod']) assert.deepEqual(by[`903:${t}`], SENIOR_SEND);
  assert.ok(p.notes.some((n) => /server-chat.*Mod does not get posting/.test(n)));
  // review 4: a public read-only channel without the old role: Senior and Chief, never the Mod, never View
  for (const t of ['seniormod', 'chiefmod']) assert.deepEqual(by[`910:${t}`], SENIOR_SEND, t);
  assert.equal(by['910:juniormod'], undefined);
  assert.deepEqual(p.ops.filter((o) => o.channel === '915').map((o) => o.tier), ['chiefmod'], "a Senior Mod's own overwrite stays as it is");
  // a hidden language chat outside LAYOUT: all three see it, exactly as the old role did; nothing more in a private room
  for (const t of ['juniormod', 'seniormod', 'chiefmod']) assert.deepEqual(by[`904:${t}`], { type: 0, allow: bits(P.ViewChannel), deny: '0' }, t);
  for (const t of ['juniormod', 'seniormod', 'chiefmod']) assert.deepEqual(by[`916:${t}`], { type: 0, allow: bits(P.ViewChannel), deny: '0' }, `a language chat the Team also sees: ${t}`);
  // review 2: nothing on the excluded channels, a Team-granted room, the category it is in, the beyond-tier grant,
  // a stage, #appeal, or over a tier's own overwrite
  for (const ch of [GOVERNANCE.channels.council, GOVERNANCE.channels.polls, ELECTIONS.channels.team, ARCHIVE_CATEGORY_ID, ...UNMANAGED_CHANNEL_IDS, '905', '906', '907', '909', '911', '912', '913', '914', '917']) assert.ok(!p.ops.some((o) => o.channel === ch), ch);
  assert.ok(!p.ops.some((o) => o.channel === '908' && o.tier === 'seniormod'));
  assert.ok(p.ops.some((o) => o.channel === '908' && o.tier === 'juniormod'), 'the other tiers on that channel still get theirs');
  for (const re of [/council .*left alone/, /horizon-team.*left alone/, /in-archive.*left alone/, /team-only.*only the Team or the council see it/,
    /category Mixed.*team-room.*in it is protected/, /hooks.*ManageWebhooks/, /pinned-by-hand.*seniormod already has an overwrite/, /stage.*voice or stage channel/, /appeal.*a person decides/]) assert.ok(p.notes.some((n) => re.test(n)), String(re));
  // every write: one tier's own overwrite, never the old role, @everyone or anyone else, and never View for a new room
  assert.ok(p.ops.every((o) => o.do === 'tierOverwrite' && [JMOD, SMOD, CHIEF].includes(o.role)));
  assert.ok(p.ops.filter((o) => !o.expect.legacy).every((o) => o.body.allow === SENIOR_SEND.allow && o.tier !== 'juniormod'));
  // no View for @everyone on the server: nothing is public, no posting exceptions
  const closed = await planModMigration(ctxOf(mockRest(live(), { everyoneView: false }), freshState()));
  assert.ok(!closed.ops.some((o) => ['910', '915'].includes(o.channel)));
  assert.ok(closed.notes.some((n) => /no channel counts as public/.test(n)));
});

test('review 2: every write is planned again from the live server first; a changed source, a new protection or an overwrite that appeared refuses it', async () => {
  const get = (chs, id) => chs.find((c) => c.id === id);
  for (const [name, target, change] of [
    ["the old role's overwrite changed", '902', (chs) => { get(chs, '902').permission_overwrites.find((o) => o.id === LEGACY).allow = bits(P.ViewChannel); }],
    ['a private channel only the Team sees moved into the category', '901', (chs) => { get(chs, '906').parent_id = '901'; }],
    ['the channel moved into the Archive', '902', (chs) => { get(chs, '902').parent_id = ARCHIVE_CATEGORY_ID; }],
    ['the channel is #horizon-team now (setup bound it)', '904', (chs, state) => { state.channels.horizonteam = '904'; }],
    ['someone gave the tier an identical overwrite', '902', (chs) => { get(chs, '902').permission_overwrites.push(ow(JMOD, VIEW_SEND)); }],
  ]) {
    const channels = live();
    const rest = mockRest(channels);
    const state = freshState();
    const p = await planModMigration(ctxOf(rest, state));
    p.ops = p.ops.filter((o) => o.channel === target);
    assert.ok(p.ops.length, name);
    change(channels, state);
    const out = await apply(p, ctxOf(rest, state));
    assert.match(out.failed?.error ?? '', /not in a fresh plan any more/, name);
    assert.equal(rest.writes.length, 0, `${name}: nothing written`);
    assert.deepEqual(state.modTiers?.records ?? {}, {}, `${name}: nothing recorded`);
    assert.ok(!get(channels, target).permission_overwrites.some((o) => o.id === SMOD), `${name}: no tier added`);
  }
});

test('review 3: the record is saved as pending before each PUT and as written after it; an unsure write stays pending and the undo leaves it', async () => {
  const channels = live();
  const rest = mockRest(channels);
  const state = freshState();
  const saves = [];
  const save = () => { saves.push(structuredClone(state.modTiers?.records ?? {})); };
  const p = await planModMigration(ctxOf(rest, state, save));
  const first = p.ops[0], key = kit.recordKey(first.channel, first.role);
  // the intent is on disk before the PUT
  const one = { ...p, ops: [first] };
  assert.equal((await apply(one, ctxOf(rest, state, save))).failed, null);
  assert.equal(rest.writes[0].record[key].status, 'pending', 'pending when the PUT went out');
  assert.equal(saves[0][key].status, 'pending');
  assert.equal(state.modTiers.records[key].status, 'written');
  // a save that fails before the PUT: no PUT
  const second = { ...p, ops: [p.ops[1]] };
  const out = await apply(second, ctxOf(rest, state, () => { throw new Error('disk full'); }));
  assert.match(out.failed.error, /disk full/);
  assert.equal(rest.writes.length, 1, 'nothing written without the record');
  assert.deepEqual(Object.keys(state.modTiers.records), [key], 'and the unsaved record is not left in memory either');
  // A final 403 can follow a retried request. Leave the intent even when the live overwrite is absent.
  rest.fail = { error: http(403) };
  assert.match((await apply(second, ctxOf(rest, state))).failed.error, /403/);
  const k2 = kit.recordKey(p.ops[1].channel, p.ops[1].role);
  assert.equal(state.modTiers.records[k2].status, 'pending');
  const retry = await planModMigration(ctxOf(rest, state));
  assert.ok(!retry.ops.some((o) => kit.recordKey(o.channel, o.role) === k2));
  assert.match((await apply(second, ctxOf(rest, state))).failed.error, /fresh plan/);
  assert.equal(rest.writes.length, 1);
  // a timeout after Discord wrote it: the record stays pending; the undo removes nothing for it
  const third = { ...p, ops: [p.ops[2]] }, k3 = kit.recordKey(p.ops[2].channel, p.ops[2].role);
  rest.fail = { error: timeout(), after: true };
  assert.match((await apply(third, ctxOf(rest, state))).failed.error, /timed out/);
  assert.equal(state.modTiers.records[k3].status, 'pending');
  assert.ok(channels.find((c) => c.id === p.ops[2].channel).permission_overwrites.some((o) => o.id === p.ops[2].role), 'it did land');
  const u = await planModUndo(ctxOf(rest, state));
  assert.deepEqual(u.ops.map((o) => kit.recordKey(o.channel, o.role)), [key], 'only the one recorded as written');
  assert.ok(u.notes.some((n) => n.includes(`channel ${p.ops[2].channel}, role ${p.ops[2].role}: the write was interrupted`)));
  assert.ok((await planModMigration(ctxOf(rest, state))).notes.some((n) => n.includes(`role ${p.ops[2].role}: the write was interrupted`)), 'shown in the forward plan too');
  rest.fail = { error: timeout(), after: true };
  assert.match((await apply(u, ctxOf(rest, state))).failed.error, /timed out/);
  assert.equal(state.modTiers.records[key].status, 'removing');
  const afterUndo = await planModMigration(ctxOf(rest, state));
  assert.ok(!afterUndo.ops.some((o) => kit.recordKey(o.channel, o.role) === key));
  assert.ok(afterUndo.ops.some((o) => o.channel === '910'), 'other pairs remain actionable');
  assert.equal((await planModUndo(ctxOf(rest, state))).ops.length, 0);
});

test('review 3: the undo removes only what Kira recorded as written and still finds exactly so; never somebody else\'s identical overwrite', async () => {
  const channels = live();
  const rest = mockRest(channels);
  const state = freshState();
  const p = await planModMigration(ctxOf(rest, state));
  // somebody else gives a tier on #deutsch the same overwrite the plan would: the plan no longer has it, nothing recorded
  const theirs = ow(SMOD, bits(P.ViewChannel));
  channels.find((c) => c.id === '904').permission_overwrites.push(theirs);
  const fresh = await planModMigration(ctxOf(rest, state));
  assert.ok(!fresh.ops.some((o) => o.channel === '904' && o.tier === 'seniormod'), 'not adopted');
  const out = await apply(fresh, ctxOf(rest, state));
  assert.equal(out.failed, null, JSON.stringify(out.failed));
  assert.ok(rest.writes.every((w) => w.method === 'PUT' && /\/permissions\/(1574263454804746270|1574263940219928696|1566825954792181864)$/.test(w.route)));
  assert.equal(Object.keys(state.modTiers.records).length, rest.writes.length);
  assert.ok(Object.values(state.modTiers.records).every((r) => r.status === 'written'));
  for (const c of channels) assert.equal(c.permission_overwrites.filter((o) => o.id === LEGACY).length, live().find((x) => x.id === c.id).permission_overwrites.filter((o) => o.id === LEGACY).length, `the old role's overwrite on ${c.name} stays`);
  assert.equal((await planModMigration(ctxOf(rest, state))).ops.length, 0, 'nothing left to do');
  // a tier overwrite changed by hand; and the staff category became protected (a Council grant on a private channel in it)
  channels.find((c) => c.id === '903').permission_overwrites.find((o) => o.id === SMOD).allow = bits(P.SendMessages);
  const de = channels.find((c) => c.id === '904');
  de.parent_id = '901';
  de.permission_overwrites = de.permission_overwrites.filter((o) => o.id !== '777');
  de.permission_overwrites.push(ow(COUNCIL, bits(P.ViewChannel)));
  const u = await planModUndo(ctxOf(rest, state));
  assert.ok(u.notes.some((n) => /server-chat.*changed since Kira wrote it/.test(n)));
  assert.ok(u.notes.some((n) => /category Staff.*left alone.*deutsch.*in it is protected/.test(n)));
  assert.ok(u.ops.every((o) => o.kind === 'delete' && o.do === 'dropTierOverwrite' && !['901', '904'].includes(o.channel)));
  assert.ok(!u.ops.some((o) => o.channel === '903' && o.role === SMOD));
  const before = rest.writes.length;
  assert.equal((await apply(u, ctxOf(rest, state))).failed, null);
  assert.ok(rest.writes.slice(before).every((w) => w.method === 'DELETE' && w.record[kit.recordKey(w.route.split('/')[2], w.route.split('/')[4])].status === 'removing'), 'marked as being removed before each DELETE');
  assert.ok(channels.find((c) => c.id === '904').permission_overwrites.includes(theirs), "somebody else's stays");
  assert.ok(channels.find((c) => c.id === '903').permission_overwrites.some((o) => o.id === SMOD), 'the hand-changed one stays');
  assert.ok(state.modTiers.records[`903:${SMOD}`] && state.modTiers.records[`901:${JMOD}`], 'and their records');
  // a removal interrupted after Discord did it: the record says removing, and nothing acts on it again
  const left = Object.keys(state.modTiers.records).find((k) => k.startsWith('902:'));
  assert.equal(left, undefined, 'the staff channel was undone (it is not protected itself)');
});

test('parent writes and undo preserve an interrupted pair on a synced child', async () => {
  const channels = live();
  const [category, synced] = channels;
  category.permission_overwrites = category.permission_overwrites.filter((o) => o.id !== G);
  synced.permission_overwrites = [...category.permission_overwrites].reverse();
  synced.permission_overwrites.push(ow(G)); // an empty @everyone overwrite still syncs
  const state = freshState();
  const rest = mockRest(channels);
  const ctx = ctxOf(rest, state);
  const key = kit.recordKey(synced.id, SMOD);
  const parentKey = kit.recordKey(category.id, SMOD);
  const records = {};
  state.modTiers = { records };

  const before = await planModMigration(ctx);
  const toParent = before.ops.find((o) => o.channel === category.id && o.role === SMOD);
  assert.ok(toParent);
  records[key] = { status: 'pending' };
  const forward = await planModMigration(ctx);
  assert.ok(!forward.ops.some((o) => o.channel === category.id && o.role === SMOD));
  assert.ok(forward.ops.some((o) => o.channel === category.id && o.role === JMOD));
  assert.match((await apply({ ...before, ops: [toParent] }, ctx)).failed.error, /fresh plan/);
  assert.deepEqual(rest.writes, []);

  const allow = bits(P.ViewChannel);
  // Undo also sees them as synced if the explicit empty overwrite is on the parent instead.
  category.permission_overwrites.push(ow(G), ow(SMOD, allow));
  synced.permission_overwrites = [ow(SMOD, allow), ...synced.permission_overwrites.filter((o) => o.id !== G)];
  records[parentKey] = { status: 'written', allow, deny: '0' };
  delete records[key];
  const undo = await planModUndo(ctx);
  assert.ok(undo.ops.some((o) => o.channel === category.id && o.role === SMOD));
  records[key] = { status: 'removing', allow, deny: '0' };
  assert.deepEqual((await planModUndo(ctx)).ops, []);
  assert.match((await apply(undo, ctx)).failed.error, /fresh plan/);
  assert.deepEqual(rest.writes, []);
  synced.permission_overwrites.push(ow(COUNCIL, bits(P.ReadMessageHistory)));
  assert.ok((await planModUndo(ctx)).ops.some((o) => o.channel === category.id), 'an unsynced child is unaffected');
});

test('the pinned Staff log keeps its existing read-only access while its parent and other logs stay protected', async () => {
  const cat = { id: '1559242416345718784', name: 'Staff', type: 4, permission_overwrites: [ow(G, '0', bits(P.ViewChannel)), ow(TEAM, VIEW_SEND), ow(LEGACY, VIEW_SEND)] };
  const audit = [ow(G, '0', bits(P.ViewChannel)), ow(TEAM, VIEW_SEND), ow(COUNCIL, VIEW_SEND), ow(LEGACY, bits(P.ViewChannel, P.ReadMessageHistory), bits(P.SendMessages))];
  const log = { id: '1569665379112853547', name: 'staff-log', type: 0, parent_id: cat.id, permission_overwrites: audit };
  const other = { ...log, id: '600', name: 'other private log', permission_overwrites: structuredClone(audit) };
  const channels = [cat, log, other];
  const state = { ...freshState(), channels: { 'cat:staff': cat.id } };
  const rest = mockRest(channels);
  const ctx = ctxOf(rest, state);

  const before = await planModMigration(ctx);
  assert.deepEqual(before.ops.map((o) => [o.channel, o.role]), [[log.id, JMOD], [log.id, SMOD], [log.id, CHIEF]]);
  assert.ok(before.ops.every((o) => o.body.allow === bits(P.ViewChannel, P.ReadMessageHistory) && o.body.deny === bits(P.SendMessages, P.SendMessagesInThreads)));
  const everyone = audit.find((o) => o.id === G);
  everyone.deny = '0';
  assert.ok(!(await planModMigration(ctx)).ops.some((o) => o.channel === log.id));
  assert.match((await apply(before, ctx)).failed.error, /fresh plan/);
  assert.deepEqual(rest.writes, []);
  everyone.deny = bits(P.ViewChannel);
  log.parent_id = 'different-category';
  assert.match((await apply(before, ctx)).failed.error, /fresh plan/);
  assert.deepEqual(rest.writes, []);
  log.parent_id = cat.id;

  const legacy = audit.find((o) => o.id === LEGACY);
  legacy.allow = VIEW_SEND;
  assert.equal((await planModMigration(ctx)).ops.length, 0, 'cannot relax a different legacy ACL');
  legacy.allow = bits(P.ViewChannel, P.ReadMessageHistory);
  assert.equal((await apply(before, ctx)).failed, null);
  log.permission_overwrites = log.permission_overwrites.filter((o) => o.id !== LEGACY);
  const undo = await planModUndo(ctx);
  assert.equal(undo.ops.length, 3, 'undo works after the legacy role is gone');
  everyone.deny = '0';
  assert.match((await apply(undo, ctx)).failed.error, /fresh plan/);
  everyone.deny = bits(P.ViewChannel);
  log.parent_id = ARCHIVE_CATEGORY_ID;
  assert.equal((await planModUndo(ctx)).ops.length, 0, 'archived staff-log is protected again');
});

test('a synced Staff log blocks parent migration and undo even when a separate role can see the log', async () => {
  const allow = bits(P.ViewChannel, P.ReadMessageHistory), deny = bits(P.SendMessages);
  const acl = [ow(G, '0', bits(P.ViewChannel)), ow(TEAM, VIEW_SEND), ow('600', bits(P.ViewChannel)), ow(LEGACY, allow, deny)];
  const category = { id: '1559242416345718784', name: 'Staff', type: 4, permission_overwrites: acl };
  const log = { id: '1569665379112853547', name: 'staff-log', type: 0, parent_id: category.id, permission_overwrites: structuredClone(acl) };
  const state = { ...freshState(), channels: { 'cat:staff': category.id } };
  const rest = mockRest([category, log]);
  const ctx = ctxOf(rest, state);

  const p = await planModMigration(ctx);
  assert.deepEqual(p.ops.map((o) => o.channel), [log.id, log.id, log.id]);
  assert.ok(p.ops.every((o) => o.body.deny === bits(P.SendMessages, P.SendMessagesInThreads)));
  assert.match(p.notes.join('\n'), /category Staff.*staff-log.*in it is protected/);

  category.permission_overwrites.push(ow(SMOD, allow, deny));
  log.permission_overwrites.push(ow(SMOD, allow, deny));
  state.modTiers = { records: { [kit.recordKey(category.id, SMOD)]: { status: 'written', allow, deny } } };
  const u = await planModUndo(ctx);
  assert.deepEqual(u.ops, []);
  assert.match(u.notes.join('\n'), /category Staff.*staff-log.*in it is protected/);
  assert.deepEqual(rest.writes, []);
});

test('AutoMod migration patches only existing legacy exemptions and retains every other rule field', async () => {
  const rule = { id: '601', name: 'a disabled filter', enabled: false, exempt_roles: [LEGACY, TEAM, SMOD], exempt_channels: ['901'], actions: [{ type: 1 }] };
  const unchanged = { id: '602', name: 'unrelated rule', enabled: true, exempt_roles: [TEAM] };
  const full = { id: '603', name: 'full rule', exempt_roles: [LEGACY, ...Array.from({ length: 19 }, (_, i) => String(i + 200))] };
  const rules = [rule, unchanged, full];
  const roles = [JMOD, SMOD, CHIEF].map((id) => ({ id }));
  const rest = {
    writes: [],
    get: async (route) => {
      if (route === Routes.guildRoles(G)) return roles;
      assert.equal(route, Routes.guildAutoModerationRules(G));
      return structuredClone(rules);
    },
    patch: async (route, { body }) => {
      assert.equal(route, Routes.guildAutoModerationRule(G, rule.id));
      rest.writes.push(body);
      Object.assign(rule, body);
      return structuredClone(rule);
    },
  };
  const ctx = ctxOf(rest, freshState());
  const p = await planAutomodMigration(ctx);
  assert.deepEqual(p.ops.map((o) => o.id), [rule.id]);
  assert.match(p.notes.join(' '), /full rule.*20-role limit/);
  const expected = { exempt_roles: [JMOD, SMOD, CHIEF, TEAM].sort() };
  assert.deepEqual(p.ops[0].body, expected);

  rule.exempt_roles.push('604');
  assert.match((await apply(p, ctx)).failed.error, /exemption plan changed/);
  assert.deepEqual(rest.writes, []);
  rule.exempt_roles.pop();
  assert.equal((await apply(p, ctx)).failed, null);
  assert.deepEqual(rest.writes, [expected]);
  assert.equal(rule.enabled, false);
  assert.deepEqual(rule.exempt_channels, ['901']);
  assert.deepEqual(rule.actions, [{ type: 1 }]);
  assert.deepEqual(unchanged.exempt_roles, [TEAM]);
  assert.equal((await planAutomodMigration(ctx)).ops.length, 0);

  roles.pop();
  await assert.rejects(planAutomodMigration(ctx), /pinned moderator rank is missing/);
  await assert.rejects(planAutomodMigration({ ...ctx, guildId: '42' }), /only for Horizon/);
});

test('scoped role-definitions edits only the selected moderator tier permissions', async () => {
  const roles = [
    { id: JMOD, name: '🛡️ Mod', permissions: bits(P.ManageMessages), position: 5 },
    { id: SMOD, name: '🛡️ Senior Mod', permissions: '0', position: 6 },
    { id: TEAM, name: '🌌 Horizon Team', permissions: '0', color: 1, position: 7 },
    { id: '1559251767860920370', name: '👑 Founder', permissions: '0', position: 8 },
    { id: 'kira', name: 'Kira', permissions: '8', position: 100, managed: true },
  ];
  const rest = { get: async (route) => (route === Routes.guildRoles(G) ? roles : route === Routes.guildMember(G, '1') ? { roles: ['kira'] } : null) };
  const ctx = ctxOf(rest, { roles: {} });
  for (const roleId of [JMOD, SMOD]) {
    const p = await plan('role-definitions', ctx, { roleId });
    assert.deepEqual(p.ops.map((o) => [o.id, Object.keys(o.body)]), [[roleId, ['permissions']]]);
  }
  const missing = await plan('role-definitions', ctx, { roleId: MOD_TIERS.roles.chiefmod });
  assert.ok(missing.notes.some((n) => /Chief of Mods.*not on the server; Kira never makes it/.test(n)));
  assert.deepEqual(missing.ops, []);
});

test('Kira acting as Administrator never stands in for the member: a Mod is refused kick, ban, unban, lock, slowmode and quarantine', async () => {
  const { handlers: moderation } = await import('../src/features/moderation.js');
  const { handlers: cases } = await import('../src/features/modcases.js');
  const junior = [P.ManageMessages, P.ModerateMembers, P.ManageThreads, P.ViewAuditLog];
  const interaction = (perms, roles) => {
    const said = [];
    const permissions = new PermissionsBitField(perms);
    return {
      said, memberPermissions: permissions,
      member: { roles: { cache: new Map(roles.map((r) => [r, {}])) }, permissions },
      options: { getUser: () => { throw new Error('refused before reading options'); }, getString: () => null, getInteger: () => null, getBoolean: () => null },
      reply: async (p) => { said.push(p.content); },
    };
  };
  const asJunior = () => interaction(junior, [JMOD]);
  for (const [name, h] of [['kick', moderation.kick], ['ban', moderation.ban], ['unban', moderation.unban], ['lock', moderation.lock], ['unlock', moderation.unlock], ['slowmode', moderation.slowmode], ['quarantine', cases.quarantine], ['unquarantine', cases.unquarantine]]) {
    const i = asJunior();
    await h(i);
    assert.match(i.said.at(-1) ?? '', /Only a Senior Mod, the Chief of Mods or the Horizon Team|don't have the permission/, name);
  }
  // even if Discord's command permission were widened to them: their own permissions decide
  const widened = interaction([...junior, P.KickMembers, P.BanMembers], [JMOD]);
  widened.member.permissions = new PermissionsBitField(junior);
  await moderation.kick(widened);
  assert.match(widened.said.at(-1), /Only a Senior Mod/);
});

test('mod-tiers and the layout agree: on LAYOUT\'s channels, what the step copies from the old role is what `layout` wants for each tier', async () => {
  const { LAYOUT } = await import('../src/config.js');
  const { overwrites } = await import('../src/permissions.js');
  const spec = (key) => LAYOUT.flatMap((g) => g.channels.map((c) => ({ c, g }))).find((x) => x.c.key === key);
  // the old role's overwrite as the layout gave it before 2026-11-23, per kind of channel
  const OLD = {
    modlog: bits(P.ViewChannel, P.SendMessages), appeal: bits(P.ViewChannel), dutch: bits(P.ViewChannel),
    serverchat: bits(P.SendMessages), contributors: bits(P.SendMessages, P.SendMessagesInThreads, P.CreatePublicThreads),
  };
  const roles = { team: TEAM, dutch: '1569411969872699393', quarantined: '5' };
  for (const [key, allow] of Object.entries(OLD)) {
    const { c, g } = spec(key);
    const wanted = overwrites({ everyone: G, kira: '1', owner: '2', roles }, c, g.staff);
    const ch = { id: '1', name: key, type: 0, permission_overwrites: [...wanted.filter((o) => o.id === G).map((o) => ({ id: G, type: 0, allow: bits(...(o.allow ?? [])), deny: bits(...(o.deny ?? [])) })), ow(LEGACY, allow)] };
    // the whole layout ACL plus the old role: no LAYOUT room is protected (a language chat or #appeal the Team also sees)
    const full = { ...ch, permission_overwrites: [...wanted.map((o) => ({ id: o.id, type: o.type ?? 0, allow: bits(...(o.allow ?? [])), deny: bits(...(o.deny ?? [])) })), ow(LEGACY, allow)] };
    assert.equal(kit.protection(full, { guildId: G, teamish: [TEAM, COUNCIL], tiers: MOD_TIERS.roles, staff: new Set(g.staff ? ['1'] : []) }), null, key);
    for (const [tier, id] of Object.entries(MOD_TIERS.roles)) {
      const layoutWants = wanted.find((o) => o.id === id);
      const want = layoutWants ? { allow: bits(...(layoutWants.allow ?? [])), deny: bits(...(layoutWants.deny ?? [])) } : null;
      const got = kit.tierOverwrite(tier, { allow, deny: '0' }, ch, G).want;
      assert.deepEqual(got, want, `${key} ${tier}`);
    }
  }
});

test('review 5: one resolver for the roles Kira changes: the tiers by their pinned ids, the retired key and id never', () => {
  assert.equal(kit.roleIdFor('juniormod', { juniormod: LEGACY }, G), JMOD, "setup's state cannot point a tier at the retired role");
  assert.equal(kit.roleIdFor('seniormod', {}, G), SMOD);
  assert.equal(kit.roleIdFor('mod', { mod: LEGACY }, G), null, 'a decision for the retired role gives or takes nothing');
  assert.equal(kit.roleIdFor('team', {}, G), TEAM);
  assert.equal(kit.roleIdFor('support', { support: LEGACY }, G), null, 'no key resolves to the retired id');
  assert.equal(kit.roleIdFor('juniormod', { juniormod: '77' }, '42'), '77', "a copy of Kira: setup's state");
  assert.deepEqual(kit.voteRooms({ channels: { council: 'c1', horizonteam: 't1' } }), ['c1', GOVERNANCE.channels.council, 't1', ELECTIONS.channels.team]);
});

test('review 5: decisions taken before the tiers keep their cooldowns and labels (keyed by the post, not the role)', async () => {
  const ek = await import('../src/elections-kit.js');
  const pk = await import('../src/poll-kit.js');
  const now = Date.UTC(2026, 10, 24);
  const lost = { type: 'election', post: 'mod', group: null, action: 'add', candidates: ['m'], result: { passed: false }, closedAt: now - 2 * ek.DAY };
  const vetoed = { type: 'veto', post: 'mod', group: null, action: 'add', member: 'v', passed: true, at: now - ek.DAY };
  assert.equal(ek.cooldownBlock([lost], { post: 'mod', member: 'm' }, now), lost, 'a 🛡️ Mod election lost before the tiers still blocks for 30 days');
  assert.equal(ek.cooldownBlock([vetoed], { post: 'mod', member: 'v' }, now), vetoed);
  assert.equal(ek.roleKeyOf('mod'), 'juniormod', 'a new 🛡️ Mod election gives the first rank');
  assert.equal(pk.roleName('mod'), '🛡️ Mod (legacy)', 'an old poll about the retired role says so');
  assert.equal(pk.KINDS.mod.label, 'Moderator, Chief of Mods, Support: confirm or remove', 'the kind keeps its label');
  assert.ok(!pk.ROLE_KEYS.includes('mod'), 'no new poll can name the retired role');
});

test('review 5: lifting a quarantine never gives back the retired role it kept aside (both paths)', async () => {
  const cases = await import('../src/features/modcases.js');
  const { client, state } = await import('../src/core.js');
  const QR = 'Q1';
  state.roles.quarantined = QR;
  const guildRoles = new Map([[JMOD, {}], [LEGACY, {}], ['R1', {}], [QR, {}]]);
  const mk = (id) => {
    const roles = new Set([QR]);
    return { id, guild: { id: G, roles: { cache: guildRoles } }, roles: { cache: { has: (r) => roles.has(r), keys: () => roles.keys() }, set: async (list) => { roles.clear(); for (const r of list) roles.add(r); }, add: async (list) => { for (const r of [list].flat()) roles.add(r); } }, now: roles };
  };
  const people = { a: mk('a'), b: mk('b') };
  client.guilds.cache.set(G, { id: G, members: { fetch: async (id) => people[id] } });
  const mc = cases._test.mc;
  mc.quarantined.a = { roles: [JMOD, LEGACY, 'R1'], at: 0, until: null };
  await cases.unquarantine('a', { by: 'x', reason: 'test' });
  assert.deepEqual([...people.a.now].sort(), [JMOD, 'R1'].sort(), '/unquarantine');
  mc.quarantined.b = { roles: [JMOD, LEGACY, 'R1'], at: 0, until: null };
  await cases._test.restoreRoles('b');
  assert.deepEqual([...people.b.now].sort(), [JMOD, 'R1', QR].sort(), 'a hand-lifted quarantine (the audit log path)');
  assert.ok(!people.b.now.has(LEGACY));
});

test('batch undo: a first-rank Mod lifts a timeout but not a quarantine', async () => {
  const batch = await import('../src/features/batchmod.js');
  const { state } = await import('../src/core.js');
  state.modcases ??= { cases: {}, appeals: {}, quarantined: {}, seq: 0 };
  const cases = (state.modcases.cases ??= {});
  cases[90] = { n: 90, userId: 'u', action: 'flag', batch: { auto: true, actionCase: 91, category: 'spam' } };
  cases[91] = { n: 91, userId: 'u', action: 'quarantine' };
  assert.match(await batch.undo(90, 'junior', { senior: false }), /needs a Senior Mod/);
  assert.equal(cases[90].batch.undone, undefined, 'nothing undone');
});
