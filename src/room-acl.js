// Who can see a channel, read from its own permission overwrites (no Discord connection needed beyond the channel
// object). Fails closed: a channel whose overwrites can't be read is never "only viewable by" anyone.
import { OverwriteType, PermissionFlagsBits as P } from 'discord.js';

// True only when @everyone is denied View Channel on it and nothing outside the allowed set is explicitly granted it:
// a role must be one of `roleIds` or Kira's own managed bot role (not a shared role she merely holds); a member must be
// Kira herself or the guild owner. Fails closed when the overwrites or the guild can't be read.
export function onlyViewableBy(ch, roleIds) {
  const cache = ch?.permissionOverwrites?.cache;
  const guild = ch?.guild;
  const everyoneId = guild?.id ?? ch?.guildId;
  if (!cache || !everyoneId) return false;
  const everyone = cache.get(everyoneId);
  if (!everyone?.deny?.has?.(P.ViewChannel, false)) return false;
  const botId = guild?.client?.user?.id;
  const ownerId = guild?.ownerId;
  for (const o of cache.values()) {
    if (o.id === everyoneId || !o.allow?.has?.(P.ViewChannel, false)) continue;
    if (o.type === OverwriteType.Member) {
      if (o.id !== botId && o.id !== ownerId) return false;
    } else {
      const role = guild?.roles?.cache?.get?.(o.id);
      const botRole = !!botId && role?.managed === true && role.tags?.botId === botId;
      if (!roleIds.has(o.id) && !botRole) return false;
    }
  }
  return true;
}
