// /kira-setup (src/features/setupcmd.js): one step of `npm run setup`, planned first, then applied exactly as planned.
// Every Discord read and write goes through `ctx.rest` (discord.js REST: get/post/patch/put/delete), so a plan is
// a list of operations, each one REST write, and apply performs those and nothing else. A step that cannot read
// what it needs (a failed fetch, two copies, a channel it cannot find) refuses: it never guesses.
//   ctx = { rest, guildId, meId, ownerId, state, save, log, decisions (the decisions log: all(), append()) }
import { createHash } from 'node:crypto';
import { safeError } from './safe-error.js';
import { Routes, ChannelType } from 'discord.js';
import { LAYOUT, ROLES, HOWTO, CHANNEL_MODS, TEAMS, GOVERNANCE, AGE, WORK, ORG } from './config.js';
import * as gk from './governance-kit.js';
import * as ageKit from './age-kit.js';
import * as contributorKit from './contributor-kit.js';
import { overwrites as permissionOverwrites } from './permissions.js';
import { findChannel, findCategory, layoutOps, rolesOps, restOverwrites } from './layout-diff.js';
import { channelData, onboardingBody, ONBOARDING_CHANNELS, ONBOARDING_ROLES, textPosts, forumGuides, TYPES } from './setup-steps.js';
import { channelTopic, howToPost } from './texts.js';

export const STEPS = ['texts', 'onboarding', 'layout', 'seats', 'role-definitions'];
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

// The channels LAYOUT names, found on the live server now (not trusted from state alone): key → id.
function resolveChannels(ctx, live) {
  const channels = {};
  for (const { spec, group } of specs) {
    const ch = findChannel(spec, live, ctx.state);
    if (ch) channels[spec.key] = ch.id;
    const cat = findCategory(group, live, ctx.state);
    if (cat) channels['cat:' + group.key] = cat.id;
  }
  return channels;
}
const liveChannels = (ctx) => read(ctx, Routes.guildChannels(ctx.guildId), "the server's channels");

// ── layout ─────────────────────────────────────────────────────────────────────
function idsOf(ctx) {
  return { everyone: ctx.guildId, mod: ctx.state.roles.mod, kira: ctx.meId, owner: ctx.ownerId, roles: ctx.state.roles };
}
async function planLayout(ctx) {
  const live = await liveChannels(ctx);
  const guild = await read(ctx, Routes.guild(ctx.guildId), 'the server');
  const ids = idsOf(ctx);
  const wantedOverwrites = (spec, group, kind) => (kind === 'category'
    ? (group.staff ? permissionOverwrites(ids, { staff: true }, undefined) : [])
    : permissionOverwrites(ids, spec, group.staff, CHANNEL_MODS[spec.key]));
  const bitrate = maxBitrate(guild.premium_tier);
  const all = layoutOps({ layout: LAYOUT, live, state: ctx.state, wantedOverwrites, bitrate, quarantine: quarantineId(ctx.state), trusted: true });
  const ops = all.filter((o) => o.kind !== 'note');
  const resolved = resolveChannels(ctx, live);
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
  ops.notes = all.filter((o) => o.kind === 'note').map((o) => o.line);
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
  for (const [k, id] of Object.entries(state.roles ?? {})) add(ROLES.find((r) => r.was === k)?.key ?? k, id);
  return claims;
}
// The other key an id is bound to, if any: `binding for <key> points at <other>`.
export const otherClaim = (claims, key, id) => [...(claims.get(String(id)) ?? [])].find((k) => k !== key) ?? null;
async function planRoles(ctx) {
  const { state } = ctx;
  const live = await read(ctx, Routes.guildRoles(ctx.guildId), "the server's roles");
  const me = await read(ctx, Routes.guildMember(ctx.guildId, ctx.meId), "Kira's own roles");
  const top = Math.max(0, ...live.filter((r) => me.roles?.includes(r.id)).map((r) => r.position ?? 0));
  const claims = roleClaims(state);
  const ops = [], notes = [];
  for (const spec of ROLES) {
    const stored = state.roles?.[spec.key] ?? state.roles?.[spec.was];
    const other = stored ? otherClaim(claims, spec.key, stored) : null;
    if (other) { notes.push(`binding for ${spec.key} points at ${other}; not changed`); continue; }
    const role = stored ? live.find((r) => r.id === stored) : null;
    if (!role) {
      if (live.some((r) => r.name === spec.name)) { notes.push(`role ${spec.name} found by name, not adopted; not changed`); continue; }
      if (!spec.managed) ops.push(...rolesOps({ roles: [spec], live: [], state: { roles: {} } }));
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
// One vote, one Discord seat. A seat needs the member's own proof of the GitHub login (the code), not a mod's word or
// config. Its state, state.seats[ref] = { id, login, status, at }:
//   reserved:  kept for that Discord id before the role is given; a run after a failure retries for that id only.
//   completed: the role was given and the member entered in the registry, with a `council` entry in the decisions log
//              (data/decisions.json, append-only) that names the seat. Never given again by this command, to anyone,
//              even to the same id after the role was taken away: a new decision needs a new seat entry.
// If state.seats is lost, the decisions log and the registry still stop a second grant (see seatTaken).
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
// Why a seat can't be given (to `id`), from the records that outlive state.seats: the decisions log names the seat as
// given, or the registry has its GitHub login under another Discord id. → { given, why } or null.
function seatTaken(ctx, s, id, registry) {
  const given = (ctx.decisions?.all() ?? []).find((d) => d.type === 'council' && d.action === 'add' && d.of === s.ref);
  if (given) return { given: given.member, why: `seat ${s.ref} was already given to <@${given.member}> (decisions log ${given.id}); a new decision needs a new seat entry` };
  const holder = Object.entries(registry).find(([other, login]) => other !== id && same(login, s.login));
  if (holder) return { why: `seat ${s.ref}: GitHub ${s.login} is already on the council as <@${holder[0]}>; not given to <@${id}>` };
  return null;
}
async function planSeats(ctx) {
  const { state } = ctx;
  const roleId = state.roles?.council || GOVERNANCE.roles.council;
  const roles = await read(ctx, Routes.guildRoles(ctx.guildId), "the server's roles");
  const role = roles.find((r) => r.id === roleId);
  if (!role) throw new Refused(`the 🏛️ Council role (${roleId}) is not on the server`);
  const members = await allMembers(ctx);
  const byId = new Map(members.map((m) => [m.user.id, m]));
  const registry = gk.registry(state, GOVERNANCE);
  const why = state.council ? 'council registry' : 'founding council';
  const wanted = new Map(Object.entries(registry).map(([id, login]) => [id, { login, why }]));
  const work = state.work ?? {};
  const notes = [];
  let next = registry;
  // A seat that was given and is still in place (in the registry, holding the role) needs no line.
  const inPlace = (id) => Object.hasOwn(registry, id) && !!byId.get(id)?.roles.includes(roleId);
  for (const s of GOVERNANCE.seats ?? []) {
    if (s.role !== 'council') continue;
    const rec = state.seats?.[s.ref];
    if (rec?.status === 'completed') {
      if (!inPlace(rec.id)) notes.push(`seat ${s.ref} was already given to <@${rec.id}>; a new decision needs a new seat entry`);
      continue;
    }
    const proved = contributorKit.selfProvedPairs(work).filter(([, login]) => same(login, s.login)).map(([id]) => id);
    let id = rec?.id; // reserved: the same id only
    if (id) {
      if (proved.length && !proved.includes(id)) notes.push(`seat ${s.ref} is reserved for <@${id}>; GitHub ${s.login} is now proved by <@${proved[0]}>, who is not given it (one vote, one seat)`);
    } else {
      if (proved.length > 1) throw new Refused(`the council seat of GitHub ${s.login} (${s.ref}): ${proved.length} members proved that login; nothing planned`);
      if (!proved.length) {
        const attested = contributorKit.verifiedPairs(work, WORK.github).some(([, login]) => same(login, s.login));
        notes.push(attested
          ? `the council seat of GitHub ${s.login} (${s.ref}) waits: that login was verified by a mod or set in config, not proved by its owner. A seat needs the owner's own proof: /verify-github, the code in the GitHub bio or a gist`
          : `the council seat of GitHub ${s.login} (${s.ref}) waits: no member has proved that GitHub login with Kira (/link-github, then /verify-github)`);
        continue;
      }
      id = proved[0];
    }
    const taken = seatTaken(ctx, s, id, next);
    if (taken) { if (!(taken.given === id && inPlace(id))) notes.push(taken.why); continue; }
    const listed = Object.hasOwn(next, id);
    if (listed && !rec) continue; // on the council already, not by this seat's command: nothing to do
    if (!listed) {
      const changed = gk.change({ council: next }, GOVERNANCE, { id, login: s.login, add: true });
      if (!changed.council) throw new Refused(`the council seat of ${s.login} (${s.ref}): ${changed.why}`);
      next = changed.council;
    }
    wanted.set(id, { login: s.login, why: `council seat, ${s.ref}`, seat: { ref: s.ref, login: s.login, name: s.name ?? s.login } });
  }
  const ops = [];
  const who = (m, id) => (m ? m.user.username : `<@${id}>`);
  for (const [id, w] of wanted) {
    const m = byId.get(id);
    if (!m) { notes.push(`${w.login} (${w.why}) is not in the server: no role to give`); continue; }
    if (m.roles.includes(roleId)) {
      if (w.seat) ops.push({ line: `enter ${w.seat.name} (GitHub ${w.seat.login}) in the council registry (${w.seat.ref}); they hold ${role.name} already`, kind: 'record', do: 'seat', member: id, seat: w.seat });
      continue;
    }
    if (GOVERNANCE.on && AGE.on && AGE.roles.includes('council') && !ageKit.isDeclared(state.age?.declared, id)) { notes.push(`${who(m, id)}: no 18+ declaration yet (/age-declaration), so 🏛️ Council is not given`); continue; }
    ops.push({ line: `give ${role.name} to ${who(m, id)} (${w.why})`, kind: 'create', do: 'giveRole', member: id, role: roleId, ...(w.seat ? { seat: w.seat } : {}) });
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
// What an Onboarding looks like, ids and order of the default channels aside.
const onboardingShape = (b) => JSON.stringify({
  enabled: !!b?.enabled, mode: b?.mode ?? 0,
  defaults: [...(b?.default_channel_ids ?? [])].sort(),
  prompts: (b?.prompts ?? []).map((p) => [p.title, !!p.single_select, !!p.required, !!p.in_onboarding, (p.options ?? []).map((o) => [o.title, o.description ?? '', o.emoji_name ?? o.emoji?.name ?? '', [...(o.channel_ids ?? [])].sort(), [...(o.role_ids ?? [])].sort()])]),
});
async function planOnboarding(ctx) {
  const live = await liveChannels(ctx);
  const resolved = resolveChannels(ctx, live);
  const missing = ONBOARDING_CHANNELS.filter((k) => !resolved[k]);
  if (missing.length) throw new Refused(`the Onboarding names channels not found on the server: ${missing.join(', ')}`);
  const noRole = ONBOARDING_ROLES.filter((k) => !ctx.state.roles?.[k]);
  if (noRole.length) throw new Refused(`the Onboarding names roles Kira has no id for: ${noRole.join(', ')}`);
  const current = await read(ctx, Routes.guildOnboarding(ctx.guildId), 'the current Onboarding');
  let n = 0;
  const want = onboardingBody({ channels: resolved, roles: ctx.state.roles }, () => String(1n << 40n | BigInt(n++)));
  if (onboardingShape(current) === onboardingShape(want)) return [];
  const name = (id) => `#${live.find((c) => c.id === id)?.name ?? id}`;
  const have = new Set(current?.default_channel_ids ?? []), wanted = new Set(want.default_channel_ids);
  const lines = [
    ...[...wanted].filter((id) => !have.has(id)).map((id) => `default channel + ${name(id)}`),
    ...[...have].filter((id) => !wanted.has(id)).map((id) => `default channel − ${name(id)}`),
  ];
  const titles = (b) => (b?.prompts ?? []).map((p) => `"${p.title}" (${(p.options ?? []).map((o) => o.title).join(', ')})`);
  if (JSON.stringify(JSON.parse(onboardingShape(current)).prompts) !== JSON.stringify(JSON.parse(onboardingShape(want)).prompts)) {
    lines.push(`questions: ${titles(current).join('; ') || 'none'} → ${titles(want).join('; ')}`);
  }
  if (!!current?.enabled !== true || (current?.mode ?? 0) !== 0) lines.push(`enabled ${!!current?.enabled} → true, mode ${current?.mode ?? 0} → 0`);
  // One write replaces the whole Onboarding: the lines say what it changes, the op carries it.
  return [{ line: `replace the Onboarding: ${lines.join(' · ') || 'question details'}`, kind: 'edit', do: 'onboarding', body: want, fp: JSON.parse(onboardingShape(want)) }];
}

// ── texts ──────────────────────────────────────────────────────────────────────
const isMine = (ctx, m, body) => m.author?.id === ctx.meId && (body.embeds[0]?.title ? m.embeds?.[0]?.title === body.embeds[0].title : !!body.content && (m.content ?? '').startsWith(body.content.slice(0, 40)));
// → { m } (null: there is none, it is posted) or { skip } (a stored id that isn't Kira's message: left alone).
async function findPost(ctx, key, chId, body) {
  const id = ctx.state.messages?.[key];
  if (id) {
    const m = await readStored(ctx, Routes.channelMessage(chId, id), `the message ${key}`);
    if (m && m.author?.id !== ctx.meId) return { skip: `the stored message ${key} in <#${chId}> is not Kira's: not changed` };
    if (m) return { m };
  }
  const recent = await read(ctx, `${Routes.channelMessages(chId)}?limit=50`, `the messages of <#${chId}>`);
  const copies = recent.filter((m) => isMine(ctx, m, body));
  if (copies.length > 1) throw new Refused(`${copies.length} copies of the message ${key} in <#${chId}>: delete the extra ones first`);
  return { m: copies[0] ?? null };
}
// → { t } (null: none, it is posted) or { skip } (the stored id is not Kira's guide in this forum: left alone).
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
  if (found.length > 1) throw new Refused(`${found.length} "${HOWTO.name}" posts in #${spec.name}: delete the extra ones first`);
  return { t: found[0] ?? null };
}
async function planTexts(ctx) {
  const live = await liveChannels(ctx);
  const resolved = resolveChannels(ctx, live);
  const st = { ...ctx.state, channels: { ...ctx.state.channels, ...resolved } };
  const ops = [], notes = [];
  const where = (id) => `#${live.find((c) => c.id === id)?.name ?? id}`;
  let welcome = null; // the start post: { ok } its role buttons work as it will be, { after } once this apply writes it
  for (const post of textPosts(st)) {
    const chId = resolved[post.channel];
    if (!chId) throw new Refused(`#${specOf(post.channel)?.spec.name ?? post.channel} (for ${post.key}) is not on the server`);
    const body = messageBody(post.payload);
    const { m, skip } = await findPost(ctx, post.key, chId, body);
    if (skip) { notes.push(skip); if (post.key === 'welcome') welcome = { skipped: true }; continue; }
    if (post.key === 'welcome') {
      const changes = !m || shown(m) !== shown(body);
      welcome = { works: workingRoleButtons(changes ? body : m, ctx.state), after: changes ? 'welcome' : null };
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
      if (welcome?.skipped) notes.push("the old roles message is kept: the stored start post is not Kira's, so nothing replaces its buttons");
      else if (!welcome?.works) notes.push('the old roles message is kept: the start post has no working role buttons');
      else ops.push({ line: `delete the old roles message in ${where(resolved.welcome)} (now in the start post${welcome.after ? ', once it is written' : ''})`, kind: 'delete', do: 'deleteMessage', channel: resolved.welcome, id: old.id, after: welcome.after });
    }
  }
  for (const spec of forumGuides()) {
    const forumId = resolved[spec.key];
    if (!forumId) throw new Refused(`the forum #${spec.name} is not on the server`);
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
  for (const o of ops) o.fp ??= { do: o.do, id: o.id ?? null, channel: o.channel ?? null, after: o.after ?? null, body: o.body ? shownOrBody(o.body) : null };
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
const PLANNERS = { layout: planLayout, seats: planSeats, 'role-definitions': planRoles, onboarding: planOnboarding, texts: planTexts };

export async function plan(step, ctx) {
  if (!STEPS.includes(step)) throw new Refused(`unknown step ${step}`);
  const ops = await PLANNERS[step](ctx);
  const notes = ops.notes ?? [];
  const h = planHash(step, [...ops, ...notes.map((n) => ({ line: `note: ${n}` }))]);
  return { step, ops: [...ops], notes, hash: h, ...counts(ops) };
}

// Performs the plan's operations in order. The first failure stops it: → { done, failed, notDone } (lines), so the
// report says what was done and what was not. Each Discord write and each save of Kira's state is its own stage: a
// write that went through and a save that failed read as one done (with the id written, to recover it), one failed.
// Nothing is retried.
export async function apply(p, ctx) {
  const done = [];
  const made = { written: new Set() }; // group key → the category this apply made; `written`: the text keys written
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
      return { done, failed: { line: e.stage && parts.length ? `${o.line}: ${e.stage}` : o.line, error: safeError(e) }, notDone: p.ops.slice(i + 1).map((x) => x.line) };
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
    case 'patch': case 'patchChannel': return write('changed', () => rest.patch(Routes.channel(o.id), { body: o.body, reason: 'kira-setup' }));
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
    case 'onboarding': return write('replaced', () => rest.put(Routes.guildOnboarding(guildId), { body: o.body, reason: 'kira-setup' }));
    case 'post': {
      const m = await write((r) => (r ? `posted message ${r.id}` : 'posted'), () => rest.post(Routes.channelMessages(o.channel), { body: o.body }));
      await remember('messages', o.key, m.id);
      if (o.pin) await write('pinned', () => rest.put(Routes.channelPin(o.channel, m.id), { reason: 'kira-setup' }));
      made.written.add(o.key);
      return m;
    }
    case 'editMessage': {
      await write('edited', () => rest.patch(Routes.channelMessage(o.channel, o.id), { body: o.body }));
      await remember('messages', o.key, o.id);
      if (o.key) made.written.add(o.key);
      return null;
    }
    case 'pin': { await write('pinned', () => rest.put(Routes.channelPin(o.channel, o.id), { reason: 'kira-setup' })); return remember('messages', o.key, o.id); }
    case 'deleteMessage': {
      // Only once a start post with working role buttons is on the server: there already, or written by this apply.
      if (o.after && !made.written.has(o.after)) throw new Error(`the ${o.after} message was not written in this apply, so the old roles message stays`);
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
      if (!o.seat) return write('given', () => rest.put(Routes.guildMemberRole(guildId, o.member, o.role), { reason: 'kira-setup seats' }));
      await save(`seat ${o.seat.ref} reserved for ${o.member}`, () => reserveSeat(ctx, o.member, o.seat));
      await write('role given', () => rest.put(Routes.guildMemberRole(guildId, o.member, o.role), { reason: 'kira-setup seats' }));
      return completeSeat(ctx, o.member, o.seat, part);
    }
    case 'seat': {
      await save(`seat ${o.seat.ref} reserved for ${o.member}`, () => reserveSeat(ctx, o.member, o.seat));
      return completeSeat(ctx, o.member, o.seat, part);
    }
    default: throw new Error(`unknown operation ${o.do}`);
  }
}

// A seat is reserved for its id before the role is given (a failure after that retries for that id only), then
// entered in the registry, logged in the decisions log (which outlives state.seats) and marked completed.
function reserveSeat(ctx, id, seat) {
  (ctx.state.seats ??= {})[seat.ref] = { id, login: seat.login, status: 'reserved', at: new Date().toISOString() };
}
async function completeSeat(ctx, id, seat, part) {
  await part('entered in the council registry', () => {
    if (!Object.hasOwn(gk.registry(ctx.state, GOVERNANCE), id)) {
      const next = gk.change(ctx.state, GOVERNANCE, { id, login: seat.login, add: true });
      if (!next.council) throw new Error(`the registry entry failed: ${next.why}`);
      ctx.state.council = next.council;
    }
    return ctx.save();
  });
  await part((e) => (e ? `logged as ${e.id} in the decisions log` : 'logged in the decisions log'), () => {
    if (!ctx.decisions) throw new Error('no decisions log');
    return ctx.decisions.append({ type: 'council', of: seat.ref, member: id, login: seat.login, action: 'add', by: 'kira-setup' });
  });
  return part(`seat ${seat.ref} completed`, () => {
    ctx.state.seats[seat.ref] = { ...ctx.state.seats[seat.ref], status: 'completed', at: new Date().toISOString() };
    return ctx.save();
  });
}
