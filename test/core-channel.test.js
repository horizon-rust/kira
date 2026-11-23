// core.channel(): state only (state.channels, then Kira's own state.ownChannels), as on main. A channel LAYOUT pins is
// NOT found by it: only the release poller's launcher route has a pinned-id fallback (src/releases.js launcherChannel).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.KIRA_STATE = join(mkdtempSync(join(tmpdir(), 'kira-core-')), 'state.json');
const core = await import('../src/core.js');
const { room: fakeRoom } = await import('./room-fake.js');

test('channel(): state, then Kira\'s own channels; never the id LAYOUT pins', () => {
  const pinned = { id: '1563944017610408096', name: 'dev-updates' };
  core.client.channels.cache.set(pinned.id, pinned);
  core.state.channels = {};
  core.state.ownChannels = {};
  assert.equal(core.channel('updates'), undefined, 'no state entry: nothing (features stay off until setup)');
  core.state.ownChannels.updates = pinned.id;
  assert.equal(core.channel('updates'), pinned);
  const other = { id: '5', name: 'elsewhere' };
  core.client.channels.cache.set('5', other);
  core.state.channels.updates = '5';
  assert.equal(core.channel('updates'), other, 'state.channels wins');
  core.client.channels.cache.delete(pinned.id);
  core.client.channels.cache.delete('5');
});

test('modlog(): a split-off channel falls back to #mod-log, but the Team-only #kira-handoffs never does', async () => {
  const sent = [];
  const room = (id, acl = 'public') => fakeRoom({ id, acl, send: async (m) => { sent.push([id, m.embeds[0].data.title]); } });
  core.client.channels.cache.set('ML', room('ML'));
  core.client.channels.cache.set('KH', room('KH', 'team'));
  core.state.channels = { modlog: 'ML' };
  core.state.ownChannels = {};
  await core.modlog('case', 'x', 0, [], 'modactions');
  assert.deepEqual(sent, [['ML', 'case']], 'an ordinary split-off channel not made yet: #mod-log');
  sent.length = 0;
  await core.modlog('handoff', 'x', 0, [], 'kirahandoffs');
  assert.deepEqual(sent, [], 'unbound: nothing, not #mod-log');
  core.state.channels.kirahandoffs = 'GONE'; // bound, but not cached
  assert.equal(await core.modlog('handoff', 'x', 0, [], 'kirahandoffs'), null);
  assert.deepEqual(sent, []);
  core.state.channels.kirahandoffs = 'KH';
  await core.modlog('handoff', 'x', 0, [], 'kirahandoffs');
  assert.deepEqual(sent, [['KH', 'handoff']]);
  core.client.channels.cache.set('KH', fakeRoom({ id: 'KH', acl: 'old-staff', send: async (m) => { sent.push(['KH', m.embeds[0].data.title]); } }));
  sent.length = 0;
  assert.equal(await core.modlog('handoff', 'x', 0, [], 'kirahandoffs'), null, 'still carrying the old Staff ACL (a Mod tier may view it): nothing is sent');
  assert.deepEqual(sent, []);
  core.client.channels.cache.set('KH', { id: 'KH', send: async () => { sent.push('x'); } });
  assert.equal(await core.modlog('handoff', 'x', 0, [], 'kirahandoffs'), null, 'overwrites unavailable: fails closed');
  assert.deepEqual(sent, []);
  for (const acl of ['member-grant', 'shared-role']) {
    core.client.channels.cache.set('KH', fakeRoom({ id: 'KH', acl, send: async (m) => { sent.push(['KH', m.embeds[0].data.title]); } }));
    assert.equal(await core.modlog('handoff', 'x', 0, [], 'kirahandoffs'), null, `${acl}: an ordinary member or a shared role may view it`);
  }
  assert.deepEqual(sent, []);
  core.client.channels.cache.set('KH', fakeRoom({ id: 'KH', acl: 'kira-and-owner', send: async (m) => { sent.push(['KH', m.embeds[0].data.title]); } }));
  await core.modlog('handoff', 'x', 0, [], 'kirahandoffs');
  assert.deepEqual(sent, [['KH', 'handoff']], 'Kira herself, the owner and her managed bot role are fine');
});
