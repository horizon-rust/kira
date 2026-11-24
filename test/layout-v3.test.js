// Layout v3 (2026-11-22): one start post in #start-here, /play, the lag template, label owners, and no text sending
// anyone to the channels that left the layout (#introductions, #horizon-info, #join-server). No Discord connection.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.KIRA_STATE = join(mkdtempSync(join(tmpdir(), 'kira-v3-')), 'state.json');
const cfg = await import('../src/config.js');
const { startPost, playEmbed, helpText, serverGuideText, faqMessages } = await import('../src/texts.js');
const { missing } = await import('../src/features/forums.js');
const community = await import('../src/features/community.js');
const kit = await import('../src/triage-kit.js');

const specs = cfg.LAYOUT.flatMap((g) => g.channels);
const state = { channels: Object.fromEntries(specs.map((c, i) => [c.key, String(100000000000000000n + BigInt(i))])), roles: {} };
const GONE = /introductions|horizon-info|join-server/i;
const json = (x) => JSON.stringify(x?.toJSON ? x.toJSON() : x);
const embedChars = (e) => {
  const d = e.toJSON ? e.toJSON() : e;
  return (d.title ?? '').length + (d.description ?? '').length + (d.footer?.text ?? '').length + (d.fields ?? []).reduce((n, f) => n + f.name.length + f.value.length, 0);
};

test('the start post: Horizon, the download, Play with us, where to post, role buttons, the disclaimer; within Discord\'s limits', () => {
  const post = startPost(state);
  const text = post.embeds.map(json).join('\n');
  assert.ok(post.embeds.length <= 10);
  const total = post.embeds.reduce((n, e) => n + embedChars(e), 0);
  assert.ok(total <= 6000, `the embeds of one message hold 6000 characters, these ${total}`);
  for (const e of post.embeds) assert.ok((e.toJSON().description ?? '').length <= 4096);
  assert.ok(post.components.length <= 5, `${post.components.length} rows`);
  for (const piece of ['Welcome to Horizon', 'Play with us', cfg.OFFICIAL_SERVER.address, 'Sculk', cfg.LINKS.horizonLauncher, 'Disclaimer', ...cfg.OFFICIAL_SERVER.rules]) {
    assert.ok(text.includes(piece.replace(/"/g, '\\"').replace(/\n/g, '\\n')), piece);
  }
  for (const line of cfg.OFFICIAL_SERVER.commands) assert.ok(text.includes(JSON.stringify(line).slice(1, -1)), line);
  assert.match(text, new RegExp(`<#${state.channels.horizonsupport}>`), 'where to post links the channels');
  assert.ok(post.components.some((r) => json(r).includes('"custom_id"')), 'the role buttons');
  assert.doesNotMatch(text + json(post.components), GONE);
});

test('/play and /server: the address and the download, from the same constants as the start post', async () => {
  const names = community.commands.map((c) => c.toJSON().name);
  for (const n of ['play', 'server']) {
    assert.ok(names.includes(n), n);
    const replies = [];
    await community.handlers[n]({ reply: async (r) => { replies.push(r); } });
    const text = replies[0].embeds.map(json).join('\n');
    assert.ok(text.includes(cfg.OFFICIAL_SERVER.address), n);
    assert.ok(text.includes(cfg.LINKS.horizonLauncher), n);
    assert.ok(text.includes(cfg.LINKS.horizonSite), n);
  }
  assert.equal(json(playEmbed()), json(playEmbed()));
});

test('support: the lag template is its own, filled in it passes the post check; both forums ask for the game build and launcher version', () => {
  const support = specs.find((c) => c.key === 'horizonsupport');
  const [[title, lag]] = support.templates;
  assert.match(title, /⚡ performance/);
  assert.ok(support.tags.some(([, name]) => name === 'performance'), 'the tag the title names exists');
  const filled = lag.replace(/\*\*([^*]+):\*\*.*$/gm, '**$1:** Windows 11, Ryzen 5 5600, RTX 3060, 16 GB, 40 fps in the world');
  const post = { channel: { name: 'Low FPS when loading a world' }, content: filled, attachments: { size: 1 }, embeds: [] };
  assert.deepEqual(missing(support, post), []);
  for (const key of ['horizonsupport', 'horizonbugs']) assert.match(specs.find((c) => c.key === key).template, /\*\*Game build \/ launcher version:\*\*/, key);
});

test('no text names #introductions, #horizon-info or #join-server', () => {
  const texts = [
    json({ WELCOME: cfg.WELCOME, FAQ: cfg.FAQ, FAQ_MORE: cfg.FAQ_MORE, RULES: cfg.RULES, OFFICIAL_SERVER: cfg.OFFICIAL_SERVER, ONE_OFFS: cfg.ONE_OFFS, PINS: cfg.PINS, LAYOUT: cfg.LAYOUT.map(({ aka, ...g }) => ({ ...g, channels: g.channels.map(({ aka: _, ...c }) => c) })) }),
    helpText(state), serverGuideText(), json(faqMessages(state)),
  ];
  for (const t of texts) assert.doesNotMatch(t, GONE);
  for (const key of ['introductions', 'horizoninfo', 'officialserver']) assert.ok(!cfg.DEFAULT_CHANNELS.includes(key), key);
  // the Onboarding prompts and the Server Guide that setup builds
  const setup = readFileSync(new URL('../src/setup.js', import.meta.url), 'utf8').split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
  assert.doesNotMatch(setup, /horizon-info|join-server|#introductions|'introductions'|c\.horizoninfo|c\.introductions|c\.officialserver/);
});

test('label owners: a `translations` label pings and assigns the translations coordinator once; no role, no vote', () => {
  const owners = cfg.TRIAGE.labelOwners;
  assert.deepEqual(owners, { translations: [{ login: 'CocofireHD', title: 'Translations coordinator (interim)' }] });
  const p = (o = {}) => ({ action: 'labeled', repository: { name: 'horizon' }, label: { name: 'translations' }, sender: { login: 'ludovic111' }, issue: { number: 7, state: 'open' }, ...o });
  const args = { repo: 'horizon', owners };
  assert.deepEqual(kit.labelPings('issues', p(), args), [{ number: 7, login: 'CocofireHD', title: 'Translations coordinator (interim)', label: 'translations' }]);
  assert.deepEqual(kit.labelPings('pull_request', p({ issue: undefined, pull_request: { number: 8, state: 'open' } }), args).map((x) => x.number), [8]);
  assert.deepEqual(kit.labelPings('issues', p({ label: { name: 'Translations' } }), args).length, 1, 'label names compare without case');
  assert.deepEqual(kit.labelPings('issues', p(), { ...args, done: new Set(['7:cocofirehd']) }), [], 'once per item');
  assert.deepEqual(kit.labelPings('issues', p({ sender: { login: 'cocofirehd' } }), args), [], 'not the person who labelled it');
  assert.deepEqual(kit.labelPings('issues', p({ issue: { number: 7, state: 'closed' } }), args), []);
  assert.deepEqual(kit.labelPings('issues', p({ action: 'unlabeled' }), args), []);
  assert.deepEqual(kit.labelPings('issues', p({ label: { name: 'bug' } }), args), []);
  assert.deepEqual(kit.labelPings('issues', p({ repository: { name: 'other' } }), args), []);
  assert.match(kit.pingComment({ login: 'CocofireHD', title: 'Translations coordinator (interim)', label: 'translations' }), /🤖 Kira: @CocofireHD \(Translations coordinator \(interim\)\), this was labelled `translations`\./);
  // a ping and an assignment only: CocofireHD is in no governance list
  const gov = JSON.stringify({ GOVERNANCE: cfg.GOVERNANCE, ELECTIONS: cfg.ELECTIONS, TEAM_VOTE: cfg.TEAM_VOTE, TEAMS: cfg.TEAMS, MOD: cfg.MOD });
  assert.ok(gov.length > 200, 'the governance config is there to check');
  assert.doesNotMatch(gov, /cocofire/i);
  assert.equal(cfg.TRIAGE.labelPings, false, 'off unless KIRA_LABEL_PINGS=on');
});

test('#sponsors: last in Server Guide, and the start post points to it in one line', () => {
  const guide = cfg.LAYOUT.find((g) => g.key === 'serverguide').channels.filter((c) => !c.keep || c.key === 'sponsors').map((c) => c.key); // sponsors is kept (on hold) but still last
  assert.equal(guide.at(-1), 'sponsors');
  assert.ok(!cfg.LAYOUT.find((g) => g.key === 'general').channels.some((c) => c.key === 'sponsors'));
  const line = cfg.WELCOME.description.split('\n').filter((l) => /Support Horizon/.test(l));
  assert.equal(line.length, 1);
  assert.match(line[0], /#sponsors/);
  assert.ok(json(startPost(state).embeds[0]).includes(`<#${state.channels.sponsors}>`), 'linked in the post');
});
