// The Team dashboard's routes (/staff/team): the work board (read-only here: moves stay /move and the MCP tools), the
// private Team kanban and decisions log. Loaded by src/features/staff.js.
import { GUILD_ID, OWNER_ID } from '../config.js';
import { client, state } from '../core.js';
import * as team from '../team-data.js';
import * as workboard from './workboard.js';

const TEAM_ROLE = '1564768999655481485';

// The Team's members, for owners and names: { id: username }. Include the server owner.
function people() {
  const guild = client.guilds.cache.get(GUILD_ID);
  const role = guild?.roles.cache.get(state.roles.team || TEAM_ROLE);
  const out = {};
  for (const m of role?.members.values() ?? []) out[m.id] = m.user.username;
  out[OWNER_ID] ??= client.users.cache.get(OWNER_ID)?.username ?? 'Server owner';
  return out;
}

const boardView = () => {
  const s = workboard.current();
  if (!s) return null;
  return { generatedAt: s.generatedAt, columns: s.columns.map((c) => ({ key: c.key, name: c.name, cards: c.cards.map((k) => ({ id: k.id, kind: k.kind, number: k.number, title: k.title, url: k.url, labels: k.labels, people: k.people, claim: k.claim ? { name: k.claim.name } : null, prs: k.prs, moved: !!k.moved })) })) };
};

// deps (the dev server's fakes): people() → { id: name }, board() → the board view.
export function teamRoutes({ store, log, deps = {} }) {
  const peopleOf = deps.people ?? people;
  const boardOf = deps.board ?? boardView;
  return [
    { method: 'GET', path: 'team/overview', role: 'team', handler: (ctx) => ({
      body: {
        people: peopleOf(), board: boardOf(), cards: team.cards(store, ctx.now), decisions: team.decisions(store),
        // Older dashboards still read these arrays during the rollout.
        roadmap: { available: false, areas: [], public: [], team: [] },
      },
    }) },
    { method: 'POST', path: 'team/decisions', role: 'team', handler: (ctx) => {
      const b = ctx.body;
      const d = b.id ? team.editDecision(store, { ...b, by: ctx.user, withdraw: !!b.withdraw }, ctx.now) : team.addDecision(store, { ...b, by: ctx.user }, ctx.now);
      if (!b.id) log(`📌 Team decision recorded by <@${ctx.user}>: ${d.title.slice(0, 120)}`);
      return { body: { decision: d } };
    } },
    { method: 'POST', path: 'team/cards', role: 'team', handler: (ctx) => {
      const b = ctx.body;
      if (b.action === 'delete') { team.deleteCard(store, b); return { body: { ok: true } }; }
      const card = b.action === 'move' ? team.moveCard(store, { ...b, by: ctx.user }, ctx.now) : team.saveCard(store, { ...b, by: ctx.user }, ctx.now);
      return { body: { card } };
    } },
  ];
}
