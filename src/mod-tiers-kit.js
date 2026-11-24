// The moderator tiers (owner, 2026-11-23): 🛡️ Mod (the first rank, key juniormod), 🛡️ Senior Mod and 🛡️ Chief of
// Mods replace the old 🛡️ Mod role (MOD_TIERS.legacy, its own id), which is retired. No Discord connection here, so it is all testable:
// - which role ids are the tiers (pinned by id on Horizon's server: never found by name, never made by Kira);
// - who may do what a 🛡️ Mod doesn't (isSenior: by role, never by a Discord permission or by Kira's own Administrator);
// - the role id behind a role key for Kira's role changes (roleIdFor), and the rooms the council's vote holds (voteRooms);
// - The mod-tiers setup migration, which copies channel overwrites of the retired role to the tiers, and its undo.
import { PermissionFlagsBits as P } from 'discord.js';
import { GUILD_ID, HORIZON_GUILD_ID, MOD_TIERS, GOVERNANCE, ELECTIONS, ARCHIVE_CATEGORY_ID, UNMANAGED_CHANNEL_IDS, HORIZON_GUI_MERGE } from './config.js';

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

// The role id behind a role key, for every role change Kira makes (elections, council polls, applications, the 18+
// check): a tier by tierIds (pinned on Horizon's server); 'mod', the retired 🛡️ Mod named by a decision taken before
// the tiers, → null: Kira gives or takes nothing for it (RETIRED_NOTE); anything else from setup's state, else the
// pinned GOVERNANCE id. Never the retired role's id.
export function roleIdFor(key, roles, guildId) {
  if (key === 'mod' || key === 'lead-launcher') return null;
  const resolvedKey = key === 'lead-ui' ? 'lead-gui' : key;
  const id = TIER_KEYS.includes(resolvedKey)
    ? tierIds(roles, guildId)[resolvedKey]
    : roles?.[resolvedKey] || (resolvedKey !== key ? roles?.[key] : null) || GOVERNANCE.roles[resolvedKey] || null;
  const retired = new Set([MOD_TIERS.legacy, HORIZON_GUI_MERGE.retiredLeadRole]);
  return id && !retired.has(String(id)) ? String(id) : null;
}
export const RETIRED_NOTE = 'decided for the retired 🛡️ Mod before the moderator tiers: Kira changes no role for it, a council member gives or takes the matching tier by hand';
export const RETIRED_LAUNCHER_LEAD_NOTE = 'decided for the retired 🧭 Launcher lead before the Horizon GUI merge: Kira changes no role for it, a council member gives or takes 🧭 Horizon GUI lead by hand';

// #council and #horizon-team, by setup's state and by their pinned ids: who sees and writes there is the council's vote
// (owner, 2026-11-23), so neither step mod-tiers nor step layout changes their overwrites.
export const voteRooms = (state = {}) => [...new Set([state.channels?.council, GOVERNANCE.channels.council, state.channels?.horizonteam, ELECTIONS.channels.team].filter(Boolean).map(String))];

// A parent's overwrite edits also affect synced children, including children that layout doesn't manage.
export function channelProtectionScope(state, channels, { guildId = GUILD_ID, everyoneView = true, staff } = {}) {
  const pinned = guildId === HORIZON_GUILD_ID ? GOVERNANCE.roles : {};
  const teamish = [state.roles?.team, state.roles?.council, pinned.team, pinned.council].filter(Boolean).map(String);
  return {
    channels, guildId, everyoneView, staff, teamish, tiers: tierIds(state.roles, guildId),
    excluded: new Set([
      ...UNMANAGED_CHANNEL_IDS, ARCHIVE_CATEGORY_ID, ...voteRooms(state), state.channels?.polls, GOVERNANCE.channels.polls,
    ].filter(Boolean).map(String)),
  };
}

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

// ── mod-tiers setup migration ────────────────────────────────────────────────
const flag = (names) => names.map((n) => P[n]).filter((b) => b !== undefined).reduce((a, b) => a | b, 0n);
const POSTING = flag(['SendMessages', 'SendMessagesInThreads', 'CreatePublicThreads', 'CreatePrivateThreads', 'SendVoiceMessages', 'SendPolls']);
export const SEND = flag(['SendMessages', 'SendMessagesInThreads']);
// What a tier's overwrite may allow on a channel: seeing, reading, writing and moderating in it. Never managing the
// channel, its permissions or webhooks, never @everyone pings: an old overwrite that allowed one of those is not copied.
const JUNIOR_ALLOW = flag([
  'ViewChannel', 'ReadMessageHistory', 'SendMessages', 'SendMessagesInThreads', 'CreatePublicThreads', 'AddReactions',
  'EmbedLinks', 'AttachFiles', 'UseExternalEmojis', 'UseExternalStickers', 'UseApplicationCommands', 'CreateInstantInvite',
  'Connect', 'Speak', 'Stream', 'UseVAD', 'ManageMessages', 'ManageThreads', 'PinMessages', 'SendVoiceMessages',
]);
const SENIOR_ALLOW = JUNIOR_ALLOW | flag(['CreatePrivateThreads', 'MuteMembers', 'DeafenMembers', 'MoveMembers', 'SendPolls', 'UseEmbeddedActivities', 'UseExternalApps']);
export const ALLOW = { juniormod: JUNIOR_ALLOW, seniormod: SENIOR_ALLOW, chiefmod: SENIOR_ALLOW };
const TEXT = new Set([0, 5]); // text and announcement channels: where a posting exception means something
const VOICE = new Set([2, 13]);

const big = (x) => (Array.isArray(x) ? x.reduce((a, bit) => a | BigInt(bit), 0n) : BigInt(x?.bitfield ?? x ?? 0));
// CLI setup uses discord.js channels, while the slash steps use REST objects.
const aclOf = (ch) => ch.permission_overwrites ?? [...(ch.permissionOverwrites?.cache.values() ?? [])];
const ow = (ch, id) => aclOf(ch).find((o) => String(o.id) === String(id) && Number(o.type) === 0) ?? null;
const pair = (o) => (o ? { allow: String(big(o.allow)), deny: String(big(o.deny)) } : null);
const same = (a, b) => (!a && !b) || (!!a && !!b && big(a.allow) === big(b.allow) && big(a.deny) === big(b.deny));
const names = (bits) => Object.entries(P).filter(([, b]) => b & bits).map(([n]) => n).join(', ') || 'nothing';
const where = (ch) => `${Number(ch.type) === 4 ? 'category ' : '#'}${ch.name} (${ch.id})`;
const hiddenFrom = (ch, guildId) => (big(ow(ch, guildId)?.deny) & P.ViewChannel) !== 0n;
// Public read-only: @everyone sees it (on the server and on the channel) and can't post in it.
const readOnly = (ch, guildId, everyoneView) => everyoneView && !hiddenFrom(ch, guildId) && (big(ow(ch, guildId)?.deny) & P.SendMessages) !== 0n;

// What the tier's overwrite on this channel should be, from the retired role's: → { want: { allow, deny } | null,
// refused: why | null, note: string | null }.
export function tierOverwrite(tier, legacy, ch, guildId, everyoneView = true) {
  const allow = big(legacy.allow), deny = big(legacy.deny);
  const extra = allow & ~ALLOW[tier];
  if (extra) return { want: null, refused: `the old overwrite allows ${names(extra)}, which ${tier} does not get on a channel`, note: null };
  let a = allow, note = null;
  // In a hidden channel (staff, #appeal, a language chat) the old overwrite is copied as it is: no tier gets more of a
  // private room than the old role had.
  const ro = readOnly(ch, guildId, everyoneView);
  if (tier === 'juniormod' && ro && (a & POSTING)) {
    // Owner, 2026-11-23: a first-rank Mod does not post where members can't.
    note = `${where(ch)}: the first-rank Mod does not get posting (${names(a & POSTING)}) in a read-only channel`;
    a &= ~POSTING;
  }
  // Owner, 2026-11-23: a Senior Mod and the Chief post in the read-only channels they see.
  if (tier !== 'juniormod' && ro && TEXT.has(Number(ch.type))) a |= SEND & ~deny;
  return { want: a || deny ? { allow: String(a), deny: String(deny) } : null, refused: null, note };
}

// Why a channel is never written by this step, or null. Read from the live channels each time (the plan, and again
// before every write):
// - `excluded`: #council, #council-votes, #horizon-team (the council's vote), the retired channels and the Archive, by
//   setup's state and by their pinned ids, and every channel in an excluded category;
// - a private channel (not a staff one) whose only role seeing it, besides the moderators, is the 🌌 Horizon Team or
//   🏛️ Council: their room, not Kira's call (a language chat the Team also sees is the language's room, and is copied);
// - a category with any such channel in it (its overwrites are what a synced channel copies).
// If @everyone can't see a room and its ACL doesn't identify a viewer, preserve any access inherited from guild roles.
export function protection(ch, scope) {
  const { channels = [], guildId, excluded = new Set(), staff = new Set(), teamish = [], tiers = {}, legacy = MOD_TIERS.legacy, everyoneView = true, skipVoice = false } = scope;
  const id = String(ch.id);
  if (excluded.has(id) || excluded.has(String(ch.parent_id ?? ch.parentId))) return 'council, Team, archive or a retired channel';
  if (skipVoice && VOICE.has(Number(ch.type))) return 'voice or stage channel: no tier changes';
  const everyoneAllowsView = (big(ow(ch, guildId)?.allow) & P.ViewChannel) !== 0n;
  const privateByDefault = !everyoneView && !everyoneAllowsView;
  if (teamish.length && !everyoneAllowsView && (privateByDefault || hiddenFrom(ch, guildId)) && !staff.has(id)) {
    const mods = [legacy, guildId, ...Object.values(tiers)].filter(Boolean).map(String);
    const seers = aclOf(ch).filter((o) => Number(o.type) === 0 && (big(o.allow) & P.ViewChannel) && !mods.includes(String(o.id))).map((o) => String(o.id));
    if (seers.length && seers.every((s) => teamish.includes(s))) return 'private, and only the Team or the council see it';
    if (privateByDefault && !seers.length) return 'private by guild permissions, with no explicit viewer outside the moderator roles';
  }
  if (Number(ch.type) === 4) {
    // The audit log's grants must use its dedicated read-only path, including when it syncs with its category.
    const child = channels.find((c) => String(c.parent_id ?? c.parentId) === id &&
      ((guildId === HORIZON_GUILD_ID && c.id === STAFF_LOG) || protection(c, scope)));
    if (child) return `${where(child)} in it is protected`;
  }
  return null;
}

// #staff-log already lets the legacy moderators read it. Migrate that access, including a deny on replies.
const STAFF_LOG = '1569665379112853547', STAFF_CATEGORY = '1559242416345718784';
const STAFF_LOG_LEGACY = { allow: P.ViewChannel | P.ReadMessageHistory, deny: P.SendMessages };
const STAFF_LOG_RANK = { ...STAFF_LOG_LEGACY, deny: P.SendMessages | P.SendMessagesInThreads };

function staffLogContext(ch, guildId) {
  const everyone = ow(ch, guildId);
  if (ch.parent_id !== STAFF_CATEGORY || Number(ch.type) !== 0 ||
      !hiddenFrom(ch, guildId) || (big(everyone?.allow) & P.ViewChannel)) return null;
  return { parent: ch.parent_id, everyone: pair(everyone) };
}

function staffLogScope(scope) {
  return { ...scope, staff: new Set([...(scope.staff ?? []), STAFF_LOG]) };
}

// The plan. `channels`: REST channels (GET /guilds/:id/channels); `everyoneView`: whether @everyone has View Channel on
// the server; the rest is the scope of protection(). One write per (channel or category, tier), each one overwrite:
// - where the retired role has an overwrite: the tier gets a copy (tierOverwrite);
// - a public read-only text channel without one: a Senior Mod and the Chief get Send Messages (+ in threads) there.
// A tier that already has an overwrite on the channel is never changed (a note when it differs): every write creates
// one, so the undo only ever removes. `special`: channel ids that get no posting exception (#appeal: a person decides).
// → { ops, notes }.
export function planTransition({ channels, guildId, tiers, legacy = MOD_TIERS.legacy, everyoneView = false, special = new Set(), records = {}, ...rest }) {
  const scope = { channels, guildId, tiers, legacy, everyoneView, ...rest, skipVoice: true };
  const ops = [], notes = unsure(records);
  const missing = TIER_KEYS.filter((k) => !tiers[k]);
  if (missing.length) notes.push(`no role id for ${missing.join(', ')}: nothing planned for ${missing.length === 1 ? 'it' : 'them'}`);
  if (!everyoneView) notes.push('@everyone has no View Channel on the server: no channel counts as public, no posting exceptions planned');
  for (const ch of [...channels].sort((x, y) => (x.position ?? 0) - (y.position ?? 0) || String(x.id).localeCompare(String(y.id)))) {
    const old = ow(ch, legacy);
    const copy = !!old && (big(old.allow) || big(old.deny));
    const send = !copy && readOnly(ch, guildId, everyoneView);
    const staffLog = guildId === HORIZON_GUILD_ID && ch.id === STAFF_LOG;
    if (!copy && !send && !staffLog) continue;
    const context = staffLog ? staffLogContext(ch, guildId) : null;
    if (staffLog && (!context || !same(old, STAFF_LOG_LEGACY))) {
      notes.push(`${where(ch)}: left alone (Staff location, privacy or legacy read-only access changed)`);
      continue;
    }
    const why = protection(ch, context ? staffLogScope(scope) : scope);
    if (why) { notes.push(`${where(ch)}: left alone (${why})`); continue; }
    if (send && !TEXT.has(Number(ch.type))) { notes.push(`${where(ch)}: read-only, but not a text channel: no posting exception`); continue; }
    if (send && special.has(String(ch.id))) { notes.push(`${where(ch)}: read-only, but a room a person decides on (#appeal): no posting exception`); continue; }
    for (const tier of copy ? TIER_KEYS : SENIOR_KEYS) {
      const role = tiers[tier];
      if (!role || unresolved(records[recordKey(ch.id, role)])) continue;
      const child = interruptedChild(ch, role, channels, records, guildId);
      if (child) { notes.push(`${where(ch)}: ${tier} left alone because ${where(child)} is synced and has an interrupted write`); continue; }
      let want;
      if (context) want = pair(STAFF_LOG_RANK);
      else if (copy) {
        const r = tierOverwrite(tier, old, ch, guildId, everyoneView);
        if (r.note) notes.push(r.note);
        if (r.refused) { notes.push(`${where(ch)}: ${tier} not changed: ${r.refused}`); continue; }
        want = r.want;
      } else want = { allow: String(SEND), deny: '0' };
      if (!want) continue;
      const have = pair(ow(ch, role));
      if (have) {
        if (!same(have, want)) notes.push(`${where(ch)}: ${tier} already has an overwrite (+${names(big(have.allow))} -${names(big(have.deny))}); not changed`);
        continue;
      }
      const what = context ? 'read-only audit log access' : copy ? "the old role's overwrite" : 'Send Messages in this read-only channel';
      ops.push({
        line: `${where(ch)}: give ${tier} ${what} (allow ${names(big(want.allow))}; deny ${names(big(want.deny))})`,
        kind: 'create', do: 'tierOverwrite', channel: String(ch.id), role, tier,
        body: { type: 0, allow: want.allow, deny: want.deny },
        expect: { legacy: pair(old), tier: null, ...(context ? { staffLog: context } : {}) },
      });
    }
  }
  return { ops, notes };
}

// Kira's record of each write: state.modTiers.records, "<channel>:<role>" → { allow, deny, status, at }. Status
// `pending`: saved before the write; `written`: Discord answered that it was written; `removing`: saved before the
// undo's removal. A pending or removing record means Kira does not know what happened: the undo never acts on it.
export const recordKey = (channel, role) => `${channel}:${role}`;
const UNSURE = { pending: 'the write', removing: 'the removal' };
export const unresolved = (record) => !!record && record.status !== 'written';

// Discord treats an empty @everyone overwrite as equivalent to having no @everyone overwrite.
function interruptedChild(category, role, channels, records, guildId) {
  if (Number(category.type) !== 4) return null;
  const notEmptyEveryone = (o) => String(o.id) !== String(guildId) || Number(o.type) !== 0 || big(o.allow) !== 0n || big(o.deny) !== 0n;
  const parent = aclOf(category).filter(notEmptyEveryone);
  return channels.find((ch) => {
    if (String(ch.parent_id ?? ch.parentId) !== String(category.id) || !unresolved(records[recordKey(ch.id, role)])) return false;
    const child = aclOf(ch).filter(notEmptyEveryone);
    return child.length === parent.length && child.every((o) => parent.some((p) => String(o.id) === String(p.id) && Number(o.type) === Number(p.type) && same(o, p)));
  });
}
// A note for each record Kira can't be sure of, in both steps' plans. Resolving one is a person's: they look at that
// overwrite on Discord, then remove the record from Kira's state (state.modTiers.records) with Kira stopped.
export const unsure = (records = {}) => Object.entries(records).filter(([, r]) => unresolved(r)).map(([key, r]) => {
  const [channel, role] = key.split(':');
  return `channel ${channel}, role ${role}: ${UNSURE[r.status] ?? 'a write'} was interrupted, so Kira can't tell whose overwrite is there; a person checks it on Discord and removes the record from state.modTiers.records (Kira never acts on it)`;
});

// The undo plan: each overwrite Kira recorded as written is removed when it is still exactly that, on a channel that is
// not protected now. Anything else is a note. → { ops, notes }.
export function planUndo({ channels, records = {}, ...scope }) {
  const ops = [], notes = unsure(records);
  for (const [key, r] of Object.entries(records)) {
    const [channel, role] = key.split(':');
    if (r.status !== 'written') continue;
    const ch = channels.find((c) => String(c.id) === channel);
    if (!ch) { notes.push(`channel ${channel} is gone: nothing to remove (its record stays in Kira's state)`); continue; }
    const staffLog = scope.guildId === HORIZON_GUILD_ID && ch.id === STAFF_LOG;
    const context = staffLog ? staffLogContext(ch, scope.guildId) : null;
    if (staffLog && (!context || !same(r, STAFF_LOG_RANK))) {
      notes.push(`${where(ch)}: left alone (Staff location, privacy or recorded read-only access changed)`);
      continue;
    }
    const protectionScope = { channels, ...scope, skipVoice: true };
    const why = protection(ch, context ? staffLogScope(protectionScope) : protectionScope);
    if (why) { notes.push(`${where(ch)}: left alone (${why})`); continue; }
    const child = interruptedChild(ch, role, channels, records, scope.guildId);
    if (child) { notes.push(`${where(ch)}: role ${role} left alone because ${where(child)} is synced and has an interrupted write`); continue; }
    const have = pair(ow(ch, role));
    if (!have) { notes.push(`${where(ch)}: the overwrite for role ${role} is already gone`); continue; }
    if (!same(have, r)) { notes.push(`${where(ch)}: the overwrite for role ${role} changed since Kira wrote it; left alone`); continue; }
    ops.push({ line: `${where(ch)}: remove the overwrite for role ${role} that step mod-tiers wrote`, kind: 'delete', do: 'dropTierOverwrite', channel, role, written: pair(r), ...(context ? { staffLog: context } : {}) });
  }
  return { ops, notes };
}
