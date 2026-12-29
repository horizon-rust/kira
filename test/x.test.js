// The X poster (src/xposter.js, src/features/x.js): what is posted, its length, once, the token refresh, the dry run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
// Minutes before now: entries older than 48 h are never posted (src/dev-updates.js MAX_AGE_MS).
const ago = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();
import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'kira-x-'));
process.env.KIRA_STATE = join(dir, 'state.json');
process.env.X_DRY_RUN = '1';
const xp = await import('../src/xposter.js');
const feature = await import('../src/features/x.js');
const core = await import('../src/core.js');

const release = (id, tag, age) => ({ id, kind: 'release', tag, date: ago(age), url: `https://github.com/horizon-rust/horizon/releases/tag/${tag}` });

test('X uses a GitHub link, suppresses mentions, and stays within 240 characters', () => {
  const first = { ...release(1, 'nightly', 0), date: '2026-12-29T02:05:12Z' };
  const second = { ...first, id: 2, date: '2026-12-29T13:06:32Z' };
  assert.equal(xp.xText(first), 'Horizon nightly (2026-12-29 02:05:12 UTC) is out.\nhttps://github.com/horizon-rust/horizon/releases/tag/nightly');
  assert.notEqual(xp.xText(first), xp.xText(second));
  const text = xp.xText({ tag: 'launcher@' + 'x'.repeat(250), url: 'https://evil.example' });
  assert.doesNotMatch(text, /@x|evil/);
  assert.match(text, /…\nhttps:\/\/github\.com\/horizon-rust\/horizon\/releases$/);
  assert.ok(text.length <= 240);
});

test('X seeds independently of old state, posts each new release once, 3 a round and 10 a day', async () => {
  const printed = [];
  feature._test.setPoster(xp.makePoster({ tokens: {}, dryRun: true, log: (l) => printed.push(l) }));
  core.state.x = { seeded: true, seen: ['old'] };
  const old = release('r1', 'v0.2.61', 100);
  await feature.onReleases([old], Date.now() - 90 * 60_000);
  assert.equal(printed.length, 0);
  const more = [old, ...Array.from({ length: 11 }, (_, i) => release(`r${i + 2}`, `v0.2.${i + 62}`, 60 - i))];
  for (let i = 0; i < 5; i++) {
    await feature.onReleases(more);
    assert.equal(printed.length, Math.min(3 * (i + 1), 10));
  }
  assert.match(printed[0], /^x dry-run: "Horizon v0\.2\.62 is out/);
  assert.equal(new Set(printed).size, 10);
  await feature.onReleases(more, Date.now() + 24 * 3600_000);
  assert.equal(printed.length, 11);
});

test('posting: a 401 refreshes once, keeps the rotated pair in a mode-600 file, and retries; errors never echo a token', async () => {
  const file = join(dir, 'x-tokens.json');
  const calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push({ url, opts });
    if (url.endsWith('/oauth2/token')) return { ok: true, status: 200, json: async () => ({ access_token: 'new-access', refresh_token: 'new-refresh' }) };
    if (opts.headers.Authorization === 'Bearer old-access') return { ok: false, status: 401, text: async () => '' };
    return { ok: true, status: 201, json: async () => ({ data: { id: '99' } }) };
  };
  const tokens = { access: 'old-access', refresh: 'old-refresh', clientId: 'cid', clientSecret: null };
  const p = xp.makePoster({ tokens, file, fetchImpl });
  assert.deepEqual(await p.post('Hello'), { id: '99' });
  assert.equal(calls.length, 3);
  assert.match(calls[1].opts.body, /grant_type=refresh_token&refresh_token=old-refresh&client_id=cid/);
  assert.deepEqual(JSON.parse(calls[2].opts.body), { text: 'Hello' });
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).refresh, 'new-refresh');
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(xp.loadTokens(file, { X_ACCESS_TOKEN: 'env' }).access, 'new-access', 'the refreshed pair wins over the variables');
  assert.equal(xp.loadTokens(join(dir, 'none.json'), {}), null, 'no credentials: off');
  await assert.rejects(p.post('x'.repeat(241)), /over 240/);
  const bad = xp.makePoster({ tokens: { access: null, refresh: 'r', clientId: 'c' }, fetchImpl: async () => ({ ok: false, status: 400, text: async () => 'refresh_token=r' }) });
  await assert.rejects(bad.post('hi'), (e) => /HTTP 400/.test(e.message) && !/refresh_token=r/.test(e.message));
});
