// /kira-setup (src/features/setupcmd.js): one step of `npm run setup`, planned first, then applied exactly as planned.
// Every Discord read and write goes through `ctx.rest` (discord.js REST: get/post/patch/put/delete), so a plan is
// a list of operations, each one REST write, and apply performs those and nothing else. A step that cannot read
// what it needs (a failed fetch, two copies, a channel it cannot find) refuses: it never guesses.
//   ctx = { rest, guildId, meId, ownerId, state, save, log }
import { createHash } from 'node:crypto';
import { Routes, ChannelType } from 'discord.js';
import { LAYOUT, ROLES, HOWTO, CHANNEL_MODS, TEAMS, GOVERNANCE, AGE, WORK } from './config.js';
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
  try { return await ctx.rest.get(route); } catch (e) { throw new Refused(`could not read ${what} (${e.message}): nothing planned`); }
}
// A stored id: the object, null when Discord says it is gone (10008 message, 10003 channel), else refused.
async function readStored(ctx, route, what) {
  try { return await ctx.rest.get(route); } catch (e) {
    if ([10003, 10008].includes(e?.code)) return null;
    throw new Refused(`could not read ${what} (${e.message}): nothing planned`);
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
  const ops = layoutOps({ layout: LAYOUT, live, state: ctx.state, wantedOverwrites, bitrate, quarantine: quarantineId(ctx.state) });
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
// Only the roles in ROLES, field by field (live → ROLES). Never a role's order, never a retired role, never a role
// made by hand; never a member's roles.
async function planRoles(ctx) {
  const live = await read(ctx, Routes.guildRoles(ctx.guildId), "the server's roles");
  // A role without a stored id is found by name: two of that name and it can't tell which is Kira's.
  for (const spec of ROLES) {
    const stored = ctx.state.roles?.[spec.key] ?? ctx.state.roles?.[spec.was];
    if (!live.some((r) => r.id === stored) && live.filter((r) => r.name === spec.name).length > 1) throw new Refused(`two roles are named ${spec.name}: nothing planned`);
  }
  return rolesOps({ roles: ROLES, live, state: ctx.state }).map((o) => ({ ...o, fp: { do: o.do, id: o.id ?? null, body: o.body } }));
}

// ── seats ──────────────────────────────────────────────────────────────────────
// Who holds 🏛️ Council: the council registry (state.council, else the founding six) plus the seats recorded in
// GOVERNANCE.seats. Gives and removes the role on members; never edits a role, never touches another role.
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
async function planSeats(ctx) {
  const { state } = ctx;
  const roleId = state.roles?.council || GOVERNANCE.roles.council;
  const roles = await read(ctx, Routes.guildRoles(ctx.guildId), "the server's roles");
  const role = roles.find((r) => r.id === roleId);
  if (!role) throw new Refused(`the 🏛️ Council role (${roleId}) is not on the server`);
  const members = await allMembers(ctx);
  const byId = new Map(members.map((m) => [m.user.id, m]));
  const registry = gk.registry(state, GOVERNANCE);
  if (!Object.keys(registry).length) throw new Refused('the council registry is empty: it would take 🏛️ Council from everyone; nothing planned');
  const why = state.council ? 'council registry' : 'founding council';
  const wanted = new Map(Object.entries(registry).map(([id, login]) => [id, { login, why }]));
  const work = state.work ?? {};
  let next = registry;
  const seats = [], seatNotes = [];
  for (const s of GOVERNANCE.seats ?? []) {
    if (s.role !== 'council') continue;
    const ids = contributorKit.verifiedPairs(work, WORK.github).filter(([, login]) => login.toLowerCase() === s.login.toLowerCase()).map(([id]) => id);
    if (ids.length > 1) throw new Refused(`the council seat of GitHub ${s.login} (${s.ref}): ${ids.length} Discord members verified that login; nothing planned`);
    if (!ids.length) { seatNotes.push(`the council seat of GitHub ${s.login} (${s.ref}) waits: no member has verified that GitHub login with Kira (/link-github, then /verify-github)`); continue; }
    const id = ids[0];
    if (Object.hasOwn(next, id)) continue; // in the registry already
    const changed = gk.change({ council: next }, GOVERNANCE, { id, login: s.login, add: true });
    if (!changed.council) throw new Refused(`the council seat of ${s.login} (${s.ref}): ${changed.why}`);
    next = changed.council;
    wanted.set(id, { login: s.login, why: `council seat, ${s.ref}` });
    seats.push({ id, s });
  }
  const ops = [], notes = [...seatNotes], ready = new Set();
  const who = (m, id) => (m ? m.user.username : `<@${id}>`);
  for (const [id, w] of wanted) {
    const m = byId.get(id);
    if (!m) { notes.push(`${w.login} (${w.why}) is not in the server: no role to give`); continue; }
    if (m.roles.includes(roleId)) { ready.add(id); continue; }
    if (GOVERNANCE.on && AGE.on && AGE.roles.includes('council') && !ageKit.isDeclared(state.age?.declared, id)) { notes.push(`${who(m, id)}: no 18+ declaration yet (/age-declaration), so 🏛️ Council is not given`); continue; }
    // A seat's give also enters them in the registry, once the role is on (one line, one confirm).
    const seat = seats.find((x) => x.id === id);
    ops.push({ line: `give ${role.name} to ${who(m, id)} (${w.why})`, kind: 'create', do: 'giveRole', member: id, role: roleId, ...(seat ? { seat: seat.s.login } : {}) });
  }
  // A seat already holding the role: only the registry entry. Never one without the role: a seat is never half made.
  for (const { id, s } of seats.filter((x) => ready.has(x.id))) ops.push({ line: `enter ${s.name ?? s.login} (GitHub ${s.login}) in the council registry (${s.ref})`, kind: 'record', do: 'seat', member: id, login: s.login });
  for (const m of members) {
    if (m.user.bot || !m.roles.includes(roleId) || wanted.has(m.user.id)) continue;
    ops.push({ line: `remove ${role.name} from ${m.user.username} (not in the council registry)`, kind: 'delete', do: 'removeRole', member: m.user.id, role: roleId });
  }
  if (members.some((m) => m.roles.includes(roleId) && !m.user.bot) && !members.some((m) => !m.user.bot && wanted.has(m.user.id) && (m.roles.includes(roleId) || ops.some((o) => o.do === 'giveRole' && o.member === m.user.id)))) {
    throw new Refused('this would leave nobody holding 🏛️ Council; nothing planned');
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
async function findPost(ctx, key, chId, body) {
  const id = ctx.state.messages?.[key];
  if (id) {
    const m = await readStored(ctx, Routes.channelMessage(chId, id), `the message ${key}`);
    if (m) return m;
  }
  const recent = await read(ctx, `${Routes.channelMessages(chId)}?limit=50`, `the messages of <#${chId}>`);
  const copies = recent.filter((m) => isMine(ctx, m, body));
  if (copies.length > 1) throw new Refused(`${copies.length} copies of the message ${key} in <#${chId}>: delete the extra ones first`);
  return copies[0] ?? null;
}
async function findGuide(ctx, spec, forumId) {
  const id = ctx.state.messages?.['howto:' + spec.key];
  if (id) {
    const t = await readStored(ctx, Routes.channel(id), `the guide of #${spec.name}`);
    if (t && t.parent_id === forumId) return t;
  }
  const active = (await read(ctx, Routes.guildActiveThreads(ctx.guildId), 'the active threads')).threads ?? [];
  const archived = (await read(ctx, `${Routes.channelThreads(forumId, 'public')}?limit=100`, `the archived posts of #${spec.name}`)).threads ?? [];
  const found = [...active, ...archived].filter((t) => t.parent_id === forumId && t.owner_id === ctx.meId && t.name === HOWTO.name);
  if (found.length > 1) throw new Refused(`${found.length} "${HOWTO.name}" posts in #${spec.name}: delete the extra ones first`);
  return found[0] ?? null;
}
async function planTexts(ctx) {
  const live = await liveChannels(ctx);
  const resolved = resolveChannels(ctx, live);
  const st = { ...ctx.state, channels: { ...ctx.state.channels, ...resolved } };
  const ops = [];
  const where = (id) => `#${live.find((c) => c.id === id)?.name ?? id}`;
  for (const post of textPosts(st)) {
    const chId = resolved[post.channel];
    if (!chId) throw new Refused(`#${specOf(post.channel)?.spec.name ?? post.channel} (for ${post.key}) is not on the server`);
    const body = messageBody(post.payload);
    const m = await findPost(ctx, post.key, chId, body);
    if (!m) ops.push({ line: `post ${post.key} in ${where(chId)}${post.pin ? ', pinned' : ''}: ${gist(body)}`, kind: 'create', do: 'post', key: post.key, channel: chId, body, pin: !!post.pin });
    else {
      if (shown(m) !== shown(body)) ops.push({ line: `edit ${post.key} in ${where(chId)}: "${gist(m)}" → "${gist(body)}"`, kind: 'edit', do: 'editMessage', key: post.key, channel: chId, id: m.id, body });
      else if (ctx.state.messages?.[post.key] !== m.id) ops.push({ line: `record ${post.key} (already right) in ${where(chId)}`, kind: 'record', do: 'record', key: post.key, id: m.id });
      if (post.pin && !m.pinned) ops.push({ line: `pin ${post.key} in ${where(chId)}`, kind: 'edit', do: 'pin', key: post.key, channel: chId, id: m.id });
    }
  }
  // The separate roles message the start post replaced (Kira's own): deleted once.
  if (ctx.state.messages?.roles && resolved.welcome) {
    const old = await readStored(ctx, Routes.channelMessage(resolved.welcome, ctx.state.messages.roles), 'the old roles message');
    if (old && old.author?.id === ctx.meId) ops.push({ line: `delete the old roles message in ${where(resolved.welcome)} (now in the start post)`, kind: 'delete', do: 'deleteMessage', channel: resolved.welcome, id: old.id });
  }
  for (const spec of forumGuides()) {
    const forumId = resolved[spec.key];
    if (!forumId) throw new Refused(`the forum #${spec.name} is not on the server`);
    const forum = live.find((c) => c.id === forumId);
    // The post guidelines of the forum (its topic): the guide, the template.
    const topic = channelTopic(spec, st) ?? '';
    if ((forum.topic ?? '') !== topic) ops.push({ line: `edit the post guidelines of #${forum.name}: "${short(forum.topic)}" → "${short(topic)}"`, kind: 'edit', do: 'patchChannel', id: forumId, body: { topic: topic || null } });
    const body = messageBody(howToPost(spec, st));
    const t = await findGuide(ctx, spec, forumId);
    if (!t) {
      const readMe = (forum.available_tags ?? []).find((x) => x.name === HOWTO.tag[1])?.id;
      ops.push({ line: `post the "${HOWTO.name}" guide in #${forum.name} (locked, pinned)`, kind: 'create', do: 'guide', key: 'howto:' + spec.key, channel: forumId, body: { name: HOWTO.name, message: body, applied_tags: readMe ? [readMe] : [] } });
      continue;
    }
    const starter = await readStored(ctx, Routes.channelMessage(t.id, t.id), `the guide of #${forum.name}`);
    if (starter && shown(starter) !== shown(body)) ops.push({ line: `edit the guide of #${forum.name}: "${gist(starter)}" → "${gist(body)}"`, kind: 'edit', do: 'editMessage', key: null, channel: t.id, id: t.id, body });
    const state = {};
    if (t.thread_metadata?.archived) state.archived = false;
    if (!t.thread_metadata?.locked) state.locked = true;
    if (!((t.flags ?? 0) & 2)) state.flags = (t.flags ?? 0) | 2; // PINNED
    if (Object.keys(state).length) ops.push({ line: `${Object.keys(state).map((k) => ({ archived: 'unarchive', locked: 'lock', flags: 'pin' })[k]).join(', ')} the guide of #${forum.name}`, kind: 'edit', do: 'patchChannel', id: t.id, body: state });
    if (ctx.state.messages?.['howto:' + spec.key] !== t.id) ops.push({ line: `record the guide of #${forum.name}`, kind: 'record', do: 'record', key: 'howto:' + spec.key, id: t.id });
  }
  for (const o of ops) o.fp ??= { do: o.do, id: o.id ?? null, channel: o.channel ?? null, body: o.body ? shownOrBody(o.body) : null };
  return ops;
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

// Performs the plan's operations in order, each its one write. The first failure stops it: → { done, failed, notDone }
// (lines), so the report says what was done and what was not. Nothing is retried.
export async function apply(p, ctx) {
  const done = [];
  const made = {}; // group key → the category created by this apply (for a channel created in it)
  for (let i = 0; i < p.ops.length; i++) {
    const o = p.ops[i];
    try {
      await run(o, ctx, made);
      done.push(o.line);
    } catch (e) {
      return { done, failed: { line: o.line, error: String(e.message ?? e).slice(0, 300) }, notDone: p.ops.slice(i + 1).map((x) => x.line) };
    }
  }
  return { done, failed: null, notDone: [] };
}

function enterSeat(ctx, id, login) {
  const next = gk.change(ctx.state, GOVERNANCE, { id, login, add: true });
  if (!next.council) throw new Error(`the role is on, but the registry entry failed: ${next.why}`);
  ctx.state.council = next.council;
  return ctx.save();
}

async function run(o, ctx, made) {
  const { rest, guildId, state } = ctx;
  const remember = (where, key, id) => { if (key) { state[where][key] = id; ctx.save(); } };
  switch (o.do) {
    case 'patch': case 'patchChannel': return rest.patch(Routes.channel(o.id), { body: o.body, reason: 'kira-setup' });
    case 'positions': return rest.patch(Routes.guildChannels(guildId), { body: o.body, reason: 'kira-setup' });
    case 'createCategory': {
      const c = await rest.post(Routes.guildChannels(guildId), { body: o.body, reason: 'kira-setup' });
      made[o.group] = c.id;
      return remember('channels', 'cat:' + o.group, c.id);
    }
    case 'createChannel': {
      const parent = made[o.group] ?? o.parent;
      if (!parent) throw new Error(`no category for ${o.group}`);
      const c = await rest.post(Routes.guildChannels(guildId), { body: { ...o.body, parent_id: parent }, reason: 'kira-setup' });
      return remember('channels', o.spec, c.id);
    }
    case 'createRole': { const r = await rest.post(Routes.guildRoles(guildId), { body: o.body, reason: 'kira-setup' }); return remember('roles', o.key, r.id); }
    case 'patchRole': return rest.patch(Routes.guildRole(guildId, o.id), { body: o.body, reason: 'kira-setup' });
    case 'onboarding': return rest.put(Routes.guildOnboarding(guildId), { body: o.body, reason: 'kira-setup' });
    case 'post': {
      const m = await rest.post(Routes.channelMessages(o.channel), { body: o.body });
      remember('messages', o.key, m.id);
      if (o.pin) await rest.put(Routes.channelPin(o.channel, m.id), { reason: 'kira-setup' });
      return m;
    }
    case 'editMessage': { await rest.patch(Routes.channelMessage(o.channel, o.id), { body: o.body }); return remember('messages', o.key, o.id); }
    case 'pin': { await rest.put(Routes.channelPin(o.channel, o.id), { reason: 'kira-setup' }); return remember('messages', o.key, o.id); }
    case 'deleteMessage': { await rest.delete(Routes.channelMessage(o.channel, o.id), { reason: 'kira-setup' }); delete state.messages.roles; return ctx.save(); }
    case 'guide': {
      const t = await rest.post(Routes.threads(o.channel), { body: o.body, reason: 'kira-setup' });
      remember('messages', o.key, t.id);
      return rest.patch(Routes.channel(t.id), { body: { locked: true, flags: 2 }, reason: 'kira-setup' });
    }
    case 'record': return remember('messages', o.key, o.id);
    case 'giveRole': {
      await rest.put(Routes.guildMemberRole(guildId, o.member, o.role), { reason: 'kira-setup seats' });
      return o.seat ? enterSeat(ctx, o.member, o.seat) : null;
    }
    case 'removeRole': return rest.delete(Routes.guildMemberRole(guildId, o.member, o.role), { reason: 'kira-setup seats' });
    case 'seat': return enterSeat(ctx, o.member, o.login);
    default: throw new Error(`unknown operation ${o.do}`);
  }
}
