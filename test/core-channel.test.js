// core.channel(): the runtime finds a channel LAYOUT pins by id even when state has no entry (a plain restart, no setup).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.KIRA_STATE = join(mkdtempSync(join(tmpdir(), 'kira-core-')), 'state.json');
const core = await import('../src/core.js');

test('channel(): state, then Kira\'s own channels, then the id LAYOUT pins (#dev-updates)', () => {
  const pinned = { id: '1563944017610408096', name: 'dev-updates' };
  core.client.channels.cache.set(pinned.id, pinned);
  core.state.channels = {};
  assert.equal(core.channel('updates'), pinned, 'no state entry: the pinned id');
  const other = { id: '5', name: 'elsewhere' };
  core.client.channels.cache.set('5', other);
  core.state.channels.updates = '5';
  assert.equal(core.channel('updates'), other, 'the state wins');
  delete core.state.channels.updates;
  assert.equal(core.channel('memes'), undefined, 'not pinned, not in state: nothing');
  core.client.channels.cache.delete(pinned.id);
  core.client.channels.cache.delete('5');
});
