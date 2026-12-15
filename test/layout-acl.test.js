import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PermissionsBitField, Routes } from 'discord.js';
import { CHANNEL_MODS, GENERAL_CHAT_ID, HORIZON_GUILD_ID, LAYOUT } from '../src/config.js';
import { layoutOps, restOverwrites, TYPE_OF } from '../src/layout-diff.js';
import { overwrites } from '../src/permissions.js';
import { plan, apply } from '../src/setup-plan.js';
import { channelData, onboardingBody } from '../src/setup-steps.js';

// Synthetic channels and posting exceptions. The production role bindings and masks come from the recovered ACL diff.
const id = (n) => String(800000000000000000n + BigInt(n));
const KIRA = id(1), OWNER = id(2), POSTER = id(3), LIMITED = id(4), QUARANTINE = id(5);
// The moderator tiers by their pinned ids (owner, 2026-11-23); the retired 🛡️ Mod (legacy) gets nothing from the layout.
const JMOD = '1574263454804746270', SMOD = '1574263940219928696', TEAM = '1564768999655481485', CHIEF = '1566825954792181864', COUNCIL = '1569448235008004291';
const SENIOR_POST = String(2048n | 274877906944n); // Send Messages and Send Messages in Threads
const ANNOUNCE_POST = String(2048n | 8192n | 131072n); // Send Messages, Manage Messages, Mention Everyone
const LEAD = '1569448246449930300', CONTRIBUTOR = '1559242162733056051';
const LANGUAGE = {
  russian: '1569411948641001522', portuguese: '1569411949983305819', spanish: '1569411951111569443',
  french: '1569411952432783617', german: '1569411954282340506', italian: '1569411968190775296',
  dutch: '1569411969872699393', polish: '1569411956689993788', turkish: '1569411957931515944',
  chinese: '1569411959214837760', japanese: '1569411960510873641',
};
const role = (id, allow, deny = '0') => ({ id, type: 0, allow, deny });
const member = (id, allow, deny = '0') => ({ id, type: 1, allow, deny });
const bot = member(KIRA, '17197722704');
const botMention = member(KIRA, String(17197722704n | 131072n));
const quarantine = role(QUARANTINE, '0', '3072');
const lead = role(LEAD, '2251816993762304');
const byId = (list) => [...list].sort((a, b) => a.id.localeCompare(b.id));

function fixture(guildId, acls, roles) {
  const channels = {}, live = [];
  for (const group of LAYOUT) {
    const included = group.channels.filter((spec) => Object.hasOwn(acls, spec.key));
    if (!included.length) continue;
    const parent_id = id(100 + live.length);
    channels['cat:' + group.key] = parent_id;
    live.push({ id: parent_id, name: group.category, type: 4, position: live.length });
    for (const [position, spec] of included.entries()) {
      const chId = spec.key === 'general' ? GENERAL_CHAT_ID : id(100 + live.length);
      channels[spec.key] = chId;
      live.push({ id: chId, name: spec.name, type: TYPE_OF[spec.type], parent_id, position, permission_overwrites: acls[spec.key] });
    }
  }
  const state = { channels, roles: { ...roles, quarantined: QUARANTINE } };
  const get = async (route) => {
    if (route === Routes.guildChannels(guildId)) return live;
    if (route === Routes.guildRoles(guildId)) return [{ id: guildId, permissions: String(PermissionsBitField.Flags.ViewChannel) }];
    assert.equal(route, Routes.guild(guildId));
    return { id: guildId, premium_tier: 0 };
  };
  return { live, state, ctx: { guildId, state, meId: KIRA, ownerId: OWNER, rest: { get } } };
}

const aclPatches = (ops) => ops.filter((o) => o.do === 'patch' && o.body.permission_overwrites);

test('both layout planners preserve the recovered language and posting ACLs and restore drift', async () => {
  const everyone = HORIZON_GUILD_ID;
  const exact = {
    general: [bot, role(everyone, '0', '16384'), quarantine],
    contributors: [bot, role(everyone, '0', '377957124096'), ...[SMOD, CHIEF, TEAM, CONTRIBUTOR].map((id) => role(id, '309237647360')), quarantine],
    translations: [botMention, lead, quarantine],
  };
  for (const [key, language] of Object.entries(LANGUAGE)) {
    exact[key] = [bot, role(everyone, '0', '1024'), ...[JMOD, SMOD, TEAM, CHIEF, language].map((id) => role(id, '1024')), lead, quarantine];
  }
  exact.dutch.push(member(CHANNEL_MODS.dutch[0], '2251816993562624'));
  exact.translations.push(member(CHANNEL_MODS.translations[0], '2251816993562624'));
  const readonly = ['welcome', 'rules', 'faq', 'announcements', 'releases', 'updates'];
  for (const key of readonly) {
    exact[key] = key === 'announcements'
      ? [role(everyone, '0', '377957124096'), role(TEAM, ANNOUNCE_POST), role(COUNCIL, ANNOUNCE_POST), role(SMOD, SENIOR_POST), role(CHIEF, SENIOR_POST), quarantine]
      : [role(everyone, '0', '377957124096'), role(TEAM, '2048'), role(SMOD, SENIOR_POST), role(CHIEF, SENIOR_POST), quarantine];
    exact[key].push(bot, member(POSTER, '2048'), member(LIMITED, '0', '2048'));
  }
  const recorded = { ...exact,
    contributors: [bot, role(everyone, '0', '377957124160'), ...[SMOD, CHIEF, TEAM, CONTRIBUTOR].map((id) => role(id, '309237647424')), quarantine],
  };
  const { live, state, ctx } = fixture(everyone, recorded, { team: TEAM, contributor: CONTRIBUTOR });
  const cli = () => layoutOps({ layout: LAYOUT, live, state, quarantine: QUARANTINE,
    wantedOverwrites: (spec, group, kind, existing) => kind === 'category'
      ? [] : overwrites({ everyone, kira: KIRA, owner: OWNER, roles: state.roles }, spec, group.staff, { existing }),
  });
  for (const ops of [cli(), (await plan('layout', ctx)).ops]) {
    const expected = [{ id: state.channels.contributors, overwrites: byId(exact.contributors) }];
    assert.deepEqual(aclPatches(ops).map((o) => ({ id: o.id, overwrites: byId(o.body.permission_overwrites) })), expected);
  }

  for (const [key, expected] of Object.entries(exact)) {
    const ch = live.find((c) => c.id === state.channels[key]);
    ch.permission_overwrites = readonly.includes(key)
      ? expected.filter((o) => o.id !== everyone) : [bot, quarantine];
  }
  for (const ops of [cli(), (await plan('layout', ctx)).ops]) {
    const actual = Object.fromEntries(aclPatches(ops).map((o) => [o.id, byId(o.body.permission_overwrites)]));
    assert.deepEqual(actual, Object.fromEntries(Object.entries(exact).map(([key, acl]) => [state.channels[key], byId(acl)])));
  }
});

test('test copies use their own language bindings and keep existing local access while a binding is absent', async () => {
  const guildId = id(10), juniormod = id(11), team = id(12), chiefmod = id(13), dutch = id(14), french = id(15), leadId = id(16), seniormod = id(17);
  const { state, ctx } = fixture(guildId, {
    dutch: [], french: [role(guildId, '1024', '16384'), role(french, '1024'), quarantine], translations: [],
  }, { juniormod, seniormod, team, chiefmod, dutch, 'lead-translations': leadId });
  const { ops } = await plan('layout', ctx);
  const acl = (key) => aclPatches(ops).find((o) => o.id === state.channels[key]).body.permission_overwrites;
  const gate = role(guildId, '0', '1024');
  const copyLead = role(leadId, '2251816993762304');
  const staff = [juniormod, seniormod, team, chiefmod].map((id) => role(id, '1024'));
  assert.deepEqual(byId(acl('dutch')), byId([bot, gate, ...staff, role(dutch, '1024'), copyLead]));
  assert.ok(!aclPatches(ops).some((o) => o.id === state.channels.french), 'retain the existing public view grant');
  assert.deepEqual(byId(acl('translations')), byId([botMention, copyLead]));
  const italian = ops.find((o) => o.do === 'createChannel' && o.spec === 'italian');
  assert.deepEqual(byId(italian.body.permission_overwrites), byId([bot]));
});

test('CLI channel data keeps existing read-only member overwrites from the Discord.js cache', () => {
  const spec = LAYOUT.flatMap((g) => g.channels).find((s) => s.key === 'announcements');
  const everyone = HORIZON_GUILD_ID;
  const ids = { everyone, kira: KIRA, owner: OWNER, roles: { team: TEAM } };
  const existing = [member(POSTER, '2048', '16384'), quarantine].map((o) => ({
    ...o, allow: new PermissionsBitField(BigInt(o.allow)), deny: new PermissionsBitField(BigInt(o.deny)),
  }));
  const data = channelData({ spec, cat: { id: id(30) }, state: { channels: {} }, existing, quarantine: QUARANTINE,
    overwrites: overwrites(ids, spec, false, { existing }),
  });
  assert.deepEqual(restOverwrites(data.permissionOverwrites), [role(everyone, '0', '377957124096'), role(SMOD, SENIOR_POST), role(CHIEF, SENIOR_POST), role(TEAM, ANNOUNCE_POST), role(COUNCIL, ANNOUNCE_POST), member(POSTER, '2048', '16384'), quarantine]);
});

test('a copy keeps its own New videos ping option', () => {
  const option = { id: id(1), title: 'New videos', role_ids: [id(2)], channel_ids: [] };
  const current = { enabled: true, mode: 0, default_channel_ids: [], prompts: [
    { id: id(3), title: 'Want to be pinged?', options: [option] },
  ] };
  assert.deepEqual(onboardingBody({ channels: {} }, undefined, current, id(10)), current);
});

test("review 2: step layout never plans #horizon-team's overwrites (the council's vote), however far they drifted", async () => {
  const everyone = HORIZON_GUILD_ID;
  const { state, ctx } = fixture(everyone, { horizonteam: [role(everyone, '0', '1024'), role(JMOD, '1024')], contributors: [] }, { team: TEAM });
  const { ops, notes } = await plan('layout', ctx);
  assert.ok(!aclPatches(ops).some((o) => o.id === state.channels.horizonteam), 'no overwrite patch for #horizon-team');
  assert.ok(aclPatches(ops).some((o) => o.id === state.channels.contributors), 'the other channels are still planned');
  assert.ok(notes.some((n) => /horizon-team: left as it is \(council, Team, archive or a retired channel\)/.test(n)));
});

test('step layout: the locked voice channel 🎙️ ludovic is in the plan as a delete, and goes only when the plan is applied (Confirm)', async () => {
  const VOICE = '1559251825683730614';
  const { live, state, ctx } = fixture(HORIZON_GUILD_ID, { general: [bot, quarantine] }, {});
  live.push({ id: VOICE, name: '🎙️ ludovic', type: 2, parent_id: null, position: 99, permission_overwrites: [] });
  const calls = [];
  const get0 = ctx.rest.get;
  ctx.rest = { get: async (route) => (route === Routes.channel(VOICE) ? live.find((c) => c.id === VOICE) : get0(route)), delete: async (route, o) => { calls.push(['delete', route, o.reason]); } };
  ctx.save = async () => {};
  const p = await plan('layout', ctx);
  const del = p.ops.filter((o) => o.kind === 'delete');
  assert.equal(del.length, 1);
  assert.match(del[0].line, /delete the voice channel #🎙️ ludovic \(1559251825683730614\)/);
  assert.equal(p.deletes, 1);
  assert.deepEqual(calls, [], 'planning deletes nothing');
  const out = await apply({ ...p, ops: del }, ctx);
  assert.equal(out.failed, null);
  assert.deepEqual(calls.map((c) => c.slice(0, 2)), [['delete', Routes.channel(VOICE)]]);

  // renamed or retyped since the plan: nothing is deleted; bound in state: not even planned
  calls.length = 0;
  live.find((c) => c.id === VOICE).name = 'lounge';
  assert.equal((await apply({ ...p, ops: del }, ctx)).failed?.error.includes('not the one the plan named'), true);
  assert.deepEqual(calls, []);
  const renamed = await plan('layout', ctx);
  assert.ok(!renamed.ops.some((o) => o.kind === 'delete') && renamed.notes.some((n) => /not deleted/.test(n)));
  live.find((c) => c.id === VOICE).name = '🎙️ ludovic';
  // Retired state key (`ludovic`) does not block deleting the channel; an active layout key still blocks it.
  state.channels.ludovic = VOICE;
  assert.equal((await plan('layout', ctx)).ops.filter((o) => o.kind === 'delete').length, 1);
  delete state.channels.ludovic;
  state.channels.something = VOICE;
  assert.ok(!(await plan('layout', ctx)).ops.some((o) => o.kind === 'delete'));
  delete state.channels.something;
});

test('#kira-handoffs (Development, 2026-11-23): the Horizon Team, Kira and the owner only; no mod tier sees it', () => {
  const spec = LAYOUT.flatMap((g) => g.channels).find((s) => s.key === 'kirahandoffs');
  assert.deepEqual(spec.members, ['team']);
  assert.ok(!spec.staff);
  const ow = overwrites({ everyone: HORIZON_GUILD_ID, kira: KIRA, owner: OWNER, roles: { team: TEAM } }, spec, false);
  const ids = ow.map((o) => o.id);
  assert.ok(ids.includes(TEAM) && ids.includes(KIRA));
  for (const tier of [JMOD, SMOD, CHIEF]) assert.ok(!ow.some((o) => o.id === tier && BigInt([].concat(o.allow ?? 0).reduce((a, b) => a | BigInt(b), 0n)) & 1024n), `a tier (${tier}) can view it`);
  const everyone = ow.find((o) => o.id === HORIZON_GUILD_ID);
  assert.ok(everyone && [].concat(everyone.deny ?? 0).reduce((a, b) => a | BigInt(b), 0n) & 1024n, '@everyone cannot view it');
});

test('creating a missing category moves an existing eligible child into the created category in the same apply', async () => {
  const guildId = id(50);
  const devCatId = id(51), childId = id(52), newCatId = id(53);
  const live = [
    { id: devCatId, name: 'Development', type: 4, parent_id: null, position: 0, permission_overwrites: [] },
    { id: childId, name: 'kira-handoffs', type: 0, parent_id: devCatId, position: 0, topic: "Kira's AI: the questions she passes to the team, her answers and their cost.", permission_overwrites: [] },
  ];
  const state = { channels: { 'cat:contributing': devCatId, kirahandoffs: childId }, roles: { team: TEAM } };
  const patches = [];
  const rest = {
    get: async (route) => {
      if (route === Routes.guildChannels(guildId)) return live;
      if (route === Routes.guildRoles(guildId)) return [{ id: guildId, permissions: String(PermissionsBitField.Flags.ViewChannel) }];
      return { id: guildId, premium_tier: 0 };
    },
    post: async (route, { body }) => {
      assert.equal(route, Routes.guildChannels(guildId));
      const created = { id: newCatId, ...body };
      live.push(created);
      return created;
    },
    patch: async (route, { body }) => { patches.push({ route, body }); return {}; },
  };
  const ctx = { guildId, state, meId: KIRA, ownerId: OWNER, rest, save: async () => {} };
  const p = await plan('layout', ctx);
  const teamOps = p.ops.filter((o) => (o.do === 'createCategory' && o.group === 'team') || (o.do === 'patch' && o.id === childId && 'parent_id' in o.body));
  assert.equal(teamOps.length, 2, 'plans both createCategory Team and move #kira-handoffs to Team');
  const out = await apply({ ...p, ops: teamOps }, ctx);
  assert.equal(out.failed, null);
  assert.deepEqual(patches, [{ route: Routes.channel(childId), body: { parent_id: newCatId } }]);
});

test('#translations overwrites keep Kira with MentionEveryone alongside lead-translations and channel mods', () => {
  const spec = LAYOUT.flatMap((g) => g.channels).find((s) => s.key === 'translations');
  const ow = overwrites({ everyone: HORIZON_GUILD_ID, kira: KIRA, owner: OWNER, roles: {} }, spec, false);
  const kiraOw = ow.find((o) => o.id === KIRA);
  assert.ok(kiraOw, 'Kira overwrite is preserved on #translations');
  assert.ok(kiraOw.allow.includes(PermissionsBitField.Flags.MentionEveryone), 'Kira has MentionEveryone in #translations');
  assert.ok(ow.some((o) => o.id === LEAD), 'lead-translations overwrite is included');
  assert.ok(ow.some((o) => o.id === CHANNEL_MODS.translations[0]), 'CHANNEL_MODS.translations overwrite is included');

  // Even on a test copy without a lead-translations binding, Kira still gets MentionEveryone in #translations.
  const copyOw = overwrites({ everyone: id(99), kira: KIRA, owner: OWNER, roles: {} }, spec, false);
  const copyKira = copyOw.find((o) => o.id === KIRA);
  assert.ok(copyKira?.allow.includes(PermissionsBitField.Flags.MentionEveryone));
});
