// What `npm run setup` may do to a server that already exists. Pure functions on plain data (the REST shape of
// Discord's channels and roles), so it is all testable without Discord.
//
// Setup is ADDITIVE by default: it makes what is missing and never touches what exists. Changing existing channels
// (names, types, topics, bitrates, permissions, order), roles, Onboarding, AutoMod or screening takes
// `--apply-layout`, which first prints this diff and only acts with `--yes` too. Why: on 2026-11-01 a plain
// `npm run setup` applied a stale LAYOUT to the live server (renamed ~13 channels and categories, retyped two
// announcement channels, changed bitrates, replaced the Onboarding prompts, added an overwrite and made a second
// #server-chat). The live server is the truth; LAYOUT follows it.
import { PermissionsBitField } from 'discord.js';
import { GENERAL_CHAT_ID, GUILD_ID, PINNED_GENERAL_CHAT_ID, UNMANAGED_CHANNEL_IDS, channelBinding } from './config.js';
import { tierIds, protection, channelProtectionScope } from './mod-tiers-kit.js';
import { handles, channelTopic } from './texts.js';

// REST channel types.
export const TYPE_OF = { text: 0, voice: 2, category: 4, announcement: 5, forum: 15 };
const TEXTISH = new Set([TYPE_OF.text, TYPE_OF.announcement]);
const sameKind = (a, b) => a === b || (TEXTISH.has(a) && TEXTISH.has(b));

export const FLAGS = ['--apply-layout', '--yes'];

// The command line: nothing → additive; --apply-layout → print the diff; --apply-layout --yes → apply it.
// --yes alone is refused (it would silently do nothing).
export function parseArgs(argv) {
  const unknown = argv.filter((a) => !FLAGS.includes(a));
  if (unknown.length) throw new Error(`unknown option ${unknown.join(' ')} (options: ${FLAGS.join(', ')})`);
  const applyLayout = argv.includes('--apply-layout');
  const yes = argv.includes('--yes');
  if (yes && !applyLayout) throw new Error('--yes only goes with --apply-layout');
  return { applyLayout, yes, mode: !applyLayout ? 'additive' : yes ? 'apply' : 'diff' };
}

// The channel a LAYOUT entry stands for: the ID in state (setup's own record), else the ID pinned in LAYOUT
// (`id`), else the only channel of the same kind with one of its names (`handles`: name, name without its
// decoration, `aka`). More than one → throws: somebody cleans up first. None → null (setup would create it).
// Horizon's general chat is bound by its pinned ID to preserve its history across renames.
export function findChannel(spec, channels, state, { type = TYPE_OF[spec.type], skip = () => false } = {}) {
  const all = [...channels].filter((c) => !UNMANAGED_CHANNEL_IDS.has(c.id) && (c.id !== GENERAL_CHAT_ID || spec.key === 'general'));
  const byId = (id) => id && all.find((c) => c.id === id);
  if (spec.id && spec.id === PINNED_GENERAL_CHAT_ID) return byId(spec.id) ?? null;
  const hit = byId(channelBinding(state.channels, spec.key)) ?? byId(spec.id);
  if (hit) return hit;
  const names = handles(spec);
  const found = all.filter((c) => names.includes(c.name) && sameKind(c.type, type) && !skip(c));
  if (found.length > 1) throw new Error(`${found.length} copies of channel #${spec.name} (${found.map((c) => c.id).join(', ')}): delete the extra ones, then run setup again`);
  return found[0] ?? null;
}

// The channels and categories bound by a trusted id: setup's state, or the `id` pinned in LAYOUT. → { channels: key →
// id, notes }. One found by name only, or whose id another key also names, is a note, never a binding.
export function trustedChannels(layout, live, state) {
  const claims = new Map();
  const claim = (key, id) => { if (id) claims.set(id, new Set([...(claims.get(id) ?? []), key])); };
  for (const g of layout) {
    if (g.id) claim('cat:' + g.key, g.id);
    for (const c of g.channels) claim(c.key, c.id);
  }
  for (const k of Object.keys(state.channels ?? {})) claim(k, channelBinding(state.channels, k));
  const other = (key, id) => [...(claims.get(id) ?? [])].find((k) => k !== key) ?? null;
  const channels = {}, notes = [];
  const bind = (key, ids, named, filter = () => true) => {
    const id = ids.find((x) => x && live.some((c) => c.id === x && filter(c)));
    if (id) {
      const o = other(key, id);
      if (o) notes.push(`binding for ${key} points at ${o}; not changed`);
      else channels[key] = id;
      return;
    }
    let found = null;
    try { found = named(); } catch { found = null; }
    if (found) notes.push(`${key.startsWith('cat:') ? `category "${found.name}"` : `#${found.name}`} found by name, not adopted; not changed`);
  };
  for (const g of layout) {
    bind('cat:' + g.key, [state.channels?.['cat:' + g.key], state.channels?.['cat:' + g.was], g.id], () => findCategory(g, live, { channels: {} }), (c) => c.type === TYPE_OF.category);
    for (const spec of g.channels) bind(spec.key, [channelBinding(state.channels, spec.key), spec.id], () => findChannel(spec, live, { channels: {} }));
  }
  return { channels, notes };
}

// Whether setup only records an existing channel's id and leaves it as it is: always without --apply-layout, and for a
// `keep` entry. A channel this same run made (madeHere: its ids) is setup's own to finish: the second pass, with
// Community on, turns the text channel it made for an announcement entry into an announcement channel.
export const leaveAlone = (spec, ch, { apply, madeHere }) => !madeHere.has(ch.id) && (!apply || !!spec.keep);

// The category of a group: state, else its pinned id, else a category with its name (or old name).
export function findCategory(group, channels, state) {
  const all = [...channels].filter((c) => c.type === TYPE_OF.category);
  const hit = [state.channels?.['cat:' + group.key], state.channels?.['cat:' + group.was], group.id].map((id) => id && all.find((c) => c.id === id)).find(Boolean);
  if (hit) return hit;
  const names = [group.category, ...(group.aka ?? [])];
  const found = all.filter((c) => names.includes(c.name));
  if (found.length > 1) throw new Error(`${found.length} copies of category ${group.category} (${found.map((c) => c.id).join(', ')}): delete the extra ones, then run setup again`);
  return found[0] ?? null;
}

// Permission overwrites as comparable strings: "<type>:<id> allow deny" (flags as numbers), sorted, empties dropped.
const bits = (flags) => (Array.isArray(flags) ? flags.reduce((a, f) => a | BigInt(f), 0n) : BigInt(flags?.bitfield ?? flags ?? 0));
// A kept channel (on hold, never edited), of any group of the layout, that is synced to this category: its overwrites equal the category's.
// Changing the category's overwrites would change what the kept channel shows, so every writer of them (the plan, the
// slash command's apply, the command-line apply) leaves the category alone. `channels`: REST or discord.js channels.
export function syncedKeepChild(layout, cat, channels, state) {
  const parentOf = (c) => c.parent_id ?? c.parentId;
  const owOf = (c) => c.permission_overwrites ?? [...(c.permissionOverwrites?.cache?.values?.() ?? [])];
  const pool = [...channels];
  const mine = overwriteLines(owOf(cat)).join('\n');
  return layout.flatMap((g) => g.channels).filter((s) => s.keep).map((s) => findChannel(s, pool, state))
    .find((c) => c && parentOf(c) === cat.id && overwriteLines(owOf(c)).join('\n') === mine) ?? null;
}

export function overwriteLines(list) {
  return (list ?? [])
    .map((o) => ({ id: o.id, type: Number(o.type), allow: bits(o.allow), deny: bits(o.deny) }))
    .filter((o) => o.allow || o.deny)
    .map((o) => `${o.type === 0 ? 'role' : 'member'}:${o.id} +${o.allow} -${o.deny}`)
    .sort();
}
// The 🔒 Quarantined role's deny (src/features/modcases.js adds it to every channel and category at start) is not in
// LAYOUT. Applying LAYOUT replaces a channel's whole overwrite list, so the one the channel already has is kept: a
// quarantined member must never see a channel again because setup ran. `existing`: REST overwrites or discord.js ones.
export function keepQuarantine(wanted, existing, qid) {
  if (!qid || wanted.some((o) => o.id === qid)) return wanted;
  const had = [...(existing ?? [])].find((o) => o.id === qid);
  const str = (v) => String(v?.bitfield ?? v ?? 0);
  return had ? [...wanted, { id: had.id, type: Number(had.type), allow: str(had.allow), deny: str(had.deny) }] : wanted;
}

// A forum's tags as setup sets them: the "read me" tag first when it has a template, the existing tags' ids kept.
// A forum LAYOUT gives no tags (#translation-teams) gets none, rather than stopping setup.
export function forumTags(spec, existing = [], howtoTag) {
  const tags = spec.template ? [howtoTag, ...(spec.tags ?? [])] : (spec.tags ?? []);
  return tags.map(([emoji, name, staffOnly]) => ({ ...(existing.find((t) => t.name === name) ?? {}), name, emoji: { id: null, name: emoji }, moderated: !!staffOnly }));
}

// RequireTag on a forum that has no tags would leave nobody able to post: only a forum with tags requires one.
export const requiresTag = (spec, tags) => !spec.readonly && tags.length > 0;

const names = (bitfield) => new PermissionsBitField(bitfield).toArray().join(', ') || 'nothing';

// What differs between the server and LAYOUT. Every line is one change setup --apply-layout --yes would make.
//   layout: LAYOUT; live: the guild's channels (REST); state: setup's state; wantedOverwrites(spec, group, kind, existing) →
//   the overwrites it would set (kind 'category' or 'channel'); bitrate: the bitrate it sets on voice channels;
//   quarantine: the 🔒 Quarantined role's id, whose existing deny is kept (keepQuarantine).
export const layoutDiff = (args) => layoutOps(args).map((o) => o.line);

// The same, as operations: { line, kind ('create' | 'edit'), do, ... }, each carrying exactly what /kira-setup
// step:layout writes for it (src/setup-plan.js) and nothing else: `patch` a channel's REST fields, `createCategory`,
// `createChannel`, `positions` of the categories or of one category's channels.
// `trusted` (/kira-setup): an existing channel or category is changed only when it is bound by an id (setup's state,
// or the `id` pinned in LAYOUT); one found by its name alone is a note ({ kind: 'note' }), and nothing is written for
// it, nor made in it, nor moved among others because of it.
// Reserved rooms and their categories are protected even when the reserved child is outside LAYOUT.
export function layoutOps({ layout, live, state, wantedOverwrites, bitrate, quarantine, trusted = false, scope = channelProtectionScope(state, live) }) {
  const out = [];
  const push = (line, kind, op) => out.push({ line, kind, ...op });
  // Who names each id: a channel's pinned id (LAYOUT) and setup's state, by key. A binding whose id another key also
  // names (a stale state entry pointing at a pinned or kept channel) is a note, and nothing is written for that key.
  const claims = new Map();
  const claim = (key, id) => { if (id) claims.set(id, new Set([...(claims.get(id) ?? []), key])); };
  for (const g of layout) {
    if (g.id) claim('cat:' + g.key, g.id);
    for (const c of g.channels) claim(c.key, c.id);
  }
  for (const k of Object.keys(state.channels ?? {})) claim(k, channelBinding(state.channels, k));
  const other = (key, id) => [...(claims.get(id) ?? [])].find((k) => k !== key) ?? null;
  const conflicts = new Set();
  const conflict = (key, id) => {
    const o = trusted && id ? other(key, id) : null;
    if (o && !conflicts.has(key)) { conflicts.add(key); push(`binding for ${key} points at ${o}; not changed`, 'note', {}); }
    return !!o;
  };
  const catBound = (group, cat) => !trusted || (!!cat && [state.channels?.['cat:' + group.key], state.channels?.['cat:' + group.was], group.id].includes(cat.id) && !conflict('cat:' + group.key, cat.id));
  const chBound = (spec, ch) => !trusted || (!!ch && [channelBinding(state.channels, spec.key), spec.id].includes(ch.id) && !conflict(spec.key, ch.id));
  const byName = (what) => push(`${what} found by name, not adopted; not changed`, 'note', {});
  const rooms = state.rooms ?? {};
  const pool = live.filter((c) => !rooms[c.id] || c.id === PINNED_GENERAL_CHAT_ID);
  const topicState = { channels: { ...state.channels } }; // the IDs a topic's #mentions turn into
  const cats = [];
  for (const group of layout) {
    const cat = findCategory(group, pool, state);
    cats.push(cat);
    if (cat) topicState.channels['cat:' + group.key] = cat.id;
    for (const spec of group.channels) {
      const ch = findChannel(spec, pool, state);
      if (ch) topicState.channels[spec.key] = ch.id;
    }
  }
  layout.forEach((group, gi) => {
    const cat = cats[gi];
    if (group.keep || (cat && scope.excluded.has(String(cat.id)))) return;
    if (cat && !catBound(group, cat)) {
      if (!conflicts.has('cat:' + group.key)) byName(`category "${cat.name}"`);
      for (const spec of group.channels) {
        const ch = findChannel(spec, pool, state);
        if (!ch) push(`#${spec.name} not made: its category ${group.category} is not bound by id`, 'note', {});
        else if (!spec.keep && !chBound(spec, ch) && !conflicts.has(spec.key)) byName(`#${ch.name}`);
      }
      return;
    }
    if (!cat) push(`create category ${group.category}`, 'create', { do: 'createCategory', group: group.key });
    else {
      if (cat.name !== group.category) push(`rename category "${cat.name}" → "${group.category}"`, 'edit', { do: 'patch', id: cat.id, body: { name: group.category } });
      if (wantedOverwrites) {
        const wanted = keepQuarantine(wantedOverwrites(null, group, 'category'), cat.permission_overwrites, quarantine);
        const have = overwriteLines(cat.permission_overwrites), want = overwriteLines(wanted);
        if (have.join('\n') !== want.join('\n')) {
          const why = protection(cat, scope);
          // A kept channel (on hold, never edited) that is synced to this category: changing the category's overwrites
          // would change what the kept channel shows, so the category is left alone too.
          const held = syncedKeepChild(layout, cat, pool, state);
          if (why) push(`category ${group.category}: permission overwrites left alone (${why})`, 'note', {});
          else if (held) push(`category ${group.category}: permission overwrites left alone (#${held.name} is kept and synced to them)`, 'note', {});
          else push(`category ${group.category}: permission overwrites differ (now ${have.length}, wanted ${want.length})`, 'edit', { do: 'patch', id: cat.id, body: { permission_overwrites: restOverwrites(wanted) } });
        }
      }
    }
    for (const spec of group.channels) {
      const wantedType = TYPE_OF[spec.type];
      const ch = findChannel(spec, pool, state);
      if (!ch) {
        if (spec.id && spec.id === PINNED_GENERAL_CHAT_ID) push(`#${spec.name}: channel ${spec.id} is missing; no replacement planned`, 'note', {});
        else push(`create #${spec.name} in ${group.category}`, 'create', { do: 'createChannel', group: group.key, spec: spec.key });
        continue;
      }
      if (spec.keep) continue;
      if (trusted && [channelBinding(state.channels, spec.key), spec.id].includes(ch.id) && conflict(spec.key, ch.id)) continue;
      const why = protection(ch, scope);
      if (why) { push(`#${ch.name}: left as it is (${why})`, 'note', {}); continue; }
      if (!chBound(spec, ch)) { if (!conflicts.has(spec.key)) byName(`#${ch.name}`); continue; }
      const label = `#${ch.name}`;
      const patch = (line, body) => push(line, 'edit', { do: 'patch', id: ch.id, body });
      if (ch.name !== spec.name) patch(`rename ${label} → "${spec.name}"`, { name: spec.name });
      if (ch.type !== wantedType) patch(`retype ${label}: ${Object.keys(TYPE_OF).find((k) => TYPE_OF[k] === ch.type) ?? ch.type} → ${spec.type}`, { type: wantedType });
      if (cat && ch.parent_id !== cat.id && !protection(cat, { ...scope, channels: [] })) patch(`move ${label} to ${group.category}`, { parent_id: cat.id });
      else if (!cat) push(`move ${label} to ${group.category}`, 'edit', { do: 'patch', id: ch.id, group: group.key, body: { parent_id: null } });
      if (spec.type === 'voice') {
        const want = spec.bitrate ?? bitrate;
        if (want && ch.bitrate !== want) patch(`bitrate of ${label}: ${ch.bitrate} → ${want}`, { bitrate: want });
      } else {
        const want = channelTopic(spec, topicState) ?? '', have = ch.topic ?? '';
        if (have !== want) patch(`topic of ${label} differs`, { topic: want || null });
        if ((ch.rate_limit_per_user ?? 0) !== (spec.slowmode ?? 0) && spec.type !== 'forum') patch(`slowmode of ${label}: ${ch.rate_limit_per_user ?? 0} → ${spec.slowmode ?? 0}`, { rate_limit_per_user: spec.slowmode ?? 0 });
      }
      if (wantedOverwrites) {
        const existing = ch.permission_overwrites ?? [];
        const wanted = keepQuarantine(wantedOverwrites(spec, group, 'channel', existing), existing, quarantine);
        const have = overwriteLines(ch.permission_overwrites), want = overwriteLines(wanted);
        if (have.join('\n') !== want.join('\n')) {
          const only = (a, b) => a.filter((l) => !b.includes(l));
          patch(`permission overwrites of ${label} differ: +[${only(want, have).join('; ')}] -[${only(have, want).join('; ')}]`, { permission_overwrites: restOverwrites(wanted) });
        }
      }
    }
  });
  // Order: categories, then the channels of each, as LAYOUT lists them (only those LAYOUT knows).
  const rank = (items) => items.sort((a, b) => a.position - b.position || a.id.localeCompare(b.id));
  const known = cats.map((c, i) => (layout[i].keep || !catBound(layout[i], c) || (c && scope.excluded.has(String(c.id))) ? null : c?.id)); // setup never moves a `keep` category
  const catOrder = rank(live.filter((c) => known.includes(c.id))).map((c) => c.id);
  const wantCats = known.filter(Boolean);
  if (catOrder.join() !== wantCats.join()) {
    push('category order differs', 'edit', { do: 'positions', body: layout.map((g, i) => ({ id: cats[i]?.id, position: i })).filter((x, i) => x.id && known[i]) });
  }
  layout.forEach((group, gi) => {
    const cat = cats[gi];
    if (!cat || !catBound(group, cat) || scope.excluded.has(String(cat.id))) return;
    const specs = group.channels.map((spec, j) => ({ spec, j, ch: findChannel(spec, pool, state) }))
      .filter(({ spec, ch }) => !spec.keep && ch && chBound(spec, ch) && !protection(ch, scope));
    const ids = specs.map(({ ch }) => ch.id);
    const here = rank(live.filter((c) => c.parent_id === cat.id && ids.includes(c.id))).map((c) => c.id);
    if (here.join() !== ids.filter((id) => live.find((c) => c.id === id)?.parent_id === cat.id).join()) {
      push(`channel order in ${group.category} differs`, 'edit', { do: 'positions', body: specs.map(({ ch, j }) => ({ id: ch.id, position: j })) });
    }
  });
  return out;
}

// Overwrites as the REST API takes them: { id, type, allow, deny } with the flags as decimal strings.
export const restOverwrites = (list) => (list ?? []).map((o) => ({ id: o.id, type: Number(o.type), allow: String(bits(o.allow)), deny: String(bits(o.deny)) }));

// Roles: what editing them would change (name, colour, hoist, mentionable, permissions). `live`: the guild's roles (REST).
export const rolesDiff = (args) => rolesOps(args).map((o) => o.line);

// The same, as operations carrying exactly what /kira-setup step:roles writes: { line, kind, do: 'createRole' |
// 'patchRole', id, body }. Only the roles in ROLES: never their order, never a retired or hand-made role.
export function rolesOps({ roles, live, state, guildId = GUILD_ID }) {
  const out = [];
  for (const spec of roles) {
    const want = new PermissionsBitField((spec.permissions ?? []).map((p) => PermissionsBitField.Flags[p])).bitfield;
    if (spec.bind) {
      // A moderator tier (src/mod-tiers-kit.js): by its pinned id only, never made, renamed or recoloured.
      const role = live.find((r) => r.id === tierIds(state.roles, guildId)[spec.key]);
      if (role && BigInt(role.permissions) !== want) {
        out.push({ line: `permissions of role ${role.name}: ${names(BigInt(role.permissions) & ~want)} removed, ${names(want & ~BigInt(role.permissions))} added`, kind: 'edit', do: 'patchRole', id: role.id, key: spec.key, body: { permissions: String(want) } });
      }
      continue;
    }
    const role = live.find((r) => r.id === (state.roles?.[spec.key] ?? state.roles?.[spec.was])) ?? (spec.managed ? null : live.find((r) => r.name === spec.name));
    if (!role) {
      if (!spec.managed) out.push({ line: `create role ${spec.name}`, kind: 'create', do: 'createRole', key: spec.key, body: { name: spec.name, color: spec.color, hoist: !!spec.hoist, mentionable: !!spec.mentionable, permissions: String(want) } });
      continue;
    }
    const patch = (line, body) => out.push({ line, kind: 'edit', do: 'patchRole', id: role.id, key: spec.key, body });
    if (role.name !== spec.name) patch(`rename role "${role.name}" → "${spec.name}"`, { name: spec.name });
    const hasGradient = role.colors?.secondary_color != null || role.colors?.tertiary_color != null;
    if (!hasGradient && role.color !== spec.color) patch(`colour of role ${role.name}: ${role.color} → ${spec.color}`, { color: spec.color });
    if (!!role.hoist !== !!spec.hoist) patch(`hoist of role ${role.name}: ${!!role.hoist} → ${!!spec.hoist}`, { hoist: !!spec.hoist });
    if (!!role.mentionable !== !!spec.mentionable) patch(`mentionable of role ${role.name}: ${!!role.mentionable} → ${!!spec.mentionable}`, { mentionable: !!spec.mentionable });
    if (!spec.managed && BigInt(role.permissions) !== want) {
      patch(`permissions of role ${role.name}: ${names(BigInt(role.permissions) & ~want)} removed, ${names(want & ~BigInt(role.permissions))} added`, { permissions: String(want) });
    }
  }
  return out;
}
