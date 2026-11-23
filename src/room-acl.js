// Who can see a channel, read from its own permission overwrites (no Discord connection needed beyond the channel
// object). Fails closed: a channel whose overwrites can't be read is never "only viewable by" anyone.
import { OverwriteType, PermissionFlagsBits as P } from 'discord.js';

// True only when @everyone is denied View Channel on it and no role outside `roleIds` is explicitly granted it.
// `roleIds`: the roles that may see it (a Set of ids); Kira's own roles in the guild are always allowed.
export function onlyViewableBy(ch, roleIds) {
  const cache = ch?.permissionOverwrites?.cache;
  const everyoneId = ch?.guild?.id ?? ch?.guildId;
  if (!cache || !everyoneId) return false;
  const everyone = cache.get(everyoneId);
  if (!everyone?.deny?.has?.(P.ViewChannel, false)) return false;
  const mine = new Set([...(ch.guild?.members?.me?.roles?.cache?.keys?.() ?? [])]);
  for (const o of cache.values()) {
    if (o.type !== OverwriteType.Role || o.id === everyoneId) continue;
    if (o.allow?.has?.(P.ViewChannel, false) && !roleIds.has(o.id) && !mine.has(o.id)) return false;
  }
  return true;
}
