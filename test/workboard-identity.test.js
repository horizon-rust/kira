import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.KIRA_STATE = join(mkdtempSync(join(tmpdir(), 'kira-identity-')), 'state.json');
process.env.GITHUB_TOKEN = 'test-token-not-used';
const { GUILD_ID } = await import('../src/config.js');
const core = await import('../src/core.js');
const wb = await import('../src/features/workboard.js');

const work = wb._test.work;
work.links = { member: { id: '165512828', login: 'Detimes' } };
work.verified = { member: { id: '165512828', login: 'Detimes' } };
work.ranks = { member: { key: 'diamond', login: 'Detimes', count: 120, at: Date.now(), scope: 'horizon-core' } };
core.client.guilds.cache.set(GUILD_ID, { members: { cache: new Map(), fetch: async () => null } });

test('startup migration refreshes a renamed login from the stored numeric identity and keeps rank proof', async () => {
  let nodeId;
  wb._test.setGitHub({
    graphql: async (query, variables) => {
      nodeId = variables.id;
      return { data: { node: { databaseId: 165512828, id: 'U_kgDOCd2GfA', login: 'LionSpacer' } } };
    },
    get: async () => null,
  });
  assert.equal(await wb.migrateLinks(), true);
  assert.equal(nodeId, 'MDQ6VXNlcjE2NTUxMjgyOA==');
  assert.deepEqual(work.links.member, { id: '165512828', nodeId: 'U_kgDOCd2GfA', login: 'LionSpacer' });
  assert.deepEqual(work.verified.member, { id: '165512828', nodeId: 'U_kgDOCd2GfA', login: 'LionSpacer' });
  assert.equal(work.ranks.member.login, 'LionSpacer');
});
