// Crowdin new-strings digest in #translations and `/translations` commands.
// Watches pushes to horizon-rust/horizon main touching the English game or launcher catalogs
// (plus a 6-hour fallback poll), stores compact key-hash baselines in state.translations,
// and pings 🌐 Translator at most once a week once strings have settled on Crowdin.
import { InteractionContextType, MessageFlags, SlashCommandBuilder } from 'discord.js';
import { GITHUB, TRANSLATIONS } from '../config.js';
import { client, state, save, channel, isSeniorStaff, modlog } from '../core.js';
import { safeError } from '../safe-error.js';
import * as webhook from '../webhook.js';
import {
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
  if (!('firstPendingAt' in T)) T.firstPendingAt = null;
  if (!('latestPushAt' in T)) T.latestPushAt = null;
  if (!('lastCheckedAt' in T)) T.lastCheckedAt = null;
  if (!isPlainObject(T.pending)) T.pending = emptyDiff();
  return T;
}

export function createTranslationsFeature({
  config = TRANSLATIONS,
  owner = GITHUB.owner,
  store = state,
  persist = save,
  getChannel = () => channel(config.channel) ?? client.channels.cache.get(config.channelId) ?? null,
  getRoleId = () => store.roles?.[config.role] ?? null,
  canPing = isSeniorStaff,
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
  let inFlight = false;
  let queued = null; // null | { fromPush: boolean }
  let settleTimer = null;

  const commands = [
    new SlashCommandBuilder()
      .setName('translations')
      .setDescription('Crowdin new-strings digest status and manual ping')
      .setContexts(InteractionContextType.Guild)
      .addSubcommand((s) => s
        .setName('status')
        .setDescription('Show pending new strings since the last ping and when the next auto-ping can fire'))
      .addSubcommand((s) => s
        .setName('ping')
        .setDescription('Staff: ping @Translator in #translations now and reset the baseline')
        .addStringOption((o) => o
          .setName('note')
          .setDescription('Optional short note to include in the digest')
          .setMaxLength(300))),
  ];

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

    const roleId = getRoleId();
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
      return i.reply(ephemeral('Only senior staff or the Horizon Team can send a manual translator ping.'));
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
      const roleId = getRoleId();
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

  async function handleCommand(i) {
    const sub = i.options.getSubcommand();
    if (sub === 'status') return handleStatus(i);
    if (sub === 'ping') return handlePing(i);
    return i.reply(ephemeral('Unknown subcommand.'));
  }

  return {
    commands,
    handlers: { translations: handleCommand },
    check,
    onDelivery,
    state: T,
    stop: clearSettleTimer,
  };
}

const feature = createTranslationsFeature();
export const { commands, handlers, check, onDelivery } = feature;

export function setup() {
  if (!TRANSLATIONS.on) return;
  webhook.on(onDelivery);
  client.once('clientReady', () => {
    const run = () => check({ fromPush: false }).catch((e) => console.error('translations', safeError(e)));
    setTimeout(run, 30_000).unref?.();
    setInterval(run, TRANSLATIONS.pollEveryMs).unref?.();
  });
}

export const _test = { createTranslationsFeature, rawCatalogUrl };
