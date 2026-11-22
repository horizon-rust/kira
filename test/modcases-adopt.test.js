// Startup adoption of the mod-case channels (src/features/modcases.js ensure()), as on main: with empty state it
// finds #mod-flags by the id LAYOUT pins and saves it in state.ownChannels, and `undo case` works there. No Discord.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.KIRA_STATE = join(mkdtempSync(join(tmpdir(), 'kira-adopt-')), 'state.json');
process.env.KIRA_BATCH = 'on';
const { Collection, ChannelType } = await import('discord.js');
const { GUILD_ID } = await import('../src/config.js');
const core = await import('../src/core.js');
const mc = await import('../src/features/modcases.js');
const bm = await import('../src/features/batchmod.js');

test('with empty state, startup adoption records #mod-flags (state.ownChannels), and `undo case` is accepted there', async () => {
  const FLAGS = '1569153649572184208'; // the id LAYOUT pins for #mod-flags
  const ow = () => ({ cache: new Map(), create: async () => {} });
  const chans = new Collection([[FLAGS, { id: FLAGS, name: 'mod-flags', type: ChannelType.GuildText, guildId: GUILD_ID, permissionOverwrites: ow() }]]);
  let made = 0;
  const create = async (d) => { const c = { id: `made${++made}`, name: d.name, type: ChannelType.GuildText, guildId: GUILD_ID, permissionOverwrites: ow() }; chans.set(c.id, c); return c; };
  core.client.guilds.fetch = async () => ({ channels: { cache: chans, fetch: async () => chans, create }, roles: { cache: new Map([['Q', {}]]), everyone: { id: GUILD_ID } }, members: { me: { id: 'KIRA' } } });
  core.state.channels = {};
  core.state.ownChannels = {};
  core.state.ownRoles = { quarantined: 'Q' };
  assert.equal(core.channel('modflags'), undefined, 'channel() is state only: nothing before adoption');
  await mc._test.ensure();
  assert.equal(core.state.ownChannels.modflags, FLAGS, 'adopted by its pinned id, saved in state.ownChannels');
  assert.equal(made, 4, 'the four mod-case channels not there are made, as on main');
  // `undo case #N` from a mod in the adopted #mod-flags is handled (the reply is about the case, not ignored)
  const replies = [];
  const msg = { id: '1', content: 'undo case #999', guildId: GUILD_ID, channelId: FLAGS, channel: chans.get(FLAGS), author: { id: 'mod1', bot: false }, member: { id: 'mod1', permissions: { has: () => true }, roles: { cache: new Map() } }, reply: async (p) => { replies.push(p); } };
  assert.equal(await bm.onMessage(msg), true);
  assert.equal(replies.length, 1);
  const elsewhere = { ...msg, channelId: 'other' };
  assert.equal(await bm.onMessage(elsewhere), false, 'not a staff channel: an ordinary message');
});
