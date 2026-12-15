// /kira-setup (src/features/setupcmd.js): one step of `npm run setup`, planned first, then applied exactly as planned.
// Every Discord read and write goes through `ctx.rest` (discord.js REST: get/post/patch/put/delete), so a plan is
// a list of operations, each one REST write, and apply performs those and nothing else. A step that cannot read
// what it needs (a failed fetch, two copies, a channel it cannot find) refuses: it never guesses.
//   ctx = { rest, guildId, meId, ownerId, state, save, log, decisions (the decisions log: all(), append()) }
import { createHash } from 'node:crypto';
import { safeError } from './safe-error.js';
import { Routes, ChannelType, PermissionFlagsBits as P } from 'discord.js';
import { LAYOUT, DELETE_CHANNELS, ROLES, HOWTO, HORIZON_GUILD_ID, FORMER_HORIZON_CHAT_ID, LANGUAGE_ROLES, TEAMS, GOVERNANCE, AGE, WORK, ORG, ELECTIONS, MOD_TIERS, SETUP_ROLE_GRANTS, HORIZON_GUI_MERGE } from './config.js';
import * as gk from './governance-kit.js';
import * as ageKit from './age-kit.js';
import * as contributorKit from './contributor-kit.js';
import { overwrites as permissionOverwrites } from './permissions.js';
import { findChannel, findCategory, syncedKeepChild, layoutOps, rolesOps, restOverwrites, trustedChannels } from './layout-diff.js';
import { checkedEntries } from './decisions-kit.js';
import * as modTiers from './mod-tiers-kit.js';
import { channelData, hasOnboarding, onboardingBody, ONBOARDING_CHANNELS, ONBOARDING_ROLES, TRANSLATOR_ONBOARDING, textPosts, forumGuides, TYPES } from './setup-steps.js';
import { channelTopic, howToPost } from './texts.js';

export const STEPS = ['texts', 'onboarding', 'layout', 'seats', 'role-definitions', 'migration'];
export class Refused extends Error {}

const specs = LAYOUT.flatMap((g) => g.channels.map((spec) => ({ spec, group: g })));
const specOf = (key) => specs.find((x) => x.spec.key === key);
const quarantineId = (state) => state.roles?.quarantined || state.ownRoles?.quarantined || TEAMS.quarantinedRole;
const short = (s, n = 60) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const json = (x) => (x?.toJSON ? x.toJSON() : x);

// Builders → the REST body of a message.
export const messageBody = (p) => ({
  content: p.content ?? '',
  embeds: (p.embeds ?? []).map(json),
  components: (p.components ?? []).map(json),
  allowed_mentions: { parse: [] },
});
// What a reader sees of a message, to tell whether an edit changes anything (colours and ids aside).
export function shown(m) {
  return JSON.stringify({
    c: m.content || '',
    e: (m.embeds ?? []).map((e) => [e.title || '', e.description || '', e.url || '', (e.fields ?? []).map((f) => [f.name, f.value]), e.footer?.text || '']),
    k: (m.components ?? []).flatMap((r) => (r.components ?? []).map((b) => [b.label || '', b.url || '', b.custom_id || ''])),
  });
}
const gist = (m) => short(m.embeds?.[0]?.title ? `${m.embeds[0].title}: ${m.embeds[0].description ?? ''}` : m.content);

// The plan's hash: the step and every operation's line and write, in order (ids made at plan time left out).
export function planHash(step, ops) {
  const h = createHash('sha256').update(step);
  for (const o of ops) h.update('\n' + o.line + '\n' + JSON.stringify(o.fp ?? null));
  return h.digest('hex');
}
export const counts = (ops) => ({
  creates: ops.filter((o) => o.kind === 'create').length,
  edits: ops.filter((o) => o.kind === 'edit').length,
  deletes: ops.filter((o) => o.kind === 'delete').length,
});

async function read(ctx, route, what) {
  try { return await ctx.rest.get(route); } catch (e) { throw new Refused(`could not read ${what} (${safeError(e)}): nothing planned`); }
}
// A stored id: the object, null when Discord says it is gone (10008 message, 10003 channel), else refused.
async function readStored(ctx, route, what) {
  try { return await ctx.rest.get(route); } catch (e) {
    if ([10003, 10008].includes(e?.code)) return null;
    throw new Refused(`could not read ${what} (${safeError(e)}): nothing planned`);
  }
}

// The channels LAYOUT names that are on the live server now under a trusted id (setup's state or LAYOUT's pinned id,
// no other key naming it): → { channels: key → id, notes }. One found by name only is never written to.
const resolveChannels = (ctx, live) => trustedChannels(LAYOUT, live, ctx.state);
const liveChannels = (ctx) => read(ctx, Routes.guildChannels(ctx.guildId), "the server's channels");

// ── layout ─────────────────────────────────────────────────────────────────────
function idsOf(ctx) {
  return { everyone: ctx.guildId, kira: ctx.meId, owner: ctx.ownerId, roles: ctx.state.roles };
}
// The role ids a step writes into Discord (overwrites, the Onboarding, the role it gives) come from setup's state; one
// whose id another key also names (roleClaims) stops the step: it would give one role another's rights.
function checkRoleIds(ctx, keys, what) {
  const claims = roleClaims(ctx.state);
  const bad = keys.map((k) => [k, ctx.state.roles?.[k] && otherClaim(claims, k, ctx.state.roles[k])]).filter(([, o]) => o);
  if (bad.length) throw new Refused(`${bad.map(([k, o]) => `binding for role ${k} points at ${o}`).join('; ')}: ${what} not planned`);
}
// A channel Kira's state binds to an active layout key (retired keys `horizonchat` / `ludovic` are ignored), by setup (`channels`) or found by name (`ownChannels`).
const RETIRED_STATE_KEYS = new Set(['horizonchat', 'ludovic']);
const isBound = (state, id) => [state.channels, state.ownChannels].some((m) => Object.entries(m ?? {}).some(([k, v]) => !RETIRED_STATE_KEYS.has(k) && v === id));

async function planLayout(ctx) {
  checkRoleIds(ctx, Object.keys(ctx.state.roles ?? {}), 'the layout (its permission overwrites name these roles)');
  const live = await liveChannels(ctx);
  const guild = await read(ctx, Routes.guild(ctx.guildId), 'the server');
  const ids = idsOf(ctx);
  const wantedOverwrites = (spec, group, kind, existing) => (kind === 'category'
    ? (group.staff ? permissionOverwrites(ids, { staff: true }, undefined) : [])
    : permissionOverwrites(ids, spec, group.staff, { existing }));
  const bitrate = maxBitrate(guild.premium_tier);
  const scope = await permissionScope(ctx, live);
  const all = layoutOps({ layout: LAYOUT, live, state: ctx.state, wantedOverwrites, bitrate, quarantine: quarantineId(ctx.state), trusted: true, scope });
  const ops = all.filter((o) => o.kind !== 'note');
  const notesOf = [];
  const resolved = resolveChannels(ctx, live).channels;
  // A channel the owner asked to delete (DELETE_CHANNELS): in the plan, so the Confirm button is what deletes it.
  for (const want of ctx.guildId === HORIZON_GUILD_ID ? DELETE_CHANNELS : []) {
    const ch = live.find((c) => c.id === want.id);
    if (!ch) continue; // gone already
    if (ch.name !== want.name || ch.type !== want.type) { notesOf.push(`#${ch.name} (${want.id}) is not deleted: it is not "${want.name}" any more`); continue; }
    if (isBound(ctx.state, want.id)) { notesOf.push(`${want.name} (${want.id}) is not deleted: Kira's state binds it to a layout key`); continue; }
    ops.push({ line: `delete the voice channel #${ch.name} (${ch.id}), as the owner asked`, kind: 'delete', do: 'deleteChannel', id: ch.id, body: { name: want.name, type: want.type } });
  }
  for (const o of ops) {
    if (o.do === 'createCategory') {
      const group = LAYOUT.find((g) => g.key === o.group);
      o.body = { name: group.category, type: ChannelType.GuildCategory, permission_overwrites: restOverwrites(wantedOverwrites(null, group, 'category')) };
    } else if (o.do === 'createChannel') {
      const { spec, group } = specOf(o.spec);
      const data = channelData({ spec, cat: { id: null }, state: { ...ctx.state, channels: { ...ctx.state.channels, ...resolved } }, overwrites: wantedOverwrites(spec, group, 'channel'), quarantine: quarantineId(ctx.state), bitrate });
      o.body = { ...restChannel(data), type: TYPES[spec.type] };
      o.parent = resolved['cat:' + o.group] ?? null; // its category on the server now; else the one this apply makes
    }
    o.fp = { do: o.do, id: o.id ?? null, parent: o.parent ?? null, body: o.body ?? null };
  }
  ops.notes = [...all.filter((o) => o.kind === 'note').map((o) => o.line), ...notesOf];
  return ops;
}
const maxBitrate = (tier) => [96000, 128000, 256000, 384000][tier ?? 0] ?? 96000;
// channelData (discord.js names) → the REST body.
function restChannel(d) {
  const out = { name: d.name, permission_overwrites: restOverwrites(d.permissionOverwrites) };
  if ('topic' in d) out.topic = d.topic;
  if ('rateLimitPerUser' in d) out.rate_limit_per_user = d.rateLimitPerUser;
  if ('bitrate' in d) out.bitrate = d.bitrate;
  if (d.availableTags) out.available_tags = d.availableTags.map((t) => ({ ...(t.id ? { id: t.id } : {}), name: t.name, emoji_id: null, emoji_name: t.emoji?.name ?? null, moderated: !!t.moderated }));
  if ('defaultForumLayout' in d) out.default_forum_layout = d.defaultForumLayout;
  if ('defaultSortOrder' in d) out.default_sort_order = d.defaultSortOrder;
  if ('defaultReactionEmoji' in d) out.default_reaction_emoji = d.defaultReactionEmoji ? { emoji_id: null, emoji_name: d.defaultReactionEmoji.name } : null;
  if ('defaultThreadRateLimitPerUser' in d) out.default_thread_rate_limit_per_user = d.defaultThreadRateLimitPerUser;
  if ('flags' in d) out.flags = d.flags;
  return out;
}

// ── role-definitions ───────────────────────────────────────────────────────────
// Only the roles in ROLES, field by field (live → ROLES). An existing role is edited only through the id setup stored
// for it, and only if that id is no other role's (another ROLES key, a governance, org or age role in config or
// setup's state), and the role is one Kira may define: not @everyone, not managed by Discord or an integration,
// below Kira's highest role. A role found by its name alone is a note. Never a role's order, never a retired or
// hand-made role, never a member's roles. A missing role is made.
export function roleClaims(state) {
  const claims = new Map(); // role id → the keys that name it
  const add = (key, id) => { if (id) claims.set(String(id), new Set([...(claims.get(String(id)) ?? []), key])); };
  for (const [k, id] of Object.entries(GOVERNANCE.roles)) add(k, id);
  for (const [k, id] of Object.entries(ORG.roles)) add(k, id);
  for (const [k, id] of Object.entries(AGE.extraRoles)) add(k, id);
  for (const [k, id] of Object.entries(LANGUAGE_ROLES)) add(k, id);
  for (const [k, id] of Object.entries(state.roles ?? {})) add(ROLES.find((r) => r.was === k)?.key ?? k, id);
  return claims;
}
// The other key an id is bound to, if any: `binding for <key> points at <other>`.
export const otherClaim = (claims, key, id) => [...(claims.get(String(id)) ?? [])].find((k) => k !== key) ?? null;
// A role selection limits setup to an existing role and its configured fields.
async function planRoles(ctx, only = () => true, existingOnly = false) {
  const { state } = ctx;
  const live = await read(ctx, Routes.guildRoles(ctx.guildId), "the server's roles");
  const me = await read(ctx, Routes.guildMember(ctx.guildId, ctx.meId), "Kira's own roles");
  const top = Math.max(0, ...live.filter((r) => me.roles?.includes(r.id)).map((r) => r.position ?? 0));
  const claims = roleClaims(state);
  const ops = [], notes = [];
  for (const spec of ROLES.filter(only)) {
    if (spec.bind) {
      // A moderator tier: its pinned id only. Missing is a note: Kira never makes one, and never adopts one by name.
      const id = modTiers.tierIds(state.roles, ctx.guildId)[spec.key];
      const role = id ? live.find((r) => r.id === id) : null;
      if (!role) { notes.push(`role ${spec.name} (${spec.key}, ${id ?? 'no id'}) is not on the server; Kira never makes it`); continue; }
      if ((role.position ?? 0) >= top) { notes.push(`role ${role.name} (${spec.key}): it is not below Kira's highest role; not changed`); continue; }
      ops.push(...rolesOps({ roles: [spec], live: [role], state, guildId: ctx.guildId }));
      continue;
    }
    const stored = state.roles?.[spec.key] ?? state.roles?.[spec.was];
    const other = stored ? otherClaim(claims, spec.key, stored) : null;
    if (other) { notes.push(`binding for ${spec.key} points at ${other}; not changed`); continue; }
    const role = stored ? live.find((r) => r.id === stored) : null;
    if (!role) {
      if (live.some((r) => r.name === spec.name)) { notes.push(`role ${spec.name} found by name, not adopted; not changed`); continue; }
      if (!spec.managed && !existingOnly) ops.push(...rolesOps({ roles: [spec], live: [], state: { roles: {} } }));
      continue;
    }
    const why = role.id === ctx.guildId ? 'it is @everyone'
      : role.managed || role.tags?.bot_id || role.tags?.integration_id || (role.tags && 'premium_subscriber' in role.tags) ? 'Discord or an integration manages it'
      : (role.position ?? 0) >= top ? "it is not below Kira's highest role"
      : null;
    if (why) { notes.push(`role ${role.name} (${spec.key}): ${why}; not changed`); continue; }
    ops.push(...rolesOps({ roles: [spec], live: [role], state: { roles: { [spec.key]: role.id } } }));
  }
  for (const o of ops) o.fp = { do: o.do, id: o.id ?? null, body: o.body };
  ops.notes = notes;
  return ops;
}

// ── seats ──────────────────────────────────────────────────────────────────────
// Gives 🏛️ Council to the members the council registry names (state.council, else the founding six) and to a seat
// recorded in GOVERNANCE.seats, which it then enters in the registry. Grant only: it never takes the role from anyone,
// whatever the lists say; a holder they don't name is a note. Never edits a role, never touches another role.
// A seat (one vote, one Discord seat) needs the member's own proof of the GitHub login (the code), not a mod's word or
// config. The decisions log (data/decisions.json, append-only) is the one authority on it: before any Discord write,
// a `council` entry naming the seat and the Discord id is appended; once that entry is there, this command never
// grants the seat again, to anyone, whether the role was then given, failed, or was later taken away. No retry: if
// the role or the registry fails after the entry, the reply says so and a person gives the role by hand (Manage
// Roles), or a new seat entry is added. The log is read strictly: missing, unreadable, invalid, or different from the
// copy Kira holds, and the step refuses. It is never created or rewritten here.
async function allMembers(ctx) {
  const out = [];
  let after = '0';
  for (let page = 0; page < 50; page++) {
    const batch = await read(ctx, `${Routes.guildMembers(ctx.guildId)}?limit=1000&after=${after}`, "the server's members");
    out.push(...batch);
    if (batch.length < 1000) return out;
    after = batch.at(-1).user.id;
  }
  throw new Refused('more than 50 000 members: not listed');
}
const same = (a, b) => !!a && !!b && String(a).toLowerCase() === String(b).toLowerCase();
// The decisions log, read strictly, or a refusal.
function history(ctx) {
  try { return checkedEntries(ctx.decisions); } catch (e) {
    throw new Refused(`decision history is not readable (${safeError(e)}); nothing granted`);
  }
}
const seatEntry = (entries, ref) => entries.find((d) => d.type === 'council' && d.of === ref);
// A seat is used once the log or Kira's state (state.seats) names it: a state moved to a host without its log still
// stops a second grant.
function usedSeat(ctx, entries, ref) {
  const d = seatEntry(entries, ref);
  if (d) return { where: 'in the decision history', id: d.id, member: d.member };
  const s = ctx.state.seats?.[ref];
  return s ? { where: "recorded as given in Kira's state", id: s.decision ?? 'no decision id', member: s.id } : null;
}
async function planSeats(ctx) {
  const { state } = ctx;
  const entries = history(ctx);
  checkRoleIds(ctx, ['council'], 'seats');
  const roleId = state.roles?.council || GOVERNANCE.roles.council;
  const roles = await read(ctx, Routes.guildRoles(ctx.guildId), "the server's roles");
  const role = roles.find((r) => r.id === roleId);
  if (!role) throw new Refused(`the 🏛️ Council role (${roleId}) is not on the server`);
  const me = await read(ctx, Routes.guildMember(ctx.guildId, ctx.meId), "Kira's own roles");
  const members = await allMembers(ctx);
  const byId = new Map(members.map((m) => [m.user.id, m]));
  const registry = gk.registry(state, GOVERNANCE);
  const why = state.council ? 'council registry' : 'founding council';
  const wanted = new Map(Object.entries(registry).map(([id, login]) => [id, { login, why }]));
  const work = state.work ?? {};
  const notes = [];
  const inPlace = (id) => Object.hasOwn(registry, id) && !!byId.get(id)?.roles.includes(roleId);
  let next = registry;
  for (const s of GOVERNANCE.seats ?? []) {
    if (s.role !== 'council') continue;
    const used = usedSeat(ctx, entries, s.ref);
    if (used) {
      if (!inPlace(used.member)) notes.push(`seat ${s.ref} is ${used.where} (${used.id}, <@${used.member}>): /kira-setup never grants it again. Give 🏛️ Council by hand (Manage Roles), or add a new seat entry`);
      continue;
    }
    const proved = contributorKit.selfProvedPairs(work).filter(([, login]) => same(login, s.login)).map(([id]) => id);
    if (proved.length > 1) throw new Refused(`the council seat of GitHub ${s.login} (${s.ref}): ${proved.length} members proved that login; nothing granted`);
    if (!proved.length) {
      const attested = contributorKit.verifiedPairs(work, WORK.github).some(([, login]) => same(login, s.login));
      notes.push(attested
        ? `the council seat of GitHub ${s.login} (${s.ref}) waits: that login was verified by a mod or set in config, not proved by its owner. A seat needs the owner's own proof: /verify-github, the code in the GitHub bio or a gist`
        : `the council seat of GitHub ${s.login} (${s.ref}) waits: no member has proved that GitHub login with Kira (/link-github, then /verify-github)`);
      continue;
    }
    const id = proved[0];
    const holder = Object.entries(next).find(([other, login]) => other !== id && same(login, s.login));
    if (holder) { notes.push(`seat ${s.ref}: GitHub ${s.login} is already on the council as <@${holder[0]}>; not given to <@${id}>`); continue; }
    if (Object.hasOwn(next, id)) { notes.push(`seat ${s.ref}: <@${id}> is on the council already (not by this seat): nothing to do`); continue; }
    if (!byId.has(id)) { notes.push(`seat ${s.ref}: <@${id}> is not in the server: nothing granted`); continue; }
    const changed = gk.change({ council: next }, GOVERNANCE, { id, login: s.login, add: true });
    if (!changed.council) throw new Refused(`the council seat of ${s.login} (${s.ref}): ${changed.why}`);
    next = changed.council;
    wanted.set(id, { login: s.login, why: `council seat, ${s.ref}`, seat: { ref: s.ref, login: s.login, name: s.name ?? s.login } });
  }
  const ops = [];
  const who = (m, id) => (m ? m.user.username : `<@${id}>`);
  // A member whose place came from a seat this command logged: never given the role again by it (the seat is used),
  // even through the registry, once the role was taken away.
  const bySeat = new Map(entries.filter((d) => d.type === 'council' && d.action === 'add' && d.by === 'kira-setup').map((d) => [d.member, d]));
  for (const [id, w] of wanted) {
    const m = byId.get(id);
    if (!m) { notes.push(`${w.login} (${w.why}) is not in the server: no role to give`); continue; }
    const used = !w.seat && bySeat.get(id);
    if (used && !m.roles.includes(roleId)) {
      if (!notes.some((n) => n.startsWith(`seat ${used.of} is in the decision history`))) notes.push(`seat ${used.of} is in the decision history (${used.id}, <@${id}>): /kira-setup never grants it again. Give 🏛️ Council by hand (Manage Roles), or add a new seat entry`);
      continue;
    }
    if (m.roles.includes(roleId)) {
      if (w.seat) ops.push({ line: `log seat ${w.seat.ref} for ${w.seat.name} (GitHub ${w.seat.login}) and enter them in the council registry; they hold ${role.name} already`, kind: 'record', do: 'seat', member: id, seat: w.seat });
      continue;
    }
    if (GOVERNANCE.on && AGE.on && AGE.roles.includes('council') && !ageKit.isDeclared(state.age?.declared, id)) { notes.push(`${who(m, id)}: no 18+ declaration yet (/age-declaration), so 🏛️ Council is not given`); continue; }
    ops.push({ line: `give ${role.name} to ${who(m, id)} (${w.why})`, kind: 'create', do: 'giveRole', member: id, role: roleId, ...(w.seat ? { seat: w.seat } : {}) });
  }
  if (ops.some((o) => o.do === 'giveRole')) {
    const top = Math.max(0, ...roles.filter((r) => me.roles?.includes(r.id)).map((r) => r.position ?? 0));
    if (top <= (role.position ?? 0)) throw new Refused(`Kira's highest role is not above ${role.name}; nothing granted`);
  }
  for (const m of members) {
    if (m.user.bot || !m.roles.includes(roleId) || wanted.has(m.user.id)) continue;
    notes.push(`${m.user.username} holds ${role.name} but is not in the ${why}: not changed by this command`);
  }
  for (const o of ops) o.fp = { do: o.do, member: o.member, role: o.role ?? null, seat: o.seat ?? null };
  ops.notes = notes;
  return ops;
}


// ── onboarding ─────────────────────────────────────────────────────────────────
async function planOnboarding(ctx) {
  const live = await liveChannels(ctx);
  const resolved = resolveChannels(ctx, live).channels;
  const current = await read(ctx, Routes.guildOnboarding(ctx.guildId), 'the current Onboarding');
  if (!hasOnboarding(current)) {
    const missing = ONBOARDING_CHANNELS.filter((k) => !resolved[k]);
    if (missing.length) throw new Refused(`the Onboarding names channels not bound by id on the server (missing, found by name only, or another key's id): ${missing.join(', ')}`);
    const noRole = ONBOARDING_ROLES.filter((k) => !ctx.state.roles?.[k]);
    if (noRole.length) throw new Refused(`the Onboarding names roles Kira has no id for: ${noRole.join(', ')}`);
    checkRoleIds(ctx, ONBOARDING_ROLES, 'the Onboarding');
  } else if (ctx.state.roles?.translator) {
    checkRoleIds(ctx, ['translator'], 'the Onboarding');
  }
  let n = 0;
  const want = onboardingBody({ channels: resolved, roles: ctx.state.roles }, () => String(1n << 40n | BigInt(n++)), current, ctx.guildId);
  const name = (id) => `#${live.find((c) => c.id === id)?.name ?? id}`;
  const have = new Set(current?.default_channel_ids ?? []), wanted = new Set(want.default_channel_ids);
  const lines = [
    ...[...wanted].filter((id) => !have.has(id)).map((id) => `default channel + ${name(id)}`),
    ...[...have].filter((id) => !wanted.has(id)).map((id) => `default channel − ${name(id)}`),
  ];
  if (hasOnboarding(current)) {
    const translatorRole = ctx.state.roles?.translator;
    const hasTranslator = !!translatorRole && current.prompts.some((p) => p.options.some((o) => o.role_ids?.includes(translatorRole)));
    for (const prompt of current.prompts) {
      for (const option of prompt.options) {
        if (ctx.guildId === HORIZON_GUILD_ID && prompt.title === 'Want to be pinged?' && option.title === 'New videos') lines.push('remove "New videos" from "Want to be pinged?"');
        else if (option.channel_ids.includes(FORMER_HORIZON_CHAT_ID)) lines.push(`"${prompt.title}" → "${option.title}": redirect horizon-chat to general-chat`);
      }
      if (translatorRole && !hasTranslator && prompt.title === 'Want to be pinged?') {
        lines.push(`add "${TRANSLATOR_ONBOARDING.title}" to "Want to be pinged?"`);
      }
    }
  } else {
    const titles = want.prompts.map((p) => `"${p.title}" (${p.options.map((o) => o.title).join(', ')})`);
    lines.push(`questions: none → ${titles.join('; ')}`);
  }
  if (current.enabled !== want.enabled || current.mode !== want.mode) lines.push(`enabled ${!!current.enabled} → ${want.enabled}, mode ${current.mode ?? 0} → ${want.mode ?? 0}`);
  if (!lines.length) return [];
  // One write replaces the whole Onboarding: the lines say what it changes, the op carries it.
  return [{ line: `replace the Onboarding: ${lines.join(' · ')}`, kind: 'edit', do: 'onboarding', body: want, fp: want }];
}

// ── texts ──────────────────────────────────────────────────────────────────────
const isMine = (ctx, m, body) => m.author?.id === ctx.meId && (body.embeds[0]?.title ? m.embeds?.[0]?.title === body.embeds[0].title : !!body.content && (m.content ?? '').startsWith(body.content.slice(0, 40)));
// → { m } (Kira's message under its stored id; null: none, it is posted) or { skip } (a stored id that isn't Kira's
// message, or a copy of hers without a stored id: left alone).
async function findPost(ctx, key, chId, body) {
  const id = ctx.state.messages?.[key];
  if (id) {
    const m = await readStored(ctx, Routes.channelMessage(chId, id), `the message ${key}`);
    if (m && m.author?.id !== ctx.meId) return { skip: `the stored message ${key} in <#${chId}> is not Kira's: not changed` };
    if (m) return { m };
  }
  // No stored id: posted only when Kira has no copy there; a copy of hers found by its look is not adopted.
  const recent = await read(ctx, `${Routes.channelMessages(chId)}?limit=50`, `the messages of <#${chId}>`);
  const copies = recent.filter((m) => isMine(ctx, m, body));
  if (copies.length) return { skip: `Kira's ${key} message found in <#${chId}> without a stored id: not adopted; not changed, nothing posted` };
  if (key === 'welcome' && recent.some((m) => (m.type == null || m.type === 0) && m.author?.id !== ctx.meId)) {
    return { skip: `<#${chId}> already has hand-written welcome posts: not overwritten, nothing posted` };
  }
  return { m: null };
}
// → { t } (her guide under its stored id; null: none, it is posted) or { skip } (the stored id is not Kira's guide in
// this forum, or a guide of hers without a stored id: left alone).
async function findGuide(ctx, spec, forumId) {
  const id = ctx.state.messages?.['howto:' + spec.key];
  if (id) {
    const t = await readStored(ctx, Routes.channel(id), `the guide of #${spec.name}`);
    if (t && !(t.parent_id === forumId && t.owner_id === ctx.meId && t.name === HOWTO.name)) return { skip: `the stored guide of #${spec.name} is not Kira's "${HOWTO.name}" post in that forum: not changed` };
    if (t) return { t };
  }
  const active = (await read(ctx, Routes.guildActiveThreads(ctx.guildId), 'the active threads')).threads ?? [];
  const archived = (await read(ctx, `${Routes.channelThreads(forumId, 'public')}?limit=100`, `the archived posts of #${spec.name}`)).threads ?? [];
  const found = [...active, ...archived].filter((t) => t.parent_id === forumId && t.owner_id === ctx.meId && t.name === HOWTO.name);
  if (found.length) return { skip: `Kira's "${HOWTO.name}" post found in #${spec.name} without a stored id: not adopted; not changed, nothing posted` };
  return { t: null };
}
async function planTexts(ctx) {
  const live = await liveChannels(ctx);
  const bound = resolveChannels(ctx, live);
  const resolved = bound.channels;
  const st = { ...ctx.state, channels: { ...ctx.state.channels, ...resolved } };
  const ops = [], notes = [];
  const where = (id) => `#${live.find((c) => c.id === id)?.name ?? id}`;
  // A channel the texts need that isn't bound by id: its note (found by name, another key's id), and nothing for it.
  const unbound = (key, what) => {
    const n = bound.notes.find((x) => x.startsWith(`binding for ${key} `) || x === `#${specOf(key)?.spec.name} found by name, not adopted; not changed`);
    if (!n) throw new Refused(`#${specOf(key)?.spec.name ?? key} (for ${what}) is not on the server`);
    notes.push(`${n} (no ${what})`);
  };
  let welcome = null; // the start post: { works } its role buttons work as it will be; `after` / `replacement`: its id
  for (const post of textPosts(st)) {
    const chId = resolved[post.channel];
    if (!chId) { unbound(post.channel, post.key); if (post.key === 'welcome') welcome = { skipped: true }; continue; }
    const body = messageBody(post.payload);
    const { m, skip } = await findPost(ctx, post.key, chId, body);
    if (skip) { notes.push(skip); if (post.key === 'welcome') welcome = { skipped: true }; continue; }
    if (post.key === 'welcome') {
      const changes = !m || shown(m) !== shown(body);
      welcome = { works: workingRoleButtons(changes ? body : m, ctx.state), after: changes ? 'welcome' : null, replacement: changes ? null : m.id, existing: m?.id ?? null };
    }
    if (!m) ops.push({ line: `post ${post.key} in ${where(chId)}${post.pin ? ', pinned' : ''}: ${gist(body)}`, kind: 'create', do: 'post', key: post.key, channel: chId, body, pin: !!post.pin });
    else {
      if (shown(m) !== shown(body)) ops.push({ line: `edit ${post.key} in ${where(chId)}: "${gist(m)}" → "${gist(body)}"`, kind: 'edit', do: 'editMessage', key: post.key, channel: chId, id: m.id, body });
      else if (ctx.state.messages?.[post.key] !== m.id) ops.push({ line: `record ${post.key} (already right) in ${where(chId)}`, kind: 'record', do: 'record', key: post.key, id: m.id });
      if (post.pin && !m.pinned) ops.push({ line: `pin ${post.key} in ${where(chId)}`, kind: 'edit', do: 'pin', key: post.key, channel: chId, id: m.id });
    }
  }
  // The separate roles message the start post replaced (Kira's own): deleted once, and only when a start post of
  // Kira's with working role buttons is there already or is written earlier in the same apply.
  if (ctx.state.messages?.roles && resolved.welcome) {
    const old = await readStored(ctx, Routes.channelMessage(resolved.welcome, ctx.state.messages.roles), 'the old roles message');
    if (old && old.author?.id === ctx.meId) {
      if (old.id === ctx.state.messages?.welcome || old.id === welcome?.existing) notes.push('the old roles message is the start post itself (the same message): not deleted');
      else if (welcome?.skipped) notes.push("the old roles message is kept: the start post is not Kira's or not bound, so nothing replaces its buttons");
      else if (!welcome?.works) notes.push('the old roles message is kept: the start post has no working role buttons');
      else ops.push({ line: `delete the old roles message in ${where(resolved.welcome)} (now in the start post${welcome.after ? ', once it is written' : ''})`, kind: 'delete', do: 'deleteMessage', channel: resolved.welcome, id: old.id, after: welcome.after, replacement: welcome.replacement });
    }
  }
  for (const spec of forumGuides()) {
    const forumId = resolved[spec.key];
    if (!forumId) { unbound(spec.key, 'post guidelines or guide'); continue; }
    const forum = live.find((c) => c.id === forumId);
    // The post guidelines of the forum (its topic): the guide, the template.
    const topic = channelTopic(spec, st) ?? '';
    if ((forum.topic ?? '') !== topic) ops.push({ line: `edit the post guidelines of #${forum.name}: "${short(forum.topic)}" → "${short(topic)}"`, kind: 'edit', do: 'patchChannel', id: forumId, body: { topic: topic || null } });
    const body = messageBody(howToPost(spec, st));
    const { t, skip } = await findGuide(ctx, spec, forumId);
    if (skip) { notes.push(skip); continue; }
    if (!t) {
      const readMe = (forum.available_tags ?? []).find((x) => x.name === HOWTO.tag[1])?.id;
      ops.push({ line: `post the "${HOWTO.name}" guide in #${forum.name} (locked, pinned)`, kind: 'create', do: 'guide', key: 'howto:' + spec.key, channel: forumId, body: { name: HOWTO.name, message: body, applied_tags: readMe ? [readMe] : [] } });
      continue;
    }
    const starter = await readStored(ctx, Routes.channelMessage(t.id, t.id), `the guide of #${forum.name}`);
    if (starter && starter.author?.id !== ctx.meId) { notes.push(`the first message of the guide of #${forum.name} is not Kira's: not changed`); continue; }
    if (starter && shown(starter) !== shown(body)) ops.push({ line: `edit the guide of #${forum.name}: "${gist(starter)}" → "${gist(body)}"`, kind: 'edit', do: 'editMessage', key: null, channel: t.id, id: t.id, body });
    const state = {};
    if (t.thread_metadata?.archived) state.archived = false;
    if (!t.thread_metadata?.locked) state.locked = true;
    if (!((t.flags ?? 0) & 2)) state.flags = (t.flags ?? 0) | 2; // PINNED
    if (Object.keys(state).length) ops.push({ line: `${Object.keys(state).map((k) => ({ archived: 'unarchive', locked: 'lock', flags: 'pin' })[k]).join(', ')} the guide of #${forum.name}`, kind: 'edit', do: 'patchChannel', id: t.id, body: state });
    if (ctx.state.messages?.['howto:' + spec.key] !== t.id) ops.push({ line: `record the guide of #${forum.name}`, kind: 'record', do: 'record', key: 'howto:' + spec.key, id: t.id });
  }
  for (const o of ops) o.fp ??= { do: o.do, id: o.id ?? null, channel: o.channel ?? null, after: o.after ?? null, replacement: o.replacement ?? null, body: o.body ? shownOrBody(o.body) : null };
  ops.notes = notes;
  return ops;
}
// Whether a message's role buttons work: at least one, and each one (`role:<key>`) is a role members pick themselves
// (ROLES `self`) whose id Kira has (src/features/community.js onButton).
export function workingRoleButtons(m, state) {
  const ids = (m?.components ?? []).flatMap((row) => row.components ?? []).map((c) => c.custom_id ?? c.customId ?? '').filter((id) => id.startsWith('role:'));
  return ids.length > 0 && ids.every((id) => {
    const spec = ROLES.find((r) => r.key === id.slice(5) && r.self);
    return !!spec && !!state.roles?.[spec.key];
  });
}
const shownOrBody = (b) => (b.message ? { name: b.name, m: shown(b.message) } : b.embeds || b.content !== undefined ? shown(b) : b);

// ── plan and apply ─────────────────────────────────────────────────────────────
// ── mod-tiers ──────────────────────────────────────────────────────────────────
// The retired 🛡️ Mod (legacy)'s channel overwrites, copied to the moderator tiers, and Send Messages for a Senior Mod and
// the Chief in the public read-only channels (src/mod-tiers-kit.js planTransition), on every channel and category of the
// live server, LAYOUT's or not. One overwrite per write, only where the tier has none: the retired role's own overwrite,
// @everyone and every other role or member stay as they are. Never on a protected channel (mod-tiers-kit protection).
// Each write is recorded in Kira's state before it is made (state.modTiers.records), so undo takes back
// exactly what Kira wrote, and an interrupted one is known.
async function permissionScope(ctx, live) {
  const { channels: resolved } = resolveChannels(ctx, live);
  const staffGroup = LAYOUT.find((g) => g.staff);
  const staff = new Set([resolved['cat:' + staffGroup?.key], ...(staffGroup?.channels ?? []).map((c) => resolved[c.key])].filter(Boolean).map(String));
  const roles = await read(ctx, Routes.guildRoles(ctx.guildId), "the server's roles");
  const everyone = roles.find((r) => String(r.id) === String(ctx.guildId));
  const everyoneView = !!everyone && (BigInt(everyone.permissions ?? 0) & P.ViewChannel) !== 0n;
  const scope = modTiers.channelProtectionScope(ctx.state, live, { guildId: ctx.guildId, everyoneView, staff });
  if (resolved.horizonteam) scope.excluded.add(String(resolved.horizonteam));
  return { ...scope, special: new Set([ctx.state.channels?.appeal, specOf('appeal')?.spec.id, resolved.appeal].filter(Boolean).map(String)) };
}
async function planModTiers(ctx) {
  const { ops, notes } = modTiers.planTransition({ ...await permissionScope(ctx, await liveChannels(ctx)), records: ctx.state.modTiers?.records });
  for (const o of ops) o.fp = { do: o.do, channel: o.channel, role: o.role, body: o.body, expect: o.expect };
  return Object.assign(ops, { notes });
}
async function planModTiersUndo(ctx) {
  const { ops, notes } = modTiers.planUndo({ ...await permissionScope(ctx, await liveChannels(ctx)), records: ctx.state.modTiers?.records });
  for (const o of ops) o.fp = { do: o.do, channel: o.channel, role: o.role, written: o.written, staffLog: o.staffLog };
  return Object.assign(ops, { notes });
}

// Migrate only the exemption on rules that still name the retired role. No rule is created or enabled here.
async function planModTierAutomod(ctx) {
  if (ctx.guildId !== HORIZON_GUILD_ID) throw new Refused('moderator AutoMod migration is only for Horizon');
  const roles = await read(ctx, Routes.guildRoles(ctx.guildId), "the server's roles");
  const tiers = modTiers.allTierIds(ctx.state.roles, ctx.guildId);
  if (!tiers.every((id) => roles.some((role) => role.id === id))) throw new Refused('a pinned moderator rank is missing');
  const rules = await read(ctx, Routes.guildAutoModerationRules(ctx.guildId), "the server's AutoMod rules");
  const ops = [], notes = [];
  for (const rule of rules) {
    if (!rule.exempt_roles.includes(MOD_TIERS.legacy)) continue;
    const previous = [...rule.exempt_roles].sort();
    const next = [...new Set([...previous.filter((id) => id !== MOD_TIERS.legacy), ...tiers])].sort();
    const label = `AutoMod "${short(rule.name, 100)}" (${rule.id})`;
    if (next.length > 20) {
      notes.push(`${label}: changing the exemption would exceed Discord's 20-role limit; left alone`);
      continue;
    }
    const body = { exempt_roles: next };
    const op = { do: 'automodExemptions', id: rule.id, body, previous };
    ops.push({ line: `${label}: replace the retired Mod exemption with the three moderator ranks`, kind: 'edit', ...op, fp: op });
  }
  return Object.assign(ops, { notes });
}

async function planRoleGrant(ctx, id) {
  if (ctx.guildId !== HORIZON_GUILD_ID) throw new Refused('this step only applies to Horizon');
  const grant = SETUP_ROLE_GRANTS[id];
  const permission = P[grant?.permission];
  if (!permission) throw new Refused('no permission grant is configured for this role');
  const live = await read(ctx, Routes.guildRoles(ctx.guildId), "the server's roles");
  const role = live.find((item) => item.id === id);
  if (!role) throw new Refused('the configured role is missing');
  if (id === ctx.guildId || otherClaim(roleClaims(ctx.state), grant.key, id) || role.managed) {
    throw new Refused('the selected role is managed by Discord or bound to another role');
  }
  const previous = BigInt(role.permissions);
  if (previous & permission) return [];
  const me = await read(ctx, Routes.guildMember(ctx.guildId, ctx.meId), "Kira's own roles");
  const botRoles = live.filter((item) => me.roles.includes(item.id));
  const top = Math.max(0, ...botRoles.map((item) => item.position));
  if (role.position >= top) throw new Refused("the selected role is not below Kira's highest role");
  const body = { permissions: String(previous | permission) };
  const op = { do: 'grantRolePermission', id, body, previous: String(previous) };
  return [{ line: `${role.name} (${id}): add ${grant.label}`, kind: 'edit', ...op, fp: op }];
}

function planRoleDefinitions(ctx, roleId) {
  if (!roleId) return planRoles(ctx);
  if (SETUP_ROLE_GRANTS[roleId]) return planRoleGrant(ctx, roleId);
  const tiers = modTiers.tierIds(ctx.state.roles, ctx.guildId);
  const spec = ROLES.find((item) => roleId === (item.bind ? tiers[item.key] : ctx.state.roles?.[item.key] ?? ctx.state.roles?.[item.was]));
  if (!spec) throw new Refused('the selected role has no setup definition');
  return planRoles(ctx, (item) => item === spec, true);
}

async function botTopPosition(ctx, roles) {
  const me = await read(ctx, Routes.guildMember(ctx.guildId, ctx.meId), "Kira's own roles");
  const botRoles = roles.filter((item) => (me.roles ?? []).includes(item.id));
  return Math.max(0, ...botRoles.map((item) => item.position));
}

const ARCHIVE_WRITE_BITS = P.SendMessages | P.SendMessagesInThreads | P.CreatePublicThreads | P.CreatePrivateThreads;
const ARCHIVE_LOCK_BITS = P.ViewChannel | ARCHIVE_WRITE_BITS;

function archiveAclUpdate(ch, guildId, stripRoleIds) {
  const existing = ch.permission_overwrites ?? [];
  const strip = new Set(stripRoleIds.map(String));
  const next = [];
  let changed = false;
  let sawEveryone = false;
  for (const ow of existing) {
    if (strip.has(String(ow.id))) { changed = true; continue; }
    if (String(ow.id) === String(guildId)) {
      sawEveryone = true;
      const allow = BigInt(ow.allow ?? 0);
      const deny = BigInt(ow.deny ?? 0);
      const nextAllow = allow & ~ARCHIVE_LOCK_BITS;
      const nextDeny = deny | ARCHIVE_LOCK_BITS;
      if (nextAllow !== allow || nextDeny !== deny) changed = true;
      next.push({ id: String(ow.id), type: ow.type ?? 0, allow: String(nextAllow), deny: String(nextDeny) });
      continue;
    }
    const allow = BigInt(ow.allow ?? 0);
    if ((allow & ARCHIVE_WRITE_BITS) !== 0n) {
      changed = true;
      next.push({ id: String(ow.id), type: ow.type ?? 0, allow: String(allow & ~ARCHIVE_WRITE_BITS), deny: String(BigInt(ow.deny ?? 0)) });
      continue;
    }
    next.push({ id: String(ow.id), type: ow.type ?? 0, allow: String(allow), deny: String(BigInt(ow.deny ?? 0)) });
  }
  if (!sawEveryone) {
    changed = true;
    next.push({ id: String(guildId), type: 0, allow: '0', deny: String(ARCHIVE_LOCK_BITS) });
  }
  next.sort((a, b) => a.id.localeCompare(b.id));
  return changed ? next : null;
}

function replacementCoverage(channels, guiChannel, fromRole, toRole) {
  const guiCh = channels.find((c) => c.id === guiChannel);
  const fromOw = guiCh?.permission_overwrites?.find((ow) => String(ow.id) === String(fromRole));
  const toOw = guiCh?.permission_overwrites?.find((ow) => String(ow.id) === String(toRole));
  const fromAllow = BigInt(fromOw?.allow ?? 0);
  const fromDeny = BigInt(fromOw?.deny ?? 0);
  const toAllow = BigInt(toOw?.allow ?? 0);
  const toDeny = BigInt(toOw?.deny ?? 0);
  const guiCovers = !!guiCh
    && (toAllow & P.ViewChannel) !== 0n
    && (fromAllow & ~toAllow) === 0n
    && toDeny === fromDeny;
  const otherRefs = channels
    .filter((c) => c.id !== guiChannel && (c.permission_overwrites ?? []).some((ow) => String(ow.id) === String(fromRole)))
    .map((c) => `#${c.name} (${c.id})`);
  return { guiCovers, otherRefs };
}

async function planHorizonGuiMerge(ctx) {
  if (ctx.guildId !== HORIZON_GUILD_ID) throw new Refused('Horizon GUI merge migration is only for Horizon');
  const { fromRole, toRole, retiredLeadRole, guiChannel, archivedChannel, archivedName, archiveCategory, batchSize } = HORIZON_GUI_MERGE;
  const roles = await read(ctx, Routes.guildRoles(ctx.guildId), "the server's roles");
  const channels = await liveChannels(ctx);
  const members = await allMembers(ctx);
  const botTop = await botTopPosition(ctx, roles);
  const ops = [], notes = [];

  const archived = channels.find((c) => c.id === archivedChannel);
  const archiveCat = channels.find((c) => c.id === archiveCategory && c.type === ChannelType.GuildCategory);
  if (archived) {
    const needsMove = archived.parent_id !== archiveCategory;
    const nextAcl = archiveAclUpdate(archived, ctx.guildId, [fromRole, toRole, retiredLeadRole]);
    if (needsMove || nextAcl) {
      if (needsMove && !archiveCat) notes.push(`Archive category (${archiveCategory}) is missing; #${archived.name} not moved`);
      else if (archived.name !== archivedName) notes.push(`#${archived.name} (${archived.id}) is not named ${archivedName}; not archived`);
      else {
        const body = { ...(needsMove ? { parent_id: archiveCategory } : {}), ...(nextAcl ? { permission_overwrites: nextAcl } : {}) };
        const what = [needsMove ? `move to ${archiveCat.name} (${archiveCat.id})` : null, nextAcl ? 'lock read-only archive ACL' : null].filter(Boolean).join(' and ');
        const op = { do: 'archiveChannel', id: archived.id, name: archivedName, body };
        ops.push({ line: `#${archived.name} (${archived.id}): ${what}`, kind: 'edit', ...op, fp: op });
      }
    }
  }

  const from = roles.find((r) => r.id === fromRole);
  const to = roles.find((r) => r.id === toRole);
  if (from) {
    if (!to || to.managed || to.position >= botTop) {
      throw new Refused('the target Horizon GUI role is missing, managed, or not below Kira');
    }
    const missing = members
      .filter((m) => (m.roles ?? []).includes(fromRole) && !(m.roles ?? []).includes(toRole))
      .map((m) => m.user.id)
      .sort();
    if (missing.length > 0) {
      const batchIds = missing.slice(0, batchSize);
      const targetPermissions = String(to.permissions ?? '0');
      const op = { do: 'migrateRoleHolders', from: fromRole, to: toRole, members: batchIds, targetPermissions };
      ops.push({
        line: `grant ${to.name} (${to.id}) to ${batchIds.length} of ${missing.length} holder${missing.length === 1 ? '' : 's'} of ${from.name} (${from.id}) missing it`,
        kind: 'edit', ...op, fp: op,
      });
    } else {
      const { guiCovers, otherRefs } = replacementCoverage(channels, guiChannel, fromRole, toRole);
      if (!guiCovers) {
        notes.push(`kept ${from.name} (${from.id}): #horizon-gui (${guiChannel}) does not grant ${to.name} (${to.id}) all permissions held by ${from.name}`);
      } else if (otherRefs.length > 0) {
        notes.push(`kept ${from.name} (${from.id}): still referenced in channel overwrites on ${otherRefs.join(', ')}`);
      } else if (from.managed || from.position >= botTop) {
        notes.push(`kept ${from.name} (${from.id}): role is managed or not below Kira`);
      } else {
        const op = { do: 'deleteRole', id: from.id, name: from.name, requireMigratedTo: to.id, guiChannel };
        ops.push({ line: `delete retired role ${from.name} (${from.id}) (all holders already have ${to.name})`, kind: 'delete', ...op, fp: op });
      }
    }
  }

  const lead = roles.find((r) => r.id === retiredLeadRole);
  if (lead) {
    const leadHolders = members.filter((m) => (m.roles ?? []).includes(retiredLeadRole));
    if (leadHolders.length > 0) {
      notes.push(`kept ${lead.name} (${lead.id}): still has holders; migrate them first`);
    } else if (lead.managed || lead.position >= botTop) {
      notes.push(`kept ${lead.name} (${lead.id}): role is managed or not below Kira`);
    } else {
      const op = { do: 'deleteRole', id: lead.id, name: lead.name, requireEmpty: true };
      ops.push({ line: `delete retired empty role ${lead.name} (${lead.id})`, kind: 'delete', ...op, fp: op });
    }
  }

  return Object.assign(ops, { notes });
}

export const MIGRATIONS = {
  'mod-tiers': { label: 'Moderator channel permissions', apply: planModTiers, undo: planModTiersUndo },
  'mod-tier-automod': { label: 'Moderator AutoMod exemptions', apply: planModTierAutomod },
  'horizon-gui-merge': { label: 'Merge Launcher and UI into Horizon GUI', apply: planHorizonGuiMerge },
};

function planMigration(ctx, { migration, undo }) {
  if (ctx.guildId !== HORIZON_GUILD_ID) throw new Refused('setup migrations are only for Horizon');
  if (!Object.hasOwn(MIGRATIONS, migration)) throw new Refused('choose a configured migration');
  const action = MIGRATIONS[migration][undo ? 'undo' : 'apply'];
  if (!action) throw new Refused('this migration has no undo action');
  return action(ctx);
}

const PLANNERS = {
  layout: planLayout, seats: planSeats, 'role-definitions': (ctx, selection) => planRoleDefinitions(ctx, selection.roleId),
  onboarding: planOnboarding, texts: planTexts, migration: planMigration,
};

export async function plan(step, ctx, selection = {}) {
  const { roleId, migration, undo } = selection;
  if (!STEPS.includes(step)) throw new Refused(`unknown step ${step}`);
  if (roleId && step !== 'role-definitions') throw new Refused('the role option is only for role-definitions');
  if (step !== 'migration' && (migration || undo !== undefined)) throw new Refused('the migration and undo options are only for step:migration');
  const ops = await PLANNERS[step](ctx, selection);
  const notes = ops.notes ?? [];
  const scope = migration ? `${migration}:${undo ? 'undo' : 'apply'}` : roleId;
  const h = planHash(scope ? `${step}:${scope}` : step, [...ops, ...notes.map((n) => ({ line: `note: ${n}` }))]);
  return { step, selection, ops: [...ops], notes, hash: h, ...counts(ops) };
}

// Performs the plan's operations in order. The first failure stops it: → { done, failed, notDone } (lines), so the
// report says what was done and what was not. Each Discord write and each save of Kira's state is its own stage: a
// write that went through and a save that failed read as one done (with the id written, to recover it), one failed.
// Nothing is retried.
export async function apply(p, ctx) {
  const done = [];
  const made = { ids: {} }; // group key → the category this apply made; `ids`: text key → the message it wrote
  for (let i = 0; i < p.ops.length; i++) {
    const o = p.ops[i];
    const parts = [];
    // A stage: `label` (or label(result)) goes in the report once it worked; a failure names the stage.
    const part = async (label, fn) => {
      let r;
      try { r = await fn(); } catch (e) { e.stage ??= typeof label === 'function' ? label(null) : label; throw e; }
      parts.push(typeof label === 'function' ? label(r) : label);
      return r;
    };
    try {
      await run(o, ctx, made, part);
      done.push(parts.length > 1 ? `${o.line} (${parts.join('; ')})` : o.line);
    } catch (e) {
      done.push(...parts.map((x) => `${o.line}: ${x}`));
      const error = safeError(e) + (e.hint ? `. ${e.hint}` : '');
      return { done, failed: { line: e.stage && parts.length ? `${o.line}: ${e.stage}` : o.line, error }, notDone: p.ops.slice(i + 1).map((x) => x.line) };
    }
  }
  return { done, failed: null, notDone: [] };
}

async function run(o, ctx, made, part) {
  const { rest, guildId, state } = ctx;
  const save = (label, change) => part(label, () => { change(); return ctx.save(); });
  const remember = (where, key, id) => (key ? save(`${where === 'messages' ? 'message' : where.replace(/s$/, '')} ${id} saved in Kira's state as ${key}`, () => { state[where][key] = id; }) : null);
  const write = (label, fn) => part(label, fn);
  switch (o.do) {
    case 'patch': {
      const body = o.group && 'parent_id' in o.body && !o.body.parent_id
        ? { ...o.body, parent_id: made[o.group] }
        : o.body;
      if (o.group && 'parent_id' in body && !body.parent_id) throw new Error(`no category for ${o.group}`);
      if ('permission_overwrites' in body || 'parent_id' in body) {
        const live = await liveChannels(ctx);
        const scope = await permissionScope(ctx, live);
        const ch = live.find((c) => c.id === o.id);
        const parent = body.parent_id && live.find((c) => c.id === body.parent_id);
        // A category whose overwrites a kept channel (#sponsors, on hold) is synced to: never written, whatever the plan said.
        if (ch?.type === ChannelType.GuildCategory && 'permission_overwrites' in body) {
          const held = syncedKeepChild(LAYOUT, ch, live, state);
          if (held) throw new Refused(`#${held.name} is kept and synced to ${ch.name}: its overwrites are not written; get a fresh plan`);
        }
        if (!ch || modTiers.protection(ch, scope) || (body.parent_id && (!parent || modTiers.protection(parent, { ...scope, channels: [] })))) {
          throw new Refused('this layout write now affects a reserved channel or category; get a fresh plan');
        }
      }
      return write('changed', () => rest.patch(Routes.channel(o.id), { body, reason: 'kira-setup' }));
    }
    case 'deleteChannel': {
      // Read again right before the write: only the channel the plan named (same name and type) is deleted.
      const ch = await part('read the channel again', () => rest.get(Routes.channel(o.id)));
      if (!ch || ch.name !== o.body.name || ch.type !== o.body.type || ch.guild_id && ch.guild_id !== guildId) throw new Refused('the channel is not the one the plan named any more; get a fresh plan');
      if (isBound(state, o.id)) throw new Refused("Kira's state binds this channel to a layout key; get a fresh plan");
      return write('deleted', () => rest.delete(Routes.channel(o.id), { reason: 'kira-setup: deleted at the owner\'s request' }));
    }
    case 'patchChannel': return write('changed', () => rest.patch(Routes.channel(o.id), { body: o.body, reason: 'kira-setup' }));
    case 'positions': return write('moved', () => rest.patch(Routes.guildChannels(guildId), { body: o.body, reason: 'kira-setup' }));
    case 'createCategory': {
      const c = await write((r) => (r ? `created category ${r.id}` : 'created'), () => rest.post(Routes.guildChannels(guildId), { body: o.body, reason: 'kira-setup' }));
      made[o.group] = c.id;
      return remember('channels', 'cat:' + o.group, c.id);
    }
    case 'createChannel': {
      const parent = made[o.group] ?? o.parent;
      if (!parent) throw new Error(`no category for ${o.group}`);
      const c = await write((r) => (r ? `created channel ${r.id}` : 'created'), () => rest.post(Routes.guildChannels(guildId), { body: { ...o.body, parent_id: parent }, reason: 'kira-setup' }));
      return remember('channels', o.spec, c.id);
    }
    case 'createRole': {
      const r = await write((x) => (x ? `created role ${x.id}` : 'created'), () => rest.post(Routes.guildRoles(guildId), { body: o.body, reason: 'kira-setup' }));
      return remember('roles', o.key, r.id);
    }
    case 'patchRole': return write('changed', () => rest.patch(Routes.guildRole(guildId, o.id), { body: o.body, reason: 'kira-setup' }));
    case 'grantRolePermission': {
      const [fresh] = await planRoleGrant(ctx, o.id);
      if (!fresh || JSON.stringify(fresh.fp) !== JSON.stringify(o.fp)) {
        throw new Refused('the selected role permissions changed; get a fresh plan');
      }
      const role = await write('permission update acknowledged', () => rest.patch(Routes.guildRole(guildId, fresh.id), {
        body: fresh.body, reason: 'kira-setup role-definitions',
      }));
      if (role.id !== fresh.id || role.permissions !== fresh.body.permissions) {
        throw new Refused('Discord returned unexpected permissions; check the role in Discord');
      }
      return;
    }
    case 'automodExemptions': {
      const fresh = await planModTierAutomod(ctx);
      if (!fresh.some((op) => JSON.stringify(op.fp) === JSON.stringify(o.fp))) throw new Refused('the AutoMod exemption plan changed; get a fresh plan');
      const updated = await write('updated exempt roles', () => rest.patch(Routes.guildAutoModerationRule(guildId, o.id), { body: o.body, reason: 'kira-setup moderator exemption migration' }));
      return part('verified the returned exemptions', () => {
        if (JSON.stringify([...(updated?.exempt_roles ?? [])].sort()) !== JSON.stringify(o.body.exempt_roles)) {
          throw new Refused('Discord returned different exemptions; read the rule before continuing');
        }
      });
    }
    case 'onboarding': return write('replaced', () => rest.put(Routes.guildOnboarding(guildId), { body: o.body, reason: 'kira-setup' }));
    case 'post': {
      const m = await write((r) => (r ? `posted message ${r.id}` : 'posted'), () => rest.post(Routes.channelMessages(o.channel), { body: o.body }));
      made.ids[o.key] = m.id;
      await remember('messages', o.key, m.id);
      if (o.pin) await write('pinned', () => rest.put(Routes.channelPin(o.channel, m.id), { reason: 'kira-setup' }));
      return m;
    }
    case 'editMessage': {
      await write('edited', () => rest.patch(Routes.channelMessage(o.channel, o.id), { body: o.body }));
      if (o.key) made.ids[o.key] = o.id;
      return remember('messages', o.key, o.id);
    }
    case 'pin': { await write('pinned', () => rest.put(Routes.channelPin(o.channel, o.id), { reason: 'kira-setup' })); return remember('messages', o.key, o.id); }
    case 'deleteMessage': {
      // Only once a start post with working role buttons is on the server (there already, or written by this apply),
      // and never when that post is the message to delete.
      const replacement = o.after ? made.ids[o.after] : o.replacement;
      if (!replacement) throw new Error(`the ${o.after ?? 'welcome'} message was not written in this apply, so the old roles message stays`);
      if (replacement === o.id || state.messages?.welcome === o.id) throw new Error('the old roles message is the start post itself, so it stays');
      await write('deleted', () => rest.delete(Routes.channelMessage(o.channel, o.id), { reason: 'kira-setup' }));
      return save("removed from Kira's state", () => { delete state.messages.roles; });
    }
    case 'guide': {
      const t = await write((r) => (r ? `posted thread ${r.id}` : 'posted'), () => rest.post(Routes.threads(o.channel), { body: o.body, reason: 'kira-setup' }));
      await remember('messages', o.key, t.id);
      return write('locked and pinned', () => rest.patch(Routes.channel(t.id), { body: { locked: true, flags: 2 }, reason: 'kira-setup' }));
    }
    case 'record': return remember('messages', o.key, o.id);
    case 'giveRole': {
      // The history again, right before this write: a member seated by this command is never given the role again.
      if (!o.seat) return write('given', () => { notSeatedHere(ctx, o.member); return rest.put(Routes.guildMemberRole(guildId, o.member, o.role), { reason: 'kira-setup seats' }); });
      const d = await logSeat(ctx, o, part);
      return afterLog(o, d, async () => {
        await write('role given', () => rest.put(Routes.guildMemberRole(guildId, o.member, o.role), { reason: `kira-setup seats, decision ${d.id}` }));
        await enterSeat(ctx, o, d, part);
      });
    }
    case 'tierOverwrite': case 'dropTierOverwrite': {
      // Planned again from the live server right before this write (every channel, its category, protection, the
      // overwrites, Kira's records): exactly this write must still be in that plan. Discord's reads and writes are not
      // one atomic step: a change made between this read and the write is not seen.
      const again = await part('planned again', () => (o.do === 'tierOverwrite' ? planModTiers : planModTiersUndo)(ctx));
      if (!again.some((x) => JSON.stringify(x.fp) === JSON.stringify(o.fp))) throw new Error("not in a fresh plan any more (the channel, its category or Kira's record changed): not changed; run the step again for a new plan");
      const key = modTiers.recordKey(o.channel, o.role);
      const records = ((state.modTiers ??= {}).records ??= {});
      if (modTiers.unresolved(records[key])) throw new Refused('an interrupted overwrite needs reconciliation first');
      // The REST client may retry, so a final error cannot establish that nothing was written. Keep the intent
      // until a successful response and save. Undo also leaves its last saved state intact if a save fails.
      const record = (label, next) => part(label, () => {
        const previous = records[key];
        if (next) records[key] = next; else delete records[key];
        try { return ctx.save(); } catch (e) {
          if (previous) records[key] = previous; else delete records[key];
          throw e;
        }
      });
      if (o.do === 'tierOverwrite') {
        const next = { allow: o.body.allow, deny: o.body.deny, status: 'pending', at: new Date().toISOString() };
        await record("recorded in Kira's state as pending", next);
        await write('written', () => rest.put(Routes.channelPermission(o.channel, o.role), { body: o.body, reason: 'kira-setup migration mod-tiers' }));
        return record('recorded as written for migration undo', { ...next, status: 'written' });
      }
      await record("recorded in Kira's state as being removed", { ...records[key], status: 'removing' });
      await write('removed', () => rest.delete(Routes.channelPermission(o.channel, o.role), { reason: 'kira-setup migration mod-tiers undo' }));
      return record("removed from Kira's state", null);
    }
    case 'archiveChannel': {
      const ch = await part('read the channel again', () => rest.get(Routes.channel(o.id)));
      if (!ch || ch.name !== o.name || (ch.guild_id && ch.guild_id !== guildId)) {
        throw new Refused('the channel is not the one the plan named any more; get a fresh plan');
      }
      const { fromRole, toRole, retiredLeadRole, archiveCategory } = HORIZON_GUI_MERGE;
      const needsMove = ch.parent_id !== archiveCategory;
      const nextAcl = archiveAclUpdate(ch, guildId, [fromRole, toRole, retiredLeadRole]);
      const freshBody = { ...(needsMove ? { parent_id: archiveCategory } : {}), ...(nextAcl ? { permission_overwrites: nextAcl } : {}) };
      if (JSON.stringify(freshBody) !== JSON.stringify(o.body)) {
        throw new Refused('the channel changed since the plan; get a fresh plan');
      }
      return write('archived', () => rest.patch(Routes.channel(o.id), {
        body: o.body, reason: 'kira-setup migration horizon-gui-merge',
      }));
    }
    case 'migrateRoleHolders': {
      const roles = await read(ctx, Routes.guildRoles(guildId), "the server's roles");
      const botTop = await botTopPosition(ctx, roles);
      const to = roles.find((r) => r.id === o.to);
      if (!to || to.managed || to.position >= botTop) {
        throw new Refused('the target role is missing, managed, or not below Kira');
      }
      if (String(to.permissions ?? '0') !== o.targetPermissions) {
        throw new Refused('the target role permissions changed since the plan; get a fresh plan');
      }
      const members = new Map((await allMembers(ctx)).map((m) => [m.user.id, m]));
      return part((r) => (r ? `granted ${r.granted} member${r.granted === 1 ? '' : 's'}${r.skipped ? `, ${r.skipped} skipped` : ''}` : 'migrating role holders'), async () => {
        let granted = 0, skipped = 0;
        for (const userId of o.members) {
          const m = members.get(userId);
          if (!m || !(m.roles ?? []).includes(o.from) || (m.roles ?? []).includes(o.to)) {
            skipped++;
            continue;
          }
          try {
            await rest.put(Routes.guildMemberRole(guildId, userId, o.to), { reason: 'kira-setup migration horizon-gui-merge' });
            granted++;
          } catch (e) {
            if (e?.code === 10007) { skipped++; continue; } // member left between fetch and grant
            e.stage = `after granting ${granted} of ${o.members.length}`;
            throw e;
          }
        }
        return { granted, skipped };
      });
    }
    case 'deleteRole': {
      const roles = await read(ctx, Routes.guildRoles(guildId), "the server's roles");
      const botTop = await botTopPosition(ctx, roles);
      const role = roles.find((r) => r.id === o.id);
      if (!role) return;
      if (role.managed || role.position >= botTop) throw new Refused('the role is managed or not below Kira');
      const members = await allMembers(ctx);
      if (o.requireEmpty && members.some((m) => (m.roles ?? []).includes(o.id))) {
        throw new Refused('the role still has holders; get a fresh plan');
      }
      if (o.requireMigratedTo) {
        if (members.some((m) => (m.roles ?? []).includes(o.id) && !(m.roles ?? []).includes(o.requireMigratedTo))) {
          throw new Refused('some holders do not have the target role yet; run the migration again');
        }
        const channels = await liveChannels(ctx);
        const { guiCovers, otherRefs } = replacementCoverage(channels, o.guiChannel, o.id, o.requireMigratedTo);
        if (!guiCovers) throw new Refused('the target channel does not grant the replacement role all permissions held by the retired role; get a fresh plan');
        if (otherRefs.length > 0) throw new Refused(`the retired role is still referenced in channel overwrites (${otherRefs.join(', ')}); get a fresh plan`);
      }
      return write('deleted', () => rest.delete(Routes.guildRole(guildId, o.id), { reason: 'kira-setup migration horizon-gui-merge' }));
    }
    case 'seat': {
      const d = await logSeat(ctx, o, part);
      return afterLog(o, d, () => enterSeat(ctx, o, d, part));
    }
    default: throw new Error(`unknown operation ${o.do}`);
  }
}

// A seat, first: the decisions log entry, before any Discord write. Checked and appended in one synchronous step: the
// log on disk is readable, the same as the copy Kira holds, and has no entry for this seat yet.
// The seat's binding as the plan had it is checked again in the same synchronous step as the append (no await between):
// the seat still names that login, exactly this one member has proved it, nobody else holds it on the council.
function logSeat(ctx, o, part) {
  return part((d) => (d ? `decision ${d.id} logged: seat ${o.seat.ref} to ${o.member}` : 'logged in the decisions log'), () => {
    const entries = checkedEntries(ctx.decisions);
    const used = usedSeat(ctx, entries, o.seat.ref);
    if (used) throw new Error(`seat ${o.seat.ref} is ${used.where} already (${used.id}); nothing granted`);
    const changed = seatMoved(ctx, o);
    if (changed) throw new Error(`the seat's binding changed since the plan (${changed}): nothing written; run /kira-setup step:seats again for a new plan and confirm it`);
    return ctx.decisions.append({ type: 'council', of: o.seat.ref, member: o.member, login: o.seat.login, action: 'add', by: 'kira-setup' });
  });
}
function seatMoved(ctx, o) {
  const s = (GOVERNANCE.seats ?? []).find((x) => x.ref === o.seat.ref);
  if (!s || s.role !== 'council' || !same(s.login, o.seat.login)) return `seat ${o.seat.ref} no longer names GitHub ${o.seat.login}`;
  const proved = contributorKit.selfProvedPairs(ctx.state.work ?? {}).filter(([, login]) => same(login, s.login)).map(([id]) => id);
  if (proved.length !== 1 || proved[0] !== o.member) return `GitHub ${s.login} is now proved by ${proved.length ? proved.map((id) => `<@${id}>`).join(', ') : 'nobody'}, not <@${o.member}>`;
  const holder = Object.entries(gk.registry(ctx.state, GOVERNANCE)).find(([id, login]) => id !== o.member && same(login, s.login));
  if (holder) return `GitHub ${s.login} is on the council as <@${holder[0]}>`;
  return null;
}
// For a registry give: throws when the decision history can't be read, or names this member as seated by this command.
function notSeatedHere(ctx, member) {
  const seated = checkedEntries(ctx.decisions).find((d) => d.type === 'council' && d.action === 'add' && d.by === 'kira-setup' && d.member === member);
  if (seated) throw new Error(`the decision history names <@${member}> as seated by this command (${seated.id}, seat ${seated.of}): not given again`);
}
async function afterLog(o, d, fn) {
  try { return await fn(); } catch (e) {
    e.hint = `Seat ${o.seat.ref} is used (decision ${d.id}): /kira-setup never grants it again. Someone with Manage Roles gives 🏛️ Council to <@${o.member}> by hand, or a new seat entry is added`;
    throw e;
  }
}
async function enterSeat(ctx, o, d, part) {
  await part('entered in the council registry', () => {
    if (!Object.hasOwn(gk.registry(ctx.state, GOVERNANCE), o.member)) {
      const next = gk.change(ctx.state, GOVERNANCE, { id: o.member, login: o.seat.login, add: true });
      if (!next.council) throw new Error(`the registry entry failed: ${next.why}`);
      ctx.state.council = next.council;
    }
    (ctx.state.seats ??= {})[o.seat.ref] = { id: o.member, login: o.seat.login, decision: d.id, at: new Date().toISOString() };
    return ctx.save();
  });
}
