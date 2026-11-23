// 💚 Sponsor for anyone who supports Horizon on its Open Collective (opencollective.com/horizonrust; SPONSORS in
// config.js). The mods give it by hand with /sponsor-grant after checking the contributor on the Open Collective page
// (a member DMs Kira). Each grant and removal is logged in #mod-log. Kira never takes the role back by itself.
// Until 2026-11-23 /sponsor checked GitHub Sponsors; Open Collective is now the project's only funding channel.
import { SlashCommandBuilder, PermissionFlagsBits as P, MessageFlags } from 'discord.js';
import { ROLES, SPONSORS } from '../config.js';
import { state, save, modlog, isSeniorStaff } from '../core.js';

const sp = (state.sponsors ??= {});
const ephemeral = (content) => ({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
const roleName = ROLES.find((r) => r.key === SPONSORS.role).name;
const roleId = (guild) => state.roles[SPONSORS.role] ?? guild.roles.cache.find((r) => r.name === roleName)?.id;

export const commands = [
  new SlashCommandBuilder().setName('sponsor-grant').setDescription('Give (or take back) 💚 Sponsor: Open Collective contributors')
    .setDefaultMemberPermissions(P.ModerateMembers)
    .addUserOption((o) => o.setName('user').setDescription('Who').setRequired(true))
    .addStringOption((o) => o.setName('profile').setDescription('Their Open Collective profile, if known').setMaxLength(100))
    .addBooleanOption((o) => o.setName('remove').setDescription('Take the role back instead')),
];

export const handlers = {
  async 'sponsor-grant'(i) {
    // A role given through Kira: the member's own Timeout Members (the command's default) and not a junior-only
    // moderator (owner, 2026-11-23).
    if (!i.memberPermissions?.has(P.ModerateMembers) || !isSeniorStaff(i.member)) return i.reply(ephemeral('Only a Senior Mod, the Chief of Mods or the Horizon Team can do this.'));
    const user = i.options.getUser('user');
    const profile = i.options.getString('profile')?.trim() || null;
    const member = await i.guild.members.fetch(user.id).catch(() => null);
    if (!member) return i.reply(ephemeral("They're not in the server."));
    const role = roleId(i.guild);
    if (!role) return i.reply(ephemeral(`No ${roleName} role yet (run setup).`));
    if (i.options.getBoolean('remove')) {
      if (member.roles.cache.has(role)) await member.roles.remove(role, `by ${i.user.tag}`);
      delete sp.links?.[user.id];
      save();
      await modlog('💚 Sponsor removed', `<@${user.id}> by <@${i.user.id}>`, 0xffb020);
      return i.reply(ephemeral(`Took ${roleName} from <@${user.id}>.`));
    }
    if (!member.roles.cache.has(role)) await member.roles.add(role, `by ${i.user.tag}`);
    (sp.links ??= {})[user.id] = { profile, by: 'hand', at: Date.now() };
    save();
    await modlog('💚 Sponsor given by hand', `<@${user.id}>${profile ? ` (Open Collective **${profile}**)` : ''} by <@${i.user.id}>. Kira never takes it back by itself.`, 0x2ecc40);
    return i.reply(ephemeral(`Gave ${roleName} to <@${user.id}>.`));
  },
};

export function setup() {}
