// Level roles against a fake member whose role manager works like discord.js: a single add or remove is one request
// that leaves the member cache as it was, and an array remove writes the whole role list from that cache.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'kira-levels-'));
process.env.KIRA_STATE = join(dir, 'state.json');
process.env.GITHUB_TOKEN = 'test-token-not-used';
const { LEVELS } = await import('../src/config.js');
const { state } = await import('../src/core.js');
const levels = await import('../src/features/levels.js');

state.roles.lvl5 = 'role-lvl5';
state.roles.lvl10 = 'role-lvl10';
LEVELS.messageXp = [100, 100];

function member(id, roles) {
  const server = new Set(roles);
  const cache = new Map(roles.map((r) => [r, {}]));
  return {
    server,
    id,
    roles: {
      cache,
      add: async (r) => { if (Array.isArray(r)) throw new Error('array add not modelled'); server.add(r); },
      remove: async (r) => {
        if (Array.isArray(r)) { server.clear(); for (const k of cache.keys()) if (!r.includes(k)) server.add(k); } else server.delete(r);
      },
    },
  };
}
const message = (m) => ({ member: m, author: { id: m.id }, channelId: 'chat', channel: { parentId: null, send: async () => {} } });
// XP that puts a member this far below the start of level 10: levels 0-9 need 100, 155, 220, ... (5n² + 50n + 100).
const level10 = Array.from({ length: 10 }, (_, n) => 5 * n * n + 50 * n + 100).reduce((a, b) => a + b);

test('reaching level 10 gives lvl 10 and takes lvl 5', async () => {
  const m = member('200000000000000001', ['role-lvl5', 'role-other']);
  state.levels[m.id] = { xp: level10 - 50, messages: 0, voiceMin: 0 };
  await levels.onMessage(message(m));
  assert.deepEqual([...m.server].sort(), ['role-lvl10', 'role-other']);
});

test('a member at level 10 without the role gets it back on their next message', async () => {
  const m = member('200000000000000002', []);
  state.levels[m.id] = { xp: level10 + 10, messages: 0, voiceMin: 0 };
  await levels.onMessage(message(m));
  assert.deepEqual([...m.server], ['role-lvl10']);
});
