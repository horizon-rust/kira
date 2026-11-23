import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ChannelType, MessageFlags, PermissionsBitField } from 'discord.js';
import { createAnnouncementFeature } from '../src/features/announcements.js';

const GUILD = '100000000000000001';
const AUTHOR = '100000000000000002';
const TEAM = '100000000000000003';
const BIG_NEWS = '100000000000000004';
const ANNOUNCEMENTS = '100000000000000005';
const UPDATES = '100000000000000006';
const OTHER = '100000000000000007';
const NOTICE = '100000000000000008';
const URL = `https://discord.com/channels/${GUILD}/${ANNOUNCEMENTS}/${NOTICE}`;

function fixture(on = true) {
  const settings = { time: 1000, staff: true, canWrite: true, pingRoleId: BIG_NEWS };
  const member = { roles: { cache: new Map([[TEAM, {}]]) } };
  const roles = new Map([[BIG_NEWS, { id: BIG_NEWS, name: 'Big News' }]]);
  const sent = [], audited = [];
  const makeChannel = (id, type) => ({
    guildId: GUILD, type,
    permissionsFor: () => new PermissionsBitField(settings.canWrite ? ['ViewChannel', 'SendMessages'] : ['ViewChannel']),
    send: async (payload) => { sent.push({ id, payload }); return { url: URL }; },
  });
  const channels = new Map([
    [ANNOUNCEMENTS, makeChannel(ANNOUNCEMENTS, ChannelType.GuildAnnouncement)],
    [UPDATES, makeChannel(UPDATES, ChannelType.GuildText)],
  ]);
  const guild = {
    channels: { fetch: async (id, { force }) => { assert.equal(force, true); return channels.get(id); } },
    members: { fetch: async ({ user, force }) => { assert.equal(user, AUTHOR); assert.equal(force, true); return member; } },
    roles: { fetch: async () => roles },
  };
  const feature = createAnnouncementFeature({
    on, guildId: GUILD,
    destinations: {
      announcements: { id: ANNOUNCEMENTS, name: '#announcements', bigNews: true },
      'dev-updates': { id: UPDATES, name: '#dev-updates', bigNews: false },
    },
    newsName: 'Big News', newsId: () => settings.pingRoleId, pingRoles: [TEAM],
    staff: () => settings.staff, audit: async (...args) => audited.push(args), now: () => settings.time,
  });
  function interaction({ user = AUTHOR, guildId = GUILD, destination = 'announcements', ping, customId, body } = {}) {
    const said = [];
    return {
      said, guild, guildId, member, user: { id: user }, id: NOTICE, customId,
      options: { getString: (key) => key === 'destination' ? destination : ping },
      fields: { getTextInputValue: () => body },
      isModalSubmit: () => body !== undefined, isButton: () => body === undefined,
      showModal: async (m) => said.push(m.toJSON()),
      reply: async (m) => said.push(m), editReply: async (m) => said.push(m), update: async (m) => said.push(m),
      deferReply: async (m) => said.push(m), deferUpdate: async () => {},
    };
  }
  return { feature, interaction, settings, member, roles, sent, audited };
}

async function preview(f, { destination, ping, body = '**Test**\n\n@everyone and <@&100000000000000099>' } = {}) {
  const start = f.interaction({ destination, ping });
  await f.feature.handlers.announce(start);
  const form = f.interaction({ customId: start.said[0].custom_id, body });
  await f.feature.interact(form);
  assert.equal(form.said[0].flags, MessageFlags.Ephemeral);
  assert.equal(f.sent.length, 0);
  const response = form.said.at(-1);
  const [post, discard] = response.components[0].toJSON().components.map((button) => button.custom_id);
  return { post, discard, response };
}

test('a silent private preview can publish once, with only the approved Big News role mentioned', async () => {
  const f = fixture();
  const p = await preview(f, { ping: 'big-news' });
  assert.deepEqual(p.response.allowedMentions, { parse: [] });
  assert.match(p.response.content, new RegExp(`^<@&${BIG_NEWS}>`));
  const wrong = f.interaction({ user: OTHER, customId: p.post });
  await f.feature.interact(wrong);
  assert.match(wrong.said[0].content, /another person/);
  await Promise.all([
    f.feature.interact(f.interaction({ customId: p.post })),
    f.feature.interact(f.interaction({ customId: p.post })),
  ]);
  assert.deepEqual(f.sent, [{
    id: ANNOUNCEMENTS,
    payload: { content: p.response.content, allowedMentions: { parse: [], roles: [BIG_NEWS] }, nonce: NOTICE, enforceNonce: true },
  }]);
  assert.deepEqual(f.audited, [[AUTHOR, URL, BIG_NEWS]]);
});

test('a changed role binding or revoked channel access stops a confirmed post', async () => {
  const f = fixture();
  let p = await preview(f, { ping: 'big-news' });
  f.settings.pingRoleId = OTHER;
  f.roles.set(OTHER, { id: OTHER, name: 'Big News' });
  const moved = f.interaction({ customId: p.post });
  await f.feature.interact(moved);
  assert.match(moved.said.at(-1).content, /changed/);
  p = await preview(f, { destination: 'dev-updates' });
  f.settings.canWrite = false;
  await f.feature.interact(f.interaction({ customId: p.post }));
  assert.deepEqual(f.sent, []);
});

test('flag, server and ping restrictions apply before a form opens', async () => {
  const off = fixture(false);
  assert.deepEqual(off.feature.commands, []);
  assert.deepEqual(off.feature.handlers, {});
  const f = fixture();
  const command = f.feature.commands[0].toJSON();
  assert.deepEqual(command.options[0].choices.map((c) => c.value), ['announcements', 'dev-updates']);
  for (const options of [{ guildId: OTHER }, { destination: 'dev-updates', ping: 'big-news' }, { destination: 'releases' }]) {
    const start = f.interaction(options);
    await f.feature.handlers.announce(start);
    assert.equal(start.said[0].flags, MessageFlags.Ephemeral);
  }
  f.member.roles.cache.clear();
  const blocked = f.interaction({ ping: 'big-news' });
  await f.feature.handlers.announce(blocked);
  assert.match(blocked.said[0].content, /Horizon Team and Council/);
});

test('an unpinged development update stays silent and discard and expiry invalidate a preview', async () => {
  const f = fixture();
  const canceled = await preview(f);
  await f.feature.interact(f.interaction({ customId: canceled.discard }));
  await f.feature.interact(f.interaction({ customId: canceled.post }));
  const expired = await preview(f);
  f.settings.time += 5 * 60_000;
  await f.feature.interact(f.interaction({ customId: expired.post }));
  const ready = await preview(f, { destination: 'dev-updates' });
  await f.feature.interact(f.interaction({ customId: ready.post }));
  assert.equal(f.sent.length, 1);
  assert.equal(f.sent[0].id, UPDATES);
  assert.deepEqual(f.sent[0].payload.allowedMentions, { parse: [], roles: [] });
});
