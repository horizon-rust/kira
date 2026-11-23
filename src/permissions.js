// Who sees and writes in each kind of channel of LAYOUT (config.js), with no Discord connection so it can be tested.
// `ids`: { everyone, mod, kira, owner, roles } (the IDs of @everyone, 🛡️ Mod, Kira, Ludovic, and state.roles by key).
// `existing`: current channel overwrites, including an empty list when the channel already exists.
import { PermissionFlagsBits as P, OverwriteType } from 'discord.js';
import { CHANNEL_MODS, GOVERNANCE, HORIZON_GUILD_ID, LANGUAGE_ROLES } from './config.js';
import { restOverwrites } from './layout-diff.js';

const role = (id, extra) => ({ id, type: OverwriteType.Role, ...extra });
const leadPermissions = [P.ViewChannel, P.SendMessages, P.ManageMessages, P.ReadMessageHistory, P.MentionEveryone, P.ManageThreads, P.PinMessages];

export function overwrites(ids, spec, staffCategory, { existing, mods } = {}) {
  const { everyone, mod, kira, owner, roles = {} } = ids;
  const horizon = everyone === HORIZON_GUILD_ID;
  const lead = (horizon ? GOVERNANCE.roles : roles)['lead-translations'];
  const ow = [{ id: kira, type: OverwriteType.Member, allow: [P.ViewChannel, P.SendMessages, P.ManageMessages, P.ManageThreads, P.EmbedLinks, P.AddReactions, P.Connect, P.MoveMembers, P.ManageChannels] }];
  if (spec.quarantine) {
    // #appeal: only the 🔒 Quarantined role and the staff see it; nobody writes (the form is a button).
    ow.push(
      role(everyone, { deny: [P.ViewChannel, P.SendMessages, P.SendMessagesInThreads, P.CreatePublicThreads, P.CreatePrivateThreads, P.AddReactions] }),
      ...[roles.quarantined].filter(Boolean).map((id) => role(id, { allow: [P.ViewChannel, P.ReadMessageHistory] })),
      ...[mod, roles.team].filter(Boolean).map((id) => role(id, { allow: [P.ViewChannel] })),
    );
  } else if (spec.staff || staffCategory) {
    // The staff channels: the mods and the Horizon Team (who moderate too).
    ow.push(role(everyone, { deny: [P.ViewChannel] }), ...[mod, roles.team].filter(Boolean).map((id) => role(id, { allow: [P.ViewChannel, P.SendMessages] })));
  } else if (spec.readonly) {
    const posting = [
      role(everyone, { deny: [P.SendMessages, P.SendMessagesInThreads, P.CreatePublicThreads, P.CreatePrivateThreads] }),
      ...(spec.staffPost ? [mod, roles.team] : [roles.team]).filter(Boolean).map((id) => role(id, { allow: [P.SendMessages] })),
    ];
    // The existing member exceptions are decided separately from layout, even if they name a previous owner.
    if (existing) return [...posting, ...restOverwrites(existing).filter((o) => o.type === OverwriteType.Member)];
    ow.push(...posting);
    if (owner && !spec.staffPost) ow.push({ id: owner, type: OverwriteType.Member, allow: [P.SendMessages] });
  } else if (spec.key === 'translations' && lead) {
    ow.splice(0, 1, role(lead, { allow: leadPermissions }));
  } else if (Object.hasOwn(LANGUAGE_ROLES, spec.key)) {
    const language = (horizon ? LANGUAGE_ROLES : roles)[spec.key];
    // Copies can have their own language roles without a stored binding. Keep their access while denying public view.
    if (!language && existing) {
      const current = restOverwrites(existing);
      const base = current.find((o) => o.id === everyone);
      return [
        role(everyone, { allow: BigInt(base?.allow ?? 0) & ~P.ViewChannel, deny: BigInt(base?.deny ?? 0) | P.ViewChannel }),
        ...current.filter((o) => o.id !== everyone),
      ];
    }
    const staff = horizon ? GOVERNANCE.roles : { ...roles, mod };
    ow.push(
      role(everyone, { deny: [P.ViewChannel] }),
      ...[staff.mod, staff.team, staff.chiefmod, language].filter(Boolean).map((id) => role(id, { allow: [P.ViewChannel] })),
    );
    if (lead) ow.push(role(lead, { allow: leadPermissions }));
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
      ...[mod, ...spec.writers.map((key) => roles[key])].filter(Boolean).map((id) => role(id, { allow: [P.SendMessages, P.SendMessagesInThreads, P.CreatePublicThreads] })),
    );
  } else if (spec.helpers) {
    // A help forum: everyone opens posts and writes in them; these roles also manage its posts (tags, close, lock),
    // in this channel only.
    ow.push(...spec.helpers.map((key) => roles[key]).filter(Boolean).map((id) => role(id, { allow: [P.SendMessagesInThreads, P.ManageThreads] })));
  } else if (spec.posts === 'staff') {
    ow.push(role(everyone, { deny: [P.SendMessages], allow: [P.SendMessagesInThreads] }), ...[mod, roles.team].filter(Boolean).map((id) => role(id, { allow: [P.SendMessages] })));
  } else if (spec.locked) {
    // Everyone sees it, nobody joins by themselves: Ludovic (and mods) move people in.
    ow.push(role(everyone, { deny: [P.Connect] }), { id: owner, type: OverwriteType.Member, allow: [P.Connect, P.Speak, P.MoveMembers] });
  } else if (spec.lobby) {
    ow.push(role(everyone, { deny: [P.Speak, P.SendMessages] }));
  }
  // Moderators of this channel only: they delete messages, manage threads and pin.
  mods ??= horizon ? CHANNEL_MODS[spec.key] ?? [] : [];
  ow.push(...mods.map((id) => ({ id, type: OverwriteType.Member, allow: [P.ManageMessages, P.ManageThreads, P.PinMessages] })));
  return ow;
}
