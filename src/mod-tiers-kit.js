// The moderator tiers (owner, 2026-11-23): 🛡️ Mod (the first rank, key juniormod), 🛡️ Senior Mod and 🛡️ Chief of
// Mods replace the old 🛡️ Mod role (MOD_TIERS.legacy, its own id), which is retired. No Discord connection here, so it is all testable:
// - which role ids are the tiers (pinned by id on Horizon's server: never found by name, never made by Kira);
// - who may do what a 🛡️ Mod doesn't (isSenior: by role, never by a Discord permission or by Kira's own Administrator);
// - /kira-setup step:mod-tiers, which copies each channel's overwrite of the retired role to the tiers, and its undo.
import { PermissionFlagsBits as P } from 'discord.js';
import { HORIZON_GUILD_ID, MOD_TIERS, GOVERNANCE } from './config.js';

export const TIER_KEYS = ['juniormod', 'seniormod', 'chiefmod'];
export const SENIOR_KEYS = ['seniormod', 'chiefmod'];

// key → role id. On Horizon's server the pinned ids (setup's state cannot point a tier elsewhere); on a copy of Kira,
// setup's state. The retired role's id is never one of them.
export function tierIds(roles = {}, guildId = HORIZON_GUILD_ID) {
  const pinned = guildId === HORIZON_GUILD_ID;
  const out = {};
  for (const k of TIER_KEYS) {
    const id = pinned ? MOD_TIERS.roles[k] : roles?.[k];
    out[k] = id && id !== MOD_TIERS.legacy ? String(id) : null;
  }
  return out;
}
export const allTierIds = (roles, guildId) => Object.values(tierIds(roles, guildId)).filter(Boolean);
export const seniorTierIds = (roles, guildId) => SENIOR_KEYS.map((k) => tierIds(roles, guildId)[k]).filter(Boolean);

// A member's role ids (discord.js member, REST member or a list).
const roleIdsOf = (m) => (Array.isArray(m) ? m : m?.roles?.cache ? [...m.roles.cache.keys()] : Array.isArray(m?.roles) ? m.roles : []).map(String);

// The roles that unlock what a 🛡️ Mod doesn't do: 🛡️ Senior Mod, 🛡️ Chief of Mods, 🌌 Horizon Team, 🏛️ Council. Pinned
// ids on Horizon's server, setup's state on a copy of Kira; never the retired role.
export function seniorIds(roles = {}, guildId = HORIZON_GUILD_ID) {
  const pinned = guildId === HORIZON_GUILD_ID;
  const team = pinned ? GOVERNANCE.roles.team : roles?.team;
  const council = pinned ? GOVERNANCE.roles.council : roles?.council;
  return [...seniorTierIds(roles, guildId), team, council].filter((id) => id && String(id) !== MOD_TIERS.legacy).map(String);
}

// Whether a member may do what a 🛡️ Mod doesn't (bans, kicks, quarantines, work-board overrides, …): a member of Kira's
// server holding one of seniorIds, or the configured owner. Positive by role: the retired role, the first rank, a Discord
// permission (Ban Members, Administrator) or being the server's owner on Discord never count on their own. The action's
// own Discord permission is checked by the caller, on top.
export function isSenior(member, { roles, guildId, ownerId } = {}) {
  const at = member?.guild?.id ?? member?.guildId ?? member?.guild_id;
  if (!member || !guildId || String(at) !== String(guildId)) return false;
  if (ownerId && String(member.id ?? member.user?.id) === String(ownerId)) return true;
  const held = roleIdsOf(member);
  return seniorIds(roles, guildId).some((id) => held.includes(id));
}

// ── /kira-setup step:mod-tiers ─────────────────────────────────────────────────
const flag = (names) => names.map((n) => P[n]).filter((b) => b !== undefined).reduce((a, b) => a | b, 0n);
const POSTING = flag(['SendMessages', 'SendMessagesInThreads', 'CreatePublicThreads', 'CreatePrivateThreads', 'SendVoiceMessages', 'SendPolls']);
const SEND = flag(['SendMessages', 'SendMessagesInThreads']);
// What a tier's overwrite may allow on a channel: seeing, reading, writing and moderating in it. Never managing the
// channel, its permissions or webhooks, never @everyone pings: an old overwrite that allowed one of those is not copied.
const JUNIOR_ALLOW = flag([
  'ViewChannel', 'ReadMessageHistory', 'SendMessages', 'SendMessagesInThreads', 'CreatePublicThreads', 'AddReactions',
  'EmbedLinks', 'AttachFiles', 'UseExternalEmojis', 'UseExternalStickers', 'UseApplicationCommands', 'CreateInstantInvite',
  'Connect', 'Speak', 'Stream', 'UseVAD', 'ManageMessages', 'ManageThreads', 'PinMessages', 'SendVoiceMessages',
]);
const SENIOR_ALLOW = JUNIOR_ALLOW | flag(['CreatePrivateThreads', 'MuteMembers', 'DeafenMembers', 'MoveMembers', 'SendPolls', 'UseEmbeddedActivities', 'UseExternalApps']);
export const ALLOW = { juniormod: JUNIOR_ALLOW, seniormod: SENIOR_ALLOW, chiefmod: SENIOR_ALLOW };

const big = (x) => BigInt(x ?? 0);
const ow = (ch, id) => (ch.permission_overwrites ?? []).find((o) => String(o.id) === String(id) && Number(o.type) === 0) ?? null;
const pair = (o) => (o ? { allow: String(big(o.allow)), deny: String(big(o.deny)) } : null);
const same = (a, b) => (!a && !b) || (!!a && !!b && big(a.allow) === big(b.allow) && big(a.deny) === big(b.deny));
const names = (bits) => Object.entries(P).filter(([, b]) => b & bits).map(([n]) => n).join(', ') || 'nothing';
const where = (ch) => `${ch.type === 4 ? 'category' : '#'}${ch.name} (${ch.id})`;

// What the tier's overwrite on this channel should be, from the retired role's: → { want: { allow, deny } | null,
// refused: why | null, note: string | null }.
export function tierOverwrite(tier, legacy, ch, guildId) {
  const allow = big(legacy.allow), deny = big(legacy.deny);
  const extra = allow & ~ALLOW[tier];
  if (extra) return { want: null, refused: `the old overwrite allows ${names(extra)}, which ${tier} does not get on a channel`, note: null };
  let a = allow, note = null;
  // A public read-only channel: members see it but can't post. In a hidden channel (staff, #appeal, a language chat)
  // the old overwrite is copied as it is: no tier gets more of a private room than the old role had.
  const everyone = big(ow(ch, guildId)?.deny);
  const readonly = (everyone & P.SendMessages) !== 0n && (everyone & P.ViewChannel) === 0n;
  if (tier === 'juniormod' && readonly && (a & POSTING)) {
    // Owner, 2026-11-23: a first-rank Mod does not post where members can't.
    note = `${where(ch)}: the first-rank Mod does not get posting (${names(a & POSTING)}) in a read-only channel`;
    a &= ~POSTING;
  }
  // Owner, 2026-11-23: a Senior Mod and the Chief post in the read-only channels they see (as LAYOUT gives them).
  if (tier !== 'juniormod' && readonly) a |= SEND & ~deny;
  return { want: a || deny ? { allow: String(a), deny: String(deny) } : null, refused: null, note };
}

// The plan: one write per (channel or category, tier) where the retired role has an overwrite. `channels`: REST
// channels (GET /guilds/:id/channels); `excluded`: channel ids never touched (and their children); `staff`: the staff
// channels and the staff category (private, and meant for the mods); `teamish`: the 🌌 Horizon Team and 🏛️ Council
// role ids. → { ops, notes }.
export function planTransition({ channels, guildId, tiers, legacy = MOD_TIERS.legacy, excluded = new Set(), staff = new Set(), teamish = [] }) {
  const ops = [], notes = [];
  const missing = TIER_KEYS.filter((k) => !tiers[k]);
  if (missing.length) notes.push(`no role id for ${missing.join(', ')}: nothing planned for ${missing.length === 1 ? 'it' : 'them'}`);
  const tierSet = new Set(Object.values(tiers).filter(Boolean));
  for (const ch of [...channels].sort((x, y) => (x.position ?? 0) - (y.position ?? 0) || String(x.id).localeCompare(String(y.id)))) {
    const old = ow(ch, legacy);
    if (!old || (!big(old.allow) && !big(old.deny))) continue;
    if (excluded.has(String(ch.id)) || (ch.parent_id && excluded.has(String(ch.parent_id)))) { notes.push(`${where(ch)}: left alone (council, Team, archive or a retired channel)`); continue; }
    const everyone = ow(ch, guildId);
    const hidden = !!everyone && (big(everyone.deny) & P.ViewChannel) !== 0n;
    if (hidden && !staff.has(String(ch.id))) {
      const seers = (ch.permission_overwrites ?? []).filter((o) => Number(o.type) === 0 && (big(o.allow) & P.ViewChannel)
        && ![legacy, guildId, ...tierSet].includes(String(o.id))).map((o) => String(o.id));
      if (seers.length && seers.every((id) => teamish.includes(id))) { notes.push(`${where(ch)}: left alone (only the Team or the council see it)`); continue; }
    }
    for (const tier of TIER_KEYS) {
      const role = tiers[tier];
      if (!role) continue;
      const { want, refused, note } = tierOverwrite(tier, old, ch, guildId);
      if (note) notes.push(note);
      if (refused) { notes.push(`${where(ch)}: ${tier} not changed: ${refused}`); continue; }
      if (!want) continue;
      const have = pair(ow(ch, role));
      if (have && same(have, want)) continue;
      if (have) { notes.push(`${where(ch)}: ${tier} already has a different overwrite (+${names(big(have.allow))} -${names(big(have.deny))}); not changed`); continue; }
      ops.push({
        line: `${where(ch)}: give ${tier} the old role's overwrite (allow ${names(big(want.allow))}; deny ${names(big(want.deny))})`,
        kind: 'create', do: 'tierOverwrite', channel: String(ch.id), role, tier,
        body: { type: 0, allow: want.allow, deny: want.deny },
        expect: { legacy: pair(old) },
      });
    }
  }
  return { ops, notes };
}

// The undo plan: each overwrite the step wrote (state.modTiers.written, "<channel>:<role>" → { allow, deny }) is removed
// when it is still exactly what was written; one changed since, or on a channel that is gone, is a note.
export function planUndo({ channels, written = {} }) {
  const ops = [], notes = [];
  for (const [key, w] of Object.entries(written)) {
    const [channel, role] = key.split(':');
    const ch = channels.find((c) => String(c.id) === channel);
    if (!ch) { notes.push(`channel ${channel} is gone: nothing to remove (its record stays in Kira's state)`); continue; }
    const have = pair(ow(ch, role));
    if (!have) { notes.push(`${where(ch)}: the overwrite for role ${role} is already gone`); continue; }
    if (!same(have, w)) { notes.push(`${where(ch)}: the overwrite for role ${role} changed since Kira wrote it; left alone`); continue; }
    ops.push({ line: `${where(ch)}: remove the overwrite for role ${role} that step mod-tiers wrote`, kind: 'delete', do: 'dropTierOverwrite', channel, role, written: pair(w) });
  }
  return { ops, notes };
}

// Right before a write: what the plan assumed still holds on the channel just read. → null, or why not.
export function drift(o, ch) {
  if (!ch) return 'the channel is gone';
  if (o.do === 'tierOverwrite') {
    if (!same(pair(ow(ch, MOD_TIERS.legacy)), o.expect.legacy)) return "the old role's overwrite changed since the plan";
    const now = ow(ch, o.role);
    if (now && !same(pair(now), o.body)) return `${o.tier} has another overwrite there now`;
    return null;
  }
  if (o.do === 'dropTierOverwrite') return same(pair(ow(ch, o.role)), o.written) ? null : 'the overwrite changed since the plan';
  return null;
}
