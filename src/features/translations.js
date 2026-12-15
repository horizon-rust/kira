// Crowdin new-strings digest in #translations and `/translations` commands.
// Watches pushes to horizon-rust/horizon main touching the English game or launcher catalogs
// (plus a 6-hour fallback poll), stores compact key-hash baselines in state.translations,
// and pings 🌐 Translator at most once a week once strings have settled on Crowdin.
import { randomBytes } from 'node:crypto';
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  InteractionContextType,
  MessageFlags,
  ModalBuilder,
  SlashCommandBuilder,
  TextInputBuilder,
  TextInputStyle,
} from 'discord.js';
import { CHANNEL_MODS, GITHUB, GOVERNANCE, GUILD_ID, HORIZON_GUILD_ID, TRANSLATIONS } from '../config.js';
import { client, state, save, channel, isSeniorStaff, modlog } from '../core.js';
import { safeError } from '../safe-error.js';
import * as webhook from '../webhook.js';
import {
  ANNOUNCE_PING_COOLDOWN_MS,
  diffCatalogs,
  emptyDiff,
  formatDigest,
  formatStatus,
  isPlainObject,
  manualPingCooldownLeft,
  pushTouchesCatalogs,
  shouldPing,
  snapshotCatalogs,
} from '../translations-kit.js';

const SILENT = { parse: [] };
const ephemeral = (content) => ({ content, flags: MessageFlags.Ephemeral, allowedMentions: SILENT });
const ANNOUNCE_PREFIX = 'translations-announce:';
const ANNOUNCE_EXPIRES_MS = 5 * 60_000;
const ANNOUNCE_MAX_TITLE = 150;
const ANNOUNCE_MAX_BODY = 1800;

// Senior staff, 🧭 Translations lead, or #translations channel moderators (without granting Senior Staff).
// Follows the same grantor pattern as ELECTIONS.grants.proofreader in src/config.js.
export function canManageTranslations(member, {
  guildId = GUILD_ID,
  roles = state.roles,
  seniorStaff = isSeniorStaff,
} = {}) {
  if (!member) return false;
  if (seniorStaff(member)) return true;
  const effectiveGuildId = member.guild?.id ?? guildId;
  const horizon = effectiveGuildId === HORIZON_GUILD_ID;
  const leadRoleId = roles?.['lead-translations'] ?? (horizon ? GOVERNANCE.roles['lead-translations'] : null);
  if (leadRoleId && member.roles?.cache?.has?.(leadRoleId)) return true;
  const memberId = member.id ?? member.user?.id ?? null;
  if (horizon && memberId != null && CHANNEL_MODS.translations.includes(String(memberId))) return true;
  return false;
}

export function rawCatalogUrl(owner, repo, branch, path) {
  return `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${path}`;
}

async function fetchJson(url, fetchImpl = fetch) {
  const res = await fetchImpl(url, {
    headers: { 'User-Agent': 'Kira (Horizon Discord bot)' },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  const data = await res.json();
  if (!isPlainObject(data)) throw new Error(`invalid JSON catalog at ${url}`);
  return data;
}

export function makeCatalogFetcher({ owner = GITHUB.owner, repo = TRANSLATIONS.repo, branch = TRANSLATIONS.branch, files = TRANSLATIONS.files, fetchImpl = fetch } = {}) {
  return async () => {
    const [game, launcher] = await Promise.all([
      fetchJson(rawCatalogUrl(owner, repo, branch, files.game), fetchImpl),
      fetchJson(rawCatalogUrl(owner, repo, branch, files.launcher), fetchImpl),
    ]);
    return { game, launcher };
  };
}

function ensureState(store) {
  store.translations ??= {};
  const T = store.translations;
  if (!('baseline' in T)) T.baseline = null;
  if (!('lastPingAt' in T)) T.lastPingAt = null;
  if (!('lastManualPingAt' in T)) T.lastManualPingAt = null;
  if (!('lastAnnouncePingAt' in T)) T.lastAnnouncePingAt = null;
  if (!('firstPendingAt' in T)) T.firstPendingAt = null;
  if (!('latestPushAt' in T)) T.latestPushAt = null;
  if (!('lastCheckedAt' in T)) T.lastCheckedAt = null;
  if (!isPlainObject(T.pending)) T.pending = emptyDiff();
  return T;
}

export function createTranslationsFeature({
  config = TRANSLATIONS,
  owner = GITHUB.owner,
  guildId = GUILD_ID,
  store = state,
  persist = save,
  getChannel = () => channel(config.channel) ?? client.channels.cache.get(config.channelId) ?? null,
  getRoleId = () => store.roles?.[config.role] ?? null,
  canPing = (member) => canManageTranslations(member, { guildId, roles: store.roles }),
  fetchCatalogs = makeCatalogFetcher({ owner, repo: config.repo, branch: config.branch, files: config.files }),
  audit = (title, desc) => modlog(title, desc, 0x2ecc71, [], 'stafflog'),
  now = () => Date.now(),
  timers = {
    set: (fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t; },
    clear: (t) => clearTimeout(t),
  },
  log = console.error,
} = {}) {
  const T = ensureState(store);
  const pendingDrafts = new Map();
  let inFlight = false;
  let queued = null; // null | { fromPush: boolean }
  let settleTimer = null;

  const commands = [
    new SlashCommandBuilder()
      .setName('translations')
      .setDescription('Crowdin new-strings digest status, manual ping, and announcements')
      .setContexts(InteractionContextType.Guild)
      .addSubcommand((s) => s
        .setName('status')
        .setDescription('Show pending new strings since the last ping and when the next auto-ping can fire'))
      .addSubcommand((s) => s
        .setName('ping')
        .setDescription('Translations staff: ping @Translator in #translations now and reset the baseline')
        .addStringOption((o) => o
          .setName('note')
          .setDescription('Optional short note to include in the digest')
          .setMaxLength(300)))
      .addSubcommand((s) => s
        .setName('announce')
        .setDescription('Translations staff: preview and post an announcement in #translations')
        .addStringOption((o) => o
          .setName('ping')
          .setDescription('Whom to notify (default: nobody)')
          .addChoices({ name: 'Nobody', value: 'none' }, { name: 'Translator', value: 'translator' }))),
  ];

  async function resolveRoleId(ch) {
    const id = getRoleId();
    if (!id) return null;
    const rolesMgr = ch?.guild?.roles;
    if (!rolesMgr) return id;
    const role = rolesMgr.cache?.get?.(id) ?? (await rolesMgr.fetch?.(id).catch(() => null));
    if (!role || role.managed || role.id === ch.guild.id) {
      log('translations role missing or invalid', id);
      return null;
    }
    return role.id;
  }

  function storeDraft(draft) {
    const t = now();
    for (const [key, item] of pendingDrafts) if (item.until <= t) pendingDrafts.delete(key);
    const key = randomBytes(12).toString('hex');
    pendingDrafts.set(key, { ...draft, until: t + ANNOUNCE_EXPIRES_MS });
    return key;
  }

  function takeDraft(i, key, stage) {
    const draft = pendingDrafts.get(key);
    if (!draft || draft.user !== i.user.id || draft.stage !== stage) return null;
    pendingDrafts.delete(key);
    return draft.until > now() ? draft : null;
  }

  function clearSettleTimer() {
    if (settleTimer != null) {
      timers.clear(settleTimer);
      settleTimer = null;
    }
  }

  function scheduleSettle(delayMs) {
    clearSettleTimer();
    const wait = Math.max(1_000, delayMs);
    settleTimer = timers.set(() => {
      settleTimer = null;
      check({ fromPush: false }).catch((e) => log('translations settle check', safeError(e)));
    }, wait);
  }

  async function runCheck({ fromPush = false } = {}) {
    const t = now();
    let catalogs;
    try {
      catalogs = await fetchCatalogs();
    } catch (e) {
      log('translations fetch', safeError(e));
      return { action: 'error', error: safeError(e) };
    }

    // First run with no saved baseline: initialize silently without pinging.
    if (!T.baseline) {
      T.baseline = snapshotCatalogs(catalogs);
      T.pending = emptyDiff();
      T.firstPendingAt = null;
      T.latestPushAt = null;
      T.lastCheckedAt = t;
      persist();
      return { action: 'initialized' };
    }

    const prevTotal = T.pending?.total ?? 0;
    const diff = diffCatalogs(T.baseline, catalogs);
    T.lastCheckedAt = t;

    if (diff.total === 0) {
      T.pending = emptyDiff();
      T.firstPendingAt = null;
      T.latestPushAt = null;
      clearSettleTimer();
      persist();
      return { action: 'clean', diff };
    }

    if (T.firstPendingAt == null) T.firstPendingAt = t;
    if (fromPush || T.latestPushAt == null || diff.total !== prevTotal) T.latestPushAt = t;
    T.pending = { game: diff.game, launcher: diff.launcher, total: diff.total, samples: diff.samples };

    const decision = shouldPing(
      {
        totalPending: diff.total,
        firstPendingAt: T.firstPendingAt,
        lastPingAt: T.lastPingAt,
        now: t,
        latestPushAt: T.latestPushAt,
      },
      config,
    );

    if (!decision.ping) {
      persist();
      if (decision.reason === 'settling' && decision.nextAt != null) {
        scheduleSettle(decision.nextAt - t + 2_000);
      }
      return { action: 'wait', decision, diff };
    }

    const ch = getChannel();
    if (!ch) {
      persist();
      return { action: 'no-channel', decision, diff };
    }

    const roleId = await resolveRoleId(ch);
    const payload = formatDigest({
      game: diff.game,
      launcher: diff.launcher,
      samples: diff.samples,
      roleId,
      crowdinUrl: config.crowdinUrl,
    });
    const sent = await ch.send(payload);
    T.baseline = snapshotCatalogs(catalogs);
    T.lastPingAt = t;
    T.firstPendingAt = null;
    T.latestPushAt = null;
    T.pending = emptyDiff();
    clearSettleTimer();
    persist();
    return { action: 'pinged', decision, diff, message: sent };
  }

  async function check(opts = {}) {
    if (inFlight) {
      queued = { fromPush: !!(queued?.fromPush || opts.fromPush) };
      return { action: 'queued' };
    }
    inFlight = true;
    try {
      let last = await runCheck(opts);
      while (queued) {
        const next = queued;
        queued = null;
        last = await runCheck(next);
      }
      return last;
    } finally {
      inFlight = false;
    }
  }

  const pokeFromPush = webhook.throttle(
    () => check({ fromPush: true }).catch((e) => log('translations push check', safeError(e))),
    30_000,
    { delayMs: 5_000, now, timers },
  );

  function onDelivery(name, payload) {
    if (!config.on) return false;
    if (!pushTouchesCatalogs(name, payload, { owner, repo: config.repo, branch: config.branch, files: config.files })) {
      return false;
    }
    T.latestPushAt = now();
    persist();
    pokeFromPush();
    return true;
  }

  async function handleStatus(i) {
    const payload = formatStatus(
      {
        hasBaseline: !!T.baseline,
        pending: T.pending,
        firstPendingAt: T.firstPendingAt,
        lastPingAt: T.lastPingAt,
        latestPushAt: T.latestPushAt,
        lastCheckedAt: T.lastCheckedAt,
        now: now(),
        crowdinUrl: config.crowdinUrl,
      },
      config,
    );
    return i.reply({ ...payload, flags: MessageFlags.Ephemeral });
  }

  async function handlePing(i) {
    if (!canPing(i.member)) {
      return i.reply(ephemeral('Only senior staff, the Translations lead, or #translations moderators can send a manual translator ping.'));
    }
    const t = now();
    const left = manualPingCooldownLeft(T.lastManualPingAt, t, config.manualCooldownMs);
    if (left > 0) {
      const readySec = Math.ceil((t + left) / 1000);
      return i.reply(ephemeral(`A manual translator ping was sent recently (24h anti-spam guard). Try again <t:${readySec}:R>.`));
    }
    if (inFlight) {
      return i.reply(ephemeral('A translation check is already running. Try again in a moment.'));
    }

    const ch = getChannel();
    if (!ch) {
      return i.reply(ephemeral('Could not find #translations right now.'));
    }

    inFlight = true;
    try {
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      let catalogs;
      try {
        catalogs = await fetchCatalogs();
      } catch (e) {
        log('translations manual fetch', safeError(e));
        return i.editReply({ content: 'Could not fetch the English catalogs from GitHub right now; nothing was posted.', allowedMentions: SILENT });
      }

      const diff = T.baseline ? diffCatalogs(T.baseline, catalogs) : emptyDiff();
      const note = i.options.getString('note') ?? null;
      const roleId = await resolveRoleId(ch);
      const payload = formatDigest({
        game: diff.game,
        launcher: diff.launcher,
        samples: diff.samples,
        roleId,
        crowdinUrl: config.crowdinUrl,
        note,
      });

      const sent = await ch.send(payload);
      const postedAt = now();
      T.baseline = snapshotCatalogs(catalogs);
      T.lastPingAt = postedAt;
      T.lastManualPingAt = postedAt;
      T.firstPendingAt = null;
      T.latestPushAt = null;
      T.lastCheckedAt = postedAt;
      T.pending = emptyDiff();
      clearSettleTimer();
      persist();

      await Promise.resolve(audit('Translations ping posted', `By <@${i.user.id}> · ${diff.total} pending strings${sent?.url ? ` · ${sent.url}` : ''}`))
        .catch((e) => log('translations audit', safeError(e)));

      const link = sent?.url ? `[Posted in #translations](${sent.url})` : 'Posted in #translations';
      return i.editReply({
        content: `${link} (${diff.total} pending ${diff.total === 1 ? 'string' : 'strings'}; baseline reset).`,
        allowedMentions: SILENT,
      });
    } finally {
      inFlight = false;
    }
  }

  async function resolveAnnounceTarget(i, draft) {
    const member = i.guild?.members?.fetch
      ? await i.guild.members.fetch({ user: draft.user, force: true }).catch(() => null)
      : i.member;
    if (!canPing(member)) return { error: 'Only senior staff, the Translations lead, or #translations moderators can post translation announcements.' };
    const ch = getChannel();
    if (!ch) return { error: 'Could not find #translations right now.' };
    if (!draft.ping) return { channel: ch, roleId: null };
    const cooldownMs = config.announcePingCooldownMs ?? ANNOUNCE_PING_COOLDOWN_MS;
    const t = now();
    const left = manualPingCooldownLeft(T.lastAnnouncePingAt, t, cooldownMs);
    if (left > 0) {
      const readySec = Math.ceil((t + left) / 1000);
      return { error: `A translator announcement ping was sent recently. Try again <t:${readySec}:R>, or post without a ping.` };
    }
    const roleId = await resolveRoleId(ch);
    if (!roleId) return { error: 'Could not find the 🌐 Translator role right now; nothing was posted.' };
    return { channel: ch, roleId };
  }

  async function handleAnnounce(i) {
    if (!canPing(i.member)) {
      return i.reply(ephemeral('Only senior staff, the Translations lead, or #translations moderators can post translation announcements.'));
    }
    const ping = i.options.getString('ping') === 'translator';
    const ch = getChannel();
    if (!ch) {
      return i.reply(ephemeral('Could not find #translations right now.'));
    }
    if (ping) {
      const cooldownMs = config.announcePingCooldownMs ?? ANNOUNCE_PING_COOLDOWN_MS;
      const t = now();
      const left = manualPingCooldownLeft(T.lastAnnouncePingAt, t, cooldownMs);
      if (left > 0) {
        const readySec = Math.ceil((t + left) / 1000);
        return i.reply(ephemeral(`A translator announcement ping was sent recently. Try again <t:${readySec}:R>, or post without a ping.`));
      }
      const roleId = await resolveRoleId(ch);
      if (!roleId) {
        return i.reply(ephemeral('Could not find the 🌐 Translator role right now; nothing was posted.'));
      }
    }
    const token = storeDraft({ stage: 'form', user: i.user.id, ping });
    const modal = new ModalBuilder()
      .setCustomId(ANNOUNCE_PREFIX + 'form:' + token)
      .setTitle('Translation announcement')
      .addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('title')
            .setLabel('Title (optional)')
            .setStyle(TextInputStyle.Short)
            .setMaxLength(ANNOUNCE_MAX_TITLE)
            .setRequired(false),
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('body')
            .setLabel('Announcement (Markdown)')
            .setStyle(TextInputStyle.Paragraph)
            .setMaxLength(ANNOUNCE_MAX_BODY)
            .setRequired(true),
        ),
      );
    return i.showModal(modal);
  }

  async function interact(i) {
    if (guildId && i.guildId && i.guildId !== guildId) return;
    const match = /^translations-announce:(form|post|cancel):([a-f0-9]{24})$/.exec(i.customId ?? '');
    if (!match) return;
    const [, action, token] = match;
    if (action === 'form' ? !i.isModalSubmit?.() : !i.isButton?.()) return;
    const draft = takeDraft(i, token, action === 'form' ? 'form' : 'preview');
    if (!draft) {
      return i.reply(ephemeral('This announcement draft has expired or belongs to another person. Run `/translations announce` again.'));
    }
    if (action === 'cancel') {
      return i.update({ content: 'Announcement cancelled. Nothing was posted.', embeds: [], components: [], allowedMentions: SILENT });
    }
    if (action === 'form') {
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      let title = '';
      try { title = i.fields.getTextInputValue('title').trim(); } catch {}
      const body = i.fields.getTextInputValue('body').trim();
      if (!body || body.length > ANNOUNCE_MAX_BODY) {
        return i.editReply({ content: `Announcement text is required and must be at most ${ANNOUNCE_MAX_BODY} characters.`, allowedMentions: SILENT });
      }
      if (title.length > ANNOUNCE_MAX_TITLE) {
        return i.editReply({ content: `Title must be at most ${ANNOUNCE_MAX_TITLE} characters.`, allowedMentions: SILENT });
      }
      const resolved = await resolveAnnounceTarget(i, draft);
      if (resolved.error) return i.editReply({ content: resolved.error, allowedMentions: SILENT });
      const textBody = title ? `**${title}**\n\n${body}` : body;
      const content = resolved.roleId ? `<@&${resolved.roleId}>\n\n${textBody}` : textBody;
      const previewToken = storeDraft({ ...draft, stage: 'preview', roleId: resolved.roleId, content });
      const buttons = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(ANNOUNCE_PREFIX + 'post:' + previewToken).setLabel('Post').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId(ANNOUNCE_PREFIX + 'cancel:' + previewToken).setLabel('Cancel').setStyle(ButtonStyle.Secondary),
      );
      return i.editReply({
        content,
        allowedMentions: SILENT,
        embeds: [{ description: `Preview for **#translations** · ${resolved.roleId ? 'Pings **🌐 Translator**' : 'No ping'}. Nothing has been posted yet.` }],
        components: [buttons],
      });
    }
    await i.deferUpdate();
    const resolved = await resolveAnnounceTarget(i, draft);
    if (resolved.error) {
      return i.editReply({ content: resolved.error, embeds: [], components: [], allowedMentions: SILENT });
    }
    if ((resolved.roleId ?? null) !== draft.roleId) {
      return i.editReply({ content: 'The 🌐 Translator role changed since the preview. Nothing was posted.', embeds: [], components: [], allowedMentions: SILENT });
    }
    const sent = await resolved.channel.send({
      content: draft.content,
      allowedMentions: { parse: [], roles: draft.roleId ? [draft.roleId] : [] },
      nonce: i.id,
      enforceNonce: true,
    });
    if (draft.ping) {
      T.lastAnnouncePingAt = now();
      persist();
    }
    await Promise.resolve(audit(
      'Translations announcement posted',
      `By <@${draft.user}> · ${draft.roleId ? '🌐 Translator ping' : 'No ping'}${sent?.url ? ` · ${sent.url}` : ''}`,
    )).catch((e) => log('translations announce audit', safeError(e)));
    const link = sent?.url ? `[Posted in #translations](${sent.url})` : 'Posted in #translations';
    return i.editReply({ content: `${link}.`, embeds: [], components: [], allowedMentions: SILENT });
  }

  async function handleCommand(i) {
    const sub = i.options.getSubcommand();
    if (sub === 'status') return handleStatus(i);
    if (sub === 'ping') return handlePing(i);
    if (sub === 'announce') return handleAnnounce(i);
    return i.reply(ephemeral('Unknown subcommand.'));
  }

  return {
    commands,
    handlers: { translations: handleCommand },
    interact,
    check,
    onDelivery,
    state: T,
    stop: clearSettleTimer,
  };
}

const feature = createTranslationsFeature();
export const { commands, handlers, interact, check, onDelivery } = feature;

export function setup() {
  if (!TRANSLATIONS.on) return;
  webhook.on(onDelivery);
  client.on('interactionCreate', async (i) => {
    try {
      await feature.interact(i);
    } catch (e) {
      console.error('translations interact', safeError(e));
      const reply = i.deferred || i.replied
        ? i.editReply({ content: 'Something went wrong while handling that translation announcement.', embeds: [], components: [], allowedMentions: SILENT })
        : i.reply(ephemeral('Something went wrong while handling that translation announcement.'));
      await reply.catch(() => {});
    }
  });
  client.once('clientReady', () => {
    const run = () => check({ fromPush: false }).catch((e) => console.error('translations', safeError(e)));
    setTimeout(run, 30_000).unref?.();
    setInterval(run, TRANSLATIONS.pollEveryMs).unref?.();
  });
}

export const _test = { createTranslationsFeature, canManageTranslations, rawCatalogUrl };
