// Who counts as a Horizon contributor, with no Discord: the one-time code that proves a GitHub account is the
// member's, who is verified, the 7-day grace of the role holders who haven't verified, and the merged-PR count.
// src/features/contributors.js does the talking. The data lives in `work` (state.work, shared with the work board):
//   links:      Discord id → { id, login } (/link-github); old login strings are read for migration
//   verified:   Discord id → { id, login } proved with /verify-github (or by a mod)
//   proof:      Discord id → 'code' (they proved it themselves, the code in their bio or a gist) or 'mod' (a mod said so)
//   challenges: Discord id → { login, code, expires }
//   grace:      Discord id → { until, dmFailed } (holds the role until `until`, then loses it unless verified)
import { randomInt } from 'node:crypto';
import nativeMerges from '../data/gitlab-native-merges.json' with { type: 'json' };

const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789'; // no 0/o/1/i/l: the code is typed and read by people
export const GIST_FILE = 'kira.txt';
const LOGIN = /^[a-z\d](?:[a-z\d-]{0,38})$/i;
const same = (a, b) => !!a && !!b && String(a).toLowerCase() === String(b).toLowerCase();

export const newCode = (rand = randomInt) => 'kira-' + Array.from({ length: 8 }, () => ALPHABET[rand(ALPHABET.length)]).join('');

// ── Who is verified ──────────────────────────────────────────────────────────

// `fixed`: the logins the maintainers set in config.js (WORK.github): trusted, no proof needed.
export const identityOf = (work, id, fixed = {}) => {
  const link = work.links?.[id] ?? fixed[id] ?? null;
  if (!link) return null;
  if (typeof link === 'string') return { id: null, login: link };
  if (typeof link !== 'object' || typeof link.login !== 'string') return null;
  return { id: link.id == null ? null : String(link.id), nodeId: link.nodeId ?? link.node_id ?? null, login: link.login };
};
export const loginOf = (work, id, fixed = {}) => identityOf(work, id, fixed)?.login ?? null;
export const githubIdOf = (work, id, fixed = {}) => identityOf(work, id, fixed)?.id ?? null;
const verifiedIdentity = (work, id) => {
  const proof = work.verified?.[id];
  if (!proof) return null;
  if (typeof proof === 'string') return { id: null, login: proof };
  if (typeof proof !== 'object' || typeof proof.login !== 'string') return null;
  return { id: proof.id == null ? null : String(proof.id), login: proof.login };
};
// Verified: the login in use is the one proved, or the one the maintainers set.
export function isVerified(work, id, fixed = {}) {
  const identity = identityOf(work, id, fixed);
  if (!identity) return false;
  if (fixed[id]) {
    const configured = typeof fixed[id] === 'string' ? { login: fixed[id] } : fixed[id];
    if (configured?.id && identity.id) return String(configured.id) === identity.id;
    return same(configured?.login, identity.login);
  }
  const proof = verifiedIdentity(work, id);
  if (!proof) return false;
  if (identity.id && proof.id) return identity.id === proof.id;
  return same(proof.login, identity.login);
}
// Every member whose GitHub login is proved: [id, login].
export function verifiedPairs(work, fixed = {}) {
  const ids = new Set([...Object.keys(fixed), ...Object.keys(work.links ?? {})]);
  return [...ids].filter((id) => isVerified(work, id, fixed)).map((id) => [id, loginOf(work, id, fixed)]);
}
// The member a login is verified to.
export const holderOf = (work, login, fixed = {}) => verifiedPairs(work, fixed).find(([, l]) => same(l, login))?.[0] ?? null;

// The member's own proof (the code), not a mod's word or config: what a council seat needs (/kira-setup step:seats).
export const selfProved = (work, id) => work.proof?.[id] === 'code' && isVerified(work, id);
export const selfProvedPairs = (work) => Object.keys(work.links ?? {}).filter((id) => selfProved(work, id)).map((id) => [id, loginOf(work, id)]);

// A login belongs to one member: verifying it takes it from anyone else who had linked it. `by`: 'code' when the
// member proved it with the code, else 'mod'.
export function markVerified(work, id, login, { by = 'mod', githubId = null, nodeId = null } = {}) {
  for (const [other, l] of Object.entries(work.links ?? {})) {
    if (other !== id && ((githubId && githubIdOf(work, other) === String(githubId)) || same(identityOf(work, other)?.login, login))) clearVerification(work, other, { link: true });
  }
  const identity = githubId != null ? { id: String(githubId), ...(nodeId ? { nodeId } : {}), login } : login;
  (work.links ??= {})[id] = identity;
  (work.verified ??= {})[id] = identity;
  (work.proof ??= {})[id] = by === 'code' ? 'code' : 'mod';
  delete work.challenges?.[id];
}
export function attachIdentity(work, id, githubId) {
  const login = loginOf(work, id);
  if (!login || githubId == null || !work.verified?.[id]) return;
  work.links[id] = { id: String(githubId), login };
  work.verified[id] = { id: String(githubId), login };
}
// A changed or removed link, or a removed verification.
export function clearVerification(work, id, { link = false } = {}) {
  delete work.verified?.[id];
  delete work.proof?.[id];
  delete work.challenges?.[id];
  if (link) delete work.links?.[id];
}

// ── The code ─────────────────────────────────────────────────────────────────

// The member's pending code for `login` (the same one until it expires, so a second /verify-github doesn't confuse).
export function startChallenge(work, id, login, now, ttlMs, code = newCode()) {
  const c = work.challenges?.[id];
  if (c && same(c.login, login) && c.expires > now) return c;
  return ((work.challenges ??= {})[id] = { login, code, expires: now + ttlMs });
}
export const expired = (challenge, now) => challenge.expires <= now;

// Reads a public GitHub API path without a token (60 requests an hour per address).
export async function publicGet(path) {
  const r = await fetch(`https://api.github.com${path}`, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'kira' } });
  if (!r.ok) throw new Error(`GitHub GET ${path} without a token: HTTP ${r.status}`);
  return r.json();
}

// Looks for the code where only the account's owner can write: the profile bio, then a public gist named kira.txt.
// A GitHub App's token may not read gists (HTTP 403 "Resource not accessible by integration"), so public gists are
// then read without it (`pub`).
export async function codeIsPublished(gh, login, code, pub = publicGet) {
  if (!LOGIN.test(login)) return false;
  const who = encodeURIComponent(login);
  const user = await gh.get(`/users/${who}`);
  if (typeof user?.bio === 'string' && user.bio.includes(code)) return true;
  const get = (path) => gh.get(path).catch((e) => (/HTTP 403/.test(e?.message ?? '') ? pub(path) : Promise.reject(e)));
  const gists = (await get(`/users/${who}/gists?per_page=30`)) ?? [];
  for (const g of gists.filter((x) => x.files?.[GIST_FILE]).slice(0, 3)) {
    const full = await get(`/gists/${encodeURIComponent(g.id)}`);
    if (typeof full?.files?.[GIST_FILE]?.content === 'string' && full.files[GIST_FILE].content.includes(code)) return true;
  }
  return false;
}

// ── Merged pull requests ─────────────────────────────────────────────────────

const USER_PULLS = `query($login: String!, $cursor: String) {
  user(login: $login) {
    pullRequests(states: MERGED, first: 100, after: $cursor, orderBy: { field: CREATED_AT, direction: ASC }) {
      nodes { id number mergeCommit { oid } repository { name isPrivate owner { login } } }
      pageInfo { hasNextPage endCursor }
    }
  }
}`;
const USER_NODE = `query($id: ID!) { node(id: $id) { ... on User { databaseId id login } } }`;

const MOVED_FROM_GITLAB = /^Moved from \[GitLab !(\d+)\]\([^)]*\) by \[([^\]]+)\]\([^)]*\)/i;
export const movedGitlabIid = (body) => String(body ?? '').match(MOVED_FROM_GITLAB)?.[1] ?? null;
export const movedAuthor = (body) => String(body ?? '').match(MOVED_FROM_GITLAB)?.[2] ?? null;

const identityLogin = (identity) => typeof identity === 'string' ? identity : identity?.login;
const identityId = (identity) => typeof identity === 'object' && identity?.id ? String(identity.id) : null;
export const legacyNodeId = (id) => Buffer.from(`04:User${String(id)}`).toString('base64');

export async function resolveGitHubIdentity(gh, identity) {
  const id = identityId(identity);
  if (id && gh.graphql) {
    try {
      const result = await gh.graphql(USER_NODE, { id: identity.nodeId ?? legacyNodeId(id) });
      const user = result?.data?.node;
      if (user?.databaseId != null && user.login && user.id) return { id: String(user.databaseId), nodeId: user.id, login: user.login };
    } catch { /* use the REST lookup below */ }
  }
  const login = identityLogin(identity);
  if (!login) return null;
  const user = await gh.get(`/users/${encodeURIComponent(login)}`, { person: true });
  return user?.id != null && user.login ? { id: String(user.id), nodeId: user.node_id ?? null, login: user.login } : null;
}

// GitLab's native merges are a frozen public snapshot. Imported MRs are absent, so GitHub history and this list do
// not count the same work twice. `manual` is the staff-only Discord-id → GitLab username link for members without a
// GitHub account under the same name.
export const gitlabNativeCount = (identity, manual = null, existing = null) => {
  const username = manual ?? identityLogin(identity);
  if (!username) return 0;
  const key = username.toLowerCase();
  let count = 0;
  for (const merge of nativeMerges.merges.filter((item) => item.username.toLowerCase() === key)) {
    const keys = [merge.iid == null ? null : `gitlab:${merge.iid}`, merge.sha ? `sha:${merge.sha.toLowerCase()}` : null].filter(Boolean);
    if (existing && keys.some((item) => existing.has(item))) continue;
    count++;
    for (const item of keys) existing?.add(item);
  }
  return count;
};

async function graphqlPulls(gh, login) {
  if (!gh.graphql || !LOGIN.test(login)) return null;
  const pulls = [];
  let cursor = null;
  try {
    for (;;) {
      const result = await gh.graphql(USER_PULLS, { login, cursor });
      if (result?.errors?.length) throw new Error(result.errors.map((e) => e.message).join('; '));
      const connection = result?.data?.user?.pullRequests;
      if (!connection) return null;
      pulls.push(...(connection.nodes ?? []));
      if (!connection.pageInfo?.hasNextPage) return pulls;
      cursor = connection.pageInfo.endCursor;
      if (!cursor) return pulls;
    }
  } catch {
    return null;
  }
}

async function movedCreditCount(gh, owner, repo, login, existing) {
  const q = encodeURIComponent(`repo:${owner}/${repo} is:public is:pr is:merged "Moved from [GitLab"`);
  const results = await movedSearch(gh, q);
  const key = login.toLowerCase();
  let count = 0;
  for (const item of results) {
    const pr = `${owner}/${repo}#${item.number}`.toLowerCase();
    const iid = movedGitlabIid(item.body);
    if (existing.has(pr) || (iid && existing.has(`gitlab:${iid}`)) || movedAuthor(item.body)?.toLowerCase() !== key) continue;
    existing.add(pr);
    if (iid) existing.add(`gitlab:${iid}`);
    count++;
  }
  return count;
}

async function movedCreditCountInRepos(gh, owner, repos, login, existing) {
  const allowed = new Set(repos.map((repo) => repo.toLowerCase()));
  const q = encodeURIComponent(`org:${owner} is:public is:pr is:merged "Moved from [GitLab"`);
  const results = await movedSearch(gh, q);
  const key = login.toLowerCase();
  let count = 0;
  for (const item of results) {
    const repository = item.repository_url?.split(`/repos/${owner}/`)[1]?.split('/')[0]?.toLowerCase();
    const pr = repository && `${owner}/${repository}#${item.number}`.toLowerCase();
    const iid = movedGitlabIid(item.body);
    if (!repository || !allowed.has(repository) || existing.has(pr) || (iid && existing.has(`gitlab:${iid}`)) || movedAuthor(item.body)?.toLowerCase() !== key) continue;
    existing.add(pr);
    if (iid) existing.add(`gitlab:${iid}`);
    count++;
  }
  return count;
}

async function movedSearch(gh, q) {
  const results = [];
  let page = 1;
  let total = 0;
  try {
    do {
      const result = await gh.get(`/search/issues?q=${q}&per_page=100&page=${page}`, { cache: false });
      total = Number(result?.total_count) || 0;
      const items = result?.items ?? [];
      results.push(...items);
      if (!items.length) break;
      page++;
    } while (results.length < Math.min(total, 1000) && page <= 10);
  } catch (e) {
    if (/HTTP (403|422)\b/.test(e?.message ?? '')) return [];
    throw e;
  }
  return results;
}

async function graphqlCount(gh, owner, identity, repo = null, manualGitlab = null) {
  const login = identityLogin(identity);
  const pulls = await graphqlPulls(gh, login);
  if (!pulls) return null;
  const seen = new Set();
  let count = 0;
  for (const pull of pulls) {
    const repository = pull.repository;
    if (repository?.isPrivate || repository?.owner?.login?.toLowerCase() !== owner.toLowerCase()) continue;
    if (repo && repository.name !== repo) continue;
    const key = `${repository.owner.login}/${repository.name}#${pull.number}`.toLowerCase();
    if (!seen.has(key)) { seen.add(key); if (pull.mergeCommit?.oid) seen.add(`sha:${pull.mergeCommit.oid.toLowerCase()}`); count++; }
  }
  count += await movedCreditCount(gh, owner, repo ?? 'horizon', manualGitlab ?? login, seen);
  return count + gitlabNativeCount(identity, manualGitlab, seen);
}

// How many pull requests by `identity` were merged in owner/repo. GraphQL follows renamed users,
// while the search fallback keeps old test servers and anonymous deployments working.
export async function mergedCount(gh, owner, repo, identity, manualGitlab = null) {
  const login = identityLogin(identity);
  if (!login || !LOGIN.test(login)) return gitlabNativeCount(identity, manualGitlab);
  const counted = await graphqlCount(gh, owner, identity, repo, manualGitlab);
  if (counted != null) return counted;
  const seen = new Set();
  const own = await searchCount(gh, `repo:${owner}/${repo}`, login, seen);
  const moved = await movedCreditCount(gh, owner, repo, manualGitlab ?? login, seen);
  return own + moved + gitlabNativeCount(identity, manualGitlab, seen);
}
// The same summed over the explicit public repositories that make up Horizon itself. Callers pass the list so a
// new org repository is counted only after it is intentionally added to config.
export async function mergedPublicCount(gh, owner, identity, repos = null, manualGitlab = null) {
  const login = identityLogin(identity);
  const selected = [...new Set((repos ?? ['horizon']).map((repo) => repo.toLowerCase()))];
  if (!login || !LOGIN.test(login)) return gitlabNativeCount(identity, manualGitlab);
  if (gh.graphql) {
    const pulls = await graphqlPulls(gh, login);
    if (pulls) {
      const allowed = new Set(selected);
      const seen = new Set();
      let count = 0;
      for (const pull of pulls) {
        const repository = pull.repository;
        if (repository?.isPrivate || repository?.owner?.login?.toLowerCase() !== owner.toLowerCase() || (allowed && !allowed.has(repository.name.toLowerCase()))) continue;
        const key = `${repository.owner.login}/${repository.name}#${pull.number}`.toLowerCase();
        if (!seen.has(key)) { seen.add(key); if (pull.mergeCommit?.oid) seen.add(`sha:${pull.mergeCommit.oid.toLowerCase()}`); count++; }
      }
      count += await movedCreditCountInRepos(gh, owner, selected, manualGitlab ?? login, seen);
      return count + gitlabNativeCount(identity, manualGitlab, seen);
    }
  }
  const seen = new Set();
  let count = 0;
  for (const repo of selected) count += await searchCount(gh, `repo:${owner}/${repo} is:public`, login, seen);
  count += await movedCreditCountInRepos(gh, owner, selected, manualGitlab ?? login, seen);
  return count + gitlabNativeCount(identity, manualGitlab, seen);
}
async function searchCount(gh, scope, login, existing = null) {
  if (!LOGIN.test(login)) return 0;
  const q = encodeURIComponent(`${scope} is:pr is:merged author:${login}`);
  const perPage = existing ? 100 : 1;
  const found = await gh.get(`/search/issues?q=${q}&per_page=${perPage}${existing ? '&page=1' : ''}`);
  if (existing) {
    const repoScope = scope.match(/(?:^|\s)repo:([^\s]+)/)?.[1]?.toLowerCase();
    const add = (items) => {
      for (const item of items ?? []) {
        const repository = item.repository_url?.match(/\/repos\/([^/]+\/[^/]+)$/)?.[1]?.toLowerCase() ?? repoScope;
        if (repository && item.number != null) existing.add(`${repository}#${item.number}`);
        const iid = movedGitlabIid(item.body);
        if (iid) existing.add(`gitlab:${iid}`);
      }
    };
    add(found?.items);
    const total = Number(found?.total_count) || 0;
    for (let page = 2; page <= 10 && (page - 1) * 100 < Math.min(total, 1000); page++) {
      const next = await gh.get(`/search/issues?q=${q}&per_page=100&page=${page}`, { cache: false });
      add(next?.items);
    }
  }
  return Number(found?.total_count) || 0;
}

// Every distinct GitHub login that has a merged pull request in owner/repo, bots left out. The search API shows only
// the first 1000 results of a query, so the merge dates are split into windows (halved while one holds more than 1000).
export async function mergedAuthors(gh, owner, repo, { today = new Date(), sleep = async () => {}, paceMs = 0 } = {}) {
  const day = (d) => d.toISOString().slice(0, 10);
  const created = (await gh.get(`/repos/${owner}/${repo}`))?.created_at;
  const first = new Date(Date.parse(created ?? '') || Date.parse('2026-01-01'));
  const authors = new Map(); // lowercase login → login as GitHub writes it
  const search = async (from, to, page) => {
    const q = encodeURIComponent(`repo:${owner}/${repo} is:pr is:merged merged:${day(from)}..${day(to)}`);
    await sleep(paceMs);
    return (await gh.get(`/search/issues?q=${q}&per_page=100&page=${page}`, { cache: false })) ?? { total_count: 0, items: [] };
  };
  const window = async (from, to) => {
    const head = await search(from, to, 1);
    const total = Number(head.total_count) || 0;
    if (total > 1000 && to - from >= 86_400_000) {
      const mid = new Date(from.getTime() + Math.floor((to - from) / 2 / 86_400_000) * 86_400_000);
      await window(from, mid);
      return window(new Date(mid.getTime() + 86_400_000), to);
    }
    for (let page = 1; (page - 1) * 100 < Math.min(total, 1000); page++) {
      const found = page === 1 ? head : await search(from, to, page);
      for (const item of found.items ?? []) {
        const login = item.user?.login;
        if (login && LOGIN.test(login) && item.user?.type !== 'Bot') authors.set(login.toLowerCase(), login);
      }
    }
  };
  await window(first, today);
  return authors;
}

// ── Ranks ────────────────────────────────────────────────────────────────────
// `ranks`: [{ key, min, name }] lowest first (CONTRIBUTORS.ranks with the role names); the first is the base role,
// 🛠️ Contributor. The ranks above it are held one at a time (the highest reached), with the base kept. They count
// merged pull requests in the configured Horizon repositories, summed. Ranks only go up: `reached` ({ key, login } in work.ranks) keeps the
// best one a member had with the login they still have verified; a new login starts again from its own count.

export const rankIndex = (ranks, key) => ranks.findIndex((r) => r.key === key);
// The highest rank `count` reaches, or null under the base.
export const rankFor = (ranks, count) => ranks.filter((r) => count >= r.min).at(-1) ?? null;
// The next rank above `count`, or null at the top.
export const nextRank = (ranks, count) => ranks.find((r) => count < r.min) ?? null;

// The rank a verified member should hold now: the count's, or the one already reached with this login if higher.
export function targetRank(ranks, count, login, reached = null) {
  const byCount = rankFor(ranks, count);
  const kept = reached && same(reached.login, login) ? ranks[rankIndex(ranks, reached.key)] ?? null : null;
  if (!kept) return byCount;
  return !byCount || rankIndex(ranks, kept.key) > rankIndex(ranks, byCount.key) ? kept : byCount;
}

// The rank roles to add and remove (keys) so a member holds `target` and the base, and no other rank above the base.
// `held`: the rank keys they hold now. The base is only added here, never removed.
export function rankRoles(ranks, held, target) {
  const want = new Set(target ? [ranks[0].key, target.key] : []);
  const has = new Set(held);
  return {
    add: [...want].filter((k) => !has.has(k)),
    remove: ranks.slice(1).map((r) => r.key).filter((k) => has.has(k) && !want.has(k)),
  };
}

// True when the member climbed: a rank above the base, higher than the one recorded before. The first record of a
// member (the backfill when ranks start, or a fresh verification, whose welcome line says the rank) is not announced.
export function climbed(ranks, before, after) {
  if (!before || !after) return false;
  return rankIndex(ranks, after.key) > Math.max(0, rankIndex(ranks, before.key));
}

// The role moves that put the rank roles (`ranks`, lowest first) right above `below`, in order. `sorted`: every role
// id of the server, lowest position first (@everyone first); `positionOf`: a role's position now (Discord's may repeat
// or skip numbers). Returns [{ id, position }] for the roles whose position changes (positions are the indexes of the
// new order), or [] when they are already there or `below` is unknown.
export function rankPositions(sorted, below, ranks, positionOf = (id) => sorted.indexOf(id)) {
  if (!sorted.includes(below) || !ranks.every((id) => sorted.includes(id))) return [];
  const rest = sorted.filter((id) => !ranks.includes(id));
  const order = [...rest.slice(0, rest.indexOf(below) + 1), ...ranks, ...rest.slice(rest.indexOf(below) + 1)];
  return order.map((id, position) => ({ id, position })).filter(({ id, position }) => positionOf(id) !== position);
}

// The top `n` by merged pull requests: [{ id, login, count, key }] → the same, sorted, ties by login.
export const topRanks = (rows, n = 10) => [...rows].filter((r) => r.count > 0)
  .sort((a, b) => b.count - a.count || String(a.login).localeCompare(String(b.login))).slice(0, n);

// ── Who is who: Discord names against GitHub logins ──────────────────────────

// "Ana_B.", "ana b" → "anab": lowercase, without spaces, dots and underscores.
export const squash = (name) => String(name ?? '').toLowerCase().replace(/[\s._]+/g, '');
// The same with look-alike digits read as letters (Excurs1ons ~ excursions): 0 o, 1 i, 3 e, 4 a, 5 s, 7 t.
const LEET = { 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't' };
export const squashLeet = (name) => squash(name).replace(/[013457]/g, (d) => LEET[d]);

// The GitHub login a member's names point to, or null: a name equal to a login once squashed (digits as they are, or
// read as letters), else one containing the other when both are at least 5 characters. The best match wins (equal
// first, then the longest login).
export function matchLogin(names, logins) {
  const forms = [squash, squashLeet];
  let best = null;
  for (const login of logins) {
    let rank = 0;
    for (const form of forms) {
      const l = form(login);
      for (const n of names.map(form).filter(Boolean)) {
        if (n === l) rank = Math.max(rank, 2);
        else if (n.length >= 5 && l.length >= 5 && (n.includes(l) || l.includes(n))) rank = Math.max(rank, 1);
      }
    }
    const length = squash(login).length;
    if (rank && (!best || rank > best.rank || (rank === best.rank && length > best.length))) best = { login, rank, length };
  }
  return best?.login ?? null;
}

// ── Grace ────────────────────────────────────────────────────────────────────

export function startGrace(work, id, now, days) {
  work.grace ??= {};
  return (work.grace[id] ??= { until: now + days * 86_400_000 });
}
export const graceOver = (work, now) => Object.entries(work.grace ?? {}).filter(([, g]) => g.until <= now).map(([id]) => id);

// ── Texts ────────────────────────────────────────────────────────────────────

export const MEANING = '🛠️ Contributor now means a merged PR in Horizon, verified with `/verify-github`; it opens #contributors.';

export const removedDm = () => '🛠️ **Contributor** now means a merged pull request in Horizon, so Kira took the role away from you. If you have one, you get it back by running `/link-github <your GitHub username>` and then `/verify-github` in the server (a code in your GitHub bio, takes a minute).';

export const graceDmUnlinked = (until) => `🛠️ **Contributor** now means a merged pull request in Horizon, verified with \`/verify-github\`. If you have one, keep the role: run \`/link-github <your GitHub username>\` in the server, then \`/verify-github\` (it gives you a code to put in your GitHub bio, takes a minute), before <t:${Math.floor(until / 1000)}:D>. After that date the role is removed if no verified GitHub account of yours has a merged pull request.`;

export const graceDm = (login, until, hasPr = true) => `🛠️ **Contributor** now means a merged pull request in Horizon, verified with \`/verify-github\`. ${hasPr ? `Your GitHub account **${login}** has one, so you keep the role` : `Your GitHub account **${login}** is linked, so you keep the role`} if you run \`/verify-github\` in the server before <t:${Math.floor(until / 1000)}:D> (it gives you a code to put in your GitHub bio, takes a minute). After that date the role is removed${hasPr ? '' : ' unless an account of yours has a merged pull request'}.`;

export const codeInstructions = (login, challenge) => [
  `To prove **${login}** is yours, put this code in your GitHub profile bio (or in a public gist named \`${GIST_FILE}\`):`,
  `\`${challenge.code}\``,
  `It is valid until <t:${Math.floor(challenge.expires / 1000)}:t>. Then run \`/verify-github check:True\`. You can remove the code afterwards.`,
].join('\n');

export const welcomeLine = (id, login, rank = null) => `🛠️ Welcome <@${id}>! A pull request by **${login}** is merged in Horizon: you are a contributor now${rank ? `, at **${rank.name}** already` : ''}.`;

export const COUNTED = 'merged pull requests in Horizon core repositories, summed';
const plural = (n) => `${n} merged pull request${n === 1 ? '' : 's'}`;

// One line in #contributors, no ping.
export const rankUpLine = (id, rank, count) => `${rank.name.split(' ')[0]} <@${id}> reached **${rank.name}**: ${plural(count)} in Horizon core repositories.`;

// /rank's contributor part. `entry`: { login, count, at } or null; `verified`: the member's GitHub is proved.
export function rankText(ranks, { login = null, verified = false, entry = null, rank = null } = {}) {
  if (!login) return 'No GitHub account linked: `/link-github <username>`, then `/verify-github`.';
  if (!verified) return `GitHub **${login}** is linked but not verified: \`/verify-github\` counts its pull requests.`;
  if (!entry) return `GitHub **${login}**: not counted yet, it is read at the next check.`;
  const next = nextRank(ranks, entry.count);
  const now = rank ? `**${rank.name}**` : 'no rank yet';
  const ahead = next ? ` · next: **${next.name}** at ${next.min} (${next.min - entry.count} to go)` : ' · the highest rank';
  return `${now} · ${plural(entry.count)} by **${login}**${ahead}\n-# Counted: ${COUNTED}.`;
}

// /ranks: the top 10, one line each, with the rank's emoji.
export function leaderboardText(ranks, rows) {
  if (!rows.length) return 'Nobody is counted yet: `/link-github` and `/verify-github` put you on it.';
  const emoji = (key) => (ranks.find((r) => r.key === key)?.name ?? '').split(' ')[0];
  const lines = rows.map((r, n) => `**${n + 1}.** ${emoji(r.key)} <@${r.id}> · ${r.login} · ${r.count}`);
  return `**🏆 Contributor ranks**\n${lines.join('\n')}\n-# Counted: ${COUNTED}. ${ranks.slice(1).map((r) => `${r.name} ${r.min}+`).join(' · ')}`;
}
