// Moderation: automatic filters (on top of Discord's AutoMod), the AI check in every language, logs, raid mode, invite
// tracking, member reports, and the mods' commands.
import {
  SlashCommandBuilder, ContextMenuCommandBuilder, ApplicationCommandType, PermissionFlagsBits as P,
  MessageFlags, GuildVerificationLevel, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle,
} from 'discord.js';
import { GUILD_ID, OWNER_ID, MOD, LAYOUT, AI, RULES, isRetiredChannel, channelBinding } from '../config.js';
import { client, state, save, channel, canReviewChannel, isStaff, isSeniorStaff, modPing, modRoleIds, clip, ago, modlog, parseDuration, human, quietDeletes } from '../core.js';
import { linkify } from '../texts.js';
import * as kiraAi from './ai.js';
import * as batch from './batchmod.js';
import { honeypotExempt, honeypotAction, makeHandled, honeypotLog } from '../honeypot-kit.js';
import { spamVerdict, warnFirst } from '../spam-kit.js';
import { expect, banNotice } from './modcases.js';
import { KIRA } from '../modcase-kit.js';
import * as antinuke from './antinuke.js';

const URL_RE = /(https?:\/\/|www\.|discord\.gg\/)\S+/i;
const URLS = new RegExp(URL_RE.source, 'gi');
const recent = new Map(); // userId → [{ id, channelId, at, content }]
const youngJoins = [];    // timestamps of recent joins by young accounts, for raid detection
const traffic = new Map(); // channelId → messages in the current minute
const joinQueue = [];      // join / leave lines waiting to be logged together
state.spamStrikes ??= {};  // userId → timestamps of automatic spam timeouts
state.spamWarned ??= {};   // userId → time of the last copy-paste warning (src/spam-kit.js warnFirst)
state.aiRemovals ??= {};   // userId → timestamps of messages the AI check removed
state.automodUndo ??= {};  // undo id → what an automatic action did, so a mod can undo it from #mod-log
const invites = new Map(); // code → uses

// ── Commands ────────────────────────────────────────────────────────────────

const member = (o) => o.setName('member').setDescription('Who').setRequired(true);
const reason = (o, required = false) => o.setName('reason').setDescription('Why (they get it in a DM)').setRequired(required).setMaxLength(500);

export const commands = [
  new SlashCommandBuilder().setName('report-member').setDescription('Report a member to the mods (only the mods see it)')
    .addUserOption(member).addStringOption((o) => o.setName('reason').setDescription('What happened').setRequired(true).setMaxLength(1000)),
  new ContextMenuCommandBuilder().setName('Report to mods').setType(ApplicationCommandType.Message),
  new SlashCommandBuilder().setName('warn').setDescription(`Warn a member (${MOD.warnLimit} warnings in ${MOD.warnWindowDays} days = 1 h timeout)`)
    .setDefaultMemberPermissions(P.ModerateMembers).addUserOption(member).addStringOption((o) => reason(o, true)),
  new SlashCommandBuilder().setName('warnings').setDescription("A member's warnings").setDefaultMemberPermissions(P.ModerateMembers).addUserOption(member),
  new SlashCommandBuilder().setName('clearwarnings').setDescription("Clear a member's warnings").setDefaultMemberPermissions(P.ModerateMembers).addUserOption(member),
  new SlashCommandBuilder().setName('timeout').setDescription('Time a member out')
    .setDefaultMemberPermissions(P.ModerateMembers).addUserOption(member)
    .addStringOption((o) => o.setName('duration').setDescription('e.g. 10m, 2h, 1d (max 28d)').setRequired(true)).addStringOption(reason),
  new SlashCommandBuilder().setName('untimeout').setDescription('End a timeout').setDefaultMemberPermissions(P.ModerateMembers).addUserOption(member),
  new SlashCommandBuilder().setName('kick').setDescription('Kick a member').setDefaultMemberPermissions(P.KickMembers).addUserOption(member).addStringOption(reason),
  new SlashCommandBuilder().setName('ban').setDescription('Ban: only CSAM, raids, scams, bots, DM abuse. Anything else: /quarantine').setDefaultMemberPermissions(P.BanMembers).addUserOption(member).addStringOption(reason)
    .addIntegerOption((o) => o.setName('delete_days').setDescription('Delete their messages from the last N days (0-7)').setMinValue(0).setMaxValue(7)),
  new SlashCommandBuilder().setName('unban').setDescription('Unban a user by ID').setDefaultMemberPermissions(P.BanMembers)
    .addStringOption((o) => o.setName('user_id').setDescription('Their user ID').setRequired(true)),
  new SlashCommandBuilder().setName('purge').setDescription('Delete recent messages in this channel').setDefaultMemberPermissions(P.ManageMessages)
    .addIntegerOption((o) => o.setName('count').setDescription('How many (1-100)').setRequired(true).setMinValue(1).setMaxValue(100))
    .addUserOption((o) => o.setName('member').setDescription("Only this member's messages")),
  new SlashCommandBuilder().setName('slowmode').setDescription('Set slowmode in this channel').setDefaultMemberPermissions(P.ManageChannels)
    .addIntegerOption((o) => o.setName('seconds').setDescription('0 to turn it off, up to 21600').setRequired(true).setMinValue(0).setMaxValue(21600)),
  new SlashCommandBuilder().setName('lock').setDescription('Stop everyone from writing in this channel').setDefaultMemberPermissions(P.ManageChannels).addStringOption(reason),
  new SlashCommandBuilder().setName('unlock').setDescription('Let everyone write in this channel again').setDefaultMemberPermissions(P.ManageChannels),
  new SlashCommandBuilder().setName('raidmode').setDescription('Raid mode: the highest verification level for newcomers').setDefaultMemberPermissions(P.ManageGuild)
    .addBooleanOption((o) => o.setName('on').setDescription('On or off').setRequired(true)),
];

const ephemeral = (content) => ({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
const activeWarnings = (id) => (state.warnings[id] ?? []).filter((w) => w.at >= Date.now() - MOD.warnWindowDays * 86_400_000);

async function target(i) {
  const user = i.options.getUser('member');
  const m = await i.guild.members.fetch(user.id).catch(() => null);
  if (!m) { await i.reply(ephemeral("They're not in the server.")); return null; }
  if (m.id === i.user.id) { await i.reply(ephemeral("That's you.")); return null; }
  if (isStaff(m) || user.bot || m.roles.highest.position >= i.member.roles.highest.position) { await i.reply(ephemeral("You can't do that to staff, bots, or someone above you.")); return null; }
  return m;
}
const dm = (user, text) => user.send(text).catch(() => {});
// The handler's own check (the command's default permission is only Discord's first filter, which a server can change):
// the member's own Discord permission for what Kira does for them, and for `senior`, not a junior-only moderator
// (src/mod-tiers-kit.js). Kira being Administrator never stands in for it. → true when refused (the reply is sent).
async function refused(i, flag, { senior = false } = {}) {
  if (i.memberPermissions?.has(flag) && (!senior || isSeniorStaff(i.member))) return false;
  await i.reply(ephemeral(senior ? 'Only a Senior Mod, the Chief of Mods or the Horizon Team can do this.' : "You don't have the permission for this."));
  return true;
}

async function report(i, about, text, message) {
  const embed = new EmbedBuilder().setColor(0xff4d4d).setTitle('🚩 Report')
    .setDescription(`From <@${i.user.id}> about <@${about.id}> (${about.tag})\n\n${clip(text, 1500)}`)
    .setTimestamp();
  if (message) embed.addFields({ name: 'Message', value: `${clip(message.content, 900)}\n[jump](${message.url})` });
  await channel('reports')?.send({ content: modPing() || undefined, embeds: [embed], allowedMentions: { roles: modRoleIds() } });
  return i.reply(ephemeral('Sent to the mods. Thanks. Only they see it.'));
}

export const handlers = {
  'report-member': (i) => report(i, i.options.getUser('member'), i.options.getString('reason')),
  'Report to mods': (i) => report(i, i.targetMessage.author, 'Reported this message.', i.targetMessage),

  async warn(i) {
    if (await refused(i, P.ModerateMembers)) return;
    const m = await target(i); if (!m) return;
    const why = i.options.getString('reason');
    (state.warnings[m.id] ??= []).push({ at: Date.now(), by: i.user.id, reason: why });
    save();
    const count = activeWarnings(m.id).length;
    await dm(m.user, `⚠️ You've been warned in **${i.guild.name}**: ${why}\nThat's ${count} in the last ${MOD.warnWindowDays} days; at ${MOD.warnLimit} you get a 1-hour timeout.`);
    let extra = '';
    if (count >= MOD.warnLimit) {
      expect(m.id, 'timeout', { by: KIRA, reason: `${count} warnings in ${MOD.warnWindowDays} days (the last by ${i.user.tag}: ${why})` });
      await m.timeout(MOD.warnTimeoutMs, `${count} warnings`).catch(console.error); extra = ' → **1 h timeout** (a case in #mod-actions)';
    }
    await modlog('⚠️ Warning', `<@${m.id}> (${m.user.tag}) by <@${i.user.id}>: ${why}\n${count}/${MOD.warnLimit} in ${MOD.warnWindowDays} days${extra}`, 0xffb020, [], 'modactions');
    return i.reply(ephemeral(`Warned <@${m.id}> (${count}/${MOD.warnLimit})${extra}.`));
  },
  async warnings(i) {
    const user = i.options.getUser('member');
    const all = state.warnings[user.id] ?? [];
    const text = all.length ? all.map((w) => `<t:${Math.floor(w.at / 1000)}:d> by <@${w.by}>: ${w.reason}`).join('\n') : 'No warnings.';
    return i.reply(ephemeral(`**${user.tag}**: ${activeWarnings(user.id).length} active\n${clip(text, 1800)}`));
  },
  async clearwarnings(i) {
    if (await refused(i, P.ModerateMembers)) return;
    const user = i.options.getUser('member');
    delete state.warnings[user.id]; save();
    await modlog('🧹 Warnings cleared', `<@${user.id}> by <@${i.user.id}>`);
    return i.reply(ephemeral(`Cleared ${user.tag}'s warnings.`));
  },
  async timeout(i) {
    if (await refused(i, P.ModerateMembers)) return;
    const m = await target(i); if (!m) return;
    const ms = parseDuration(i.options.getString('duration'));
    if (!ms || ms > 28 * 864e5) return i.reply(ephemeral('Give a duration like 10m, 2h or 3d (28 days at most).'));
    const why = i.options.getString('reason') ?? null;
    expect(m.id, 'timeout', { by: i.user.id, reason: why }); // the case (and the DM with the appeal button) follows from the audit log
    await m.timeout(ms, `${i.user.tag}: ${why ?? 'no reason given'}`);
    return i.reply(ephemeral(`Timed out <@${m.id}> for ${human(ms)}: the case is in #mod-actions; add evidence there.`));
  },
  async untimeout(i) {
    if (await refused(i, P.ModerateMembers)) return;
    const m = await i.guild.members.fetch(i.options.getUser('member').id).catch(() => null);
    if (!m) return i.reply(ephemeral("They're not in the server."));
    expect(m.id, 'untimeout', { by: i.user.id, reason: 'ended by a mod' });
    await m.timeout(null, `by ${i.user.tag}`);
    return i.reply(ephemeral(`Timeout ended for <@${m.id}>.`));
  },
  async kick(i) {
    if (await refused(i, P.KickMembers, { senior: true })) return;
    const m = await target(i); if (!m) return;
    const why = i.options.getString('reason') ?? 'no reason given';
    await dm(m.user, `👢 You've been kicked from **${i.guild.name}**: ${why}`);
    expect(m.id, 'kick', { by: i.user.id, reason: why, noDm: true });
    await m.kick(`${i.user.tag}: ${why}`);
    antinuke.noteModAction(i.guild, i.user.id, 'kick', m.id);
    return i.reply(ephemeral(`Kicked ${m.user.tag}.`));
  },
  async ban(i) {
    if (await refused(i, P.BanMembers, { senior: true })) return;
    const m = await target(i); if (!m) return;
    const why = i.options.getString('reason') ?? 'no reason given';
    await banNotice(m.user, why); // before the ban: afterwards Kira can't reach them (the DM has the appeal link)
    expect(m.id, 'ban', { by: i.user.id, reason: why, noDm: true });
    await m.ban({ reason: `${i.user.tag}: ${why}`, deleteMessageSeconds: (i.options.getInteger('delete_days') ?? 0) * 86400 });
    antinuke.noteModAction(i.guild, i.user.id, 'ban', m.id);
    return i.reply(ephemeral(`Banned ${m.user.tag}.`));
  },
  async unban(i) {
    if (await refused(i, P.BanMembers, { senior: true })) return;
    const id = i.options.getString('user_id').replace(/\D/g, '');
    expect(id, 'unban', { by: i.user.id, reason: 'unbanned by a mod' });
    await i.guild.bans.remove(id, `by ${i.user.tag}`).catch(() => null);
    return i.reply(ephemeral(`Unbanned ${id} (if they were banned).`));
  },
  async purge(i) {
    if (await refused(i, P.ManageMessages)) return;
    if (isRetiredChannel(i.channel)) return i.reply(ephemeral('This channel is outside chat cleanup.'));
    const count = i.options.getInteger('count');
    const only = i.options.getUser('member');
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    let msgs = await i.channel.messages.fetch({ limit: only ? 100 : count });
    if (only) msgs = msgs.filter((m) => m.author.id === only.id).first(count);
    const deleted = await i.channel.bulkDelete(msgs, true);
    await modlog('🗑️ Purge', `${deleted.size} messages in <#${i.channel.id}> by <@${i.user.id}>${only ? ` (only <@${only.id}>)` : ''}`);
    return i.editReply(`Deleted ${deleted.size} messages (Discord can't bulk-delete messages older than 14 days).`);
  },
  async slowmode(i) {
    if (await refused(i, P.ManageChannels, { senior: true })) return;
    const s = i.options.getInteger('seconds');
    await i.channel.setRateLimitPerUser(s, `by ${i.user.tag}`);
    return i.reply(ephemeral(s ? `Slowmode: ${s} s.` : 'Slowmode off.'));
  },
  async lock(i) {
    if (await refused(i, P.ManageChannels, { senior: true })) return;
    await i.channel.permissionOverwrites.edit(i.guild.roles.everyone, { SendMessages: false, SendMessagesInThreads: false }, { reason: `lock by ${i.user.tag}` });
    await i.channel.send(`🔒 Channel locked by the mods${i.options.getString('reason') ? `: ${i.options.getString('reason')}` : '.'}`);
    await modlog('🔒 Locked', `<#${i.channel.id}> by <@${i.user.id}>`);
    return i.reply(ephemeral('Locked. `/unlock` to open it again.'));
  },
  async unlock(i) {
    if (await refused(i, P.ManageChannels, { senior: true })) return;
    await i.channel.permissionOverwrites.edit(i.guild.roles.everyone, { SendMessages: null, SendMessagesInThreads: null }, { reason: `unlock by ${i.user.tag}` });
    await i.channel.send('🔓 Channel unlocked.');
    await modlog('🔓 Unlocked', `<#${i.channel.id}> by <@${i.user.id}>`);
    return i.reply(ephemeral('Unlocked.'));
  },
  async raidmode(i) {
    if (await refused(i, P.ManageGuild, { senior: true })) return;
    const on = i.options.getBoolean('on');
    await setRaidMode(i.guild, on, `by ${i.user.tag}`);
    return i.reply(ephemeral(on ? 'Raid mode on for an hour: a verified phone number to talk, DMs between members paused.' : 'Raid mode off.'));
  },
};

// Raid mode: a verified phone number to talk, and DMs between members paused, for an hour (renewed while it lasts).
async function setRaidMode(guild, on, why) {
  await guild.setVerificationLevel(on ? GuildVerificationLevel.VeryHigh : GuildVerificationLevel.High, `raid mode ${on ? 'on' : 'off'} (${why})`);
  const until = on ? new Date(Date.now() + MOD.raidHoldMs).toISOString() : null;
  await client.rest.put(`/guilds/${guild.id}/incident-actions`, { body: { dms_disabled_until: until, invites_disabled_until: null } }).catch((e) => console.error('incident actions', e.message));
  state.raidmode = on ? Date.now() + MOD.raidHoldMs : false; save();
  await modlog(on ? '🚨 Raid mode ON' : 'Raid mode off', `${why}. Verification: ${on ? 'very high (verified phone), DMs between members paused. Off by itself after an hour of calm, or `/raidmode on:false`.' : 'back to high.'}`, on ? 0xff0000 : 0x2ecc71);
}

// Automatic spam timeouts get longer when it happens again within a day.
async function spamTimeout(m, why, meta = {}) {
  const day = Date.now() - 864e5;
  const strikes = (state.spamStrikes[m.id] ?? []).filter((t) => t > day);
  strikes.push(Date.now());
  state.spamStrikes[m.id] = strikes; save();
  const ms = MOD.spamTimeoutsMs[Math.min(strikes.length, MOD.spamTimeoutsMs.length) - 1];
  expect(m.id, 'timeout', { by: KIRA, reason: `${why} (strike ${strikes.length} today)`, ...meta });
  await m.timeout(ms, `Kira: ${why} (strike ${strikes.length})`).catch(console.error);
  return { ms, strike: strikes.length };
}

// ── Undo: every automatic action in #mod-log carries an "Undo" button ──────────
// Ludovic 2026-10-31: keep the automod, but let a human undo what it did in one click. Undo lifts the timeout, takes
// the strike back, and reposts the deleted messages in their channel ("restored by a mod"). Kept for UNDO_DAYS.
const UNDO_DAYS = 7;
const UNDO_PREFIX = 'automod-undo:';

// Records an action and returns the button row for its #mod-log entry.
export function undoable({ user, tag, messages = [], timeout = false, strike = null }) {
  const cutoff = Date.now() - UNDO_DAYS * 864e5;
  for (const [k, v] of Object.entries(state.automodUndo)) if (v.at < cutoff) delete state.automodUndo[k];
  const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  state.automodUndo[id] = {
    at: Date.now(), user, tag, timeout, strike,
    messages: messages.filter((x) => x.content?.trim()).map((x) => ({ channelId: x.channelId, content: x.content.slice(0, 1800) })),
  };
  save();
  return [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(UNDO_PREFIX + id).setStyle(ButtonStyle.Secondary).setEmoji('↩️').setLabel('Undo'))];
}

export async function undo(i) {
  if (!isStaff(i.member)) return i.reply(ephemeral('Only the mods can undo an automatic action.'));
  const id = i.customId.slice(UNDO_PREFIX.length);
  const a = state.automodUndo[id];
  if (!a) return i.reply(ephemeral(`Already undone, or older than ${UNDO_DAYS} days.`));
  delete state.automodUndo[id];
  const done = [];
  if (a.timeout) {
    const m = await i.guild.members.fetch(a.user).catch(() => null);
    if (m) { await m.timeout(null, `automod undone by ${i.user.tag}`).catch(console.error); done.push('timeout lifted'); }
  }
  if (a.strike && state[a.strike]?.[a.user]?.length) { state[a.strike][a.user].pop(); done.push('strike taken back'); }
  save();
  let restored = 0;
  for (const x of a.messages) {
    const ch = client.channels.cache.get(x.channelId);
    const ok = await ch?.send({ content: `↩️ Restored by a mod: <@${a.user}> wrote:\n${x.content}`, allowedMentions: { parse: [] } }).catch(() => null);
    if (ok) restored++;
  }
  if (restored) done.push(`${restored} message${restored > 1 ? 's' : ''} restored`);
  const what = done.join(', ') || 'nothing left to undo';
  await i.update({ components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(UNDO_PREFIX + 'done').setStyle(ButtonStyle.Secondary).setEmoji('↩️').setLabel(`Undone by ${i.user.username}`).setDisabled(true))] }).catch(console.error);
  await modlog('↩️ Automod undone', `<@${a.user}> (${a.tag ?? a.user}) by <@${i.user.id}>: ${what}.`, 0x2ecc71);
  return null;
}

async function remove(msg, note, log, { strike = null, parentId = msg.channel?.parentId } = {}) {
  await msg.delete().catch(() => {});
  if (!canReviewChannel(msg.channelId, parentId)) return true;
  if (note) {
    const n = await msg.channel.send({ content: `<@${msg.author.id}> ${note}`, allowedMentions: { users: [msg.author.id] } }).catch(() => null);
    if (n) setTimeout(() => { if (canReviewChannel(msg.channelId, parentId)) n.delete().catch(() => {}); }, 12_000).unref?.();
  }
  // Dangerous files are never restored; every other removal can be undone from #mod-log.
  const row = log && !msg.attachments.size ? undoable({ user: msg.author.id, tag: msg.author.tag, messages: [msg], strike }) : [];
  if (log) await modlog(log, `<@${msg.author.id}> (${msg.author.tag}) in <#${msg.channel.id}>:\n${clip(msg.content)}${msg.attachments.size ? `\n📎 ${msg.attachments.map((a) => a.name).join(', ')}` : ''}`, 0xffb020, [], 'modlog', row);
  return true;
}

// ── Automatic filters ──────────────────────────────────────────────────────

// ── Honeypot ────────────────────────────────────────────────────────────────
// Whoever posts in the honeypot channel is soft-banned: banned with the last day of their messages deleted, then
// unbanned at once so a real person can rejoin. Staff, bots and Ludovic only have their message deleted.

const honeypotHandled = makeHandled(MOD.honeypotWindowMs);
const BAN_HINT = 'Kira needs the Ban Members permission and a role above theirs';

async function softBan(msg) {
  const guild = msg.guild, user = msg.author;
  const why = 'Kira: honeypot (posted in the do-not-post channel)';
  const info = { userId: user.id, tag: user.tag, createdTimestamp: user.createdTimestamp, content: msg.content, clipText: clip };
  let outcome = 'ok';
  // A soft-ban keeps its own honeypot line: not a case (the unban follows at once).
  expect(user.id, 'ban', { skip: true });
  expect(user.id, 'unban', { skip: true });
  try {
    await guild.members.ban(user.id, { deleteMessageSeconds: MOD.honeypotDeleteSeconds, reason: why });
  } catch (e) {
    outcome = { title: 'soft-ban failed', detail: `The ban failed (${e.message}). ${BAN_HINT}. I deleted the message only.` };
    await msg.delete().catch(() => {});
  }
  if (outcome === 'ok') {
    // The ban took: unbanned right away (one retry), or a real person stays out.
    let err = await guild.bans.remove(user.id, why).then(() => null, (e) => e);
    if (err) err = await new Promise((r) => setTimeout(r, 1500)).then(() => guild.bans.remove(user.id, why)).then(() => null, (e) => e);
    if (err) outcome = { title: 'STILL BANNED, unban needed', detail: `The ban worked but the unban failed (${err.message}). Use /unban ${user.id}.` };
  }
  const line = honeypotLog({ ...info, outcome });
  await modlog(line.title, line.description, line.failed ? 0xff4d4d : 0xffb020);
}

// Returns true when the message was in the honeypot (nothing else should read it).
async function honeypot(msg) {
  if (!MOD.honeypot || !state.channels?.honeypot || msg.channelId !== state.channels.honeypot) return false; // nearly every message
  const m = msg.member;
  const exempt = honeypotExempt({
    isBot: !!msg.author?.bot, isStaff: isStaff(m), userId: msg.author?.id, ownerId: OWNER_ID,
    roleIds: m?.roles?.cache ? [...m.roles.cache.keys()] : [], exemptRoleIds: [...modRoleIds(), state.roles?.team, state.roles?.owner],
  });
  const action = honeypotAction({
    enabled: MOD.honeypot, channelId: msg.channelId, honeypotId: state.channels?.honeypot, exempt,
    handled: honeypotHandled.has(msg.author.id),
  });
  if (action === 'ignore') return false;
  if (action === 'delete' || action === 'drop') {
    quietDeletes.add(msg.id); // no "message deleted" line for it in #mod-log
    await msg.delete().catch(() => quietDeletes.delete(msg.id));
    return true;
  }
  if (!honeypotHandled.claim(msg.author.id)) { // another message of the burst got here first
    quietDeletes.add(msg.id);
    await msg.delete().catch(() => quietDeletes.delete(msg.id));
    return true;
  }
  await softBan(msg);
  return true;
}

async function moderate(msg) {
  if (await honeypot(msg)) return true;
  const m = msg.member;
  if (!m || isStaff(m)) return;

  traffic.set(msg.channelId, (traffic.get(msg.channelId) ?? 0) + 1);

  // Executables and scripts: the classic malware drop.
  if (msg.attachments.some((a) => MOD.dangerousFiles.test(a.name ?? ''))) {
    return remove(msg, "executables and scripts can't be posted here (rule 4). Share code as text or a repo link.", '☣️ Dangerous file removed');
  }
  // Brand-new accounts can't post links: that's how most scams arrive.
  if (URL_RE.test(msg.content) && Date.now() - msg.author.createdTimestamp < MOD.newAccountDays * 86_400_000) {
    return remove(msg, `accounts younger than ${MOD.newAccountDays} days can't post links yet (rule 4).`, '🔗 Link from a new account');
  }
  // A wall of links.
  const links = (msg.content.match(URLS) ?? []).length;
  if (links > MOD.linkMax) return remove(msg, `${MOD.linkMax} links per message at most (rule 2).`, '🔗 Too many links');
  // Shouting: a long message almost all in capitals.
  const letters = msg.content.replace(/[^a-zA-Z]/g, '');
  if (letters.length >= MOD.capsMin && letters.replace(/[^A-Z]/g, '').length / letters.length >= MOD.capsRatio) {
    return remove(msg, 'no need to shout 🙂 (all-caps messages are removed).', '📢 All-caps message removed');
  }
  // A wall of emojis.
  const emojis = (msg.content.match(/<a?:\w+:\d+>|\p{Extended_Pictographic}/gu) ?? []).length;
  if (emojis > MOD.emojiMax) return remove(msg, `too many emojis in one message (${MOD.emojiMax} at most).`, '😵 Emoji wall removed');

  // Floods, copy-pasted messages and link floods.
  const now = Date.now();
  const list = (recent.get(msg.author.id) ?? []).filter((x) => now - x.at < Math.max(MOD.floodWindowMs, MOD.repeatWindowMs, MOD.linkWindowMs));
  list.push({ id: msg.id, channelId: msg.channel.id, at: now, content: msg.content.trim().toLowerCase(), links });
  recent.set(msg.author.id, list);
  const [why, offending] = spamVerdict(list, now, MOD);
  if (!why) { queueAi(msg); return false; }
  recent.delete(msg.author.id);
  if (warnFirst(offending, { accountAgeMs: now - msg.author.createdTimestamp, warnedToday: now - (state.spamWarned[m.id] ?? 0) < 864e5 }, MOD)) {
    // The first time today: delete only the repeated copies (a fast typist's different lines stay), warn. No timeout,
    // no strike.
    state.spamWarned[m.id] = now; save();
    const seen = new Set();
    const copies = offending.filter((x) => seen.has(x.content) || !seen.add(x.content));
    for (const x of copies) { dropAi(x.id); batch.drop(x.id); await client.channels.cache.get(x.channelId)?.messages.delete(x.id).catch(() => {}); }
    await msg.channel.send({ content: `<@${msg.author.id}> please don't ${copies.length ? 'repeat messages' : 'flood the chat'} (${why}): next time today it's a timeout.`, allowedMentions: { parse: [] } });
    await modlog('⚠️ Spam warning', `<@${msg.author.id}> (${msg.author.tag}) in <#${msg.channel.id}>: ${why}. Warned, ${copies.length} copies deleted, no timeout (first time today).`, 0xf1c40f);
    return true;
  }
  for (const x of offending) { dropAi(x.id); batch.drop(x.id); } // deleted below: not worth reading
  for (const x of offending) await client.channels.cache.get(x.channelId)?.messages.delete(x.id).catch(() => {});
  // One case in #mod-actions: the deleted messages are its evidence, its Undo button lifts it all.
  const row = undoable({ user: msg.author.id, tag: msg.author.tag, messages: offending, timeout: true, strike: 'spamStrikes' });
  const evidence = { text: `${offending.length} messages deleted in <#${msg.channel.id}>:\n${offending.slice(-3).map((x) => `> ${clip(x.content, 200)}`).join('\n')}` };
  const { ms } = await spamTimeout(m, `spam (${why})`, { evidence, components: () => row });
  await msg.channel.send({ content: `<@${msg.author.id}> timed out for ${human(ms)}: spam (${why}).`, allowedMentions: { parse: [] } });
  return true;
}

// ── The AI check, in every language ─────────────────────────────────────────
// What the filters let through in the Languages channels, in AI.modChannels (#general-chat), and non-English messages
// anywhere is read by Haiku (src/features/ai.js moderateBatch: same client and daily budget as Kira's answers), in
// batches per channel. "remove" (only clear cases: slurs, hate, threats, sexual content, doxxing, scams, targeted
// harassment) deletes the message, posts the usual short note in the member's language and logs it; from the second
// removal in a day the spam timeout ladder applies. "flag" only logs it for a mod. Nothing else is ever done on the
// model's say. Off, budget spent or API down: nothing is read, the filters above still run.

const LANG_OF = { russian: 'ru', portuguese: 'pt', spanish: 'es', french: 'fr', german: 'de', italian: 'it', dutch: 'nl', polish: 'pl', turkish: 'tr', chinese: 'zh', japanese: 'ja' };
// The language channels only: #translations and #translation-teams sit in the same category but are English.
const LANG_KEYS = (LAYOUT.find((g) => g.key === 'languages')?.channels.map((c) => c.key) ?? []).filter((k) => k in LANG_OF);
// The note under a removed message, in the member's language.
export const AI_NOTES = {
  en: (n) => `your message was removed (rule ${n}, see #rules).`,
  ru: (n) => `ваше сообщение удалено (правило ${n}, см. #rules).`,
  es: (n) => `tu mensaje fue eliminado (regla ${n}, ver #rules).`,
  pt: (n) => `sua mensagem foi removida (regra ${n}, veja #rules).`,
  fr: (n) => `ton message a été supprimé (règle ${n}, voir #rules).`,
  de: (n) => `deine Nachricht wurde entfernt (Regel ${n}, siehe #rules).`,
  it: (n) => `il tuo messaggio è stato rimosso (regola ${n}, vedi #rules).`,
  nl: (n) => `je bericht is verwijderd (regel ${n}, zie #rules).`,
  pl: (n) => `twoja wiadomość została usunięta (zasada ${n}, zobacz #rules).`,
  tr: (n) => `mesajın kaldırıldı (kural ${n}, bkz. #rules).`,
  zh: (n) => `你的消息已被删除（规则 ${n}，见 #rules）。`,
  ja: (n) => `メッセージを削除しました（ルール ${n}、#rules を参照）。`,
};

// Non-English, cheaply: mostly another script (Cyrillic, CJK, Arabic…), or Latin text with more common words of the
// server's other languages than English ones. Short messages ("ok", "lol") never count.
const OTHER_SCRIPT = /[\p{Script=Cyrillic}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Greek}\p{Script=Thai}\p{Script=Devanagari}\p{Script=Georgian}\p{Script=Armenian}]/gu;
const OTHER_WORDS = new Set(('je tu il nous vous est sont pas mais avec pour dans les des une que qui quoi oui merci bonjour salut ça '
  + 'und ich nicht ist das der ein eine mit auch aber wie danke hallo bitte '
  + 'el los las una por para pero como está estoy qué gracias hola sí también '
  + 'não você obrigado olá com uma isso muito '
  + 'jest nie się tak dzięki cześć jak czy '
  + 'bu bir ve için değil merhaba teşekkürler evet ama '
  + 'het een niet ik maar bedankt dit goed werkt ook spel niets ciao grazie sono che della perché anche questo gioco funziona molto buongiorno però').split(' '));
const ENGLISH_WORDS = new Set('the and you is are it this that what how why to of in for not but with have do does can my your we they be was on just so'.split(' '));
export function looksNonEnglish(text) {
  const s = String(text ?? '').replace(/<a?:\w+:\d+>|<[@#][!&]?\d+>|https?:\/\/\S+|`[^`]*`/g, ' ');
  const letters = (s.match(/\p{L}/gu) ?? []).length;
  if (letters < 6) return false;
  if ((s.match(OTHER_SCRIPT) ?? []).length / letters >= 0.3) return true;
  const words = s.toLowerCase().match(/\p{L}+/gu) ?? [];
  const other = words.filter((w) => OTHER_WORDS.has(w)).length;
  return other >= 2 && other > words.filter((w) => ENGLISH_WORDS.has(w)).length;
}

// Why the AI check reads this message: a LAYOUT key (a language channel, #general-chat), 'non-english', or null. Staff,
// bots and messages without letters are never read.
export function aiScope(msg, st = state) {
  if (!msg.member || isStaff(msg.member) || msg.author?.bot || msg.guildId !== GUILD_ID) return null;
  if (!/\p{L}/u.test(msg.content ?? '')) return null;
  const ids = [msg.channelId, msg.channel?.parentId].filter(Boolean);
  const key = [...LANG_KEYS, ...AI.modChannels].find((k) => ids.includes(channelBinding(st.channels, k)));
  if (key) return key;
  return looksNonEnglish(msg.content) ? 'non-english' : null;
}

const pending = new Map(); // channelId → { items: [{ msg, scope }], timer }

function queueAi(msg) {
  if (!kiraAi.modActive()) return;
  const scope = aiScope(msg);
  if (!scope) return;
  let q = pending.get(msg.channelId);
  if (!q) {
    q = { items: [], timer: setTimeout(() => flushAi(msg.channelId).catch(console.error), AI.modBatchMs) };
    q.timer.unref?.();
    pending.set(msg.channelId, q);
  }
  q.items.push({ msg, scope, parentId: msg.channel?.parentId });
  if (q.items.length >= AI.modBatchMax) flushAi(msg.channelId).catch(console.error);
}
function dropAi(id) {
  for (const q of pending.values()) q.items = q.items.filter((x) => x.msg.id !== id);
}

async function flushAi(channelId) {
  const q = pending.get(channelId);
  if (!q) return;
  pending.delete(channelId);
  clearTimeout(q.timer);
  if (!q.items.length || !canReviewChannel(channelId, q.items[0].parentId)) return;
  const r = await kiraAi.moderateBatch(q.items.map(({ msg }) => ({
    author: msg.member?.displayName ?? msg.author?.username ?? 'someone', channel: msg.channel?.name ?? 'unknown', text: msg.content,
  })));
  if (!r) return;
  for (const [i, v] of r.results.entries()) await aiAct(q.items[i], v, r).catch(console.error);
}

const ruleName = (n) => (n ? `${n}. ${RULES[n - 1]?.[0] ?? '?'}` : 'none named');

async function aiAct({ msg, scope, parentId }, v, call) {
  if (v.verdict === 'ok' || !canReviewChannel(msg.channelId, parentId)) return;
  const who = `<@${msg.author.id}> (${msg.author.tag ?? msg.author.username}) in <#${msg.channelId}>`;
  const fields = [
    { name: 'Original', value: clip(msg.content, 1000) },
    ...(v.language !== 'en' ? [{ name: 'English', value: clip(v.english, 1000) }] : []),
    { name: 'Rule', value: ruleName(v.rule), inline: true },
    { name: 'Category', value: v.category, inline: true },
    { name: 'Why (the model)', value: clip(v.reason, 300) },
    { name: 'Model', value: `${call.model}, $${call.cost.toFixed(5)} for ${call.results.length} message${call.results.length > 1 ? 's' : ''}`, inline: true },
  ];
  if (v.verdict === 'flag') {
    // The batch lane reads whole conversations and flags with buttons (src/features/batchmod.js): while it is on,
    // this one-message check no longer flags (its false piracy flags: "send shaders pls"), it only removes.
    if (batch.flagsByBatch()) return;
    return modlog('🤖 Flagged for a mod (Kira\'s AI)', `${who} · [jump](${msg.url})\nNot deleted: a mod decides.`, 0xf0932b, fields);
  }
  const lang = AI_NOTES[v.language] ? v.language : LANG_OF[scope] ?? 'en';
  batch.drop(msg.id); // removed: the batch lane won't read it again
  await remove(msg, linkify(AI_NOTES[lang](v.rule), state), undefined, { parentId });
  if (!canReviewChannel(msg.channelId, parentId)) return;
  // Repeat offenders: from the second removal in a day, the spam timeout ladder.
  const day = Date.now() - 864e5;
  const removals = [...(state.aiRemovals[msg.author.id] ?? []).filter((t) => t > day), Date.now()];
  state.aiRemovals[msg.author.id] = removals; save();
  const timedOut = removals.length >= 2 && !!msg.member;
  const extra = timedOut ? `\n${removals.length} removals today → a timeout (its case is in #mod-actions, this entry its evidence).` : '';
  const row = undoable({ user: msg.author.id, tag: msg.author.tag ?? msg.author.username, messages: [msg], timeout: timedOut, strike: 'aiRemovals' });
  const entry = await modlog('🤖 Removed by Kira\'s AI', `${who}${extra}`, 0xff4d4d, fields, 'modlog', row);
  if (timedOut) await spamTimeout(msg.member, `rule ${v.rule} (${v.category}), ${removals.length} removals today`, { evidence: entry ? { url: entry.url, label: 'the removed message' } : null });
  return entry;
}

// ── Events ──────────────────────────────────────────────────────────────────

async function cacheInvites(guild) {
  const all = await guild.invites.fetch().catch(() => null);
  if (all) { invites.clear(); for (const inv of all.values()) invites.set(inv.code, inv.uses); }
}

const baseSlowmode = new Map(LAYOUT.flatMap((g) => g.channels).filter((c) => c.type === 'text').map((c) => [c.key, c.slowmode ?? 0]));
const calm = new Map(); // channelId → minutes in a row under the threshold

async function everyMinute() {
  const guild = client.guilds.cache.get(GUILD_ID);
  if (!guild) return;
  // Join and leave logs, grouped (with 10,000 people arriving, one message per join would bury the log).
  while (joinQueue.length) {
    const batch = joinQueue.splice(0, 30);
    await modlog(`👥 ${batch.length} joins / leaves`, batch.join('\n').slice(0, 4000), 0x2ecc71, [], 'joinleave');
  }
  // Raid mode ends by itself after an hour of calm.
  if (state.raidmode && Date.now() > state.raidmode) await setRaidMode(guild, false, 'an hour without a raid');
  // Automatic slowmode on channels too fast to read (off while MOD.autoSlowmode is empty).
  for (const [key, base] of MOD.autoSlowmode.length ? baseSlowmode : []) {
    const ch = guild.channels.cache.get(state.channels[key]);
    if (!ch) continue;
    const rate = traffic.get(ch.id) ?? 0;
    const want = MOD.autoSlowmode.find(([perMin]) => rate >= perMin)?.[1] ?? 0;
    if (want > Math.max(base, ch.rateLimitPerUser)) {
      await ch.setRateLimitPerUser(want, `Kira: ${rate} messages a minute`).catch(() => {});
      calm.set(ch.id, 0);
      await modlog('🐢 Auto slowmode', `<#${ch.id}>: ${rate} messages a minute → ${want} s`, 0x5aa9ff);
    } else if (ch.rateLimitPerUser > base && rate < MOD.autoSlowmode.at(-1)[0] / 2) {
      calm.set(ch.id, (calm.get(ch.id) ?? 0) + 1);
      if (calm.get(ch.id) >= 5) { await ch.setRateLimitPerUser(base, 'Kira: calm again').catch(() => {}); calm.delete(ch.id); }
    }
  }
  traffic.clear();
}

export function setup() {
  client.on('interactionCreate', (i) => { if (i.isButton?.() && i.guildId === GUILD_ID && i.customId.startsWith(UNDO_PREFIX)) undo(i).catch(console.error); });
  client.once('clientReady', async () => cacheInvites(await client.guilds.fetch(GUILD_ID)));
  setInterval(() => everyMinute().catch(console.error), MOD.joinBatchMs);
  client.on('inviteCreate', (inv) => invites.set(inv.code, inv.uses ?? 0));
  client.on('inviteDelete', (inv) => invites.delete(inv.code));

  client.on('guildMemberAdd', async (m) => {
    if (m.guild.id !== GUILD_ID) return;
    // Which invite did they use?
    let via = '';
    const now = await m.guild.invites.fetch().catch(() => null);
    if (now) {
      const used = now.find((inv) => (invites.get(inv.code) ?? 0) < inv.uses);
      if (used) via = `, via discord.gg/${used.code}${used.inviter ? ` (by ${used.inviter.tag})` : ''}`;
      for (const inv of now.values()) invites.set(inv.code, inv.uses);
    }
    // #join-leave keeps the details mods look for (bunchy7s, 2026-11-01): id, account age (⚠️ under 7 days), avatar, invite.
    const young = Date.now() - m.user.createdTimestamp < 7 * 86_400_000;
    joinQueue.push(`📥 <@${m.id}> (${m.user.tag}) \`${m.id}\`, account ${ago(m.user.createdTimestamp)} old${young ? ' ⚠️ under 7 days' : ''} · [avatar](${m.user.displayAvatarURL({ size: 256 })})${via}`);
    // Raid: a burst of brand-new accounts (a busy evening of real people doesn't trigger it).
    if (Date.now() - m.user.createdTimestamp < MOD.raidYoungDays * 864e5) {
      youngJoins.push(Date.now());
      while (youngJoins.length && Date.now() - youngJoins[0] > MOD.raidWindowMs) youngJoins.shift();
      if (youngJoins.length >= MOD.raidJoins) {
        if (!state.raidmode) await setRaidMode(m.guild, true, `${youngJoins.length} accounts younger than ${MOD.raidYoungDays} days joined in ${MOD.raidWindowMs / 60_000} minutes`);
        else state.raidmode = Date.now() + MOD.raidHoldMs; // still going: keep it on
      }
    }
  });

  client.on('guildMemberRemove', async (m) => {
    if (m.guild.id !== GUILD_ID) return;
    joinQueue.push(`📤 <@${m.id}> (${m.user?.tag ?? 'unknown'}) left${m.joinedTimestamp ? `, joined <t:${Math.floor(m.joinedTimestamp / 1000)}:R>` : ''}`);
  });
  // Bans, unbans and timeouts: numbered cases in #mod-actions, from the audit log (src/features/modcases.js).
  client.on('guildMemberUpdate', (before, after) => {
    if (after.guild.id !== GUILD_ID) return;
    if (before.nickname !== after.nickname && !before.partial) modlog('🏷️ Nickname', `<@${after.id}>: ${before.nickname ?? '(none)'} → ${after.nickname ?? '(none)'}`);
  });
  client.on('messageDelete', async (msg) => {
    if (quietDeletes.delete(msg.id)) return; // a chat clear
    if (isRetiredChannel(msg.channel) || msg.guildId !== GUILD_ID || msg.author?.bot || msg.partial || [state.channels.modlog, state.channels.reports].includes(msg.channelId) || batch.privateChannel(msg.channel)) return;
    const files = msg.attachments.map((a) => a.name).join(', ');
    await modlog('🗑️ Message deleted', `<@${msg.author.id}> in <#${msg.channelId}>:\n${clip(msg.content)}${files ? `\n📎 ${files}` : ''}`);
  });
  client.on('messageUpdate', async (before, after) => {
    if (isRetiredChannel(after.channel) || after.guildId !== GUILD_ID || after.author?.bot || before.partial || before.content === after.content || batch.privateChannel(after.channel)) return;
    await modlog('✏️ Message edited', `<@${after.author.id}> in <#${after.channelId}> · [jump](${after.url})`, 0x5aa9ff,
      [{ name: 'Before', value: clip(before.content) }, { name: 'After', value: clip(after.content) }]);
  });
}

export { moderate, honeypot };
export const _test = { honeypotHandled, pending, LANG_OF, undo, undoable, flushAll: () => Promise.all([...pending.keys()].map((id) => flushAi(id))) };
