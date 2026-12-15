// #contributors: everyone reads, only 🛠️ Contributor, the Team, the Senior Mods, the Chief and Kira write; and the role is
// no longer a button.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PermissionFlagsBits as P } from 'discord.js';
import { LAYOUT, ROLES, DEFAULT_CHANNELS, CHANNEL_MODS } from '../src/config.js';
import { overwrites } from '../src/permissions.js';
import { rolesMessage } from '../src/texts.js';

const specs = LAYOUT.flatMap((g) => g.channels);
const spec = specs.find((c) => c.key === 'contributors');
// A copy of Kira (not Horizon's server): the moderator tiers come from setup's state.
const ids = { everyone: 'EVERYONE', kira: 'KIRA', owner: 'OWNER', roles: { contributor: 'CONTRIB', juniormod: 'JMOD', seniormod: 'SMOD', chiefmod: 'CHIEF', team: 'TEAM', mod: 'OLDMOD' } };

// What a member holding `roles` can do in the channel, from @everyone's base permissions (as setup gives them) and
// the overwrites, in Discord's order: @everyone's overwrite, then the member's roles (all denies, then all allows).
const BASE = [P.ViewChannel, P.SendMessages, P.SendMessagesInThreads, P.AddReactions, P.ReadMessageHistory];
function can(roles, perm, ow) {
  let allowed = BASE.includes(perm);
  const mine = (id) => ow.find((o) => o.id === id && o.type === 0);
  const every = mine('EVERYONE');
  if (every?.deny?.includes(perm)) allowed = false;
  if (every?.allow?.includes(perm)) allowed = true;
  const rs = roles.map(mine).filter(Boolean);
  if (rs.some((o) => o.deny?.includes(perm))) allowed = false;
  if (rs.some((o) => o.allow?.includes(perm))) allowed = true;
  return allowed;
}

test('#contributors leads Development (then #modding, #dev-updates), with private Team channels in Team, and is a default channel', () => {
  const contributing = LAYOUT.find((g) => g.key === 'contributing').channels.map((c) => c.key);
  assert.deepEqual(contributing, ['contributors', 'modding', 'updates']);
  const team = LAYOUT.find((g) => g.key === 'team').channels.map((c) => c.key);
  assert.deepEqual(team, ['horizonteam', 'kirahandoffs']);
  assert.equal(spec.type, 'text');
  assert.deepEqual(spec.writers, ['contributor', 'team']);
  assert.equal(spec.topic, "Where Horizon's contributors talk. Everyone can read. To write: have a merged PR, then `/link-github` + `/verify-github`.");
  assert.ok(DEFAULT_CHANNELS.includes('contributors'));
});

test('a member without the role reads and reacts but cannot write, open threads or write in threads', () => {
  const ow = overwrites(ids, spec, false);
  for (const perm of [P.ViewChannel, P.ReadMessageHistory, P.AddReactions]) assert.equal(can([], perm, ow), true, String(perm));
  for (const perm of [P.SendMessages, P.SendMessagesInThreads, P.CreatePublicThreads, P.CreatePrivateThreads]) assert.equal(can([], perm, ow), false, String(perm));
});

test('with 🛠️ Contributor, or as a Senior Mod or the Chief, a member writes, opens threads and writes in them; a Mod reads', () => {
  const ow = overwrites(ids, spec, false);
  for (const roles of [['CONTRIB'], ['SMOD'], ['CHIEF'], ['CONTRIB', 'JMOD']]) {
    for (const perm of [P.SendMessages, P.SendMessagesInThreads, P.CreatePublicThreads]) assert.equal(can(roles, perm, ow), true, `${roles} ${perm}`);
  }
  for (const roles of [['JMOD'], ['OLDMOD']]) assert.equal(can(roles, P.SendMessages, ow), false, `${roles}: no blanket posting, and the retired role gets nothing`);
  assert.equal(can(['CONTRIB'], P.CreatePrivateThreads, ow), false, 'private threads stay closed');
  const kira = ow.find((o) => o.id === 'KIRA');
  assert.ok(kira.allow.includes(P.SendMessages) && kira.allow.includes(P.ManageThreads));
});

test('the other kinds of channel keep their overwrites', () => {
  const chat = specs.find((c) => c.key === 'memes');
  assert.equal(overwrites(ids, chat, false).length, 1, 'a normal channel: only Kira');
  const rules = specs.find((c) => c.key === 'rules');
  assert.deepEqual(overwrites(ids, rules, false).slice(1).map((o) => o.id), ['EVERYONE', 'SMOD', 'CHIEF', 'TEAM', 'OWNER']);
  const staff = specs.find((c) => c.key === 'modlog');
  assert.deepEqual(overwrites(ids, staff, true).slice(1).map((o) => o.id), ['EVERYONE', 'JMOD', 'SMOD', 'CHIEF', 'TEAM']);
  assert.deepEqual(overwrites(ids, { type: 'voice', locked: true }, false).slice(1).map((o) => o.id), ['EVERYONE', 'OWNER']);
});

test('🛠️ Contributor is not a self role any more: no button, no Onboarding answer', () => {
  const role = ROLES.find((r) => r.key === 'contributor');
  assert.equal(role.self, false);
  assert.equal(role.name, '🛠️ Contributor');
  const ids = rolesMessage().components.flatMap((row) => row.components.map((b) => b.data.custom_id));
  assert.deepEqual(ids, ['role:releases', 'role:horizon', 'role:translator', 'role:modder']);
  assert.match(rolesMessage().embeds[0].data.description, /not a button.*merged pull request.*\/verify-github/s);
});

test('#horizon-team: only the 🌌 Horizon Team (and Kira) see it; the team also writes in #contributors', () => {
  const team = specs.find((c) => c.key === 'horizonteam');
  const ow = overwrites(ids, team, false);
  assert.equal(can([], P.ViewChannel, ow), false);
  assert.equal(can(['CONTRIB'], P.ViewChannel, ow), false);
  for (const perm of [P.ViewChannel, P.SendMessages, P.CreatePublicThreads]) assert.equal(can(['TEAM'], perm, ow), true, String(perm));
  assert.equal(can(['TEAM'], P.SendMessages, overwrites(ids, spec, false)), true);
  const order = ROLES.map((r) => r.key);
  assert.ok(order.indexOf('team') > order.indexOf('contributor') && order.indexOf('team') > order.indexOf('sponsor') && order.indexOf('team') > order.indexOf('chiefmod'));
});

test('the moderator tiers (owner, 2026-11-23): bound by id, the live permissions, no 🛡️ Mod left; the staff channels for all three and the Team', () => {
  const role = (key) => ROLES.find((r) => r.key === key);
  const [junior, senior, chief, team] = ['juniormod', 'seniormod', 'chiefmod', 'team'].map(role);
  assert.equal(role('mod'), undefined, 'the retired role is not defined');
  for (const r of [junior, senior, chief]) assert.equal(r.bind, true, `${r.key} is found by its pinned id only`);
  assert.deepEqual([junior, senior, chief].map((r) => r.name), ['🛡️ Mod', '🛡️ Senior Mod', '🛡️ Chief of Mods']);
  assert.deepEqual([...junior.permissions].sort(), ['ManageMessages', 'ManageThreads', 'ModerateMembers', 'ViewAuditLog']);
  for (const p of ['KickMembers', 'BanMembers', 'ManageChannels', 'ManageRoles', 'ManageNicknames', 'MentionEveryone', 'Administrator']) assert.ok(!junior.permissions.includes(p), `junior: no ${p}`);
  assert.deepEqual([...chief.permissions].sort(), [...senior.permissions].sort(), "the Chief has a Senior Mod's permissions");
  for (const p of ['KickMembers', 'BanMembers', 'ManageChannels', 'ManageRoles']) assert.ok(senior.permissions.includes(p), `senior: ${p}`);
  for (const r of [senior, chief]) for (const p of ['Administrator', 'ManageGuild', 'MentionEveryone', 'ManageWebhooks']) assert.ok(!r.permissions.includes(p), `${r.key}: no ${p}`);
  for (const r of ROLES) for (const p of r.permissions ?? []) assert.equal(typeof P[p], 'bigint', `${r.key}: ${p}`);
  assert.ok(ROLES.indexOf(team) > ROLES.indexOf(chief), 'later in ROLES = higher in the list');
  const staff = LAYOUT.find((g) => g.channels.some((c) => c.key === 'modchat') || g.key === 'staff');
  const ow = overwrites(ids, staff.channels[0], true);
  for (const r of ['TEAM', 'JMOD', 'SMOD', 'CHIEF']) assert.equal(can([r], P.ViewChannel, ow), true, r);
  assert.equal(can(['OLDMOD'], P.ViewChannel, ow), false, 'the retired role sees nothing through the layout');
  assert.equal(can([], P.ViewChannel, ow), false);
});

test('new read-only channels have posting exceptions for Kira, the configured owner, the Team, the Senior Mods and the Chief (not Mods of the first rank)', () => {
  const readonly = specs.filter((c) => c.readonly);
  assert.ok(readonly.some((c) => c.key === 'rules') && readonly.some((c) => c.key === 'announcements'));
  for (const spec of readonly) {
    const ow = overwrites(ids, spec, false);
    assert.equal(can([], P.SendMessages, ow), false, spec.key);
    assert.equal(can([], P.ViewChannel, ow), true, spec.key);
    for (const r of ['SMOD', 'CHIEF']) assert.equal(can([r], P.SendMessages, ow) && can([r], P.SendMessagesInThreads, ow), true, `${r} ${spec.key}`);
    assert.equal(can(['JMOD'], P.SendMessages, ow), false, spec.key);
    assert.equal(can(['TEAM'], P.SendMessages, ow), true, spec.key);
    // The configured owner has a member overwrite in channels without staffPost.
    assert.equal(ow.some((o) => o.id === ids.owner && o.allow?.includes(P.SendMessages)), !spec.staffPost, spec.key);
  }
  assert.equal(readonly.find((c) => c.key === 'announcements').staffPost, undefined);
});

test('a channel moderator (CHANNEL_MODS): deletes messages, manages threads and pins in that channel only', () => {
  assert.deepEqual(CHANNEL_MODS.dutch, ['1308764088444260455'], 'yn4p moderates #nederlands');
  for (const key of Object.keys(CHANNEL_MODS)) assert.ok(specs.some((c) => c.key === key), key);
  const dutch = specs.find((c) => c.key === 'dutch');
  const ow = overwrites(ids, dutch, false, { mods: CHANNEL_MODS.dutch });
  const yn4p = ow.find((o) => o.id === '1308764088444260455');
  assert.equal(yn4p.type, 1, 'a member overwrite');
  assert.equal(yn4p.allow.reduce((a, b) => a | b, 0n), P.ManageMessages | P.ManageThreads | P.PinMessages);
  assert.equal(String(yn4p.allow.reduce((a, b) => a | b, 0n)), '2251816993562624', 'the bits the channel has on Discord');
  assert.equal(yn4p.deny, undefined);
  assert.deepEqual(overwrites(ids, specs.find((c) => c.key === 'italian'), false).filter((o) => o.type === 1).map((o) => o.id), [ids.kira]);
  assert.deepEqual(overwrites(ids, spec, false, { mods: ['X'] }).at(-1).id, 'X', 'added after the channel kind\'s own overwrites');
});
