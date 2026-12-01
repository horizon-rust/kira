// Unit tests for the anti-nuke: what an audit log entry counts as, the per-person window, who is never stopped, the
// roles taken, the alert, and the handler against a fake guild (roles taken, timeout, a bot kicked, /antinuke-restore).
process.env.KIRA_ANTINUKE = 'on';
process.env.KIRA_ANTINUKE_TRUSTED = '333333333333333333, not-an-id';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AuditLogEvent as A, PermissionFlagsBits as P } from 'discord.js';

const kit = await import('../src/antinuke-kit.js');
const { ANTINUKE, GUILD_ID, OWNER_ID } = await import('../src/config.js');
const { state, client } = await import('../src/core.js');
const feature = await import('../src/features/antinuke.js');

const NOW = Date.parse('2026-11-25T12:00:00Z');
// A snowflake for an account made `daysAgo` days before NOW.
const idAged = (daysAgo) => String((BigInt(NOW - daysAgo * 86_400_000) - 1_420_070_400_000n) << 22n);
const DANGER = kit.bits(ANTINUKE.dangerous);

test('anti-nuke config: on with the flag, sane limits, only real ids trusted', () => {
  assert.equal(ANTINUKE.on, true);
  assert.deepEqual(ANTINUKE.trusted, ['333333333333333333']);
  assert.deepEqual(ANTINUKE.limits, { delete: 3, remove: 5, webhook: 3 });
  assert.equal(ANTINUKE.windowMs, 60_000);
  assert.equal(DANGER, P.Administrator | P.ManageGuild | P.ManageWebhooks);
});

test('anti-nuke: account age from a snowflake', () => {
  assert.ok(Math.abs(kit.createdAt(idAged(2)) - (NOW - 2 * 86_400_000)) < 1000);
  assert.equal(kit.createdAt('nope'), null);
  assert.equal(kit.createdAt(undefined), null);
});

test('anti-nuke: what each audit log entry counts as', () => {
  const c = (entry) => kit.classify(entry, { youngDays: 7, dangerous: DANGER, now: NOW });
  assert.deepEqual(c({ action: A.ChannelDelete, targetId: '1', changes: [{ key: 'name', old: 'general' }] }), { kind: 'delete', count: 1, what: 'channel general' });
  assert.equal(c({ action: A.RoleDelete, targetId: '2', changes: [{ key: 'name', old: 'Mod' }] }).what, 'role Mod');
  assert.equal(c({ action: A.EmojiDelete, targetId: '3', changes: [] }).kind, 'delete');
  // Bans and kicks of real accounts count; a raid's fresh accounts don't.
  assert.deepEqual(c({ action: A.MemberBanAdd, targetId: idAged(400) }), { kind: 'remove', count: 1, what: `ban <@${idAged(400)}>` });
  assert.equal(c({ action: A.MemberKick, targetId: idAged(30) }).kind, 'remove');
  assert.equal(c({ action: A.MemberBanAdd, targetId: idAged(2) }), null);
  assert.deepEqual(c({ action: A.MemberPrune, extra: { removed: 40 } }), { kind: 'remove', count: 40, what: 'prune of 40' });
  assert.equal(c({ action: A.MemberPrune, extra: { removed: 0 } }), null);
  assert.equal(c({ action: A.WebhookCreate, targetId: '9', changes: [{ key: 'name', new: 'x' }] }).kind, 'webhook');
  // A role gaining Administrator (or Manage Server, Manage Webhooks) trips at once; other permissions don't count.
  const grant = c({ action: A.RoleUpdate, targetId: '5', changes: [{ key: 'permissions', old: String(P.SendMessages), new: String(P.SendMessages | P.Administrator) }] });
  assert.equal(grant.kind, 'grant');
  assert.match(grant.what, /Administrator/);
  assert.equal(c({ action: A.RoleUpdate, targetId: '5', changes: [{ key: 'permissions', old: String(P.Administrator), new: String(P.Administrator | P.SendMessages) }] }), null);
  assert.equal(c({ action: A.RoleUpdate, targetId: '5', changes: [{ key: 'permissions', old: '0', new: String(P.BanMembers) }] }), null);
  assert.equal(c({ action: A.RoleCreate, targetId: '6', changes: [{ key: 'name', new: 'evil' }, { key: 'permissions', new: String(P.ManageGuild) }] }).what, 'ManageGuild given to role evil');
  assert.equal(c({ action: A.RoleUpdate, targetId: '5', changes: [{ key: 'color', old: 1, new: 2 }] }), null);
  assert.equal(c({ action: A.BotAdd, targetId: '7' }).kind, 'bot');
  assert.equal(c({ action: A.MessageDelete, targetId: '8' }), null);
  assert.equal(c({ action: A.ChannelCreate, targetId: '8' }), null);
});

test('anti-nuke: who is never stopped', () => {
  const o = { ownerId: 'ludo', guildOwnerId: 'gowner', kiraId: 'kira', trusted: ['t1'] };
  for (const id of ['ludo', 'gowner', 'kira', 't1', null, undefined]) assert.equal(kit.exempt(id, o), true, String(id));
  assert.equal(kit.exempt('mod1', o), false);
  assert.equal(kit.exempt('mod1', { ...o, guildOwnerId: undefined, kiraId: null }), false);
});

test('anti-nuke: the window trips once at the limit, per person and kind, and forgets after a minute', () => {
  const t = kit.tracker({ limits: { delete: 3, remove: 5, webhook: 3 }, windowMs: 60_000 });
  const del = { kind: 'delete', count: 1, what: 'channel x' };
  assert.equal(t.hit('a', del, 0).tripped, false);
  assert.equal(t.hit('a', del, 10_000).tripped, false);
  assert.equal(t.hit('b', del, 10_000).tripped, false); // someone else's deletes don't add up
  assert.equal(t.hit('a', { kind: 'remove', count: 1, what: 'ban' }, 11_000).tripped, false); // nor another kind
  const third = t.hit('a', del, 20_000);
  assert.equal(third.tripped, true);
  assert.equal(third.total, 3);
  assert.equal(third.recent.length, 4);
  assert.equal(t.hit('a', del, 21_000).tripped, false); // once
  assert.equal(t.isTripped('a'), true);
  // Spread out over more than a minute: never.
  assert.equal(t.hit('c', del, 0).tripped, false);
  assert.equal(t.hit('c', del, 40_000).tripped, false);
  assert.equal(t.hit('c', del, 100_001).tripped, false);
  // A prune counts its members; a grant trips at once; a bot never does.
  assert.equal(t.hit('d', { kind: 'remove', count: 40, what: 'prune' }, 0).tripped, true);
  assert.equal(t.hit('e', { kind: 'grant', count: 1, what: 'admin' }, 0).tripped, true);
  assert.equal(t.hit('f', { kind: 'bot', count: 1, what: 'bot' }, 0).tripped, false);
  t.clear('a');
  assert.equal(t.isTripped('a'), false);
});

test('anti-nuke: the roles taken, and staff roles above Kira', () => {
  const roles = [{ id: 'ev', managed: false, editable: true }, { id: 'senior', managed: false, editable: true }, { id: 'boost', managed: true, editable: true }, { id: 'top', managed: false, editable: false }];
  assert.deepEqual(kit.rolesToTake(roles, { everyone: 'ev' }), { take: ['senior'], keep: ['boost', 'top'] });
  const all = [
    { name: 'Kira', position: 10, permissions: P.Administrator, managed: true },
    { name: 'Chief', position: 12, permissions: P.BanMembers, managed: false },
    { name: 'Cosmetic', position: 15, permissions: 0n, managed: false },
    { name: 'Senior', position: 8, permissions: P.ManageChannels, managed: false },
  ];
  assert.deepEqual(kit.rolesAboveKira(all, { kiraPosition: 10, power: kit.POWER }), ['Chief']);
});

test('anti-nuke: the alert names who, why, what Kira did and how to undo it', () => {
  const text = kit.alertText({ actorId: '42', isBot: false, reason: 'deleted 3 channels', recent: [{ what: 'channel general' }, { what: 'channel rules' }], outcome: { taken: ['a', 'b'], timeout: true, failed: ['take Owner (above Kira\'s role)'] }, ownerIds: [OWNER_ID, OWNER_ID, null], modPing: '<@&m>' });
  assert.match(text, new RegExp(`<@${OWNER_ID}> <@&m>`));
  assert.match(text, /<@42> deleted 3 channels/);
  assert.match(text, /took 2 role\(s\), timed them out, \*\*could not\*\*: take Owner/);
  assert.match(text, /• channel general\n• channel rules/);
  assert.match(text, /\/kira-setup step:layout/);
  assert.match(text, /\/antinuke-restore/);
  assert.ok(text.length < 2000);
  assert.match(kit.reasonFor('remove', 5, { limits: ANTINUKE.limits, windowMs: 60_000 }), /banned\/kicked 5 members in 60 s \(limit 5\)/);
});

// ── The handler, against a fake guild ──────────────────────────────────────

function fakeGuild() {
  const calls = { removed: [], added: [], timeouts: [], kicks: [], sent: [], dms: [] };
  const role = (id, o = {}) => ({ id, name: id, managed: false, editable: true, ...o });
  const roleCache = new Map([[GUILD_ID, role(GUILD_ID)], ['senior', role('senior')], ['helper', role('helper')], ['boost', role('boost', { managed: true })]]);
  const members = new Map();
  const member = (id, roleIds, { bot = false } = {}) => {
    const m = {
      id, user: { id, bot, tag: `${id}#0` }, communicationDisabledUntilTimestamp: null,
      roles: {
        cache: new Map(roleIds.map((r) => [r, roleCache.get(r)])),
        remove: async (ids) => { calls.removed.push([id, ids]); for (const r of ids) m.roles.cache.delete(r); },
        add: async (ids) => { calls.added.push([id, ids]); for (const r of ids) m.roles.cache.set(r, roleCache.get(r)); },
      },
      timeout: async (ms) => { calls.timeouts.push([id, ms]); m.communicationDisabledUntilTimestamp = ms ? Date.now() + ms : null; },
      kick: async () => { calls.kicks.push(id); members.delete(id); },
    };
    members.set(id, m);
    return m;
  };
  const guild = { id: GUILD_ID, ownerId: '999999999999999999', roles: { cache: roleCache }, members: { fetch: async (id) => { if (!members.has(id)) throw new Error('Unknown Member'); return members.get(id); } } };
  return { guild, calls, member };
}

async function withFake(fn) {
  const f = fakeGuild();
  const before = { modlog: state.channels.modlog, user: client.user, fetch: client.users.fetch };
  state.channels.modlog = 'log-channel';
  client.channels.cache.set('log-channel', { send: async (m) => { f.calls.sent.push(m); } });
  client.user = { id: 'kira-id' };
  client.users.fetch = async () => ({ send: async (m) => { f.calls.dms.push(m); } });
  state.antinuke.contained = {};
  feature._test.reset();
  try { await fn(f); } finally {
    client.channels.cache.delete('log-channel');
    state.channels.modlog = before.modlog;
    client.user = before.user;
    client.users.fetch = before.fetch;
  }
}

const del = (n) => ({ kind: 'delete', count: 1, what: `channel c${n}` });

test('anti-nuke handler: three deletes in a minute → roles taken (kept), timed out, the owners and the mods pinged', async () => {
  await withFake(async ({ guild, calls, member }) => {
    member('111111111111111111', [GUILD_ID, 'senior', 'helper', 'boost']);
    await feature.note(guild, '111111111111111111', del(1), 0);
    await feature.note(guild, '111111111111111111', del(2), 1000);
    assert.equal(calls.removed.length, 0);
    await feature.note(guild, '111111111111111111', del(3), 2000);
    assert.deepEqual(calls.removed, [['111111111111111111', ['senior', 'helper']]]); // not @everyone, not the boost role
    assert.deepEqual(calls.timeouts, [['111111111111111111', ANTINUKE.timeoutMs]]);
    assert.deepEqual(state.antinuke.contained['111111111111111111'].roles, ['senior', 'helper']);
    assert.equal(calls.sent.length, 1);
    assert.match(calls.sent[0].content, /Anti-nuke/);
    assert.match(calls.sent[0].content, /channel c1/);
    assert.deepEqual(calls.sent[0].allowedMentions.users, [OWNER_ID, guild.ownerId]);
    assert.equal(calls.dms.length, 2); // Kira's owner and the server owner
    // A fourth delete doesn't do it all again.
    await feature.note(guild, '111111111111111111', del(4), 3000);
    assert.equal(calls.removed.length, 1);
    assert.equal(calls.sent.length, 1);
  });
});

test('anti-nuke handler: Kira\'s owner, the server owner, Kira and trusted ids are never stopped; other guilds are ignored', async () => {
  await withFake(async ({ guild, calls, member }) => {
    for (const id of [OWNER_ID, guild.ownerId, 'kira-id', '333333333333333333']) {
      member(id, ['senior']);
      for (let n = 0; n < 5; n++) await feature.note(guild, id, del(n), n);
    }
    await feature.note({ ...guild, id: 'other-guild' }, '111111111111111111', { kind: 'grant', count: 1, what: 'x' }, 0);
    assert.equal(calls.removed.length, 0);
    assert.equal(calls.sent.length, 0);
  });
});

test('anti-nuke handler: a bot that wrecks is kicked; adding a bot only alerts', async () => {
  await withFake(async ({ guild, calls, member }) => {
    member('444444444444444444', ['helper', 'boost'], { bot: true });
    await feature.note(guild, '444444444444444444', { kind: 'webhook', count: 3, what: 'webhooks' }, 0);
    assert.deepEqual(calls.kicks, ['444444444444444444']);
    assert.equal(calls.timeouts.length, 0);
    assert.match(calls.sent[0].content, /\(a bot\)/);
    member('555555555555555555', ['senior']);
    await feature.note(guild, '555555555555555555', { kind: 'bot', count: 1, what: 'bot <@7> added' }, 0);
    assert.equal(calls.removed.length, 1); // only the first one's
    assert.match(calls.sent[1].content, /added a bot/);
  });
});

test('anti-nuke handler: a role Kira cannot take is reported, and mass bans through Kira\'s /ban count for the mod', async () => {
  await withFake(async ({ guild, calls, member }) => {
    guild.roles.cache.set('top', { id: 'top', name: 'Chief', managed: false, editable: false });
    member('666666666666666666', ['senior', 'top']);
    for (let n = 0; n < 5; n++) await feature.noteModAction(guild, '666666666666666666', 'ban', idAged(400 + n));
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(calls.removed, [['666666666666666666', ['senior']]]);
    assert.match(calls.sent[0].content, /could not\*\*: take Chief \(above Kira's role\)/);
    // Banning a raid's fresh accounts doesn't count.
    member('777777777777777777', ['senior']);
    for (let n = 0; n < 8; n++) await feature.noteModAction(guild, '777777777777777777', 'ban', idAged(0));
    assert.equal(calls.removed.length, 1);
  });
});

test('/antinuke-restore: only the owners or a trusted admin; gives the roles back and ends the timeout', async () => {
  await withFake(async ({ guild, calls, member }) => {
    member('111111111111111111', ['senior', 'helper']);
    for (let n = 0; n < 3; n++) await feature.note(guild, '111111111111111111', del(n), n);
    assert.ok(state.antinuke.contained['111111111111111111']);
    const replies = [];
    const i = (userId) => ({ user: { id: userId, tag: 'x' }, guild, options: { getUser: () => ({ id: '111111111111111111', tag: 'mod#0' }) }, reply: async (r) => { replies.push(r.content); } });
    await feature.handlers['antinuke-restore'](i('222222222222222222'));
    assert.match(replies[0], /Only Kira's owner/);
    assert.equal(calls.added.length, 0);
    await feature.handlers['antinuke-restore'](i(OWNER_ID));
    assert.deepEqual(calls.added, [['111111111111111111', ['senior', 'helper']]]);
    assert.deepEqual(calls.timeouts.at(-1), ['111111111111111111', null]);
    assert.equal(state.antinuke.contained['111111111111111111'], undefined);
    assert.match(replies[1], /Gave 2 role/);
  });
});

test('anti-nuke: one slash command when on', () => {
  assert.deepEqual(feature.commands.map((c) => c.name), ['antinuke-restore']);
});
