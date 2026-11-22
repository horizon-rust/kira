// The decisions log (GOVERNANCE.md section 13): an append-only record of every council poll, every role change Kira
// applied from one, and every council registry change. Entries are only ever added: none is edited or removed. Kept
// in data/decisions.json (KIRA_DECISIONS), served public and read-only as GET /decisions.json. Agents act on a
// decision only when they find it here (GOVERNANCE.md section 10).
//
// Entry types:
// - poll: { id, type, at, kind, where, key, question, threshold, openedBy, startedAt, closedAt, outcome, result, ballots }
// - applied: { id, type, at, of (the poll id), member, role, action, ok, error }
// - council: { id, type, at, of, member, login, action } (the registry changed)
// - reopen: { id, type, at, of (a failed poll id), by } (a signature that lifts the 7-day rule)
// - election: { id, type, at, election, post, group, action, body, candidates, startedBy, startedAt, closedAt,
//   vacancy, result, ballots } (an election by a body: GOVERNANCE.md 5.3)
// - bodyvote: { id, type, at, vote, body, question, private, startedBy, startedAt, closedAt, result, ballots }
// - veto: { id, type, at, of (the election or body vote's decision id), poll, post, group, action, member, passed }
import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const TYPES = new Set(['poll', 'applied', 'council', 'reopen', 'election', 'bodyvote', 'veto']);

export function openLog(file) {
  let entries;
  try { entries = JSON.parse(readFileSync(file, 'utf8')).decisions ?? []; } catch { entries = []; }
  return {
    file,
    all: () => entries.map((e) => ({ ...e })),
    // Adds one entry, with the next id (D1, D2…) and the time; writes the whole file atomically. → the entry.
    append(entry, now = Date.now()) {
      if (!TYPES.has(entry?.type)) throw new Error(`unknown decision type ${entry?.type}`);
      const e = { ...entry, id: `D${entries.length + 1}`, at: now };
      const next = [...entries, e];
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file + '.tmp', JSON.stringify({ decisions: next }, null, 1));
      renameSync(file + '.tmp', file);
      entries = next;
      return { ...e };
    },
  };
}

// The log as it is on disk, read strictly (/kira-setup step:seats; the lenient read above stays as it is): the file
// exists, is valid JSON with a `decisions` list, and every entry has a known type, its id in order (D1, D2…) and a
// time. Throws with the reason otherwise.
export function readStrict(file) {
  let text;
  try { text = readFileSync(file, 'utf8'); } catch (e) {
    throw new Error(e?.code === 'ENOENT' ? 'the file does not exist: the host creates it first, as {"decisions": []}' : `the file could not be read (${e?.code ?? 'error'})`);
  }
  let data;
  try { data = JSON.parse(text); } catch { throw new Error('the file is not valid JSON'); }
  if (!data || !Array.isArray(data.decisions)) throw new Error('the file has no decisions list');
  const bad = data.decisions.findIndex((e, i) => !e || typeof e !== 'object' || !TYPES.has(e.type) || e.id !== `D${i + 1}` || !Number.isFinite(e.at));
  if (bad >= 0) throw new Error(`entry ${bad + 1} is not a valid decision`);
  return data.decisions;
}
// The entries, when the file on disk reads strictly and matches the copy this log holds (its next append writes that
// copy plus one: a file changed since Kira read it would be overwritten). Throws otherwise.
export function checkedEntries(log) {
  if (!log?.file) throw new Error('no decisions log');
  const disk = readStrict(log.file);
  if (JSON.stringify(disk) !== JSON.stringify(log.all())) throw new Error('the file differs from the copy Kira read at start: restart Kira first');
  return disk;
}

// What the public sees. Polls about a person (where: 'council') show their result and role change only: never the
// question, the ballots or the kind, since a kind like 'age' or 'appeal' would tell the reason (GOVERNANCE.md 4.7, 9).
// Other polls show each ballot.
export function publicView(entries) {
  return entries.map((e) => {
    if (e.type === 'election') { const { ballots, ...rest } = e; return { ...rest, ballots: null }; } // only the result
    if (e.type === 'bodyvote') { const { ballots, question, ...rest } = e; return e.private ? { ...rest, question: null, ballots: null } : e; }
    if (e.type !== 'poll') return e;
    const { key, ...rest } = e;
    if (e.where !== 'council') return rest;
    const { question, ballots, ref, ...open } = rest; // a person poll: nothing about who or why
    return { ...open, kind: 'person', question: null, ballots: null };
  });
}

// GET /decisions.json: { updated, decisions } (public, read-only, cached 60 seconds).
export function route({ log, now = () => Date.now() }) {
  return (req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=60', 'Access-Control-Allow-Origin': '*' });
    res.end(JSON.stringify({ updated: new Date(now()).toISOString(), decisions: publicView(log.all()) }));
  };
}
