// core.channel(): state only (state.channels, then Kira's own state.ownChannels), as on main. A channel LAYOUT pins is
// NOT found by it: only the release poller's launcher route has a pinned-id fallback (src/releases.js launcherChannel).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.KIRA_STATE = join(mkdtempSync(join(tmpdir(), 'kira-core-')), 'state.json');
const core = await import('../src/core.js');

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
