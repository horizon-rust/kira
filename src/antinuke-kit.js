// Anti-nuke rules, no Discord connection (src/features/antinuke.js does the talking; ANTINUKE in config.js).
// An audit log entry → what kind of damage it is; a per-person window that says when someone went too far; who is never
// stopped; the roles to take away; the alert's text.
import { AuditLogEvent as A, PermissionFlagsBits as P } from 'discord.js';

const DISCORD_EPOCH = 1_420_070_400_000n;
// When a Discord account (or anything with a snowflake id) was made, in ms; null for something that isn't an id.
export function createdAt(id) {
  try { return /^\d{15,21}$/.test(String(id)) ? Number((BigInt(id) >> 22n) + DISCORD_EPOCH) : null; } catch { return null; }
}

const DELETES = { [A.ChannelDelete]: 'channel', [A.RoleDelete]: 'role', [A.EmojiDelete]: 'emoji', [A.StickerDelete]: 'sticker' };
const REMOVALS = { [A.MemberBanAdd]: 'ban', [A.MemberKick]: 'kick', [A.MemberPrune]: 'prune' };

// Permission names (config.js) → one bitfield.
export const bits = (names) => names.reduce((all, n) => all | (P[n] ?? 0n), 0n);
const toBig = (v) => { try { return BigInt(v ?? 0); } catch { return 0n; } };

// What an audit log entry does, for the anti-nuke: null (nothing to count), or
// { kind: 'delete' | 'remove' | 'webhook' | 'grant' | 'bot', count, what }. `what` is a short label for the alert.
// entry: { action, targetId, changes: [{ key, old, new }], extra }.
export function classify(entry, { youngDays = 7, dangerous = 0n, now = Date.now() } = {}) {
  const name = (key = 'name') => entry.changes?.find((c) => c.key === key);
  const label = (kind) => { const n = name()?.old ?? name()?.new; return n ? `${kind} ${n}` : `${kind} ${entry.targetId ?? '?'}`; };
  if (DELETES[entry.action]) return { kind: 'delete', count: 1, what: label(DELETES[entry.action]) };
  if (REMOVALS[entry.action]) {
    if (entry.action === A.MemberPrune) {
      const n = Number(entry.extra?.removed ?? entry.extra?.membersRemoved ?? 0);
      return n > 0 ? { kind: 'remove', count: n, what: `prune of ${n}` } : null;
    }
    const born = createdAt(entry.targetId);
    if (born && now - born < youngDays * 86_400_000) return null; // a raid's fresh accounts being cleaned up
    return { kind: 'remove', count: 1, what: `${REMOVALS[entry.action]} <@${entry.targetId}>` };
  }
  if (entry.action === A.WebhookCreate) return { kind: 'webhook', count: 1, what: label('webhook') };
  if (entry.action === A.RoleCreate || entry.action === A.RoleUpdate) {
    const perm = name('permissions');
    if (!perm) return null;
    const gained = toBig(perm.new) & ~toBig(perm.old) & dangerous;
    if (!gained) return null;
    const names = Object.entries(P).filter(([, b]) => gained & b).map(([n]) => n);
    const role = name()?.new ?? name()?.old ?? entry.targetId;
    return { kind: 'grant', count: 1, what: `${names.join(', ')} given to role ${role}` };
  }
  if (entry.action === A.BotAdd) return { kind: 'bot', count: 1, what: `bot <@${entry.targetId}> added` };
  return null;
}

// Never stopped: Kira's owner (OWNER_ID), Discord's server owner, Kira, and the trusted ids. Nobody (no executor) is never stopped either.
export function exempt(actorId, { ownerId, guildOwnerId, kiraId, trusted = [] }) {
  if (!actorId) return true;
  return [ownerId, guildOwnerId, kiraId, ...trusted].filter(Boolean).map(String).includes(String(actorId));
}

// Per person and kind, the hits in the last `windowMs`. hit() → { tripped, total, recent }: `tripped` true once, the
// first time a person reaches a limit (or right away for a 'grant'); then false until they are cleared.
// 'bot' never trips (an alert only: only someone with Manage Server can add one).
export function tracker({ limits, windowMs }) {
  const seen = new Map(); // actorId → [{ at, kind, count, what }]
  const tripped = new Set();
  return {
    hit(actorId, ev, now = Date.now()) {
      const list = (seen.get(actorId) ?? []).filter((h) => now - h.at < windowMs);
      list.push({ at: now, ...ev });
      seen.set(actorId, list);
      const total = list.filter((h) => h.kind === ev.kind).reduce((n, h) => n + h.count, 0);
      const over = ev.kind === 'grant' || (limits[ev.kind] != null && total >= limits[ev.kind]);
      if (!over || tripped.has(actorId)) return { tripped: false, total, recent: list };
      tripped.add(actorId);
      return { tripped: true, total, recent: list };
    },
    clear(actorId) { tripped.delete(actorId); seen.delete(actorId); },
    isTripped: (actorId) => tripped.has(actorId),
  };
}

// The roles to take: every role but @everyone and the ones Discord manages (boosts, bots' own roles), which can't be
// removed, and only those below Kira's highest role (`editable`). → { take: [ids], keep: [ids that stay] }.
// roles: [{ id, managed, editable }].
export function rolesToTake(roles, { everyone }) {
  const take = [], keep = [];
  for (const r of roles) {
    if (r.id === everyone) continue;
    (!r.managed && r.editable ? take : keep).push(r.id);
  }
  return { take, keep };
}

// Staff-like roles placed above Kira's highest role: she couldn't take them from a wrecker. roles: [{ id, name,
// position, permissions (bigint), managed }]; `power`: the permissions that let someone wreck the server.
export function rolesAboveKira(roles, { kiraPosition, power }) {
  return roles.filter((r) => !r.managed && r.position >= kiraPosition && (BigInt(r.permissions) & power)).map((r) => r.name);
}
export const POWER = P.Administrator | P.ManageGuild | P.ManageChannels | P.ManageRoles | P.BanMembers | P.KickMembers | P.ManageWebhooks;

// The alert in #mod-log once someone is contained.
export function alertText({ actorId, isBot, reason, recent, outcome, ownerIds = [], modPing = '' }) {
  const owners = [...new Set(ownerIds.filter(Boolean))].map((id) => `<@${id}>`).join(' ');
  const lines = recent.slice(-10).map((h) => `• ${h.what}`);
  const done = [];
  if (outcome.taken?.length) done.push(`took ${outcome.taken.length} role(s)`);
  if (outcome.timeout) done.push('timed them out');
  if (outcome.kicked) done.push('kicked the bot');
  if (outcome.failed?.length) done.push(`**could not**: ${outcome.failed.join('; ')}`);
  return [
    `🚨 ${owners} ${modPing} **Anti-nuke**: <@${actorId}>${isBot ? ' (a bot)' : ''} ${reason}.`,
    `Kira ${done.join(', ') || 'did nothing (see below)'}.`,
    lines.length ? `What they did in the last minute:\n${lines.join('\n')}` : '',
    'Deleted channels and roles from Kira\'s layout come back with `/kira-setup step:layout`; their messages and members do not.',
    `A mistake? \`/antinuke-restore member:\` gives the roles back (Kira's owner, the server owner or a trusted admin).`,
  ].filter(Boolean).join('\n').slice(0, 1990);
}

// Why someone tripped, for the alert and the audit log reason.
export function reasonFor(kind, total, { limits, windowMs }) {
  const sec = Math.round(windowMs / 1000);
  if (kind === 'grant') return 'gave a role a dangerous permission';
  if (kind === 'delete') return `deleted ${total} channels/roles/emojis in ${sec} s (limit ${limits.delete})`;
  if (kind === 'remove') return `banned/kicked ${total} members in ${sec} s (limit ${limits.remove})`;
  if (kind === 'webhook') return `created ${total} webhooks in ${sec} s (limit ${limits.webhook})`;
  return kind;
}
