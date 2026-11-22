// /poll when the decisions log can't take the entry (damaged at start: src/decisions-kit.js): the poll is not lost. Its
// result is kept (`held`), it takes no more votes, a clear message goes under the poll and a safe line to the process
// log once, nothing is applied, and the timer does not repeat the message.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Collection } from 'discord.js';

const dir = mkdtempSync(join(tmpdir(), 'kira-poll-held-'));
process.env.KIRA_STATE = join(dir, 'state.json');
process.env.KIRA_DECISIONS = join(dir, 'decisions.json');
process.env.GITHUB_TOKEN = 'test-token-not-used';
process.env.KIRA_GOVERNANCE = 'on';
const DAMAGED = '{"decisions": [{"id": "D1", "type": "poll"'; // cut short
writeFileSync(process.env.KIRA_DECISIONS, DAMAGED);
const { GUILD_ID, GOVERNANCE } = await import('../src/config.js');
const core = await import('../src/core.js');
const poll = await import('../src/features/poll.js');

const [LUDO, KACPER, LEVZZZ, RDBT, ONLINE, DEZER] = Object.keys(GOVERNANCE.founding);
const CAND = '2000000000000000001';
const R = GOVERNANCE.roles;
const members = new Collection();
const member = (id, roles = []) => {
  const set = new Set(roles);
  const m = { id, user: { id, bot: false }, roles: { cache: set, add: async (r, why) => { set.add(r); m.log.push(['add', r, why]); }, remove: async (r, why) => { set.delete(r); m.log.push(['remove', r, why]); } }, log: [] };
  members.set(id, m);
  return m;
};
for (const id of [LUDO, KACPER, LEVZZZ, RDBT, ONLINE, DEZER]) member(id, [R.council]);
member(CAND, []);
core.client.guilds.cache.set(GUILD_ID, { members: { cache: members, fetch: async (id) => members.get(id) ?? Promise.reject(new Error('Unknown Member')) } });
const sent = [];
const msgs = new Map();
const makeChannel = (id) => ({
  id,
  send: async (m) => {
    sent.push([id, m]);
    const msg = { id: `M${sent.length}`, channelId: id, content: m.content, components: m.components, edit: async (e) => { Object.assign(msg, e); }, startThread: async (t) => { msg.thread = t.name; const th = makeChannel(`T${msg.id}`); core.client.channels.cache.set(th.id, th); return th; } };
    msgs.set(msg.id, msg);
    return msg;
  },
  messages: { fetch: async (mid) => msgs.get(mid) ?? Promise.reject(new Error('Unknown Message')) },
});
for (const id of [GOVERNANCE.channels.polls, GOVERNANCE.channels.council]) core.client.channels.cache.set(id, makeChannel(id));
core.client.users.fetch = async () => ({ send: async () => {} });

const start = async (by, o) => {
  let out;
  await poll.handlers.poll({ user: { id: by }, options: { getSubcommand: () => 'start', getString: (k) => o[k] ?? null, getUser: (k) => (k === 'member' && o.member ? { id: o.member } : null) }, deferReply: async () => {}, editReply: async (m) => { out = m; } });
  return out.content;
};
const press = async (by, id, verb) => {
  let out;
  const p = core.state.polls[id];
  await poll.onButton({ customId: `poll:${id}:${verb}`, user: { id: by }, message: p && msgs.get(p.messageId), reply: async (m) => { out = m; } });
  return out.content;
};

test('a poll that ends while the log is damaged is held: result kept, nothing applied, said once, no more votes', async () => {
  const errors = [];
  const origError = console.error;
  console.error = (...a) => errors.push(a.join(' '));
  try {
    assert.match(await start(LUDO, { kind: 'member-add', question: 'Should the candidate join the Horizon Team?', member: CAND, role: 'team' }), /Poll P1 started/);
    const p = core.state.polls.P1;
    for (const id of [LUDO, KACPER, LEVZZZ, RDBT, ONLINE]) await press(id, 'P1', 'yes');
    await press(DEZER, 'P1', 'yes'); // the last vote closes it
    assert.ok(core.state.polls.P1, 'the poll is not lost');
    assert.equal(core.state.polls.P1.held.result.passed, true, 'its result is kept');
    assert.deepEqual(Object.keys(core.state.polls.P1.held.ballots).length, 6);
    assert.equal(members.get(CAND).log.length, 0, 'nothing applied');
    assert.equal(readFileSync(process.env.KIRA_DECISIONS, 'utf8'), DAMAGED, 'the damaged log is untouched');
    const said = sent.filter(([, m]) => /could not be written to the decisions log/.test(m.content ?? ''));
    assert.equal(said.length, 1);
    assert.match(said[0][1].content, /^⚠️ Poll P1 has ended, but its result could not be written to the decisions log \(Error: the decisions log was damaged when Kira started \(the file is not valid JSON\): nothing written; a host admin repairs data\/decisions\.json and restarts Kira\)\. The result is kept and nothing is applied/);
    assert.equal(said[0][1].reply.messageReference, p.messageId);
    assert.ok(errors.some((l) => /^decisions log: poll P1 not recorded: Error: the decisions log was damaged/.test(l)));
    assert.match(await press(KACPER, 'P1', 'no'), /closed; its result waits until the decisions log can be written/);
    // the timer tries again: still held, no second message
    await poll.tick(p.endsAt + 60_000);
    assert.ok(core.state.polls.P1.held);
    assert.equal(sent.filter(([, m]) => /could not be written to the decisions log/.test(m.content ?? '')).length, 1);
    assert.equal(poll.log.all().length, 0);
  } finally { console.error = origError; }
});
