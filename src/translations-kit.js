// Pure logic for the Crowdin new-strings digest in #translations: compact key-hash snapshots,
// catalog diffing, settle/cooldown/batch gating, webhook push matching, and Discord message formatting.
// No Discord connection, no network, no timers.
import { createHash } from 'node:crypto';
import { EmbedBuilder } from 'discord.js';

export const CATALOG_PATHS = {
  game: 'crates/horizon-client/assets/horizon/lang/en_us.json',
  launcher: 'launcher/lang/en.json',
};

export const DEFAULT_CROWDIN_URL = 'https://crowdin.com/project/horizon-client';
export const TRANSLATOR_COLOR = 0x2ecc71;
export const SETTLE_MS = 15 * 60_000;
export const COOLDOWN_MS = 7 * 24 * 3600_000;
export const MANUAL_COOLDOWN_MS = 24 * 3600_000;
export const ANNOUNCE_PING_COOLDOWN_MS = 6 * 3600_000;
export const BATCH_THRESHOLD = 20;
export const LONG_TAIL_THRESHOLD = 5;
export const LONG_TAIL_MS = 14 * 24 * 3600_000;
export const MAX_SAMPLES = 5;

export const hashKey = (key) => createHash('sha256').update(String(key)).digest('hex').slice(0, 12);
export const hashValue = (value) => createHash('sha256').update(String(value)).digest('hex').slice(0, 8);

export function emptySurface() {
  return { added: 0, changed: 0, total: 0 };
}

export function emptyDiff() {
  return { game: emptySurface(), launcher: emptySurface(), added: 0, changed: 0, total: 0, samples: [] };
}

export function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

// Compact snapshot of one JSON string map: key hash (12 hex chars) → value hash (8 hex chars).
export function snapshotSurface(catalog) {
  const out = {};
  if (!isPlainObject(catalog)) return out;
  for (const [key, value] of Object.entries(catalog)) {
    if (typeof value !== 'string') continue;
    out[hashKey(key)] = hashValue(value);
  }
  return out;
}

export function snapshotCatalogs(catalogs) {
  return {
    hashed: true,
    game: snapshotSurface(catalogs?.game),
    launcher: snapshotSurface(catalogs?.launcher),
  };
}

function cleanSnippet(text, max = 60) {
  const one = String(text ?? '')
    .replace(/\s+/g, ' ')
    .replace(/@/g, '@\u200b')
    .replace(/[`*_~|<>]/g, '')
    .trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
}

function formatSample(surface, key, value) {
  const label = surface === 'game' ? 'Game' : 'Launcher';
  const cleanVal = cleanSnippet(value, 56);
  const cleanKey = cleanSnippet(key, 48);
  if (surface === 'game' && key !== value && cleanKey) {
    return cleanVal ? `${label}: \`${cleanKey}\` — "${cleanVal}"` : `${label}: \`${cleanKey}\``;
  }
  return `${label}: "${cleanVal || cleanKey}"`;
}

// Compare previous and next `{ game, launcher }` catalogs.
// `prev` may be either a compact `snapshotCatalogs()` object (`hashed: true`) or raw JSON maps.
// Counts added and changed keys per surface; ignores unchanged and removed keys.
export function diffCatalogs(prev, next, { maxSamples = MAX_SAMPLES } = {}) {
  const hashed = !!prev?.hashed;
  const result = { game: emptySurface(), launcher: emptySurface(), added: 0, changed: 0, total: 0, samples: [] };
  const addedBySurface = { game: [], launcher: [] };
  const changedBySurface = { game: [], launcher: [] };

  for (const surface of ['game', 'launcher']) {
    const prevMap = isPlainObject(prev?.[surface]) ? prev[surface] : {};
    const nextMap = isPlainObject(next?.[surface]) ? next[surface] : {};
    for (const [key, value] of Object.entries(nextMap)) {
      if (typeof value !== 'string') continue;
      const lookupKey = hashed ? hashKey(key) : key;
      const prevVal = Object.hasOwn(prevMap, lookupKey) ? prevMap[lookupKey] : undefined;
      if (prevVal === undefined) {
        result[surface].added++;
        if (addedBySurface[surface].length < maxSamples) addedBySurface[surface].push(formatSample(surface, key, value));
      } else {
        const currentVal = hashed ? hashValue(value) : value;
        if (String(prevVal) !== currentVal) {
          result[surface].changed++;
          if (changedBySurface[surface].length < maxSamples) changedBySurface[surface].push(formatSample(surface, key, value));
        }
      }
    }
    result[surface].total = result[surface].added + result[surface].changed;
  }

  result.added = result.game.added + result.launcher.added;
  result.changed = result.game.changed + result.launcher.changed;
  result.total = result.game.total + result.launcher.total;

  // Interleave game and launcher samples (added first, then changed) so both surfaces show up.
  const queues = [addedBySurface.game, addedBySurface.launcher, changedBySurface.game, changedBySurface.launcher];
  while (result.samples.length < maxSamples && queues.some((q) => q.length > 0)) {
    for (const q of queues) {
      if (q.length > 0 && result.samples.length < maxSamples) result.samples.push(q.shift());
    }
  }

  return result;
}

// Decide whether an automatic translator digest ping should fire now.
// - Waits at least `settleMs` (15 min) after `latestPushAt` so Crowdin finishes uploading strings.
// - Hard cap: never auto-pings within `cooldownMs` (7 days) of `lastPingAt`.
// - Triggers at `totalPending >= 20`, or `totalPending >= 5` once `firstPendingAt` is >= 14 days old.
export function shouldPing(
  { totalPending = 0, firstPendingAt = null, lastPingAt = null, now = Date.now(), latestPushAt = null } = {},
  opts = {},
) {
  const settleMs = opts.settleMs ?? SETTLE_MS;
  const cooldownMs = opts.cooldownMs ?? COOLDOWN_MS;
  const batchThreshold = opts.batchThreshold ?? BATCH_THRESHOLD;
  const longTailThreshold = opts.longTailThreshold ?? LONG_TAIL_THRESHOLD;
  const longTailMs = opts.longTailMs ?? LONG_TAIL_MS;

  if (totalPending <= 0) return { ping: false, reason: 'none', nextAt: null };
  if (totalPending < longTailThreshold) return { ping: false, reason: 'below-threshold', nextAt: null };

  const settleAt = latestPushAt != null ? latestPushAt + settleMs : 0;
  const cooldownAt = lastPingAt != null ? lastPingAt + cooldownMs : 0;

  if (totalPending >= batchThreshold) {
    if (now < cooldownAt) return { ping: false, reason: 'cooldown', nextAt: Math.max(cooldownAt, settleAt) };
    if (now < settleAt) return { ping: false, reason: 'settling', nextAt: settleAt };
    return { ping: true, reason: 'batch', nextAt: now };
  }

  const longTailAt = firstPendingAt != null ? firstPendingAt + longTailMs : null;
  const readyAt = longTailAt != null ? Math.max(cooldownAt, settleAt, longTailAt) : null;
  if (now < cooldownAt) return { ping: false, reason: 'cooldown', nextAt: readyAt ?? Math.max(cooldownAt, settleAt) };
  if (now < settleAt) return { ping: false, reason: 'settling', nextAt: readyAt ?? settleAt };
  if (longTailAt == null || now < longTailAt) return { ping: false, reason: 'long-tail', nextAt: readyAt };
  return { ping: true, reason: 'long-tail', nextAt: now };
}

export function manualPingCooldownLeft(lastManualPingAt, now = Date.now(), cooldownMs = MANUAL_COOLDOWN_MS) {
  if (lastManualPingAt == null) return 0;
  return Math.max(0, lastManualPingAt + cooldownMs - now);
}

// Whether a GitHub webhook delivery is a push to the watched repo's default branch touching either English catalog.
export function pushTouchesCatalogs(name, payload, { owner = 'horizon-rust', repo = 'horizon', branch = null, files = CATALOG_PATHS } = {}) {
  if (name !== 'push') return false;
  const pOwner = payload?.repository?.owner?.login ?? payload?.repository?.owner?.name ?? payload?.organization?.login;
  if (owner && pOwner && String(pOwner).toLowerCase() !== owner.toLowerCase()) return false;
  if (payload?.repository?.name !== repo) return false;
  const targetBranch = branch ?? payload?.repository?.default_branch ?? 'main';
  if (payload?.ref !== `refs/heads/${targetBranch}`) return false;
  const watched = new Set(Object.values(files));
  const commits = [
    ...(Array.isArray(payload?.commits) ? payload.commits : []),
    ...(payload?.head_commit ? [payload.head_commit] : []),
  ];
  for (const commit of commits) {
    for (const list of [commit?.added, commit?.modified, commit?.removed]) {
      if (!Array.isArray(list)) continue;
      for (const path of list) if (watched.has(path)) return true;
    }
  }
  return false;
}

function formatSurfaceCounts(added, changed) {
  const total = added + changed;
  if (added > 0 && changed > 0) return `${total} (${added} new, ${changed} updated)`;
  if (added > 0) return `${added} new`;
  if (changed > 0) return `${changed} updated`;
  return '0';
}

function sanitizeNote(note) {
  return String(note ?? '').trim().replace(/@/g, '@\u200b').slice(0, 300);
}

// Build the Discord message for #🌐・translations.
// Only pings `roleId` when provided; never pings @everyone, @here, or arbitrary users/roles.
export function formatDigest({
  game = {},
  launcher = {},
  samples = [],
  roleId = null,
  crowdinUrl = DEFAULT_CROWDIN_URL,
  note = null,
} = {}) {
  const gAdded = game.added ?? 0, gChanged = game.changed ?? 0, gTotal = game.total ?? (gAdded + gChanged);
  const lAdded = launcher.added ?? 0, lChanged = launcher.changed ?? 0, lTotal = launcher.total ?? (lAdded + lChanged);
  const total = gTotal + lTotal;

  const title = total > 0
    ? `${total} new/updated ${total === 1 ? 'string' : 'strings'} ready on Crowdin`
    : 'New strings ready on Crowdin';

  const breakdown = [];
  if (gTotal > 0) breakdown.push(`• **Game**: ${formatSurfaceCounts(gAdded, gChanged)}`);
  if (lTotal > 0) breakdown.push(`• **Launcher**: ${formatSurfaceCounts(lAdded, lChanged)}`);

  const sections = [];
  const cleanNote = sanitizeNote(note);
  if (cleanNote) sections.push(cleanNote);
  if (breakdown.length) sections.push(breakdown.join('\n'));

  const shownSamples = (samples ?? []).slice(0, MAX_SAMPLES);
  if (shownSamples.length) {
    sections.push(['**Sample strings**', ...shownSamples.map((s) => `• ${s}`)].join('\n'));
  }

  sections.push(`Translate on Crowdin: ${crowdinUrl}`);

  const embed = new EmbedBuilder()
    .setColor(TRANSLATOR_COLOR)
    .setTitle(title)
    .setURL(crowdinUrl)
    .setDescription(sections.join('\n\n').slice(0, 4096))
    .setFooter({ text: 'Auto-pings are capped at once a week · Toggle 🌐 Translator in Channels & Roles or #start-here' });

  const headline = `🌐 **${title}**`;
  return {
    content: roleId ? `<@&${roleId}> ${headline}` : headline,
    embeds: [embed],
    allowedMentions: { parse: [], roles: roleId ? [roleId] : [] },
  };
}

const ts = (ms) => Math.floor(ms / 1000);

// Ephemeral status summary for `/translations status`.
export function formatStatus(
  {
    hasBaseline = false,
    pending = emptyDiff(),
    firstPendingAt = null,
    lastPingAt = null,
    latestPushAt = null,
    lastCheckedAt = null,
    now = Date.now(),
    crowdinUrl = DEFAULT_CROWDIN_URL,
  } = {},
  opts = {},
) {
  const batchThreshold = opts.batchThreshold ?? BATCH_THRESHOLD;
  const longTailThreshold = opts.longTailThreshold ?? LONG_TAIL_THRESHOLD;
  const gAdded = pending?.game?.added ?? 0, gChanged = pending?.game?.changed ?? 0, gTotal = pending?.game?.total ?? (gAdded + gChanged);
  const lAdded = pending?.launcher?.added ?? 0, lChanged = pending?.launcher?.changed ?? 0, lTotal = pending?.launcher?.total ?? (lAdded + lChanged);
  const total = pending?.total ?? (gTotal + lTotal);

  const lines = [];
  if (!hasBaseline) {
    lines.push('Baseline not initialized yet — Kira will capture the current English catalogs silently on the next check without pinging.');
  } else {
    lines.push(`**Pending strings since last ping:** ${total}`);
    lines.push(`• Game: ${formatSurfaceCounts(gAdded, gChanged)}`);
    lines.push(`• Launcher: ${formatSurfaceCounts(lAdded, lChanged)}`);
  }

  lines.push(`**Last ping:** ${lastPingAt != null ? `<t:${ts(lastPingAt)}:R> (<t:${ts(lastPingAt)}:f>)` : 'Never'}`);

  if (hasBaseline) {
    const decision = shouldPing({ totalPending: total, firstPendingAt, lastPingAt, now, latestPushAt }, opts);
    let nextLine;
    if (decision.ping) {
      nextLine = 'Ready now (will fire on the next check)';
    } else if (decision.reason === 'settling' && decision.nextAt != null) {
      nextLine = `Waiting for Crowdin upload to settle (<t:${ts(decision.nextAt)}:R>)`;
    } else if (decision.reason === 'cooldown' && decision.nextAt != null) {
      nextLine = `Capped by the 7-day cooldown until <t:${ts(decision.nextAt)}:R> (<t:${ts(decision.nextAt)}:f>)`;
    } else if (decision.reason === 'long-tail' && decision.nextAt != null) {
      nextLine = `Needs ${batchThreshold} strings for an immediate batch, or 14-day digest <t:${ts(decision.nextAt)}:R> (<t:${ts(decision.nextAt)}:f>)`;
    } else if (decision.reason === 'below-threshold') {
      nextLine = `Waiting for more strings (need at least ${longTailThreshold} for a 14-day digest, or ${batchThreshold} for an immediate batch)`;
    } else {
      nextLine = 'No pending strings yet';
    }
    lines.push(`**Next automatic ping:** ${nextLine}`);
  }

  if (lastCheckedAt != null) lines.push(`**Last checked:** <t:${ts(lastCheckedAt)}:R>`);
  lines.push(`**Crowdin:** ${crowdinUrl}`);

  return {
    embeds: [
      new EmbedBuilder()
        .setColor(TRANSLATOR_COLOR)
        .setTitle('🌐 Translation digest status')
        .setURL(crowdinUrl)
        .setDescription(lines.join('\n'))
        .setFooter({ text: 'Auto-pings are capped at once a week · Toggle 🌐 Translator in Channels & Roles or #start-here' }),
    ],
    allowedMentions: { parse: [] },
  };
}
