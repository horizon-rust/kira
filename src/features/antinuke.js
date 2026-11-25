// Anti-nuke: Kira watches the audit log and stops someone who wrecks the server (mass deletes of channels or roles,
// mass bans or kicks, webhook spam, a role given Administrator). Rules in src/antinuke-kit.js, knobs in ANTINUKE
// (config.js). Off unless KIRA_ANTINUKE=on.
import { SlashCommandBuilder, PermissionFlagsBits as P, MessageFlags, AuditLogEvent } from 'discord.js';
import { ANTINUKE, GUILD_ID, OWNER_ID } from '../config.js';
import { client, state, save, channel, modlog, modRoleIds, modPing } from '../core.js';
import * as kit from '../antinuke-kit.js';
import { expect } from './modcases.js';
import { KIRA } from '../modcase-kit.js';

if (ANTINUKE.on) state.antinuke ??= { contained: {} }; // userId → { roles: [ids taken], at, reason }
const opts = { limits: ANTINUKE.limits, windowMs: ANTINUKE.windowMs };
const DANGEROUS = kit.bits(ANTINUKE.dangerous);
let track = kit.tracker(opts);
const busy = new Set(); // actors being contained right now

const ephemeral = (content) => ({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
const exemptOpts = (guild) => ({ ownerId: OWNER_ID, guildOwnerId: guild?.ownerId, kiraId: client.user?.id, trusted: ANTINUKE.trusted });
// Kira's owner and Discord's server owner: pinged and DMed.
const owners = (guild) => [...new Set([OWNER_ID, guild?.ownerId].filter(Boolean))];
const mayRestore = (userId, guild) => kit.exempt(userId, { ...exemptOpts(guild), kiraId: null });

export const commands = ANTINUKE.on ? [
  new SlashCommandBuilder().setName('antinuke-restore').setDescription('Give back the roles the anti-nuke took from a member (the owners only)')
    .setDefaultMemberPermissions(P.Administrator)
    .addUserOption((o) => o.setName('member').setDescription('Who').setRequired(true)),
] : [];

export const handlers = {
  async 'antinuke-restore'(i) {
    if (!mayRestore(i.user.id, i.guild)) return i.reply(ephemeral("Only Kira's owner, the server owner or a trusted admin can do this."));
    const user = i.options.getUser('member');
    const rec = state.antinuke.contained[user.id];
    track.clear(user.id);
    if (!rec) return i.reply(ephemeral(`The anti-nuke took nothing from ${user.tag}.`));
    const m = await i.guild.members.fetch(user.id).catch(() => null);
    if (!m) return i.reply(ephemeral("They're not in the server: their roles stay recorded until they are."));
    const give = rec.roles.filter((id) => i.guild.roles.cache.has(id) && !m.roles.cache.has(id));
    if (give.length) await m.roles.add(give, `anti-nuke: restored by ${i.user.tag}`);
    if (m.communicationDisabledUntilTimestamp > Date.now()) {
      expect(m.id, 'untimeout', { by: i.user.id, reason: 'anti-nuke: restored' });
      await m.timeout(null, `anti-nuke: restored by ${i.user.tag}`).catch(() => {});
    }
    delete state.antinuke.contained[user.id];
    save();
    await modlog('🛡️ Anti-nuke: restored', `<@${user.id}> got ${give.length} role(s) back, by <@${i.user.id}>.`, 0x2ecc71);
    return i.reply(ephemeral(`Gave ${give.length} role(s) back to ${user.tag}.`));
  },
};

// One action by `actorId` (from the audit log, or from Kira's own /ban and /kick, where the audit log names Kira).
export async function note(guild, actorId, ev, now = Date.now()) {
  if (!ANTINUKE.on || !ev || guild?.id !== GUILD_ID) return;
  if (kit.exempt(actorId, exemptOpts(guild))) return;
  const r = track.hit(actorId, ev, now);
  if (ev.kind === 'bot') {
    await alert(`🤖 <@${actorId}> added a bot: ${ev.what}. Only someone with Manage Server can: check it was meant.`, guild);
    return;
  }
  if (r.tripped) await contain(guild, actorId, kit.reasonFor(ev.kind, r.total, opts), r.recent);
}

// From Kira's /ban and /kick: the mod who asked, and the member.
export const noteModAction = (guild, actorId, action, targetId) =>
  note(guild, actorId, kit.classify({ action: action === 'ban' ? AuditLogEvent.MemberBanAdd : AuditLogEvent.MemberKick, targetId }, { youngDays: ANTINUKE.youngDays })).catch((e) => console.error('anti-nuke', e.message));

async function contain(guild, actorId, reason, recent) {
  if (busy.has(actorId)) return;
  busy.add(actorId);
  const outcome = { taken: [], timeout: false, kicked: false, failed: [] };
  let isBot = false;
  try {
    const m = await guild.members.fetch(actorId).catch(() => null);
    if (!m) outcome.failed.push('they are no longer in the server');
    else {
      isBot = m.user.bot;
      const { take } = kit.rolesToTake([...m.roles.cache.values()].map((r) => ({ id: r.id, managed: r.managed, editable: r.editable })), { everyone: guild.id });
      if (take.length) {
        try {
          await m.roles.remove(take, `anti-nuke: ${reason}`);
          outcome.taken = take;
          const old = state.antinuke.contained[actorId]?.roles ?? [];
          state.antinuke.contained[actorId] = { roles: [...new Set([...old, ...take])], at: Date.now(), reason };
          save();
        } catch (e) { outcome.failed.push(`take their roles (${e.message})`); }
      }
      const above = [...m.roles.cache.values()].filter((r) => r.id !== guild.id && !r.managed && !r.editable);
      if (above.length) outcome.failed.push(`take ${above.map((r) => r.name).join(', ')} (above Kira's role)`);
      if (isBot) {
        try { expect(m.id, 'kick', { by: KIRA, reason: `anti-nuke: ${reason}`, noDm: true }); await m.kick(`anti-nuke: ${reason}`); outcome.kicked = true; } catch (e) { outcome.failed.push(`kick the bot (${e.message})`); }
      } else {
        try { expect(m.id, 'timeout', { by: KIRA, reason: `anti-nuke: ${reason}` }); await m.timeout(ANTINUKE.timeoutMs, `anti-nuke: ${reason}`); outcome.timeout = true; } catch (e) { outcome.failed.push(`time them out (${e.message})`); }
      }
    }
  } finally {
    busy.delete(actorId);
  }
  const text = kit.alertText({ actorId, isBot, reason, recent, outcome, ownerIds: owners(guild), modPing: modPing() });
  await alert(text, guild);
  for (const id of owners(guild)) {
    const owner = await client.users.fetch(id).catch(() => null);
    await owner?.send({ content: text, allowedMentions: { parse: [] } }).catch(() => {});
  }
}

async function alert(content, guild) {
  console.log('anti-nuke:', content.split('\n')[0]);
  await channel('modlog')?.send({ content, allowedMentions: { users: owners(guild), roles: modRoleIds() } }).catch((e) => console.error('anti-nuke alert', e.message));
}

// At start: staff-like roles above Kira's highest role, which she couldn't take from a wrecker.
async function checkPosition() {
  const guild = client.guilds.cache.get(GUILD_ID);
  const me = guild?.members.me ?? await guild?.members.fetchMe().catch(() => null);
  if (!me) return;
  const roles = [...guild.roles.cache.values()].map((r) => ({ name: r.name, position: r.position, permissions: r.permissions.bitfield, managed: r.managed }));
  const above = kit.rolesAboveKira(roles, { kiraPosition: me.roles.highest.position, power: kit.POWER });
  if (above.length) await modlog('🛡️ Anti-nuke: Kira\'s role is too low', `Kira can't take these roles from someone who wrecks the server: ${above.join(', ')}. Move Kira's role above them (Server Settings → Roles).`, 0xffb020);
}

export function setup() {
  if (!ANTINUKE.on) return;
  client.on('guildAuditLogEntryCreate', (entry, guild) => {
    if (guild.id !== GUILD_ID) return;
    const ev = kit.classify(entry, { youngDays: ANTINUKE.youngDays, dangerous: DANGEROUS });
    if (ev) note(guild, entry.executorId, ev).catch((e) => console.error('anti-nuke', e));
  });
  const whenReady = (fn) => (client.isReady() ? fn() : setTimeout(() => whenReady(fn), 5_000));
  whenReady(() => checkPosition().catch((e) => console.error('anti-nuke position', e.message)));
}

export const _test = { reset: () => { track = kit.tracker(opts); busy.clear(); } };
