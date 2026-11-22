// The decisions log's writer (src/decisions-kit.js openLog), shared by /poll, elections and /kira-setup step:seats: it
// never writes over a history it could not read, or one that changed on disk since it last read or wrote it. The one
// empty start it allows is a new log: no file at start, and still none at the first append.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openLog, tryAppend, checkedEntries } from '../src/decisions-kit.js';

const dir = mkdtempSync(join(tmpdir(), 'kira-decisions-'));
let n = 0;
const fresh = () => join(dir, `decisions-${++n}.json`);
const poll = { type: 'poll', poll: 'P1', result: { passed: true } };

test('a new log: no file at start and none at the first append; that append makes it, and the next ones follow', () => {
  const file = fresh();
  const log = openLog(file);
  assert.deepEqual(log.all(), []);
  assert.equal(log.refusal(), null);
  assert.equal(log.append(poll, 1).id, 'D1');
  assert.equal(log.append({ type: 'applied', of: 'D1' }, 2).id, 'D2');
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).decisions.map((d) => d.id), ['D1', 'D2']);
  assert.deepEqual(checkedEntries(log).map((d) => d.id), ['D1', 'D2']);
  // a restart reads it back and goes on
  const again = openLog(file);
  assert.equal(again.append({ type: 'council', of: 'D1', member: '1', action: 'add' }, 3).id, 'D3');
});

test('a file that appeared after a start without one is not written over', () => {
  const file = fresh();
  const log = openLog(file);
  writeFileSync(file, JSON.stringify({ decisions: [{ id: 'D1', type: 'poll', at: 1 }] }));
  assert.throws(() => log.append(poll, 2), /a decisions log appeared since Kira started: nothing written/);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).decisions.length, 1);
});

test('a file damaged at start (not JSON, no list, a bad entry, unreadable) gets no entry; startup does not throw', () => {
  for (const [text, why] of [['{"decisions": [', /not valid JSON/], ['{}', /no decisions list/], [JSON.stringify({ decisions: [{ id: 'D7', type: 'poll', at: 1 }] }), /entry 1 is not a valid decision/]]) {
    const file = fresh();
    writeFileSync(file, text);
    const log = openLog(file);
    assert.throws(() => log.append(poll, 2), (e) => {
      assert.match(e.message, /^the decisions log was damaged when Kira started/);
      assert.match(e.message, why);
      assert.match(e.message, /nothing written; a host admin repairs data\/decisions\.json and restarts Kira$/);
      return true;
    });
    assert.equal(readFileSync(file, 'utf8'), text, 'untouched');
    // repaired: still refused until a restart reads it again
    writeFileSync(file, JSON.stringify({ decisions: [] }));
    assert.throws(() => log.append(poll, 3), /damaged when Kira started/);
    assert.equal(openLog(file).append(poll, 4).id, 'D1', 'after the restart');
  }
});

test('a file changed, cut short or gone since Kira last read or wrote it is not written over', () => {
  for (const [spoil, why] of [
    [(f) => writeFileSync(f, JSON.stringify({ decisions: [{ id: 'D1', type: 'poll', at: 1 }, { id: 'D2', type: 'poll', at: 2 }] })), /changed on disk since Kira last read or wrote it/],
    [(f) => writeFileSync(f, JSON.stringify({ decisions: [] })), /changed on disk/],
    [(f) => unlinkSync(f), /gone since Kira last wrote it/],
  ]) {
    const file = fresh();
    const log = openLog(file);
    log.append(poll, 1);
    spoil(file);
    const before = existsSync(file) ? readFileSync(file, 'utf8') : null;
    assert.throws(() => log.append(poll, 2), why);
    assert.equal(existsSync(file) ? readFileSync(file, 'utf8') : null, before, 'untouched');
    assert.deepEqual(log.all().map((d) => d.id), ['D1'], 'what this process holds is unchanged');
    const r = tryAppend(log, poll, 3);
    assert.equal(r.entry, undefined);
    assert.match(r.error, /^Error: the decisions log (changed|is gone)/);
  }
});
