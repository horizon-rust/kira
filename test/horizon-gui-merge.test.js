import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ChannelType, PermissionFlagsBits as P, Routes } from 'discord.js';
import { HORIZON_GUILD_ID, HORIZON_GUI_MERGE } from '../src/config.js';
import { plan, apply, Refused } from '../src/setup-plan.js';

const BOT_ID = '900000000000000001';
const BOT_ROLE = '900000000000000002';
const OWNER_ID = '900000000000000003';
const WORK_GROUPS_CAT = '1574559667814924319';
const { fromRole, toRole, retiredLeadRole, guiChannel, archivedChannel, archivedName, archiveCategory } = HORIZON_GUI_MERGE;

function makeGuild({
  archivedParent = WORK_GROUPS_CAT,
  archivedChName = archivedName,
  guiGrantsTo = true,
  includeFrom = true,
  includeLead = true,
  members = [],
} = {}) {
  const roles = [
    { id: HORIZON_GUILD_ID, name: '@everyone', position: 0, managed: false, permissions: '0' },
    { id: BOT_ROLE, name: 'Kira', position: 100, managed: true, permissions: '8' },
    { id: toRole, name: '🎛️ Horizon GUI', position: 20, managed: false, permissions: '0' },
    ...(includeFrom ? [{ id: fromRole, name: '🎛️ UI', position: 19, managed: false, permissions: '0' }] : []),
    ...(includeLead ? [{ id: retiredLeadRole, name: '🧭 Launcher lead', position: 40, managed: false, permissions: '0' }] : []),
  ];
  const channels = [
    { id: WORK_GROUPS_CAT, name: 'Work groups', type: ChannelType.GuildCategory, position: 8 },
    { id: archiveCategory, name: 'Archive', type: ChannelType.GuildCategory, position: 12 },
    { id: archivedChannel, name: archivedChName, type: ChannelType.GuildText, parent_id: archivedParent, position: 0 },
    {
      id: guiChannel, name: '🎛️・horizon-gui', type: ChannelType.GuildText, parent_id: WORK_GROUPS_CAT, position: 1,
      permission_overwrites: guiGrantsTo ? [{ id: toRole, type: 0, allow: String(P.ViewChannel), deny: '0' }] : [],
    },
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

test('horizon-gui-merge: moves #launcher-archived to Archive, grants missing Horizon GUI holders, then deletes retired roles only once drained', async () => {
  const g = makeGuild({
    members: [
      { id: '100000000000000010', roles: [fromRole] },
      { id: '100000000000000011', roles: [fromRole, toRole] },
      { id: '100000000000000012', roles: [fromRole] },
      { id: '100000000000000013', roles: [toRole] },
    ],
  });

  // Pass 1: moves launcher-archived, grants Horizon GUI to the 2 missing members, deletes empty Launcher lead (does NOT delete UI yet).
  const p1 = await plan('migration', g.ctx, { migration: 'horizon-gui-merge' });
  assert.deepEqual(p1.ops.map((o) => o.do), ['archiveChannel', 'migrateRoleHolders', 'deleteRole']);
  assert.equal(p1.ops[2].id, retiredLeadRole);
  const r1 = await apply(p1, g.ctx);
  assert.equal(r1.failed, null);
  assert.equal(g.channels.find((c) => c.id === archivedChannel).parent_id, archiveCategory);
  assert.ok(g.memberList.find((m) => m.user.id === '100000000000000010').roles.includes(toRole));
  assert.ok(g.memberList.find((m) => m.user.id === '100000000000000012').roles.includes(toRole));
  assert.ok(!g.roles.some((r) => r.id === retiredLeadRole), 'empty lead role deleted');
  assert.ok(g.roles.some((r) => r.id === fromRole), 'fromRole kept until a fresh plan confirms 0 remaining');

  // Pass 2: 0 unmigrated holders left and #horizon-gui grants View Channel to Horizon GUI -> deletes retired UI role.
  const p2 = await plan('migration', g.ctx, { migration: 'horizon-gui-merge' });
  assert.deepEqual(p2.ops.map((o) => [o.do, o.id]), [['deleteRole', fromRole]]);
  const r2 = await apply(p2, g.ctx);
  assert.equal(r2.failed, null);
  assert.ok(!g.roles.some((r) => r.id === fromRole));

  // Pass 3: nothing left to do.
  const p3 = await plan('migration', g.ctx, { migration: 'horizon-gui-merge' });
  assert.deepEqual(p3.ops, []);
});

test('horizon-gui-merge: keeps retired UI role if #horizon-gui lacks View Channel for Horizon GUI, and keeps non-empty lead role', async () => {
  const g = makeGuild({
    archivedParent: archiveCategory,
    guiGrantsTo: false,
    members: [
      { id: '100000000000000010', roles: [fromRole, toRole] },
      { id: '100000000000000020', roles: [retiredLeadRole] },
    ],
  });
  const p = await plan('migration', g.ctx, { migration: 'horizon-gui-merge' });
  assert.deepEqual(p.ops, []);
  assert.equal(p.notes.length, 2);
  assert.match(p.notes[0], /does not grant View Channel/);
  assert.match(p.notes[1], /still has holders/);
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
  // Another member acquires the retired role without Horizon GUI before apply runs.
  g.memberList.push({ user: { id: '100000000000000099' }, roles: [fromRole] });
  const r = await apply(p, g.ctx);
  assert.ok(r.failed);
  assert.match(r.failed.error, /do not have the target role yet/);
  assert.ok(g.roles.some((role) => role.id === fromRole), 'role was not deleted');
});
