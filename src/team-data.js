// The Team dashboard's own data, in staff.json: the decisions log, the Team kanban (coordination that is not a GitHub
// issue). Existing records and their history are retained as stored.
// No Discord and no network here.
import { randomBytes } from 'node:crypto';

const refuse = (message) => Object.assign(new Error(message), { expose: true });
const newId = (prefix) => `${prefix}-${randomBytes(4).toString('hex')}`;
export const CARD_COLUMNS = ['todo', 'doing', 'done'];
export const DONE_SHOWN_DAYS = 30;
const DAY = 86_400_000;

const text = (v, max, label, required = false) => {
  const s = String(v ?? '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
  if (required && !s) throw refuse(`${label} is required.`);
  if ([...s].length > max) throw refuse(`${label}: at most ${max} characters.`);
  return s;
};
const line = (v, max, label, required) => text(v, max, label, required).replace(/\s+/g, ' ');
// Links: https on github.com or playhorizon.dev, "#123" (an issue or pull request of horizon), or a path in the
// horizon repo.
export function link(v) {
  const s = String(v ?? '').trim();
  if (!s) return '';
  if (/^#\d{1,7}$/.test(s)) return s;
  if ((/^[A-Za-z0-9_-]+(\/[A-Za-z0-9_.-]+)+$/.test(s) || /^[A-Z][A-Za-z0-9_-]*\.md$/.test(s)) && !s.includes('..') && s.length <= 200) return s;
  let u;
  try { u = new URL(s); } catch { throw refuse(`Not a link: ${s.slice(0, 80)}`); }
  if (u.protocol !== 'https:' || !['github.com', 'playhorizon.dev', 'www.playhorizon.dev'].includes(u.hostname)) throw refuse('Links: https on github.com or playhorizon.dev, or #123.');
  return u.href.slice(0, 300);
}
const userId = (v) => { const s = String(v ?? '').trim(); if (s && !/^\d{5,25}$/.test(s)) throw refuse('Unknown member.'); return s || null; };

// ── Decisions: append-only; an edit keeps the previous version, a withdrawn decision stays listed ─────────────

export function addDecision(store, { by, title, body, link: l }, now = Date.now()) {
  const d = { id: newId('d'), at: now, by, title: line(title, 200, 'The decision', true), body: text(body, 4000, 'The details'), link: link(l), status: 'active', history: [] };
  store.update((data) => { data.decisions.push(d); });
  return d;
}

export function editDecision(store, { id, by, title, body, link: l, withdraw = false }, now = Date.now()) {
  const d = store.data.decisions.find((x) => x.id === id);
  if (!d) throw refuse('No such decision.');
  const next = withdraw ? {} : { title: line(title, 200, 'The decision', true), body: text(body, 4000, 'The details'), link: link(l) };
  store.update(() => {
    d.history.push({ at: now, by, title: d.title, body: d.body, link: d.link, item: d.item, status: d.status });
    Object.assign(d, next, withdraw ? { status: 'withdrawn' } : {});
  });
  return d;
}

export const decisions = (store) => [...store.data.decisions].sort((a, b) => b.at - a.at);

// ── The Team kanban ───────────────────────────────────────────────────────────

export function saveCard(store, { id, by, title, note, column, owner, link: l }, now = Date.now()) {
  const fields = { title: line(title, 200, 'The title', true), note: text(note, 2000, 'The note'), owner: userId(owner), link: link(l) };
  const col = column ?? 'todo';
  if (!CARD_COLUMNS.includes(col)) throw refuse('Column: todo, doing or done.');
  return store.update((data) => {
    if (id) {
      const c = data.cards[id];
      if (!c) throw refuse('No such card.');
      return Object.assign(c, fields, { column: col, updatedAt: now, by });
    }
    const c = { id: newId('c'), ...fields, column: col, createdBy: by, createdAt: now, updatedAt: now, by };
    data.cards[c.id] = c;
    return c;
  });
}

export function moveCard(store, { id, column, by }, now = Date.now()) {
  if (!CARD_COLUMNS.includes(column)) throw refuse('Column: todo, doing or done.');
  return store.update((data) => {
    const c = data.cards[id];
    if (!c) throw refuse('No such card.');
    return Object.assign(c, { column, updatedAt: now, by });
  });
}

export function deleteCard(store, { id }) {
  if (!store.data.cards[id]) throw refuse('No such card.');
  store.update((data) => { delete data.cards[id]; });
}

// Cards by column; Done keeps the last DONE_SHOWN_DAYS days.
export function cards(store, now = Date.now()) {
  const out = Object.fromEntries(CARD_COLUMNS.map((c) => [c, []]));
  for (const c of Object.values(store.data.cards)) {
    if (c.column === 'done' && c.updatedAt < now - DONE_SHOWN_DAYS * DAY) continue;
    out[c.column].push(c);
  }
  for (const list of Object.values(out)) list.sort((a, b) => b.updatedAt - a.updatedAt);
  return out;
}
