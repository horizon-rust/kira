// Who sees and writes in each kind of channel of LAYOUT (config.js), with no Discord connection so it can be tested.
// `ids`: { everyone, kira, owner, roles } (the IDs of @everyone, Kira, the server owner, and state.roles by key). The moderator
// tiers come from src/mod-tiers-kit.js: all three see the staff channels, #appeal and the language chats; posting where
// members can't (read-only, writers, staff-posted forums) is the Senior Mods' and the Chief's (owner, 2026-11-23).
// `existing`: current channel overwrites, including an empty list when the channel already exists.
import { PermissionFlagsBits as P, OverwriteType } from 'discord.js';
import { CHANNEL_MODS, GOVERNANCE, HORIZON_GUILD_ID, LANGUAGE_ROLES, isRetiredChannel } from './config.js';
import { restOverwrites } from './layout-diff.js';
import { tierIds } from './mod-tiers-kit.js';

const role = (id, extra) => ({ id, type: OverwriteType.Role, ...extra });
const leadPermissions = [P.ViewChannel, P.SendMessages, P.ManageMessages, P.ReadMessageHistory, P.MentionEveryone, P.ManageThreads, P.PinMessages];

// Until staff restrict the retired channel, ordinary messages there still receive moderation.
export function isTeamArchive(channel) {
  if (!isRetiredChannel(channel)) return false;
  const ch = channel.isThread?.() ? channel.parent : channel;
  const acl = ch?.permissionOverwrites?.cache;
  const team = GOVERNANCE.roles.team;
  return !!acl?.get(HORIZON_GUILD_ID)?.deny.has(P.ViewChannel)
    && !!acl.get(team)?.allow.has(P.ViewChannel)
    && [...acl.values()].every((o) => o.id === team || !o.allow.has(P.ViewChannel));
}

export function overwrites(ids, spec, staffCategory, { existing, mods } = {}) {
  const { everyone, kira, owner, roles = {} } = ids;
  const horizon = everyone === HORIZON_GUILD_ID;
  const tier = tierIds(roles, everyone);
  const tiers = [tier.juniormod, tier.seniormod, tier.chiefmod]; // see
  const seniors = [tier.seniormod, tier.chiefmod]; // also post where members can't
  const lead = (horizon ? GOVERNANCE.roles : roles)['lead-translations'];
  const ow = [{ id: kira, type: OverwriteType.Member, allow: [P.ViewChannel, P.SendMessages, P.ManageMessages, P.ManageThreads, P.EmbedLinks, P.AddReactions, P.Connect, P.MoveMembers, P.ManageChannels] }];
  if (spec.quarantine) {
    // #appeal: only the 🔒 Quarantined role and the staff see it; nobody writes (the form is a button).
    ow.push(
      role(everyone, { deny: [P.ViewChannel, P.SendMessages, P.SendMessagesInThreads, P.CreatePublicThreads, P.CreatePrivateThreads, P.AddReactions] }),
      ...[roles.quarantined].filter(Boolean).map((id) => role(id, { allow: [P.ViewChannel, P.ReadMessageHistory] })),
      ...[...tiers, roles.team].filter(Boolean).map((id) => role(id, { allow: [P.ViewChannel] })),
    );
  } else if (spec.staff || staffCategory) {
    // The staff channels: the mods and the Horizon Team (who moderate too).
    ow.push(role(everyone, { deny: [P.ViewChannel] }), ...[...tiers, roles.team].filter(Boolean).map((id) => role(id, { allow: [P.ViewChannel, P.SendMessages] })));
  } else if (spec.readonly) {
    const announce = spec.key === 'announcements';
    const council = announce ? (horizon ? GOVERNANCE.roles : roles).council : null;
    const teamPerms = announce ? [P.SendMessages, P.ManageMessages, P.MentionEveryone] : [P.SendMessages];
    const posting = [
      role(everyone, { deny: [P.SendMessages, P.SendMessagesInThreads, P.CreatePublicThreads, P.CreatePrivateThreads] }),
      ...seniors.filter(Boolean).map((id) => role(id, { allow: [P.SendMessages, P.SendMessagesInThreads] })),
      ...[roles.team].filter(Boolean).map((id) => role(id, { allow: teamPerms })),
      ...[council].filter(Boolean).map((id) => role(id, { allow: [P.SendMessages, P.ManageMessages, P.MentionEveryone] })),
    ];
    // The existing member exceptions are decided separately from layout, even if they name a previous owner.
    if (existing) return [...posting, ...restOverwrites(existing).filter((o) => o.type === OverwriteType.Member)];
    ow.push(...posting);
    if (owner && !spec.staffPost) ow.push({ id: owner, type: OverwriteType.Member, allow: [P.SendMessages] });
  } else if (spec.key === 'translations') {
    ow[0] = { ...ow[0], allow: [...ow[0].allow, P.MentionEveryone] };
    if (lead) ow.push(role(lead, { allow: leadPermissions }));
  } else if (Object.hasOwn(LANGUAGE_ROLES, spec.key)) {
    const language = (horizon ? LANGUAGE_ROLES : roles)[spec.key];
    // Until a copy binds a local language role, retain its current access. New channels use ordinary public access.
    if (!language && existing) return restOverwrites(existing);
    if (language) {
      const team = (horizon ? GOVERNANCE.roles : roles).team;
      ow.push(
        role(everyone, { deny: [P.ViewChannel] }),
        ...[...tiers, team, language].filter(Boolean).map((id) => role(id, { allow: [P.ViewChannel] })),
      );
      if (lead) ow.push(role(lead, { allow: leadPermissions }));
    }
  } else if (spec.denyEmbeds) {
    ow.push(role(everyone, { deny: [P.EmbedLinks] }));
  } else if (spec.members) {
    // Private to these roles: nobody else sees it.
    ow.push(
      role(everyone, { deny: [P.ViewChannel] }),
      ...spec.members.map((key) => roles[key]).filter(Boolean).map((id) => role(id, { allow: [P.ViewChannel, P.ReadMessageHistory, P.SendMessages, P.SendMessagesInThreads, P.CreatePublicThreads, P.EmbedLinks, P.AttachFiles, P.AddReactions] })),
    );
  } else if (spec.writers) {
    // Everyone reads and reacts; only the mods and the roles in `writers` write, open threads and write in them.
    ow.push(
      role(everyone, { deny: [P.SendMessages, P.SendMessagesInThreads, P.CreatePublicThreads, P.CreatePrivateThreads] }),
      ...[...seniors, ...spec.writers.map((key) => roles[key])].filter(Boolean).map((id) => role(id, { allow: [P.SendMessages, P.SendMessagesInThreads, P.CreatePublicThreads] })),
    );
  } else if (spec.helpers) {
    // A help forum: everyone opens posts and writes in them; these roles also manage its posts (tags, close, lock),
    // in this channel only.
    ow.push(...spec.helpers.map((key) => roles[key]).filter(Boolean).map((id) => role(id, { allow: [P.SendMessagesInThreads, P.ManageThreads] })));
  } else if (spec.posts === 'staff') {
    ow.push(role(everyone, { deny: [P.SendMessages], allow: [P.SendMessagesInThreads] }), ...[...seniors, roles.team].filter(Boolean).map((id) => role(id, { allow: [P.SendMessages] })));
  } else if (spec.locked) {
    // Everyone sees it, nobody joins by themselves: the server owner (and mods) move people in.
    ow.push(role(everyone, { deny: [P.Connect] }), { id: owner, type: OverwriteType.Member, allow: [P.Connect, P.Speak, P.MoveMembers] });
  } else if (spec.lobby) {
    ow.push(role(everyone, { deny: [P.Speak, P.SendMessages] }));
  }
  // Moderators of this channel only: they delete messages, manage threads and pin.
  mods ??= horizon ? CHANNEL_MODS[spec.key] ?? [] : [];
  ow.push(...mods.map((id) => ({ id, type: OverwriteType.Member, allow: [P.ManageMessages, P.ManageThreads, P.PinMessages] })));
  return ow;
}
