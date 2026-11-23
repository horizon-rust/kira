// A fake text channel with real permission overwrites, for the tests of who may see a channel (src/room-acl.js).
// `acl`: 'team' = hidden from @everyone and shown to the Team role only; 'old-staff' = the Staff ACL it had (a Mod tier too).
import { OverwriteType, PermissionFlagsBits, PermissionsBitField } from 'discord.js';
import { GUILD_ID, TEAM_VOTE, MOD_TIERS } from '../src/config.js';

export const V = PermissionFlagsBits.ViewChannel;
const bits = (n) => new PermissionsBitField(n);
export const overwrite = (id, { allow = 0n, deny = 0n, type = OverwriteType.Role } = {}) => ({ id, type, allow: bits(allow), deny: bits(deny) });
export const ACL = {
  team: () => [overwrite(GUILD_ID, { deny: V }), overwrite(TEAM_VOTE.roleId, { allow: V })],
  'old-staff': () => [overwrite(GUILD_ID, { deny: V }), overwrite(MOD_TIERS.roles.juniormod, { allow: V }), overwrite(TEAM_VOTE.roleId, { allow: V })],
  public: () => [],
};
export function room({ id = 'room', type = 0, acl = 'team', overwrites, send = async (m) => m, hidden = true } = {}) {
  const list = overwrites ?? ACL[acl]();
  return {
    id, type, guildId: GUILD_ID, guild: { id: GUILD_ID, roles: { everyone: { id: GUILD_ID } }, members: { me: null } },
    permissionOverwrites: { cache: new Map(list.map((o) => [o.id, o])) },
    permissionsFor: () => ({ has: () => !hidden }), send,
  };
}
