// Held polls and elections (the decisions log refused their entry): frozen until recorded, retried every minute, and
// finished without a second entry when the log already has them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, unlinkSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Collection } from 'discord.js';

const dir = mkdtempSync(join(tmpdir(), 'kira-held-'));
process.env.KIRA_STATE = join(dir, 'state.json');
process.env.KIRA_DECISIONS = join(dir, 'decisions.json');
process.env.GITHUB_TOKEN = 'test-token-not-used';
process.env.KIRA_GOVERNANCE = 'on';
process.env.KIRA_ELECTIONS = 'on';
const { GUILD_ID, GOVERNANCE, ELECTIONS } = await import('../src/config.js');
const core = await import('../src/core.js');
const kit = await import('../src/elections-kit.js');
const poll = await import('../src/features/poll.js');
const el = await import('../src/features/elections.js');
const { publicView } = await import('../src/decisions-kit.js');

const [LUDO, KACPER, LEVZZZ, RDBT, ONLINE, DEZER] = Object.keys(GOVERNANCE.founding);
const R = GOVERNANCE.roles;
const id = (n) => `30000000000000000${String(n).padStart(2, '0')}`;
const [M1, M2, M3, M4, CHIEF, T1, T2, T3, T4, CAND, CAND2, SL, G1, G2, G3, G4, NEWBIE, CAND3] = Array.from({ length: 18 }, (_, n) => id(n + 1));
const H = kit.HOUR;
let NOW = Date.UTC(2026, 10, 10, 12);

// ── The fake Discord ─────────────────────────────────────────────────────────
const members = new Collection();
const member = (mid, roles = [], name = mid) => {
  const set = new Set(roles);
  const m = { id: mid, displayName: name, joinedTimestamp: NOW - 100 * kit.DAY, user: { id: mid, bot: false, username: name }, roles: { cache: { has: (r) => set.has(r), keys: () => set.keys() }, add: async (r, why) => { set.add(r); m.log.push(['add', r, why]); }, remove: async (r, why) => { set.delete(r); m.log.push(['remove', r, why]); } }, log: [], set };
  members.set(mid, m);
  return m;
};
for (const c of [LUDO, KACPER, LEVZZZ, RDBT, ONLINE, DEZER]) member(c, [R.council]);
for (const c of [M1, M2, M3, M4]) member(c, [R.juniormod]);
member(CHIEF, [R.seniormod, R.chiefmod]);
for (const c of [T1, T2, T3, T4]) member(c, [R.team]);
for (const c of [CAND, CAND2, CAND3, NEWBIE]) member(c, [], `name-${c.slice(-2)}`);
member(SL, [R['lead-server']]);
for (const c of [G1, G2, G3, G4]) member(c, [ELECTIONS.groups.gui.role]);
core.client.guilds.cache.set(GUILD_ID, { members: { cache: members, fetch: async (x) => (x === undefined ? members : members.get(x.user ?? x) ?? Promise.reject(new Error('Unknown Member'))) } });

const sent = [];
const msgs = new Map();
const makeChannel = (cid) => ({
  id: cid,
  send: async (m) => {
    sent.push([cid, m]);
    const msg = { id: `M${sent.length}`, channelId: cid, content: m.content, components: m.components, edit: async (x) => { Object.assign(msg, x); }, delete: async () => {}, startThread: async (t) => { const th = makeChannel(`T${msg.id}`); core.client.channels.cache.set(th.id, th); return th; } };
    msgs.set(msg.id, msg);
    return msg;
  },
  messages: { fetch: async (mid) => msgs.get(mid) ?? Promise.reject(new Error('Unknown Message')) },
});
const MODS = ELECTIONS.channels.mods;
const TEAMCH = ELECTIONS.channels.team;
const UI = ELECTIONS.groups.gui.channel;
for (const c of [GOVERNANCE.channels.polls, GOVERNANCE.channels.council, MODS, TEAMCH, UI]) core.client.channels.cache.set(c, makeChannel(c));
const dms = [];
core.client.users.fetch = async (u) => ({ send: async (m) => { dms.push([u, m.content, m.components]); } });

// Evidence: every candidate meets the floor unless listed; group activity by id.
const short = new Map(); // id → card overrides
const recent = { [G1]: 2, [G2]: 1, [G3]: 1, [G4]: 0 };
const logins = { [CAND]: 'cand-gh', [G1]: 'g1', [G2]: 'g2', [G3]: 'g3', [G4]: 'g4' };
el.setEvidence({
  loginOf: (x) => logins[x] ?? null,
  recent: async (x) => recent[x] ?? 0,
  candidate: async (m) => ({ inGuild: !!m, joinedAt: NOW - 100 * kit.DAY, level: 20, verified: true, merged: 50, reviews: 30, areaMerged: 10, areaReviews: 0, declared: true, roles: el.kindsOfMember(m), modSince: null, ...(short.get(m?.id) ?? {}) }),
});
el.setup();

const elect = async (by, o) => {
  let out;
  await el.handlers.elect({ user: { id: by }, options: { getString: (k) => o[k] ?? null, getUser: () => (o.member ? { id: o.member } : null) }, deferReply: async () => {}, editReply: async (m) => { out = m; } });
  return out.content;
};
const press = async (by, eid, verb) => {
  let out;
  const e = core.state.elections.open[eid] ?? core.state.elections.closed[eid];
  await el.onButton({ customId: `elect:${eid}:${verb}`, user: { id: by }, message: e && msgs.get(e.messageId), reply: async (m) => { out = m; } }, NOW);
  return out?.content;
};
const decisions = () => poll.log.all();
const lastSent = (cid) => sent.filter(([c]) => c === cid).at(-1)?.[1];
const openE = () => Object.values(core.state.elections.open);
const FILE = process.env.KIRA_DECISIONS; // none at start: a new log
let good = null;
const spoil = () => { good = existsSync(FILE) ? readFileSync(FILE, 'utf8') : null; writeFileSync(FILE, '{"decisions": "not Kira\'s"}'); }; // appends refused
const repair = () => (good === null ? unlinkSync(FILE) : writeFileSync(FILE, good)); // back to what Kira last wrote
const warned = () => sent.filter(([, m]) => /could not be written to the decisions log/.test(m.content ?? '')).length;
const startPoll = async (by, o) => {
  let out;
  await poll.handlers.poll({ user: { id: by }, options: { getSubcommand: () => 'start', getString: (k) => o[k] ?? null, getUser: (k) => (k === 'member' && o.member ? { id: o.member } : null), getBoolean: () => null }, deferReply: async () => {}, editReply: async (m) => { out = m; } });
  return out.content;
};
const pressPoll = async (by, pid, verb) => {
  let out;
  const p = core.state.polls[pid];
  await poll.onButton({ customId: `poll:${pid}:${verb}`, user: { id: by }, message: p && msgs.get(p.messageId), reply: async (m) => { out = m; } });
  return out.content;
};
const quiet = async (fn) => {
  const orig = console.error;
  console.error = () => {};
  try { return await fn(); } finally { console.error = orig; }
};

test('a held election is frozen: no nominee joins in its 12 hours, and the result recorded after the repair is the one at the close', () => quiet(async () => {
  members.get(CHIEF).set.delete(R.chiefmod); // the seat is open
  assert.match(await elect(M1, { post: 'chiefmod', member: M2 }), /Election E1 started/);
  const e = core.state.elections.open.E1;
  assert.deepEqual([...e.voters].sort(), [M1, M3, M4, CHIEF].sort());
  spoil();
  for (const v of [M1, M3, M4]) await press(v, 'E1', 'yes'); // 3 of 4 Yes: locked, closed early, refused by the log
  assert.equal(e.held.result.passed, true);
  const frozen = e.held.result;
  assert.equal(warned(), 1);
  // still in its 12 hours for more candidates: a nominee who is a voter would drop a Yes and turn the result
  assert.match(await elect(M1, { post: 'chiefmod', member: M4 }), /^E1 has ended: its result decides the seat\.$/);
  assert.deepEqual(e.candidates, [M2]);
  assert.ok(e.voters.includes(M4));
  assert.equal(e.ballots[M4], 'yes');
  assert.match(await press(CHIEF, 'E1', 'no'), /closed; its result waits until the decisions log can be written/);
  assert.match(await press(M2, 'E1', 'decline'), /closed; its result waits until the decisions log can be written/);
  const before = Date.now() + H; // long before its 24 hours
  assert.ok(before < e.endsAt);
  await el.tick(before);
  assert.ok(core.state.elections.open.E1?.held, 'still held while the log refuses');
  assert.equal(warned(), 1, 'said once');
  e.voters = e.voters.filter((v) => v !== M4); // whatever else changed the open state: a recount would be 2 of 3, no quorum
  repair();
  await el.tick(before + 60_000); // the next minute, still before the deadline
  assert.equal(core.state.elections.open.E1, undefined);
  const d = decisions().filter((x) => x.type === 'election' && x.election === 'E1');
  assert.equal(d.length, 1);
  assert.deepEqual(d[0].result, frozen);
  assert.deepEqual(d[0].candidates, [M2]);
  assert.deepEqual(Object.keys(d[0].ballots).sort(), [M1, M3, M4].sort());
  assert.ok(members.get(M2).set.has(R.chiefmod), 'the frozen result is applied');
  assert.match(lastSent(GOVERNANCE.channels.polls).content, new RegExp(`<@${M2}> elected`));
  assert.match(sent.filter(([c]) => c === MODS).at(-1)[1].content, /^✅ \*\*Passed\*\*: E1 \(3 Yes, 0 No, 0 Abstain; 3 of 4 voted/);
}));

test('a held poll is retried every minute, before its deadline, and sends no reminders while held', () => quiet(async () => {
  assert.match(await startPoll(LUDO, { kind: 'member-add', question: 'Should the candidate join the Horizon Team?', member: CAND3, role: 'team' }), /Poll P\d+ started/);
  const p = Object.values(core.state.polls).at(-1);
  spoil();
  for (const v of [LUDO, KACPER, LEVZZZ, RDBT, ONLINE, DEZER]) await pressPoll(v, p.id, 'yes'); // all voted: closed early, held
  assert.ok(p.held);
  const warnings = warned();
  core.state.council = { ...GOVERNANCE.founding, [NEWBIE]: 'newbie' }; // a new council member who has not voted
  const dmsBefore = dms.length;
  await poll.tick(p.endsAt - 2 * H + 1); // a reminder time
  assert.equal(dms.length, dmsBefore, 'no reminder for a held poll');
  assert.ok(core.state.polls[p.id].held);
  assert.equal(warned(), warnings);
  assert.equal(await poll.cancel(p, 'test'), false, 'a held poll is not cancelled');
  assert.ok(core.state.polls[p.id]);
  repair();
  await poll.tick(p.endsAt - 2 * H + 60_001);
  assert.equal(core.state.polls[p.id], undefined, 'recorded before its deadline');
  const d = decisions().filter((x) => x.type === 'poll' && x.poll === p.id);
  assert.equal(d.length, 1);
  assert.equal(Object.keys(d[0].ballots).length, 6, 'the ballots at the close: the new member is not counted');
  assert.ok(members.get(CAND3).set.has(R.team));
  delete core.state.council;
}));

test('a poll already in the log is only finished: no second entry, no close hooks, no role change', () => quiet(async () => {
  const hooked = [];
  poll.onClosed((q) => hooked.push(q.id));
  assert.match(await startPoll(LUDO, { kind: 'member-add', question: 'Should the second candidate join the Horizon Team?', member: CAND2, role: 'team' }), /Poll P\d+ started/);
  const p = Object.values(core.state.polls).at(-1);
  spoil();
  for (const v of [LUDO, KACPER, LEVZZZ, RDBT, ONLINE, DEZER]) await pressPoll(v, p.id, 'yes');
  repair();
  // the entry was written, then Kira stopped before the poll left the open ones
  const { closedAt, result, ballots } = p.held;
  const logged = poll.log.append({ type: 'poll', poll: p.id, kind: p.kind, where: p.where, key: p.key, question: p.question, threshold: p.threshold, openedBy: p.openedBy, startedAt: p.startedAt, closedAt, outcome: p.outcome, result, ballots });
  const count = decisions().length;
  await poll.tick(Date.now());
  assert.equal(core.state.polls[p.id], undefined, 'taken out of the open polls');
  assert.equal(decisions().length, count, 'no second entry, no applied entry');
  assert.deepEqual(hooked, [], 'no close hook');
  assert.equal(members.get(CAND2).set.has(R.team), false, 'no role change');
  assert.match(sent.filter(([c]) => c === p.channelId).at(-1)[1].content, new RegExp(`Decision \\*\\*${logged.id}\\*\\*[\\s\\S]*Recorded as ${logged.id} before Kira finished closing the poll: nothing that follows it \\(a role change, a veto, an application\\) runs again`));
}));

test('an election already in the log is only finished: no second entry or role change; the result and announcement go out', () => quiet(async () => {
  assert.match(await elect(M1, { post: 'mod', member: CAND }), /Election E\d+ started/);
  const e = openE().at(-1);
  spoil();
  for (const v of [M1, M2, M3]) await press(v, e.id, 'yes'); // 3 of 5: locked, held
  repair();
  const { closedAt, result, ballots } = e.held;
  const logged = poll.log.append({ type: 'election', election: e.id, post: e.post, group: e.group, action: e.action, body: e.body, candidates: e.candidates, startedBy: e.startedBy, startedAt: e.startedAt, closedAt, vacancy: !!e.vacancy, result, ballots });
  const count = decisions().length;
  await el.tick(Date.now());
  assert.equal(core.state.elections.open[e.id], undefined);
  assert.equal(decisions().length, count);
  assert.equal(members.get(CAND).set.has(R.juniormod), false);
  assert.match(sent.filter(([c]) => c === MODS).at(-1)[1].content, new RegExp(`Decision \\*\\*${logged.id}\\*\\*\\.\\nRecorded as ${logged.id} before Kira finished closing it: nothing is applied again`));
  assert.match(lastSent(GOVERNANCE.channels.polls).content, new RegExp(`Election \\*\\*${logged.id}\\*\\* \\(${e.id}\\): <@${CAND}> elected`));
}));

test('held polls are recorded and applied in the order they closed, not the order they opened', () => quiet(async () => {
  const who = G4;
  assert.match(await startPoll(LUDO, { kind: 'member-add', question: 'Should this member join the Horizon Team now?', member: who, role: 'team' }), /Poll P\d+ started/);
  const grant = Object.values(core.state.polls).at(-1);
  assert.match(await startPoll(LUDO, { kind: 'member-remove', question: 'Should this member leave the Horizon Team now?', member: who, role: 'team' }), /Poll P\d+ started/);
  const removal = Object.values(core.state.polls).at(-1);
  spoil();
  for (const v of [LUDO, KACPER, LEVZZZ, RDBT, ONLINE, DEZER]) await pressPoll(v, removal.id, 'yes'); // the removal ends first
  await new Promise((ok) => setTimeout(ok, 5));
  for (const v of [LUDO, KACPER, LEVZZZ, RDBT, ONLINE, DEZER]) await pressPoll(v, grant.id, 'yes'); // the grant after it
  assert.ok(removal.held.closedAt < grant.held.closedAt);
  const before = members.get(who).log.length;
  repair();
  await poll.tick(Date.now());
  assert.deepEqual(members.get(who).log.slice(before).map((x) => x[0]), ['remove', 'add'], 'the removal, then the grant');
  assert.ok(members.get(who).set.has(R.team), 'the later decision stands');
  const ids = decisions().filter((x) => x.type === 'poll' && [grant.id, removal.id].includes(x.poll)).map((x) => x.poll);
  assert.deepEqual(ids, [removal.id, grant.id]);
}));

test('the timers go through held ones by close time, then id; the others after them as they are', async () => {
  const pk = await import('../src/poll-kit.js');
  const list = [{ id: 'P3' }, { id: 'P10', held: { closedAt: 5 } }, { id: 'P2', held: { closedAt: 9 } }, { id: 'P1' }, { id: 'P9', held: { closedAt: 5 } }];
  assert.deepEqual(pk.closeOrder(list).map((x) => x.id), ['P9', 'P10', 'P2', 'P3', 'P1']);
});
