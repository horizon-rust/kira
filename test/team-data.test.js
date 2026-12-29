// The Team dashboard's data (src/team-data.js): decisions, the Team kanban.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStaffStore } from '../src/staff-store.js';
import * as team from '../src/team-data.js';

const T0 = Date.UTC(2026, 9, 30, 12);
const DAY = 86_400_000;
const fresh = () => openStaffStore(join(mkdtempSync(join(tmpdir(), 'kira-team-')), 'staff.json'));

test('links: github.com and playhorizon.dev over https, #123, repo paths; nothing else', () => {
  assert.equal(team.link('#678'), '#678');
  assert.equal(team.link('docs/benchmark.md'), 'docs/benchmark.md');
  assert.equal(team.link('README.md'), 'README.md');
  assert.equal(team.link('https://github.com/horizon-rust/horizon/pull/1'), 'https://github.com/horizon-rust/horizon/pull/1');
  for (const bad of ['http://github.com/x', 'https://evil.example/x', 'javascript:alert(1)', '../etc/passwd', 'evil.com/x']) assert.throws(() => team.link(bad), /link|Links/, bad);
});

test('decisions: recorded with who and when; edits keep history; withdrawn stays listed', () => {
  const store = fresh();
  assert.throws(() => team.addDecision(store, { by: '1', title: '' }, T0), /required/);
  const d = team.addDecision(store, { by: '1', title: 'Releases ship in batches of 5', body: 'or after 6 hours', link: '#2448' }, T0);
  team.addDecision(store, { by: '2', title: 'Later one' }, T0 + 1);
  assert.deepEqual(team.decisions(store).map((x) => x.title), ['Later one', 'Releases ship in batches of 5']);
  team.editDecision(store, { id: d.id, by: '2', title: 'Releases ship in batches of 5 PRs', body: '', link: '#2448' }, T0 + 2);
  team.editDecision(store, { id: d.id, by: '3', withdraw: true }, T0 + 3);
  const now = store.data.decisions.find((x) => x.id === d.id);
  assert.equal(now.status, 'withdrawn');
  assert.equal(now.title, 'Releases ship in batches of 5 PRs');
  assert.deepEqual(now.history.map((h) => [h.by, h.title, h.status]), [['2', 'Releases ship in batches of 5', 'active'], ['3', 'Releases ship in batches of 5 PRs', 'active']]);
  assert.equal(team.decisions(store).length, 2);
});

test('the Team kanban: add, move, edit, delete; Done shows 30 days', () => {
  const store = fresh();
  const c = team.saveCard(store, { by: '1', title: 'Plan the 0.3 release', owner: '622720516779802630' }, T0);
  assert.equal(c.column, 'todo');
  assert.throws(() => team.saveCard(store, { by: '1', title: 'x', owner: 'bob' }, T0), /Unknown member/);
  assert.throws(() => team.moveCard(store, { id: c.id, column: 'later', by: '1' }, T0), /Column/);
  team.moveCard(store, { id: c.id, column: 'done', by: '2' }, T0);
  assert.equal(team.cards(store, T0 + 29 * DAY).done.length, 1);
  assert.equal(team.cards(store, T0 + 31 * DAY).done.length, 0);
  team.saveCard(store, { id: c.id, by: '1', title: 'Plan 0.3', column: 'doing' }, T0);
  assert.equal(team.cards(store, T0).doing[0].title, 'Plan 0.3');
  team.deleteCard(store, { id: c.id });
  assert.deepEqual(team.cards(store, T0), { todo: [], doing: [], done: [] });
});

test('the private Team board and stored decisions survive retirement of the old planning tools', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kira-team-upgrade-'));
  const file = join(dir, 'staff.json');
  process.env.KIRA_STATE = join(dir, 'state.json');
  const { teamRoutes } = await import('../src/features/staff-team.js');
  const legacy = { items: { old: { note: 'staff only' } }, notes: {} };
  const before = openStaffStore(file);
  before.update((data) => { data.roadmap = legacy; });
  team.addDecision(before, { by: '1', title: 'Review releases' });
  const store = openStaffStore(file);
  const routes = teamRoutes({ store, deps: { people: () => ({}), board: () => null } });
  assert.equal(routes.some((r) => r.path === 'team/roadmap'), false);
  const route = (path) => routes.find((r) => r.path === path && r.role === 'team');
  await route('team/cards').handler({ user: '1', body: { title: 'Review' }, now: T0 });
  const { body } = await route('team/overview').handler({ now: T0 });
  assert.equal(body.cards.todo[0].title, 'Review');
  assert.equal(body.decisions[0].title, 'Review releases');
  assert.doesNotMatch(JSON.stringify(body), /staff only/);
  assert.deepEqual(openStaffStore(file).data.roadmap, legacy);
});
