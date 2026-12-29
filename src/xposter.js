// X (Twitter) broadcasts Horizon releases with a GitHub link. Nothing is read or answered there.
// Off unless X credentials are set; X_DRY_RUN=1 prints instead of posting.

// Credentials (OAuth 2.0 user context, the account's own app, scope tweet.write + offline.access):
// X_ACCESS_TOKEN and/or X_REFRESH_TOKEN, X_CLIENT_ID, X_CLIENT_SECRET (confidential clients only). Access tokens last
// two hours: on a 401 Kira refreshes once and keeps the new pair (X rotates the refresh token) in a mode-600 file next
// to the state, which wins over the variables from then on.
import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { LINKS } from './config.js';
import { NIGHTLY } from './releases.js';

export const MAX = 240;
const API = 'https://api.x.com/2';

const flat = (s) => String(s ?? '').replace(/\s+/g, ' ').replace(/@(\w)/g, '@​$1').trim(); // no mentions on X
// `text` cut at a word so that it and `link` fit in MAX characters (a link counts in full: safe whatever X shortens).
function fit(text, link) {
  const room = MAX - (link ? link.length + 1 : 0);
  let body = flat(text);
  if (body.length > room) {
    body = body.slice(0, room - 1);
    const cut = body.lastIndexOf(' ');
    body = `${(cut > room * 0.6 ? body.slice(0, cut) : body).replace(/[\s,;:.–-]+$/, '')}…`;
  }
  return link ? `${body}\n${link}` : body;
}

export function xText(e) {
  const link = /^https:\/\/github\.com\/[^\s<>]+$/.test(e.url) && e.url.length <= 180 ? e.url : `${LINKS.horizon}/releases`;
  // The nightly URL and tag are reused, even when several builds ship on the same day.
  const build = e.tag === NIGHTLY && Number.isFinite(Date.parse(e.date))
    ? ` (${new Date(e.date).toISOString().slice(0, 19).replace('T', ' ')} UTC)` : '';
  return fit(`Horizon ${flat(e.tag)}${build} is out.`, link);
}

// The credentials: the file (refreshed ones) over the variables.
export function loadTokens(file, env = process.env) {
  let saved = {};
  try { saved = JSON.parse(readFileSync(file, 'utf8')); } catch { /* none yet */ }
  const t = {
    access: saved.access ?? env.X_ACCESS_TOKEN?.trim() ?? null,
    refresh: saved.refresh ?? env.X_REFRESH_TOKEN?.trim() ?? null,
    clientId: env.X_CLIENT_ID?.trim() || null,
    clientSecret: env.X_CLIENT_SECRET?.trim() || null,
  };
  return t.access || t.refresh ? t : null;
}

// Posts with the user's token; refreshes it once on a 401 (or when there is only a refresh token).
export function makePoster({ tokens, file, dryRun = false, fetchImpl = fetch, log = console.log }) {
  async function refresh() {
    if (!tokens?.refresh || !tokens.clientId) throw new Error('X: the access token expired and there is no refresh token or client id');
    const headers = { 'Content-Type': 'application/x-www-form-urlencoded' };
    if (tokens.clientSecret) headers.Authorization = `Basic ${Buffer.from(`${tokens.clientId}:${tokens.clientSecret}`).toString('base64')}`;
    const res = await fetchImpl(`${API}/oauth2/token`, { method: 'POST', headers, body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: tokens.refresh, client_id: tokens.clientId }).toString(), signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`X token refresh: HTTP ${res.status}`); // never the body: it could echo a token
    const j = await res.json();
    tokens.access = j.access_token;
    tokens.refresh = j.refresh_token ?? tokens.refresh;
    if (file) {
      writeFileSync(file + '.tmp', JSON.stringify({ access: tokens.access, refresh: tokens.refresh, at: new Date().toISOString() }), { mode: 0o600 });
      renameSync(file + '.tmp', file);
    }
  }
  const send = (text) => fetchImpl(`${API}/tweets`, { method: 'POST', headers: { Authorization: `Bearer ${tokens.access}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ text }), signal: AbortSignal.timeout(15_000) });
  return {
    dryRun,
    async post(text) {
      if (text.length > MAX) throw new Error(`X post over ${MAX} characters`);
      if (dryRun) { log(`x dry-run: ${JSON.stringify(text)}`); return { dryRun: true }; }
      if (!tokens.access) await refresh();
      let res = await send(text);
      if (res.status === 401) { await refresh(); res = await send(text); }
      if (!res.ok) throw new Error(`X post: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
      return (await res.json()).data ?? {};
    },
  };
}
