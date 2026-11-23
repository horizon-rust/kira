import { randomBytes } from 'node:crypto';
import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, InteractionContextType, MessageFlags,
  ModalBuilder, PermissionFlagsBits as P, SlashCommandBuilder, TextInputBuilder, TextInputStyle,
} from 'discord.js';
import { ANNOUNCE, GUILD_ID, HORIZON_GUILD_ID, GOVERNANCE, ROLES } from '../config.js';
import { client, isSeniorStaff, modlog, state } from '../core.js';
import { safeError } from '../safe-error.js';
import { ANNOUNCEMENT_TEXT as text } from '../texts.js';

const PREFIX = 'announce:';
const EXPIRES_MS = 5 * 60_000;
const MAX_BODY = 1900;
const SILENT = { parse: [] };
const ephemeral = (content) => ({ content, flags: MessageFlags.Ephemeral, allowedMentions: SILENT });

export function createAnnouncementFeature({ on, guildId, destinations, newsName, newsId, pingRoles, staff, audit, now = Date.now }) {
  const pending = new Map();
  const commands = on ? [
    new SlashCommandBuilder().setName('announce').setDescription('Staff: preview and publish an announcement')
      .setContexts(InteractionContextType.Guild).setDefaultMemberPermissions(P.ManageMessages)
      .addStringOption((o) => o.setName('destination').setDescription('Channel to post in').setRequired(true)
        .addChoices(...Object.entries(destinations).map(([value, { name }]) => ({ name, value }))))
      .addStringOption((o) => o.setName('ping').setDescription('Whom to notify (default: nobody)')
        .addChoices({ name: 'Nobody', value: 'none' }, { name: 'Big News', value: 'big-news' })),
  ] : [];

  function store(draft) {
    const time = now();
    for (const [key, item] of pending) if (item.until <= time) pending.delete(key);
    const key = randomBytes(12).toString('hex');
    pending.set(key, { ...draft, until: time + EXPIRES_MS });
    return key;
  }

  function take(i, key, stage) {
    const draft = pending.get(key);
    if (!draft || draft.user !== i.user.id || draft.stage !== stage) return null;
    pending.delete(key);
    return draft.until > now() ? draft : null;
  }

  async function target(i, draft) {
    const [channel, member, roles] = await Promise.all([
      i.guild.channels.fetch(draft.destination.id, { force: true }),
      i.guild.members.fetch({ user: draft.user, force: true }),
      i.guild.roles.fetch(),
    ]);
    const type = draft.destination.bigNews ? ChannelType.GuildAnnouncement : ChannelType.GuildText;
    if (!channel || channel.guildId !== guildId || channel.type !== type || !staff(member) ||
        !channel.permissionsFor(member)?.has([P.ViewChannel, P.SendMessages])) return null;
    if (!draft.ping) return { channel, role: null };
    if (!pingRoles.some((id) => member.roles.cache.has(id))) return null;
    const role = roles.get(newsId());
    if (!role || role.name !== newsName || role.managed || role.id === guildId) return null;
    return { channel, role };
  }

  async function start(i) {
    if (!on || i.guildId !== guildId || !staff(i.member)) return i.reply(ephemeral(text.staffOnly));
    const key = i.options.getString('destination');
    const ping = i.options.getString('ping') === 'big-news';
    if (!Object.hasOwn(destinations, key)) return i.reply(ephemeral(text.chooseChannel));
    const destination = destinations[key];
    if (ping && (!destination.bigNews || !pingRoles.some((id) => i.member.roles.cache.has(id)))) {
      return i.reply(ephemeral(text.pingDenied));
    }
    const token = store({ stage: 'form', user: i.user.id, destination, ping });
    return i.showModal(new ModalBuilder().setCustomId(PREFIX + 'form:' + token).setTitle('Draft an announcement')
      .addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('body')
        .setLabel('Announcement (Markdown)').setStyle(TextInputStyle.Paragraph).setMaxLength(MAX_BODY).setRequired(true))));
  }

  async function interact(i) {
    if (!on || i.guildId !== guildId) return;
    const match = /^announce:(form|post|cancel):([a-f0-9]{24})$/.exec(i.customId ?? '');
    if (!match) return;
    const [, action, token] = match;
    if (action === 'form' ? !i.isModalSubmit() : !i.isButton()) return;
    const draft = take(i, token, action === 'form' ? 'form' : 'preview');
    if (!draft) return i.reply(ephemeral(text.expired));
    if (action === 'cancel') return i.update({ content: text.discarded, embeds: [], components: [], allowedMentions: SILENT });
    if (action === 'form') {
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      const body = i.fields.getTextInputValue('body').trim();
      if (!body || body.length > MAX_BODY) return i.editReply({ content: text.bodyRequired(MAX_BODY), allowedMentions: SILENT });
      const resolved = await target(i, draft);
      if (!resolved) return i.editReply({ content: text.unavailable, allowedMentions: SILENT });
      const roleId = resolved.role?.id ?? null;
      const content = roleId ? `<@&${roleId}>\n\n${body}` : body;
      const preview = store({ ...draft, stage: 'preview', roleId, content });
      const buttons = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(PREFIX + 'post:' + preview).setLabel('Post announcement').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId(PREFIX + 'cancel:' + preview).setLabel('Discard').setStyle(ButtonStyle.Secondary),
      );
      return i.editReply({
        content, allowedMentions: SILENT,
        embeds: [{ description: text.preview(draft.destination.name, roleId) }],
        components: [buttons],
      });
    }
    await i.deferUpdate();
    const resolved = await target(i, draft);
    if (!resolved || (resolved.role?.id ?? null) !== draft.roleId) {
      return i.editReply({ content: text.stale, embeds: [], components: [], allowedMentions: SILENT });
    }
    const message = await resolved.channel.send({
      content: draft.content, allowedMentions: { ...SILENT, roles: draft.roleId ? [draft.roleId] : [] },
      nonce: i.id, enforceNonce: true,
    });
    await audit(draft.user, message.url, draft.roleId).catch((e) => console.error('announcement audit', safeError(e)));
    return i.editReply({ content: text.posted(message.url), embeds: [], components: [], allowedMentions: SILENT });
  }

  return { commands, handlers: on ? { announce: start } : {}, interact };
}

const feature = createAnnouncementFeature({
  ...ANNOUNCE, on: ANNOUNCE.on && GUILD_ID === HORIZON_GUILD_ID, guildId: GUILD_ID,
  newsId: () => state.roles?.horizon, newsName: ROLES.find((role) => role.key === 'horizon').name,
  pingRoles: [GOVERNANCE.roles.team, GOVERNANCE.roles.council], staff: isSeniorStaff,
  audit: (user, url, role) => modlog('Announcement posted', `By <@${user}> · ${role ? 'Big News' : 'No ping'} · ${url}`, undefined, [], 'stafflog'),
});
export const { commands, handlers } = feature;

export function setup() {
  if (!commands.length) return;
  client.on('interactionCreate', async (i) => {
    try { await feature.interact(i); } catch (e) {
      console.error('announcement', safeError(e));
      const reply = i.deferred || i.replied
        ? i.editReply({ content: text.uncertain, embeds: [], components: [], allowedMentions: SILENT })
        : i.reply(ephemeral(text.uncertain));
      await reply.catch(() => {});
    }
  });
}
