// What every feature module shares: the client, the state, channel lookup, the mod log.
import { Client, GatewayIntentBits, Partials, EmbedBuilder, PermissionFlagsBits as P } from 'discord.js';
import { channelBinding, GUILD_ID, OWNER_ID, UNMANAGED_CHANNEL_IDS, TEAM_VOTE } from './config.js';
import { onlyViewableBy } from './room-acl.js';
import { allTierIds, isSenior } from './mod-tiers-kit.js';
import { load, save } from './store.js';

export const state = load();
state.levels ??= {};
state.rooms ??= {};
state.modmail ??= {};
state.starboard ??= {};
state.reminders ??= [];
export { save };

let timer = null;
// For state that changes on every message (XP): written at most every 15 s.
export function saveSoon() {
  timer ??= setTimeout(() => { timer = null; save(); }, 15_000);
}

export const client = new Client({
  intents: [
    GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers, GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent, GatewayIntentBits.GuildModeration, GatewayIntentBits.GuildVoiceStates,
    GatewayIntentBits.GuildMessageReactions, GatewayIntentBits.GuildInvites, GatewayIntentBits.DirectMessages,
  ],
  partials: [Partials.Message, Partials.Channel, Partials.Reaction, Partials.User, Partials.GuildMember],
});

// Message ids Kira deletes on purpose in bulk (src/features/chatclear.js): no "Message deleted" line each in #mod-log.
export const quietDeletes = new Set();

// Setup's channels (state.channels), else the ones Kira made herself because setup hadn't yet (state.ownChannels).
export const channel = (key) => client.channels.cache.get(channelBinding(state.channels, key) ?? channelBinding(state.ownChannels, key));
// Queued work may outlive a public channel. Use the current cache entry even for a thread's parent.
export function canReviewChannel(id, parentId) {
  const retired = [id, parentId].find((key) => UNMANAGED_CHANNEL_IDS.has(key));
  if (!retired) return true;
  const ch = client.channels.cache.get(retired);
  return !!ch?.permissionsFor(ch.guild.roles.everyone)?.has(P.ViewChannel);
}

export const isStaff = (member) => !!member?.permissions?.has(P.ManageMessages);
// For what Kira does beyond a 🛡️ Mod's day-to-day (kicks, bans, quarantines, appeals other than a timeout's, the work
// board's overrides, Kira's own switches): staff on Kira's server who hold 🛡️ Senior Mod, 🛡️ Chief of Mods, 🌌 Horizon
// Team or 🏛️ Council, or the configured owner (src/mod-tiers-kit.js isSenior). Positive by role: the retired 🛡️ Mod
// (legacy), Ban Members or Administrator never stand in for it, nor does Kira acting as Administrator.
export const isSeniorStaff = (member) => isStaff(member) && isSenior(member, { roles: state.roles, guildId: GUILD_ID, ownerId: OWNER_ID });
// The moderator tiers' role ids, for pings and exemptions (never the retired 🛡️ Mod (legacy)).
export const modRoleIds = () => allTierIds(state.roles, GUILD_ID);
export const modPing = () => modRoleIds().map((id) => `<@&${id}>`).join(' ');
export const clip = (s, n = 1000) => ((s ?? '').length > n ? s.slice(0, n - 1) + '…' : s) || '*(no text)*';
export const ago = (date) => {
  const d = Math.floor((Date.now() - date) / 86_400_000);
  return d < 1 ? 'less than a day' : d === 1 ? '1 day' : `${d} days`;
};

// Channels only the Horizon Team reads: never fall back to #mod-log, which every mod tier reads.
const NO_MODLOG_FALLBACK = new Set(['kirahandoffs']);
// #kira-handoffs is Team-only on the live server: Kira posts there only while its own permission overwrites still say so
// (a channel that still carries the old Staff ACL, or whose overwrites can't be read, gets nothing).
export const teamOnly = (ch) => onlyViewableBy(ch, new Set([state.roles?.team || TEAM_VOTE.roleId]));
export async function modlog(title, description, color = 0x888888, fields = [], key = 'modlog', components = []) {
  const ch = channel(key) ?? (NO_MODLOG_FALLBACK.has(key) ? null : channel('modlog')); // a split-off channel (#mod-actions, #join-leave…) not made yet: #mod-log
  if (!ch || (NO_MODLOG_FALLBACK.has(key) && !teamOnly(ch))) return null;
  return ch.send({ embeds: [new EmbedBuilder().setColor(color).setTitle(title).setDescription(description).addFields(fields).setTimestamp()], components, allowedMentions: { parse: [] } }).catch((e) => { console.error(e); return null; });
}

// "10m", "2h", "3d", "1h30m" → milliseconds (null if it can't be read).
export function parseDuration(text) {
  const parts = [...String(text).toLowerCase().matchAll(/(\d+)\s*(s|sec|m|min|h|hr|d|day|w|week)s?/g)];
  if (!parts.length) return null;
  const unit = { s: 1e3, sec: 1e3, m: 6e4, min: 6e4, h: 36e5, hr: 36e5, d: 864e5, day: 864e5, w: 6048e5, week: 6048e5 };
  return parts.reduce((t, [, n, u]) => t + Number(n) * unit[u], 0);
}
export const human = (ms) => {
  const units = [['w', 6048e5], ['d', 864e5], ['h', 36e5], ['min', 6e4], ['s', 1e3]];
  const out = [];
  for (const [u, v] of units) if (ms >= v) { out.push(`${Math.floor(ms / v)} ${u}`); ms %= v; }
  return out.slice(0, 2).join(' ') || '0 s';
};
