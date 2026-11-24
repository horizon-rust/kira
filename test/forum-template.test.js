// The template check Kira runs on forum posts: a complete showcase post must pass.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.KIRA_STATE = join(mkdtempSync(join(tmpdir(), 'kira-forum-')), 'state.json');
const { missing, withReplies, answeredByTeam, matchedFork, confirmedOfficialReply, followsTemplate, sweep, onTemplateOk } = await import('../src/features/forums.js');
const { LAYOUT, MOD } = await import('../src/config.js');
const { client, state } = await import('../src/core.js');

const forum = (key) => LAYOUT.flatMap((g) => g.channels).find((c) => c.key === key);
const post = (name, content, attachments = 0) => ({
  channel: { name },
  content,
  attachments: { size: attachments },
  embeds: [],
});

test('a showcase post with a description and screenshots passes, without the words "what" or "this"', () => {
  // The real post closed on 2026-11-05: title, a line of text, the version, eight screenshots and a link.
  const p = post(
    'Decided to port over a beautiful shader called Lux 1.2, its up on GitHub for anyone to grab!',
    'Yall are welcome to enjoy it just as much as i do, here yall go! Horizon version: nightly 2026-11-05 f319701\nhttps://github.com/GBanan/Lux-1.2-Shaders-For-Horizon/tree/main',
    8,
  );
  assert.deepEqual(missing(forum('showcase'), p), []);
});

test('a showcase post still needs a screenshot, a video or a link', () => {
  const p = post('My build', 'A castle I built over the weekend in survival mode.');
  assert.deepEqual(missing(forum('showcase'), p), ['a file or a link']);
});

test('a showcase post with only a picture and no words asks for more details', () => {
  const p = post('x', '', 1);
  assert.deepEqual(missing(forum('showcase'), p), ['more details (at least 20 characters)']);
});

// A Discord message as the template check reads it, for the support forum's replies.
const msg = (id, authorId, content, { files = 0, bot = false, member = null } = {}) => ({
  id,
  author: { id: authorId, bot },
  member,
  channel: { name: 'When shaders on my game is fine but off my game is lagging' },
  content,
  attachments: new Map(Array.from({ length: files }, (_, i) => [`${id}-${i}`, { name: `clip${i}.mp4` }])),
  embeds: [],
});
const staff = { permissions: { has: () => true }, roles: { cache: { has: () => false } } };
const member = { permissions: { has: () => false }, roles: { cache: { has: () => false } } };

test('a support post whose template came in a later message from the poster passes (#120)', () => {
  // The post closed on 2026-11-04: two videos first, the template in a reply after Kira's notice.
  const starter = msg('1', 'poster', '', { files: 2 });
  const replies = [
    msg('2', 'kira', 'Your post is missing: What\'s wrong, OS, CPU, GPU', { bot: true }),
    msg('3', 'poster', "What's wrong: with shaders off the game stutters every few seconds. Windows 11, Ryzen 5 5600, RTX 3060."),
  ];
  const support = forum('horizonsupport');
  assert.notDeepEqual(missing(support, starter), []);
  const post = withReplies(starter, replies);
  assert.deepEqual(missing(support, post), []);
  assert.equal(post.attachments.size, 2);
  assert.equal(post.author.id, 'poster');
});

test("other people's messages don't fill in the poster's template", () => {
  const starter = msg('1', 'poster', 'lag', { files: 1 });
  const replies = [msg('2', 'someone', "What's wrong: lag on Windows with an NVIDIA GPU, every time I open the world.", { member })];
  assert.notDeepEqual(missing(forum('horizonsupport'), withReplies(starter, replies)), []);
});

test('a post a mod answered is not closed for its template, one only members answered still is', () => {
  const support = forum('horizonsupport');
  const starter = msg('1', 'poster', 'lag', { member });
  assert.equal(answeredByTeam(support, starter, [msg('2', 'kira', 'missing…', { bot: true, member: staff })]), false);
  assert.equal(answeredByTeam(support, starter, [msg('2', 'friend', 'same here', { member })]), false);
  assert.equal(answeredByTeam(support, starter, [msg('2', 'poster', 'bump', { member: staff })]), false);
  assert.equal(answeredByTeam(support, starter, [msg('2', 'mod', 'Can you share your log?', { member: staff })]), true);
});

test('widened hardware shorthand passes OS, CPU, GPU without false negatives', () => {
  const bugs = forum('horizonbugs');
  const support = forum('horizonsupport');
  const bugPost = post(
    'Workbench right click crash',
    'what i did: right click oak log in workbench\nwhat happened: freeze then crash\nwhat i expected: nothing\nWin11, RTX 4070, Ryzen 7',
  );
  assert.deepEqual(missing(bugs, bugPost), []);
  assert.deepEqual(missing(support, post('Game crashes on launch', 'Horizon crashes right after Play. Ubuntu, RX 7800 XT.')), []);
  assert.deepEqual(missing(support, post('Lag on Mac', 'FPS drops to 10 in villages on Apple M3 Pro.')), []);
  // Still flags missing specs when none are given
  assert.deepEqual(missing(bugs, post(
    'Workbench right click crash',
    'what i did: right click oak log in workbench\nwhat happened: freeze then crash\nwhat i expected: nothing',
  )), ['OS, CPU, GPU']);
});

test('partial edit updates Kira notice in place instead of showing stale missing fields', async () => {
  const t0 = 1_700_000_000_000;
  const starter = msg('t1', 'u1', 'what i did: right click oak log in workbench');
  const replies = new Map([['t1', starter]]);
  const edits = [];
  const deletes = [];
  const sends = [];
  const passedIds = [];
  onTemplateOk((thread) => passedIds.push(thread.id));
  const thread = {
    id: 't1',
    parentId: 'bugs-id',
    fetchStarterMessage: async () => starter,
    messages: {
      fetch: async () => replies,
      edit: async (id, payload) => { edits.push({ id, desc: payload.embeds[0].data.description }); return { id }; },
      delete: async (id) => { deletes.push(id); },
    },
    send: async (p) => { sends.push(p); return { id: 'sent-' + sends.length, delete: async () => {} }; },
    setLocked: async () => {},
    setArchived: async () => {},
  };
  const origFetch = client.channels.fetch;
  client.channels.fetch = async (id) => (id === 't1' ? thread : null);
  try {
    state.formatChecks.t1 = { forum: 'horizonbugs', owner: 'u1', at: t0, notice: 'n1', missing: ['What happened', 'What I expected', 'OS, CPU, GPU'] };
    // Poster edits to add What happened + What I expected, still missing OS, CPU, GPU
    starter.content = 'what i did: right click oak log in workbench\nwhat happened: freeze then crash\nWhat I expected: nothing it is a misclick';
    await sweep(t0 + 60_000);
    assert.equal(edits.length, 1, 'notice edited in place');
    assert.match(edits[0].desc.split('\n')[0], /Missing: \*\*OS, CPU, GPU\*\*\./);
    assert.doesNotMatch(edits[0].desc.split('\n')[0], /What happened|What I expected/);
    assert.deepEqual(state.formatChecks.t1.missing, ['OS, CPU, GPU']);
    assert.equal(deletes.length, 0);

    // Second sweep with no further edit does not re-edit redundantly
    await sweep(t0 + 120_000);
    assert.equal(edits.length, 1);

    // Poster adds specs in a reply -> notice deleted, check cleared, onTemplateOk fires
    replies.set('r1', msg('r1', 'u1', 'Win11, RTX 4070'));
    await sweep(t0 + 180_000);
    assert.deepEqual(deletes, ['n1']);
    assert.equal(state.formatChecks.t1, undefined);
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(passedIds.includes('t1'));
  } finally {
    client.channels.fetch = origFetch;
    delete state.formatChecks.t1;
  }
});

test('fork detection holds Starling posts in #bugs/#support, clears on official confirmation, closes after grace period', async () => {
  const bugs = forum('horizonbugs');
  const support = forum('horizonsupport');
  const showcase = forum('showcase');
  assert.equal(matchedFork(bugs, post('Crash in Starling', 'crashes on startup')), 'Starling');
  assert.equal(matchedFork(support, post('Need help', 'using starling launcher')), 'Starling');
  assert.equal(matchedFork(showcase, post('Starling comparison', 'screenshot')), null, 'only support/bugs');
  assert.equal(matchedFork(bugs, post('Crash in Horizon', 'official nightly 2026-11-23')), null);

  const t0 = 1_700_000_000_000;
  const starter = msg('t2', 'u2', 'what i did: opened Starling\nwhat happened: crash\nwhat i expected: launch\nWin11 RTX 4070');
  const replies = new Map([['t2', starter]]);
  const deletes = [];
  const sends = [];
  let locked = false, archived = false;
  const thread = {
    id: 't2',
    parentId: 'bugs-id',
    fetchStarterMessage: async () => starter,
    messages: { fetch: async () => replies, delete: async (id) => deletes.push(id), edit: async () => ({}) },
    send: async (p) => { sends.push(p); return { id: 's-' + sends.length, delete: async () => {} }; },
    setLocked: async (v) => { locked = v; },
    setArchived: async (v) => { archived = v; },
  };
  const origFetch = client.channels.fetch;
  client.channels.fetch = async (id) => (id === 't2' ? thread : null);
  try {
    // 1. Unconfirmed fork post closes after grace period
    state.forkChecks.t2 = { forum: 'horizonbugs', owner: 'u2', at: t0, notice: 'fn1', fork: 'Starling' };
    await sweep(t0 + MOD.formatGraceMs + 1000);
    assert.equal(locked, true);
    assert.equal(archived, true);
    assert.equal(state.forkChecks.t2, undefined);
    assert.ok(sends.some((s) => typeof s === 'string' && /official Horizon builds only.*Starling/i.test(s)));

    // 2. Denials, questions, uncertain replies, and fork nightlies do NOT clear the hold; exact standalone `official` DOES
    locked = false; archived = false; deletes.length = 0; sends.length = 0;
    state.forkChecks.t2 = { forum: 'horizonbugs', owner: 'u2', at: t0, notice: 'fn2', fork: 'Starling' };
    replies.set('r-deny', msg('r-deny', 'u2', 'This is not an official build. It is Starling.'));
    replies.set('r-fork-nightly', msg('r-fork-nightly', 'u2', 'Starling nightly 2026-11-23'));
    replies.set('r-question', msg('r-question', 'u2', 'Official build required?'));
    replies.set('r-unsure', msg('r-unsure', 'u2', "Official — I have no idea which build I'm using."));
    assert.equal(confirmedOfficialReply(bugs, starter, [...replies.values()]), false);
    await sweep(t0 + 60_000);
    assert.ok(state.forkChecks.t2, 'denial / question / uncertain reply must keep fork hold');
    assert.equal(deletes.length, 0);

    replies.set('r2', msg('r2', 'u2', 'official'));
    assert.equal(confirmedOfficialReply(bugs, starter, [...replies.values()]), true);
    await sweep(t0 + 120_000);
    assert.deepEqual(deletes, ['fn2']);
    assert.equal(state.forkChecks.t2, undefined);
    assert.equal(locked, false);

    // 3. A fork named ONLY in a reply triggers a hold and stays held on the next sweep (does not self-clear)
    const replyOnlyStarter = msg('t3', 'u3', 'crash on launch');
    const replyOnlyMsgs = new Map([
      ['t3', replyOnlyStarter],
      ['r3', msg('r3', 'u3', 'Steps: launch Starling\nwhat happened: crash\nwhat i expected: open\nWin11 RTX 4070')],
    ]);
    const t3Sends = [];
    const t3 = {
      id: 't3',
      parentId: 'bugs-id',
      fetchStarterMessage: async () => replyOnlyStarter,
      messages: { fetch: async () => replyOnlyMsgs, delete: async () => {}, edit: async () => ({}) },
      send: async (p) => { t3Sends.push(p); return { id: 't3n-' + t3Sends.length, delete: async () => {} }; },
      setLocked: async () => {},
      setArchived: async () => {},
    };
    client.channels.fetch = async (id) => (id === 't3' ? t3 : null);
    state.formatChecks.t3 = { forum: 'horizonbugs', owner: 'u3', at: t0, notice: 'n3', missing: ['What I did'] };
    await sweep(t0 + 30_000);
    assert.equal(state.formatChecks.t3, undefined);
    assert.equal(state.forkChecks.t3?.fork, 'Starling', 'reply-only fork moves to forkChecks');
    await sweep(t0 + 60_000);
    assert.equal(state.forkChecks.t3?.fork, 'Starling', 'next sweep keeps reply-only fork held');
    delete state.forkChecks.t3;

    // 4. followsTemplate evaluates combined starter + OP replies (e.g. GitHub retry path)
    state.channels.horizonbugs = 'bugs-id';
    const combinedStarter = msg('t4', 'u4', 'workbench crash');
    const combinedMsgs = new Map([
      ['t4', combinedStarter],
      ['r4', msg('r4', 'u4', 'what i did: right click\nwhat happened: crash\nwhat i expected: plank\nWin11 RTX 4070')],
    ]);
    const t4 = {
      id: 't4',
      parentId: 'bugs-id',
      locked: false,
      guild: { members: { fetch: async () => member } },
      fetchStarterMessage: async () => combinedStarter,
      messages: { fetch: async () => combinedMsgs },
    };
    const combined = await followsTemplate(t4);
    assert.ok(combined && combined.content.includes('Win11 RTX 4070'), 'followsTemplate accepts reply-completed template');
    combinedMsgs.set('r4b', msg('r4b', 'u4', 'on Starling'));
    assert.equal(await followsTemplate(t4), false, 'followsTemplate rejects fork named in reply');
  } finally {
    client.channels.fetch = origFetch;
    delete state.formatChecks.t3;
    delete state.forkChecks.t2;
    delete state.forkChecks.t3;
  }
});
