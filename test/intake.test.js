import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.KIRA_STATE = join(mkdtempSync(join(tmpdir(), 'kira-intake-')), 'state.json');
process.env.GITHUB_TOKEN = 'test-token-not-used';
const intake = await import('../src/intake.js');
const { LAYOUT } = await import('../src/config.js');
const core = await import('../src/core.js');
const feature = await import('../src/features/intake.js');

test('"@Kira <verb>": only a message that starts with the mention; unknown verbs get the help', () => {
  assert.deepEqual(intake.parseVerb('<@42> roadmap servers', '42'), { verb: 'help', rest: '' });
  assert.deepEqual(intake.parseVerb('<@!42>  Suggest  a minimap\nwith waypoints', '42'), { verb: 'suggest', rest: 'a minimap\nwith waypoints' });
  assert.deepEqual(intake.parseVerb('<@42> /claim 12', '42'), { verb: 'claim', rest: '12' });
  assert.deepEqual(intake.parseVerb('<@42>', '42'), { verb: 'help', rest: '' });
  assert.deepEqual(intake.parseVerb('<@42> hello there', '42'), { verb: 'help', rest: '' });
  assert.equal(intake.parseVerb('hey <@42> roadmap', '42'), null);
  assert.equal(intake.parseVerb('<@43> roadmap', '42'), null);
  for (const v of ['report', 'suggest', 'claim', 'status']) assert.ok(intake.VERBS.includes(v));
});

test('the bug form: 5 fields Discord accepts, written as the #horizon-bugs template (so it reads, and checks, like a post)', () => {
  assert.equal(intake.REPORT_FIELDS.length, 5); // a modal holds 5 at most
  for (const f of intake.REPORT_FIELDS) assert.ok(f.label.length <= 45, f.label); // Discord's limit for a label
  const body = intake.reportBody({ title: 'Water is black', steps: 'Open a world', happened: 'Black water', version: '', system: 'Linux, AMD RX 7600' });
  const bugs = LAYOUT.flatMap((g) => g.channels).find((c) => c.key === 'horizonbugs');
  for (const [label, re] of bugs.check.needs) assert.match(body, re, label);
  assert.match(body, /\*\*Horizon version:\*\* not given/);
  assert.ok(bugs.tags.some(([, name, staff]) => name === 'via /report' && staff), 'Kira tags the posts it makes');
});

const user = (id) => ({ id, username: `u${id}`, globalName: null });

test('no more suggesting by command (Ludovic, 2026-10-30): "@Kira suggest" points to #suggestions and queues nothing', async () => {
  core.state.channels.horizonideas = '555';
  assert.equal(feature.suggest, undefined);
  core.client.user = { id: '42' };
  const replies = [];
  const msg = { content: '<@42> suggest a minimap with waypoints', author: user('1'), member: null, url: 'u', channel: {}, reply: async (p) => { replies.push(p); } };
  assert.equal(await feature.onMessage(msg), true);
  assert.match(replies[0].content, /Ideas go in (<#\d+>|#suggestions): one post per idea/);
  assert.doesNotMatch(intake.helpText(), /@Kira suggest|\/suggest/);
  assert.match(intake.helpText(), /#suggestions/);
});

test('every slash command name is used once (Discord refuses the whole list otherwise); /report is the bug form', async () => {
  const mods = await Promise.all(['moderation', 'levels', 'rooms', 'community', 'forums', 'github', 'workboard', 'agents', 'intake', 'updates', 'x', 'setupcmd'].map((f) => import(`../src/features/${f}.js`)));
  for (const m of mods) assert.ok(Array.isArray(m.commands) && m.handlers, 'every feature exports commands and handlers (bot.js reads them)');
  const names = mods.flatMap((m) => m.commands).map((c) => c.toJSON().name);
  assert.equal(new Set(names).size, names.length, names.filter((n, i) => names.indexOf(n) !== i).join());
  for (const n of ['report', 'claim', 'status', 'report-member', 'link-github']) assert.ok(names.includes(n), n);
  assert.ok(!names.includes('roadmap'));
  assert.ok(!names.includes('suggest'), 'no /suggest: ideas are #horizon-ideas posts');
  for (const m of mods) for (const c of m.commands) if (c.toJSON().type === undefined || c.toJSON().type === 1) assert.ok(m.handlers[c.toJSON().name], `handler for /${c.toJSON().name}`);
});

test('/report: the form becomes a post in #horizon-bugs (tagged, no ping) and a GitHub issue the member owns', async () => {
  const github = await import('../src/features/github.js');
  const writes = [];
  github._test.setGitHub({ get: async () => ({}), write: async (method, path, body) => { writes.push({ method, path, body }); return path.endsWith('/issues') ? { number: 77, html_url: 'https://github.com/horizon-rust/horizon/issues/77' } : {}; } });
  core.state.channels.horizonbugs = '600';
  const made = [];
  core.client.channels.cache.set('600', {
    availableTags: [{ id: 'tg', name: 'via /report' }],
    threads: { create: async (opts) => { made.push(opts); return { id: 't9', url: 'https://discord.com/channels/1/t9', name: opts.name, parent: { name: 'horizon-bugs', availableTags: [{ id: 'tg', name: 'via /report' }] }, appliedTags: opts.appliedTags, send: async () => {} }; } },
  });
  const answers = [];
  const values = { title: 'Water\nis black', steps: 'Open a world', happened: 'Black water, expected blue', version: 'v0.2.60', system: 'Linux, RX 7600' };
  const i = {
    user: user('31'), member: { displayName: 'Sam' },
    fields: { getTextInputValue: (k) => values[k] },
    deferReply: async () => {}, editReply: async (m) => answers.push(m), reply: async (m) => answers.push(m),
  };
  await feature._test.submitReport(i);
  assert.equal(made[0].name, 'Water is black');
  assert.deepEqual(made[0].appliedTags, ['tg']);
  assert.deepEqual(made[0].message.allowedMentions, { parse: [] });
  assert.match(made[0].message.content, /^Reported by <@31> with \/report\./);
  const issue = writes.find((w) => w.path.endsWith('/issues'));
  assert.match(issue.body.body, /Black water, expected blue/);
  assert.doesNotMatch(issue.body.body, /<@31>/, 'no Discord mention in the issue');
  assert.deepEqual(issue.body.labels, ['bug', 'from-discord']);
  assert.equal(github.reportsOf('31')[0].number, 77);
  assert.match(await feature.statusText('31'), /Your reports:[\s\S]*#77/);
  assert.match(answers.at(-1).content, /GitHub issue #77/);
});

test('#horizon-ideas posts no longer open issues (a mod\'s /issue still can)', async () => {
  const github = await import('../src/features/github.js');
  const writes = [];
  github._test.setGitHub({ get: async () => ({}), write: async (m, p, b) => { writes.push(p); return { number: 1, html_url: 'u' }; } });
  const thread = { id: 'idea1', parentId: core.state.channels.horizonideas, name: 'Minimap', appliedTags: [], parent: { name: 'horizon-ideas', availableTags: [] }, send: async () => {} };
  const starter = { content: 'The idea: a minimap. Why: less lost', author: user('5'), member: null, attachments: new Map(), reactions: { cache: new Map() } };
  assert.equal(await github._test.openIssue(thread, starter), null);
  assert.equal(writes.length, 0);
  assert.equal((await github._test.openIssue(thread, starter, { manual: true })).number, 1);
});

test('/status keeps issue links and explains invalid input', async () => {
  assert.match(await feature.statusText('31', '#123'), /github\.com\/horizon-rust\/horizon\/issues\/123/);
  assert.match(await feature.statusText('31', 'smooth-frames'), /issue or pull request number/);
});
