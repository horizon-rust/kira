// The contributor rules with no Discord: the code, where it is looked for, who is verified, the merged-PR count, the grace.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as kit from '../src/contributor-kit.js';

const fakeGh = (answers) => {
  const calls = [];
  return { calls, get: async (path) => { calls.push(path); const hit = Object.keys(answers).filter((k) => path.startsWith(k)).sort((a, b) => b.length - a.length)[0]; return hit ? answers[hit] : null; } };
};

test('a code is kira- and 8 characters people can read, different each time', () => {
  const codes = new Set(Array.from({ length: 50 }, () => kit.newCode()));
  assert.equal(codes.size, 50);
  for (const c of codes) assert.match(c, /^kira-[abcdefghjkmnpqrstuvwxyz23456789]{8}$/);
});

test('the same code until it expires, then a new one; another login gets a new one', () => {
  const work = {};
  const a = kit.startChallenge(work, '1', 'ana', 1000, 30 * 60_000);
  assert.equal(a.expires, 1000 + 30 * 60_000);
  assert.equal(kit.startChallenge(work, '1', 'Ana', 2000, 30 * 60_000).code, a.code);
  assert.notEqual(kit.startChallenge(work, '1', 'bob', 2000, 30 * 60_000).code, a.code);
  const b = work.challenges['1'];
  assert.equal(kit.expired(b, b.expires - 1), false);
  assert.equal(kit.expired(b, b.expires), true, 'expired');
  assert.notEqual(kit.startChallenge(work, '1', 'bob', b.expires + 1, 1000).code, b.code);
});

test('the code is found in the bio, or in a public gist named kira.txt; a wrong code or another file is not', async () => {
  const code = 'kira-abcd2345';
  assert.equal(await kit.codeIsPublished(fakeGh({ '/users/ana': { bio: `hi ${code} there` } }), 'ana', code), true);
  const gists = { '/users/ana/gists': [{ id: 'g1', files: { 'notes.txt': {} } }, { id: 'g2', files: { 'kira.txt': {} } }], '/gists/g1': { files: { 'notes.txt': { content: code } } }, '/gists/g2': { files: { 'kira.txt': { content: `${code}\n` } } } };
  const gh = fakeGh({ '/users/ana': { bio: 'nothing' }, ...gists });
  assert.equal(await kit.codeIsPublished(gh, 'ana', code), true);
  assert.ok(!gh.calls.includes('/gists/g1'), 'only kira.txt gists are read');
  assert.equal(await kit.codeIsPublished(fakeGh({ '/users/ana': { bio: 'kira-zzzzzzzz' }, ...gists }), 'ana', 'kira-wrong234'), false);
  assert.equal(await kit.codeIsPublished(fakeGh({ '/users/ana': { bio: code }, '/users/ana/gists': [{ id: 'g1', files: { 'notes.txt': {} } }], '/gists/g1': { files: { 'notes.txt': { content: code } } } }), 'ana', 'kira-other234'), false);
  assert.equal(await kit.codeIsPublished(fakeGh({}), 'not a login!', code), false, 'nothing is asked for a bad login');
});

test('a GitHub App token refused the gists (HTTP 403): the public gists are read without it; other errors still throw', async () => {
  const code = 'kira-abcd2345';
  const app = (fail) => ({ get: async (path) => {
    if (path === '/users/ana') return { bio: 'nothing' };
    throw new Error(`GitHub GET ${path}: HTTP ${fail} {"message":"Resource not accessible by integration"}`);
  } });
  const pub = fakeGh({ '/users/ana/gists': [{ id: 'g2', files: { 'kira.txt': {} } }], '/gists/g2': { files: { 'kira.txt': { content: code } } } });
  assert.equal(await kit.codeIsPublished(app(403), 'ana', code, pub.get), true);
  assert.deepEqual(pub.calls, ['/users/ana/gists?per_page=30', '/gists/g2']);
  await assert.rejects(kit.codeIsPublished(app(500), 'ana', code, pub.get), /HTTP 500/);
});

test('merged pull requests: 0 and 3, counted by the search API for that repo and author', async () => {
  const gh = fakeGh({ '/search/issues': { total_count: 3 } });
  assert.equal(await kit.mergedCount(gh, 'horizon-rust', 'horizon', 'ana-gh'), 3);
  const q = decodeURIComponent(gh.calls[0]);
  assert.match(q, /repo:horizon-rust\/horizon is:pr is:merged author:ana-gh&per_page=1/);
  assert.equal(await kit.mergedCount(fakeGh({ '/search/issues': { total_count: 0 } }), 'o', 'r', 'ana'), 0);
  assert.equal(await kit.mergedCount(fakeGh({}), 'o', 'r', 'ana'), 0);
  assert.equal(await kit.mergedCount(gh, 'o', 'r', 'x y'), 0);
});

test('renamed users use GraphQL history and takeover credit, deduped by PR number', async () => {
  const calls = [];
  const gh = {
    graphql: async (query, variables) => {
      calls.push(['graphql', variables]);
      return { data: { user: { pullRequests: {
        nodes: [
          { id: 'old-1', number: 10, mergeCommit: { oid: '2816d655999268404d15c3387dab2a4d716434c2' }, repository: { name: 'horizon', isPrivate: false, owner: { login: 'horizon-rust' } } },
          { id: 'old-2', number: 11, repository: { name: 'horizon', isPrivate: false, owner: { login: 'horizon-rust' } } },
          { id: 'other', number: 12, repository: { name: 'plugin-horizon', isPrivate: false, owner: { login: 'other-org' } } },
        ],
        pageInfo: { hasNextPage: false, endCursor: null },
      } } } };
    },
    get: async (path) => {
      calls.push(['search', decodeURIComponent(path)]);
      return { total_count: 2, items: [
        { number: 10, repository_url: 'https://api.github.com/repos/horizon-rust/horizon', body: 'Moved from [GitLab !21294](https://gitlab.com/x) by [LionSpacer](https://gitlab.com/LionSpacer)' },
        { number: 13, repository_url: 'https://api.github.com/repos/horizon-rust/horizon', body: 'Moved from [GitLab !13](https://gitlab.com/x) by [LionSpacer](https://gitlab.com/LionSpacer)' },
      ] };
    },
  };
  assert.equal(await kit.mergedPublicCount(gh, 'horizon-rust', { id: '165512828', login: 'LionSpacer' }, ['horizon']), 49);
  assert.deepEqual(calls[0], ['graphql', { login: 'LionSpacer', cursor: null }]);
  assert.equal(calls.filter(([kind]) => kind === 'search').length, 1, 'takeover credit is the second, deduped step');
  assert.match(calls.find(([kind]) => kind === 'search')[1], /Moved from \[GitLab/);
  assert.equal(kit.movedAuthor('Moved from [GitLab !13](https://gitlab.com/x) by [LionSpacer](https://gitlab.com/LionSpacer)'), 'LionSpacer');
});

test('GraphQL failures fall back to REST counts', async () => {
  const gh = {
    graphql: async () => { throw new Error('GitHub GraphQL HTTP 401'); },
    get: async (path) => decodeURIComponent(path).includes('author:ana') ? { total_count: 2, items: [] } : { total_count: 0, items: [] },
  };
  assert.equal(await kit.mergedCount(gh, 'horizon-rust', 'horizon', 'ana'), 2);
  assert.equal(await kit.mergedPublicCount(gh, 'horizon-rust', 'ana', ['horizon']), 2);
});

test('GitHub identity migration falls back to REST when GraphQL identity lookup fails', async () => {
  const gh = {
    graphql: async () => { throw new Error('GitHub GraphQL HTTP 401'); },
    get: async (path) => path === '/users/Detimes' ? { id: '165512828', node_id: 'U_rest', login: 'LionSpacer' } : null,
  };
  assert.deepEqual(await kit.resolveGitHubIdentity(gh, { id: '165512828', login: 'Detimes' }), { id: '165512828', nodeId: 'U_rest', login: 'LionSpacer' });
});

test('manual GitLab usernames receive moved-credit matching beside a GitHub identity', async () => {
  const gh = {
    graphql: async () => ({ data: { user: { pullRequests: {
      nodes: [{ number: 1, repository: { name: 'horizon', isPrivate: false, owner: { login: 'horizon-rust' } } }],
      pageInfo: { hasNextPage: false, endCursor: null },
    } } } }),
    get: async (path) => decodeURIComponent(path).includes('Moved from') ? { total_count: 1, items: [
      { number: 2, repository_url: 'https://api.github.com/repos/horizon-rust/horizon', body: 'Moved from [GitLab !42](https://gitlab.com/x) by [manual-gitlab](https://gitlab.com/manual-gitlab)' },
    ] } : { total_count: 0, items: [] },
  };
  const identity = { id: '42', login: 'github-login' };
  assert.equal(await kit.mergedCount(gh, 'horizon-rust', 'horizon', identity, 'manual-gitlab'), 2);
  assert.equal(await kit.mergedPublicCount(gh, 'horizon-rust', identity, ['horizon'], 'manual-gitlab'), 2);
  const rest = {
    graphql: async () => { throw new Error('GraphQL unavailable'); },
    get: async (path) => decodeURIComponent(path).includes('author:github-login') ? { total_count: 1, items: [] } : { total_count: 1, items: [
      { number: 2, repository_url: 'https://api.github.com/repos/horizon-rust/horizon', body: 'Moved from [GitLab !42](https://gitlab.com/x) by [manual-gitlab](https://gitlab.com/manual-gitlab)' },
    ] },
  };
  assert.equal(await kit.mergedCount(rest, 'horizon-rust', 'horizon', identity, 'manual-gitlab'), 2);
});

test('direct user GraphQL history counts Horizon merges missing from the search index', async () => {
  const history = {
    SkyeSlav: [
      { number: 19487, repository: { name: 'horizon', isPrivate: false, owner: { login: 'horizon-rust' } } },
      { number: 19476, repository: { name: 'horizon', isPrivate: false, owner: { login: 'horizon-rust' } } },
      { number: 1159, repository: { name: 'horizon-mods', isPrivate: false, owner: { login: 'horizon-rust' } } },
    ],
    d3xc0: [
      { number: 5770, repository: { name: 'horizon', isPrivate: false, owner: { login: 'horizon-rust' } } },
      { number: 11348, repository: { name: 'horizon', isPrivate: false, owner: { login: 'horizon-rust' } } },
    ],
  };
  const gh = {
    graphql: async (query, variables) => ({ data: { user: { pullRequests: { nodes: history[variables.login], pageInfo: { hasNextPage: false, endCursor: null } } } } }),
    get: async () => ({ total_count: 0, items: [] }),
  };
  assert.equal(await kit.mergedPublicCount(gh, 'horizon-rust', { id: 'skye', login: 'SkyeSlav' }, ['horizon']), 2);
  assert.equal(await kit.mergedPublicCount(gh, 'horizon-rust', { id: 'd3', login: 'd3xc0' }, ['horizon']), 2);
});

test('a moved-credit search rate limit does not discard direct GraphQL history', async () => {
  const gh = {
    graphql: async () => ({ data: { user: { pullRequests: {
      nodes: [{ number: 19487, repository: { name: 'horizon', isPrivate: false, owner: { login: 'horizon-rust' } } }],
      pageInfo: { hasNextPage: false, endCursor: null },
    } } } }),
    get: async () => { throw new Error('GitHub GET /search/issues: HTTP 403 {"message":"rate limit exceeded"}'); },
  };
  assert.equal(await kit.mergedPublicCount(gh, 'horizon-rust', { id: 'skye', login: 'SkyeSlav' }, ['horizon']), 1);
});

test('native GitLab merges count only the frozen non-imported snapshot', () => {
  assert.equal(kit.gitlabNativeCount({ login: 'LionSpacer' }), 47);
  assert.equal(kit.gitlabNativeCount({ login: 'lionspacer' }), 47);
  assert.equal(kit.gitlabNativeCount(null, 'pzsolt245'), 2);
  assert.equal(kit.gitlabNativeCount({ login: 'NikitaMGrimm' }), 59);
  assert.equal(kit.gitlabNativeCount({ login: 'LionSpacer' }, null, new Set(['gitlab:21294'])), 46, 'an imported GitHub merge is not counted twice');
});

test('GitLab-only identities use native merges without entering GitHub counting', async () => {
  const gh = { graphql: async () => { throw new Error('GitHub should not be queried'); }, get: async () => { throw new Error('GitHub should not be queried'); } };
  assert.equal(await kit.mergedCount(gh, 'horizon-rust', 'horizon', null, 'pzsolt245'), 2);
  assert.equal(await kit.mergedPublicCount(gh, 'horizon-rust', null, ['horizon'], 'pzsolt245'), 2);
});

test('verified: the proved login, or the maintainers\' own; a changed link is not verified', () => {
  const fixed = { M: 'maint' };
  const work = { links: { 1: 'ana', 2: 'bob', M: 'maint' }, verified: { 1: 'Ana', 2: 'old-bob' } };
  assert.equal(kit.isVerified(work, '1', fixed), true);
  assert.equal(kit.isVerified(work, '2', fixed), false, 'verified another login than the linked one');
  assert.equal(kit.isVerified(work, 'M', fixed), true);
  assert.equal(kit.isVerified({ links: {} }, 'M', fixed), true);
  assert.equal(kit.isVerified(work, '3', fixed), false);
  assert.deepEqual(kit.verifiedPairs(work, fixed).sort(), [['1', 'ana'], ['M', 'maint']]);
  assert.equal(kit.holderOf(work, 'ANA', fixed), '1');
});

test('numeric identity keeps verification across a GitHub rename', () => {
  const work = { links: { 1: { id: '165512828', login: 'Detimes' } }, verified: { 1: { id: '165512828', login: 'Detimes' } } };
  assert.equal(kit.isVerified(work, '1'), true);
  work.links[1] = { id: '165512828', login: 'LionSpacer' };
  assert.equal(kit.isVerified(work, '1'), true);
  assert.equal(kit.loginOf(work, '1'), 'LionSpacer');
});

test('conflicting numeric identities make a login-only match unverified', () => {
  const work = { links: { 1: { id: 'old', login: 'same-login' } }, verified: { 1: { id: 'new', login: 'same-login' } } };
  assert.equal(kit.isVerified(work, '1'), false);
  kit.markVerified(work, '1', 'same-login', { by: 'code', githubId: 'old', nodeId: 'U_old' });
  assert.deepEqual(work.verified[1], { id: 'old', nodeId: 'U_old', login: 'same-login' });
});

test('a configured maintainer stays verified only on the configured GitHub login', () => {
  const work = { links: { M: 'someone-else' } };
  assert.equal(kit.isVerified(work, 'M', { M: 'maint' }), false);
  assert.equal(kit.isVerified({ links: {} }, 'M', { M: 'maint' }), true);
});

test('verifying a login takes it from anyone else who linked it', () => {
  const work = { links: { 1: 'ana', 2: 'ana' }, verified: {}, challenges: { 1: { code: 'x' } } };
  kit.markVerified(work, '1', 'ana');
  assert.deepEqual(work.links, { 1: 'ana' });
  assert.deepEqual(work.verified, { 1: 'ana' });
  assert.equal(work.challenges[1], undefined);
  kit.clearVerification(work, '1');
  assert.deepEqual(work.verified, {});
});

test('grace: 7 days from the first notice, kept if asked again', () => {
  const work = {};
  const g = kit.startGrace(work, '1', 1000, 7);
  assert.equal(g.until, 1000 + 7 * 86_400_000);
  assert.equal(kit.startGrace(work, '1', 5000, 7), g);
  assert.deepEqual(kit.graceOver(work, g.until - 1), []);
  assert.deepEqual(kit.graceOver(work, g.until), ['1']);
});

test('names against logins: spaces, dots and underscores do not count; contains only from 5 characters; the best match wins', () => {
  assert.equal(kit.squash(' Dave_The.Dev '), 'davethedev');
  const logins = ['davethedev', 'gus', 'gustavo-fring', 'bobby', 'kacpherek'];
  assert.equal(kit.matchLogin(['dave.the_dev'], logins), 'davethedev');
  assert.equal(kit.matchLogin(['DAVE THE DEV', null], logins), 'davethedev');
  assert.equal(kit.matchLogin(['xx_gustavo-fring_xx'], logins), 'gustavo-fring', 'contains, both long enough');
  assert.equal(kit.matchLogin(['gus'], logins), 'gus', 'equal is enough at any length');
  assert.equal(kit.matchLogin(['gust'], ['gustavo-fring']), null, 'four characters are too short to be contained');
  assert.equal(kit.matchLogin(['bob'], logins), null);
  assert.equal(kit.matchLogin(['the bobby show'], logins), 'bobby');
  assert.equal(kit.matchLogin(['kacpherek', 'Kacp'], ['kacp', 'kacpherek']), 'kacpherek', 'equal beats contains');
  assert.equal(kit.matchLogin([undefined, '', null], logins), null);
});

test('merged authors: every page, bots left out, a window of more than 1000 is split by dates', async () => {
  const calls = [];
  const day = (q) => decodeURIComponent(q).match(/merged:(\S+?)\.\.(\S+?)(&|$)/).slice(1, 3);
  const gh = {
    get: async (path, opts) => {
      calls.push([path, opts]);
      if (path.startsWith('/repos/')) return { created_at: '2026-10-01T10:00:00Z' };
      const [a, b] = day(path.split('?q=')[1]);
      const page = Number(path.match(/&page=(\d+)/)[1]);
      if (a === '2026-10-01' && b === '2026-10-04') return { total_count: 1500, items: [] }; // too many: halves
      if (a === '2026-10-01' && b === '2026-10-02') return { total_count: 250, items: Array.from({ length: page === 3 ? 50 : 100 }, (_, i) => ({ user: { login: `u${page}-${i}` } })) };
      if (a === '2026-10-03') return { total_count: 2, items: [{ user: { login: 'Ana-GH' } }, { user: { login: 'dependabot[bot]' } }] };
      return { total_count: 0, items: [] };
    },
  };
  const authors = await kit.mergedAuthors(gh, 'horizon-rust', 'horizon', { today: new Date('2026-10-04T12:00:00Z') });
  assert.equal(authors.size, 251, '250 from the first window and Ana');
  assert.equal(authors.get('ana-gh'), 'Ana-GH');
  assert.ok(!authors.has('dependabot[bot]'));
  assert.ok(calls.filter(([p]) => p.includes('search')).every(([, o]) => o?.cache === false), 'long searches are not cached');
  assert.equal(calls.filter(([p]) => p.includes('&page=3')).length, 1);
});

test('look-alike digits count as letters; a digit-laden username does not match a longer login by its letters', () => {
  assert.equal(kit.squashLeet('Excurs1ons.'), 'excursions');
  assert.equal(kit.matchLogin(['excursions.'], ['Excurs1ons', 'other']), 'Excurs1ons');
  assert.equal(kit.matchLogin(['murilinho145'], ['Murilinho145SG']), 'Murilinho145SG');
  assert.equal(kit.matchLogin(['domanffe_gg'], ['Domanffe']), 'Domanffe');
  assert.equal(kit.matchLogin(['louis9987_98481'], ['Louistuis']), null, 'the weak match stays weak');
  assert.equal(kit.matchLogin(['short_fox'], ['TheGaner']), null);
});

// ── Ranks ────────────────────────────────────────────────────────────────────

const RANKS = [
  { key: 'contributor', min: 1, name: '🛠️ Contributor' }, { key: 'iron', min: 10, name: '⛏️ Iron' },
  { key: 'gold', min: 40, name: '🥇 Gold' }, { key: 'diamond', min: 100, name: '💎 Diamond' }, { key: 'netherite', min: 200, name: '🟪 Netherite' },
];

test('the rank a count reaches, and the next one', () => {
  assert.equal(kit.rankFor(RANKS, 0), null);
  assert.equal(kit.rankFor(RANKS, 1).key, 'contributor');
  assert.equal(kit.rankFor(RANKS, 9).key, 'contributor');
  assert.equal(kit.rankFor(RANKS, 10).key, 'iron');
  assert.equal(kit.rankFor(RANKS, 571).key, 'netherite');
  assert.equal(kit.nextRank(RANKS, 39).key, 'gold');
  assert.equal(kit.nextRank(RANKS, 200), null, 'nothing above the top');
});

test('ranks only go up with the same login; another login starts from its own count', () => {
  assert.equal(kit.targetRank(RANKS, 35, 'ana', { key: 'gold', login: 'Ana' }).key, 'gold', 'a lower count keeps the rank reached');
  assert.equal(kit.targetRank(RANKS, 120, 'ana', { key: 'gold', login: 'ana' }).key, 'diamond');
  assert.equal(kit.targetRank(RANKS, 3, 'bo', { key: 'gold', login: 'ana' }).key, 'contributor');
  assert.equal(kit.targetRank(RANKS, 12, 'ana', null).key, 'iron');
});

test('a member holds the base and their highest rank only', () => {
  assert.deepEqual(kit.rankRoles(RANKS, ['contributor', 'iron'], RANKS[2]), { add: ['gold'], remove: ['iron'] });
  assert.deepEqual(kit.rankRoles(RANKS, [], RANKS[1]), { add: ['contributor', 'iron'], remove: [] });
  assert.deepEqual(kit.rankRoles(RANKS, ['contributor', 'iron', 'diamond'], RANKS[3]), { add: [], remove: ['iron'] });
  assert.deepEqual(kit.rankRoles(RANKS, ['contributor'], RANKS[0]), { add: [], remove: [] }, 'the base is never removed');
});

test('a climb is announced; a first record or the same rank is not', () => {
  assert.equal(kit.climbed(RANKS, { key: 'contributor' }, RANKS[1]), true);
  assert.equal(kit.climbed(RANKS, { key: 'iron' }, RANKS[1]), false);
  assert.equal(kit.climbed(RANKS, null, RANKS[4]), false, 'the backfill and a fresh verification stay quiet');
  assert.equal(kit.climbed(RANKS, { key: null }, RANKS[0]), false, 'reaching the base is the welcome line, not a rank-up');
  assert.equal(kit.climbed(RANKS, { key: null }, RANKS[1]), true);
});

test('the public count fallback searches Horizon repositories and moved-credit bodies', async () => {
  const gh = fakeGh({ '/search/issues': { total_count: 7 } });
  assert.equal(await kit.mergedPublicCount(gh, 'horizon-rust', 'ana'), 7);
  assert.equal(gh.calls.length, 2, 'the fallback also checks moved-credit bodies');
  assert.match(decodeURIComponent(gh.calls[0]), /q=repo:horizon-rust\/horizon is:public is:pr is:merged author:ana/);
  assert.equal(await kit.mergedPublicCount(gh, 'horizon-rust', 'x y'), 0, 'a bad login is never searched');
  assert.equal(gh.calls.length, 2);
});

test('the REST fallback deduplicates moved PRs already returned by the author search', async () => {
  const gh = {
    get: async (path) => {
      const query = decodeURIComponent(path);
      if (query.includes('author:ana')) return { total_count: 2, items: [
        { number: 10, repository_url: 'https://api.github.com/repos/horizon-rust/horizon' },
        { number: 11, repository_url: 'https://api.github.com/repos/horizon-rust/horizon' },
      ] };
      return { total_count: 2, items: [
        { number: 10, repository_url: 'https://api.github.com/repos/horizon-rust/horizon', body: 'Moved from [GitLab !10](https://gitlab.com/x) by [ana](https://gitlab.com/ana)' },
        { number: 12, repository_url: 'https://api.github.com/repos/horizon-rust/horizon', body: 'Moved from [GitLab !12](https://gitlab.com/x) by [ana](https://gitlab.com/ana)' },
      ] };
    },
  };
  assert.equal(await kit.mergedCount(gh, 'horizon-rust', 'horizon', 'ana'), 3);
});

test('the GraphQL fallback searches only the configured rank repositories', async () => {
  const calls = [];
  const gh = { get: async (path) => { calls.push(decodeURIComponent(path)); return { total_count: 2, items: [] }; } };
  assert.equal(await kit.mergedPublicCount(gh, 'horizon-rust', 'ana', ['horizon', 'kira']), 4);
  assert.ok(calls.some((q) => q.includes('repo:horizon-rust/horizon is:public')));
  assert.ok(calls.some((q) => q.includes('repo:horizon-rust/kira is:public')));
  assert.ok(calls.every((q) => !q.includes('org:horizon-rust is:public is:pr is:merged author:ana')));
});

test('the default GraphQL rank scope is Horizon only', async () => {
  const gh = {
    graphql: async () => ({ data: { user: { pullRequests: {
      nodes: [
        { number: 1, repository: { name: 'horizon', isPrivate: false, owner: { login: 'horizon-rust' } } },
        { number: 2, repository: { name: 'horizon-mods', isPrivate: false, owner: { login: 'horizon-rust' } } },
      ],
      pageInfo: { hasNextPage: false, endCursor: null },
    } } } }),
    get: async () => ({ total_count: 0, items: [] }),
  };
  assert.equal(await kit.mergedPublicCount(gh, 'horizon-rust', 'ana'), 1);
});

test('moved-credit search reads every result page up to the API limit', async () => {
  const gh = { get: async (path) => {
    const page = Number(path.match(/(?:[?&])page=(\d+)/)?.[1] ?? 0);
    if (!page) return { total_count: 0, items: [] };
    const start = (page - 1) * 100;
    return { total_count: 150, items: Array.from({ length: page === 1 ? 100 : 50 }, (_, i) => ({ number: start + i + 1, body: 'Moved from [GitLab !1](https://gitlab.com/x) by [LionSpacer](https://gitlab.com/LionSpacer)', repository_url: 'https://api.github.com/repos/horizon-rust/horizon' })) };
  } };
  assert.equal(await kit.mergedCount(gh, 'horizon-rust', 'horizon', 'Ana'), 150);
});

test('the rank roles go right above the given role, in order, and only the roles that move are sent', () => {
  // @everyone, the two new ranks (made at the bottom), contributor, lvl50, booster
  const sorted = ['E', 'iron', 'gold', 'contrib', 'lvl50', 'boost'];
  assert.deepEqual(kit.rankPositions(sorted, 'lvl50', ['iron', 'gold']), [
    { id: 'contrib', position: 1 }, { id: 'lvl50', position: 2 }, { id: 'iron', position: 3 }, { id: 'gold', position: 4 },
  ]);
  assert.deepEqual(kit.rankPositions(['E', 'contrib', 'lvl50', 'iron', 'gold', 'boost'], 'lvl50', ['iron', 'gold']), [], 'already in place');
  assert.deepEqual(kit.rankPositions(sorted, 'missing', ['iron', 'gold']), []);
});

test('the leaderboard: top by count, ties by login, nobody at 0; the help says which repos count', () => {
  const rows = [{ id: '1', login: 'b', count: 50, key: 'gold' }, { id: '2', login: 'a', count: 50, key: 'gold' }, { id: '3', login: 'c', count: 0, key: null }, { id: '4', login: 'd', count: 300, key: 'netherite' }];
  assert.deepEqual(kit.topRanks(rows, 10).map((r) => r.id), ['4', '2', '1']);
  assert.deepEqual(kit.topRanks(rows, 2).map((r) => r.id), ['4', '2']);
  const text = kit.leaderboardText(RANKS, kit.topRanks(rows));
  assert.match(text, /\*\*1\.\*\* 🟪 <@4> · d · 300/);
  assert.match(text, /Horizon core repositories, summed/);
  assert.match(kit.rankText(RANKS, { login: 'a', verified: true, entry: { count: 37 }, rank: RANKS[1] }), /⛏️ Iron.*37 merged pull requests.*next: \*\*🥇 Gold\*\* at 40 \(3 to go\)/);
  assert.match(kit.rankText(RANKS, { login: 'a', verified: true, entry: { count: 250 }, rank: RANKS[4] }), /highest rank/);
  assert.match(kit.rankText(RANKS, { login: 'a', verified: false }), /\/verify-github/);
});
