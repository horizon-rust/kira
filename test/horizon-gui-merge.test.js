import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ChannelType, PermissionFlagsBits as P, Routes } from 'discord.js';
import { HORIZON_GUILD_ID, HORIZON_GUI_MERGE, GOVERNANCE } from '../src/config.js';
import { plan, apply, Refused } from '../src/setup-plan.js';
import { roleIdFor, RETIRED_LAUNCHER_LEAD_NOTE } from '../src/mod-tiers-kit.js';

const BOT_ID = '900000000000000001';
const BOT_ROLE = '900000000000000002';
const OWNER_ID = '900000000000000003';
const WORK_GROUPS_CAT = '1574559667814924319';
const { fromRole, toRole, retiredLeadRole, guiChannel, archivedChannel, archivedName, archiveCategory } = HORIZON_GUI_MERGE;

const ARCHIVE_WRITE_BITS = P.SendMessages | P.SendMessagesInThreads | P.CreatePublicThreads | P.CreatePrivateThreads;

function makeGuild({
  archivedParent = WORK_GROUPS_CAT,
  archivedChName = archivedName,
  archivedOverwrites = [{ id: HORIZON_GUILD_ID, type: 0, allow: '0', deny: String(P.ViewChannel | ARCHIVE_WRITE_BITS) }],
  guiOverwrites = [
    { id: fromRole, type: 0, allow: String(P.ViewChannel), deny: '0' },
    { id: toRole, type: 0, allow: String(P.ViewChannel), deny: '0' },
  ],
  extraChannels = [],
  includeFrom = true,
  includeLead = true,
  toPermissions = '0',
  members = [],
} = {}) {
  const roles = [
    { id: HORIZON_GUILD_ID, name: '@everyone', position: 0, managed: false, permissions: '0' },
    { id: BOT_ROLE, name: 'Kira', position: 100, managed: true, permissions: '8' },
    { id: toRole, name: '🎛️ Horizon GUI', position: 20, managed: false, permissions: toPermissions },
    ...(includeFrom ? [{ id: fromRole, name: '🎛️ UI', position: 19, managed: false, permissions: '0' }] : []),
    ...(includeLead ? [{ id: retiredLeadRole, name: '🧭 Launcher lead', position: 40, managed: false, permissions: '0' }] : []),
  ];
  const channels = [
    { id: WORK_GROUPS_CAT, name: 'Work groups', type: ChannelType.GuildCategory, position: 8 },
    { id: archiveCategory, name: 'Archive', type: ChannelType.GuildCategory, position: 12 },
    { id: archivedChannel, name: archivedChName, type: ChannelType.GuildText, parent_id: archivedParent, position: 0, permission_overwrites: structuredClone(archivedOverwrites) },
    {
      id: guiChannel, name: '🎛️・horizon-gui', type: ChannelType.GuildText, parent_id: WORK_GROUPS_CAT, position: 1,
      permission_overwrites: structuredClone(guiOverwrites),
    },
    ...structuredClone(extraChannels),
  ];
  const memberList = [
    { user: { id: BOT_ID }, roles: [BOT_ROLE] },
    ...members.map((m) => ({ user: { id: m.id }, roles: [...m.roles] })),
  ];
  const writes = [];
  const rest = {
    writes,
    async get(route) {
      const [path, qs] = route.split('?');
      if (path === Routes.guildRoles(HORIZON_GUILD_ID)) return structuredClone(roles);
      if (path === Routes.guildChannels(HORIZON_GUILD_ID)) return structuredClone(channels);
      if (path === Routes.channel(archivedChannel)) return structuredClone(channels.find((c) => c.id === archivedChannel));
      if (path === Routes.guildMember(HORIZON_GUILD_ID, BOT_ID)) return { user: { id: BOT_ID }, roles: [BOT_ROLE] };
      if (path === Routes.guildMembers(HORIZON_GUILD_ID)) {
        const after = new URLSearchParams(qs).get('after') ?? '0';
        return structuredClone(memberList.filter((m) => BigInt(m.user.id) > BigInt(after)).sort((a, b) => (BigInt(a.user.id) < BigInt(b.user.id) ? -1 : 1)));
      }
      throw new Error(`unexpected GET ${route}`);
    },
    async patch(route, opts) {
      writes.push({ method: 'PATCH', route, body: opts?.body });
      if (route === Routes.channel(archivedChannel)) {
        const ch = channels.find((c) => c.id === archivedChannel);
        Object.assign(ch, opts.body);
        return structuredClone(ch);
      }
      throw new Error(`unexpected PATCH ${route}`);
    },
    async put(route) {
      writes.push({ method: 'PUT', route });
      const m = route.match(/\/members\/(\d+)\/roles\/(\d+)$/);
      if (m) {
        const entry = memberList.find((x) => x.user.id === m[1]);
        if (!entry) { const e = new Error('Unknown Member'); e.code = 10007; throw e; }
        if (!entry.roles.includes(m[2])) entry.roles.push(m[2]);
        return;
      }
      throw new Error(`unexpected PUT ${route}`);
    },
    async delete(route) {
      writes.push({ method: 'DELETE', route });
      const m = route.match(/\/roles\/(\d+)$/);
      if (m) {
        const idx = roles.findIndex((r) => r.id === m[1]);
        if (idx >= 0) roles.splice(idx, 1);
        return;
      }
      throw new Error(`unexpected DELETE ${route}`);
    },
  };
  const ctx = { rest, guildId: HORIZON_GUILD_ID, meId: BOT_ID, ownerId: OWNER_ID, state: { channels: {}, roles: {} }, save: () => {} };
  return { roles, channels, memberList, rest, ctx };
}

test('horizon-gui-merge: moves and locks #launcher-archived, grants pinned batch, then deletes retired roles once drained', async () => {
  const g = makeGuild({
    archivedOverwrites: [
      { id: HORIZON_GUILD_ID, type: 0, allow: String(P.SendMessages), deny: String(P.ViewChannel) },
      { id: toRole, type: 0, allow: String(P.ViewChannel | P.SendMessages), deny: '0' },
      { id: '1569448235008004291', type: 0, allow: String(P.ViewChannel | P.SendMessages), deny: '0' },
    ],
    members: [
      { id: '100000000000000010', roles: [fromRole] },
      { id: '100000000000000011', roles: [fromRole, toRole] },
      { id: '100000000000000012', roles: [fromRole] },
      { id: '100000000000000013', roles: [toRole] },
    ],
  });

  // Pass 1: moves + locks archive ACL, grants pinned batch of 2 members, deletes empty Launcher lead (keeps UI role until drained).
  const p1 = await plan('migration', g.ctx, { migration: 'horizon-gui-merge' });
  assert.deepEqual(p1.ops.map((o) => o.do), ['archiveChannel', 'migrateRoleHolders', 'deleteRole']);
  assert.deepEqual(p1.ops[1].members, ['100000000000000010', '100000000000000012']);
  assert.equal(p1.ops[1].targetPermissions, '0');
  const r1 = await apply(p1, g.ctx);
  assert.equal(r1.failed, null);
  const arch = g.channels.find((c) => c.id === archivedChannel);
  assert.equal(arch.parent_id, archiveCategory);
  assert.ok(!arch.permission_overwrites.some((o) => o.id === toRole), 'work-group overwrite stripped');
  const everyoneOw = arch.permission_overwrites.find((o) => o.id === HORIZON_GUILD_ID);
  assert.equal(BigInt(everyoneOw.allow) & (P.ViewChannel | P.SendMessages), 0n);
  assert.equal(BigInt(everyoneOw.deny) & (P.ViewChannel | P.SendMessages), P.ViewChannel | P.SendMessages);
  const councilOw = arch.permission_overwrites.find((o) => o.id === '1569448235008004291');
  assert.equal(BigInt(councilOw.allow) & P.SendMessages, 0n, 'SendMessages cleared for archive read-only');
  assert.ok(g.memberList.find((m) => m.user.id === '100000000000000010').roles.includes(toRole));
  assert.ok(g.memberList.find((m) => m.user.id === '100000000000000012').roles.includes(toRole));
  assert.ok(!g.roles.some((r) => r.id === retiredLeadRole), 'empty lead role deleted');
  assert.ok(g.roles.some((r) => r.id === fromRole), 'fromRole kept until a fresh plan confirms 0 remaining');

  // Pass 2: 0 unmigrated holders left and #horizon-gui matches permissions -> deletes retired UI role.
  const p2 = await plan('migration', g.ctx, { migration: 'horizon-gui-merge' });
  assert.deepEqual(p2.ops.map((o) => [o.do, o.id]), [['deleteRole', fromRole]]);
  const r2 = await apply(p2, g.ctx);
  assert.equal(r2.failed, null);
  assert.ok(!g.roles.some((r) => r.id === fromRole));

  // Pass 3: nothing left to do.
  const p3 = await plan('migration', g.ctx, { migration: 'horizon-gui-merge' });
  assert.deepEqual(p3.ops, []);
});

test('horizon-gui-merge: plan hash pins exact batch members and target role permissions, and apply refuses permission escalation or unconfirmed members', async () => {
  const g = makeGuild({
    archivedParent: archiveCategory,
    includeLead: false,
    members: [{ id: '100000000000000010', roles: [fromRole] }],
  });
  const p1 = await plan('migration', g.ctx, { migration: 'horizon-gui-merge' });

  // Changing target role permissions changes plan hash and causes apply to refuse.
  g.roles.find((r) => r.id === toRole).permissions = String(P.Administrator);
  const pEscalated = await plan('migration', g.ctx, { migration: 'horizon-gui-merge' });
  assert.notEqual(p1.hash, pEscalated.hash);
  const failed = await apply(p1, g.ctx);
  assert.ok(failed.failed);
  assert.match(failed.failed.error, /permissions changed/);

  // Restoring permissions and replacing eligible member changes plan hash, and apply never grants to the replacement member.
  g.roles.find((r) => r.id === toRole).permissions = '0';
  g.memberList.splice(1, 1, { user: { id: '100000000000000099' }, roles: [fromRole] });
  const pReplaced = await plan('migration', g.ctx, { migration: 'horizon-gui-merge' });
  assert.notEqual(p1.hash, pReplaced.hash);
  const r = await apply(p1, g.ctx);
  assert.equal(r.failed, null);
  assert.ok(!g.memberList.find((m) => m.user.id === '100000000000000099').roles.includes(toRole), 'unconfirmed member never granted');
});

test('horizon-gui-merge: locks thread posting in Archive and refuses archive apply when channel ACL drifts after planning', async () => {
  const councilId = '1569448235008004291';
  const g = makeGuild({
    archivedParent: archiveCategory,
    archivedOverwrites: [
      { id: HORIZON_GUILD_ID, type: 0, allow: '0', deny: String(P.ViewChannel | P.SendMessages) },
      { id: councilId, type: 0, allow: String(P.ViewChannel | P.SendMessagesInThreads), deny: '0' },
    ],
    includeFrom: false,
    includeLead: false,
  });
  const p = await plan('migration', g.ctx, { migration: 'horizon-gui-merge' });
  assert.equal(p.ops.length, 1);
  assert.equal(p.ops[0].do, 'archiveChannel');
  const plannedCouncil = p.ops[0].body.permission_overwrites.find((o) => o.id === councilId);
  assert.equal(BigInt(plannedCouncil.allow) & ARCHIVE_WRITE_BITS, 0n, 'thread posting cleared');

  // Reordering Discord's returned permission_overwrites produces the exact same plan hash.
  g.channels.find((c) => c.id === archivedChannel).permission_overwrites.reverse();
  const pReversed = await plan('migration', g.ctx, { migration: 'horizon-gui-merge' });
  assert.equal(pReversed.hash, p.hash, 'overwrite order from Discord must not change the plan hash');

  // A newer staff ViewChannel deny added after planning must cause apply to refuse rather than overwrite it.
  g.channels.find((c) => c.id === archivedChannel).permission_overwrites.find((o) => o.id === councilId).deny = String(P.ViewChannel);
  const r = await apply(p, g.ctx);
  assert.ok(r.failed);
  assert.match(r.failed.error, /channel changed since the plan/);
});

test('horizon-gui-merge: keeps retired UI role when replacement lacks SendMessages, drops a source deny, or another channel still references the source role', async () => {
  const g1 = makeGuild({
    archivedParent: archiveCategory,
    includeLead: false,
    guiOverwrites: [
      { id: fromRole, type: 0, allow: String(P.ViewChannel | P.SendMessages), deny: '0' },
      { id: toRole, type: 0, allow: String(P.ViewChannel), deny: '0' },
    ],
    members: [{ id: '100000000000000010', roles: [fromRole, toRole] }],
  });
  const p1 = await plan('migration', g1.ctx, { migration: 'horizon-gui-merge' });
  assert.deepEqual(p1.ops, []);
  assert.match(p1.notes[0], /all permissions held by/);

  const gDeny = makeGuild({
    archivedParent: archiveCategory,
    includeLead: false,
    guiOverwrites: [
      { id: fromRole, type: 0, allow: String(P.ViewChannel), deny: String(P.SendMessages) },
      { id: toRole, type: 0, allow: String(P.ViewChannel), deny: '0' },
    ],
    members: [{ id: '100000000000000010', roles: [fromRole, toRole] }],
  });
  const pDeny = await plan('migration', gDeny.ctx, { migration: 'horizon-gui-merge' });
  assert.deepEqual(pDeny.ops, []);
  assert.match(pDeny.notes[0], /all permissions held by/);

  const g2 = makeGuild({
    archivedParent: archiveCategory,
    includeLead: false,
    extraChannels: [{
      id: '999000000000000001', name: 'extra-room', type: ChannelType.GuildText, parent_id: WORK_GROUPS_CAT, position: 2,
      permission_overwrites: [{ id: fromRole, type: 0, allow: String(P.ViewChannel), deny: '0' }],
    }],
    members: [{ id: '100000000000000010', roles: [fromRole, toRole] }],
  });
  const p2 = await plan('migration', g2.ctx, { migration: 'horizon-gui-merge' });
  assert.deepEqual(p2.ops, []);
  assert.match(p2.notes[0], /#extra-room/);
});

test('in-flight lead-ui resolves to surviving lead-gui role while retired lead-launcher refuses cleanly', () => {
  assert.equal(roleIdFor('lead-ui', {}, HORIZON_GUILD_ID), GOVERNANCE.roles['lead-gui']);
  assert.equal(roleIdFor('lead-launcher', {}, HORIZON_GUILD_ID), null);
  assert.equal(roleIdFor('lead-launcher', { 'lead-launcher': retiredLeadRole }, HORIZON_GUILD_ID), null);
  assert.match(RETIRED_LAUNCHER_LEAD_NOTE, /Launcher lead/);
});

test('horizon-gui-merge: refuses non-Horizon guilds and re-checks before deleting a role if an unmigrated holder appears', async () => {
  const g = makeGuild({
    archivedParent: archiveCategory,
    includeLead: false,
    members: [{ id: '100000000000000010', roles: [fromRole, toRole] }],
  });
  await assert.rejects(plan('migration', { ...g.ctx, guildId: '123456789012345678' }, { migration: 'horizon-gui-merge' }), Refused);
  const p = await plan('migration', g.ctx, { migration: 'horizon-gui-merge' });
  assert.deepEqual(p.ops.map((o) => o.do), ['deleteRole']);
  g.memberList.push({ user: { id: '100000000000000099' }, roles: [fromRole] });
  const r = await apply(p, g.ctx);
  assert.ok(r.failed);
  assert.match(r.failed.error, /do not have the target role yet/);
  assert.ok(g.roles.some((role) => role.id === fromRole), 'role was not deleted');
});
