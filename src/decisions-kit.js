// The decisions log (GOVERNANCE.md section 13): an append-only record of every council poll, every role change Kira
// applied from one, and every council registry change. Entries are only ever added: none is edited or removed. Kept
// in data/decisions.json (KIRA_DECISIONS), served public and read-only as GET /decisions.json. Agents act on a
// decision only when they find it here (GOVERNANCE.md section 10).
//
// Entry types:
// - poll: { id, type, at, kind, where, key, question, threshold, openedBy, startedAt, closedAt, outcome, result, ballots }
// - applied: { id, type, at, of (decision id), member, role, action, ok, error, roleId? (successful election role write) }
// - council: { id, type, at, of, member, login, action } (the registry changed)
// - reopen: { id, type, at, of (a failed poll id), by } (a signature that lifts the 7-day rule)
// - election: { id, type, at, election, post, group, action, body, candidates, startedBy, startedAt, closedAt,
//   vacancy, result, ballots } (an election by a body: GOVERNANCE.md 5.3)
// - bodyvote: { id, type, at, vote, body, question, private, startedBy, startedAt, closedAt, result, ballots }
// - veto: { id, type, at, of (the election or body vote's decision id), poll, post, group, action, member, passed }
import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { safeError } from './safe-error.js';

const TYPES = new Set(['poll', 'applied', 'council', 'reopen', 'election', 'bodyvote', 'veto']);

// The log in the file, and whether this process may add to it. Startup is tolerant (it never throws: a damaged file
// reads as what can be read of it), but an append is refused unless the file is exactly what this process last read
// or wrote. The one empty start allowed: no file at start and still none at the first append (a new log: that append
// makes it). A file that was there but unreadable or invalid at start, or one that changed, went missing or was cut
// short since, gets no entry: written over, the history would be lost.
export function openLog(file) {
  let entries = [];
  let last = null; // the file's text as this process last read or wrote it; null: there was none
  let damaged = null; // why the file at start can't be added to
  try {
    last = readFileSync(file, 'utf8');
    try {
      const data = JSON.parse(last);
      entries = Array.isArray(data?.decisions) ? data.decisions : [];
      const bad = invalid(data);
      if (bad) damaged = bad;
    } catch { damaged = 'the file is not valid JSON'; }
  } catch (e) {
    if (e?.code !== 'ENOENT') damaged = `the file could not be read (${e?.code ?? 'error'})`;
  }
  return {
    file,
    all: () => entries.map((e) => ({ ...e })),
    // Why an append would be refused now, or null.
    refusal() {
      if (damaged) return `the decisions log was damaged when Kira started (${damaged})`;
      let now = null;
      try { now = readFileSync(file, 'utf8'); } catch (e) {
        if (e?.code !== 'ENOENT') return `the decisions log can't be read (${e?.code ?? 'error'})`;
      }
      if (now === last) return null;
      if (last === null) return 'a decisions log appeared since Kira started';
      return now === null ? 'the decisions log is gone since Kira last wrote it' : 'the decisions log changed on disk since Kira last read or wrote it';
    },
    // Adds one entry, with the next id (D1, D2…) and the time; writes the whole file atomically. → the entry. Throws
    // (writing nothing) when refusal() says why; a host admin repairs the file and restarts Kira.
    append(entry, now = Date.now()) {
      if (!TYPES.has(entry?.type)) throw new Error(`unknown decision type ${entry?.type}`);
      const no = this.refusal();
      if (no) throw new Error(`${no}: nothing written; a host admin repairs data/decisions.json and restarts Kira`);
      const e = { ...entry, id: `D${entries.length + 1}`, at: now };
      const next = [...entries, e];
      const text = JSON.stringify({ decisions: next }, null, 1);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file + '.tmp', text);
      renameSync(file + '.tmp', file);
      entries = next;
      last = text;
      return { ...e };
    },
  };
}

// Why a parsed log isn't valid, or null: a `decisions` list whose every entry has a known type, its id in order
// (D1, D2…) and a time.
function invalid(data) {
  if (!data || !Array.isArray(data.decisions)) return 'the file has no decisions list';
  const bad = data.decisions.findIndex((e, i) => !e || typeof e !== 'object' || !TYPES.has(e.type) || e.id !== `D${i + 1}` || !Number.isFinite(e.at));
  return bad >= 0 ? `entry ${bad + 1} is not a valid decision` : null;
}

// Whether a parsed log is one Kira would add to (an admin restore takes only such a log).
export const validLog = (data) => !invalid(data);

// An append that doesn't throw, for the entries that follow a decision already logged (a role applied, a registry
// change, a veto, a reopen signature): → { entry } or { error } (safe to show and log).
export function tryAppend(log, entry, now) {
  try { return { entry: log.append(entry, now) }; } catch (e) { return { error: safeError(e) }; }
}

// The log as it is on disk, read strictly (/kira-setup step:seats): valid JSON with a `decisions` list, and every
// entry has a known type, its id in order (D1, D2…) and a time. → the entries, or null when there is no file. Throws
// with the reason otherwise.
export function readStrict(file) {
  let text;
  try { text = readFileSync(file, 'utf8'); } catch (e) {
    if (e?.code === 'ENOENT') return null;
    throw new Error(`the file could not be read (${e?.code ?? 'error'})`);
  }
  let data;
  try { data = JSON.parse(text); } catch { throw new Error('the file is not valid JSON'); }
  const bad = invalid(data);
  if (bad) throw new Error(bad);
  return data.decisions;
}
// The entries, for a step that must not act on a damaged history: exactly the copy this log holds and its next append
// writes, plus one. The one empty start is the writer's own: no file when Kira started and still none (a new log: [],
// and the step's append makes the file). Throws otherwise (damaged at start, changed, cut short, or gone after it
// existed: a host repair).
export function checkedEntries(log) {
  if (!log?.file) throw new Error('no decisions log');
  const disk = readStrict(log.file);
  const no = log.refusal?.();
  if (no) throw new Error(`${no}: a host admin repairs data/decisions.json and restarts Kira`);
  const held = log.all();
  if (disk === null && held.length === 0) return [];
  if (JSON.stringify(disk) !== JSON.stringify(held)) throw new Error('the file differs from the copy Kira read at start: a host admin repairs data/decisions.json and restarts Kira');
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
