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

test('startup migration clears proof, rank state and roles when the stored GitHub id conflicts', async () => {
  const roles = new Set(['CONTRIBUTOR', 'IRON']);
  const member = { id: 'member', roles: { cache: roles, remove: async (role) => roles.delete(role) }, permissions: { has: () => false }, user: { bot: false, username: 'member' } };
  core.state.roles.contributor = 'CONTRIBUTOR';
  core.state.roles.iron = 'IRON';
  core.save({ setup: true });
  core.client.guilds.cache.set(GUILD_ID, { members: { cache: new Map([['member', member]]), fetch: async (id) => id === 'member' ? member : null } });
  work.links = { member: { id: 'old-id', login: 'same-login' } };
  work.verified = { member: { id: 'old-id', login: 'same-login' } };
  work.ranks = { member: { key: 'iron', login: 'same-login', count: 10 } };
  wb._test.setGitHub({
    graphql: async () => ({ data: { node: { databaseId: 'new-id', id: 'U_new', login: 'same-login' } } }),
    get: async () => null,
  });
  assert.equal(await wb.migrateLinks(), true);
  assert.equal(work.verified.member, undefined);
  assert.equal(work.ranks.member, undefined);
  assert.equal(roles.has('CONTRIBUTOR'), false);
  assert.equal(roles.has('IRON'), false);
});

test('startup migration cleans a conflicting proof even when the stored link is current', async () => {
  const roles = new Set(['CONTRIBUTOR', 'IRON']);
  const member = { id: 'member', roles: { cache: roles, remove: async (role) => roles.delete(role) }, permissions: { has: () => false }, user: { bot: false, username: 'member' } };
  core.state.roles.contributor = 'CONTRIBUTOR';
  core.state.roles.iron = 'IRON';
  core.save({ setup: true });
  core.client.guilds.cache.set(GUILD_ID, { members: { cache: new Map([['member', member]]), fetch: async (id) => id === 'member' ? member : null } });
  work.links = { member: { id: 'same-id', login: 'same-login' } };
  work.verified = { member: { id: 'old-proof', login: 'same-login' } };
  work.ranks = { member: { key: 'iron', login: 'same-login', count: 10 } };
  wb._test.setGitHub({
    graphql: async () => ({ data: { node: { databaseId: 'same-id', id: 'U_same', login: 'same-login' } } }),
    get: async () => null,
  });
  assert.equal(await wb.migrateLinks(), true);
  assert.equal(work.verified.member, undefined);
  assert.equal(work.ranks.member, undefined);
  assert.equal(roles.has('CONTRIBUTOR'), false);
  assert.equal(roles.has('IRON'), false);
});
