// Translator role, onboarding option, Crowdin new-strings digest kit, and /translations feature tests.
// Pure unit & mock-wired tests: no Discord connection, no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MessageFlags } from 'discord.js';

process.env.KIRA_STATE = join(mkdtempSync(join(tmpdir(), 'kira-translations-')), 'state.json');

const cfg = await import('../src/config.js');
const texts = await import('../src/texts.js');
const setupSteps = await import('../src/setup-steps.js');
const core = await import('../src/core.js');
const community = await import('../src/features/community.js');
const kit = await import('../src/translations-kit.js');
const { _test: featureTest, commands } = await import('../src/features/translations.js');

const MIN = 60_000;
const HOUR = 3600_000;
const DAY = 24 * HOUR;
const T0 = Date.UTC(2026, 11, 1, 12, 0, 0);

// ── Role, #start-here buttons, and LINKS ─────────────────────────────────────

test('config: 🌐 Translator self role sits beside releases/horizon and LINKS.crowdin is set', () => {
  const keys = cfg.ROLES.map((r) => r.key);
  const translator = cfg.ROLES.find((r) => r.key === 'translator');
  assert.ok(translator);
  assert.equal(translator.name, '🌐 Translator');
  assert.equal(translator.color, 0x2ecc71);
  assert.equal(translator.self, true);
  assert.equal(translator.label, 'Translations');
  assert.match(translator.about, /Crowdin/);
  assert.equal(keys.indexOf('translator'), keys.indexOf('horizon') + 1);
  assert.equal(cfg.LINKS.crowdin, 'https://crowdin.com/project/horizon-client');
});

test('#start-here role buttons automatically include every self: true role, and clicking role:translator toggles it', async () => {
  const msg = texts.rolesMessage({ channels: { translations: '1569353842317856778', contributors: '111' } });
  const buttonIds = msg.components.flatMap((row) => row.toJSON().components).map((c) => c.custom_id);
  const expected = cfg.ROLES.filter((r) => r.self).map((r) => `role:${r.key}`);
  assert.deepEqual(buttonIds, expected);
  assert.ok(buttonIds.includes('role:translator'));

  // Clicking the button adds, then removes, the translator role.
  core.state.roles.translator = '777777777777777777';
  const held = new Set();
  const replies = [];
  const interaction = () => ({
    customId: 'role:translator',
    member: {
      roles: {
        cache: { has: (id) => held.has(id) },
        add: async (id) => held.add(id),
        remove: async (id) => held.delete(id),
      },
    },
    reply: async (r) => replies.push(r),
  });
  assert.equal(await community.onButton(interaction()), true);
  assert.ok(held.has('777777777777777777'));
  assert.match(replies[0].content, /Added \*\*🌐 Translator\*\*/);
  assert.equal(await community.onButton(interaction()), true);
  assert.ok(!held.has('777777777777777777'));
  assert.match(replies[1].content, /Removed \*\*🌐 Translator\*\*/);
});

// ── Discord Onboarding ───────────────────────────────────────────────────────

test('onboardingBody: fresh guild includes New strings to translate with translator role and #translations', () => {
  let n = 1;
  const channels = Object.fromEntries(setupSteps.ONBOARDING_CHANNELS.map((k, i) => [k, String(1000 + i)]));
  const roles = { modder: '2001', horizon: '2002', releases: '2003', translator: '2004' };
  const body = setupSteps.onboardingBody({ channels, roles }, () => String(n++), null, cfg.HORIZON_GUILD_ID);
  const pings = body.prompts.find((p) => p.title === 'Want to be pinged?');
  assert.ok(pings);
  const opt = pings.options.find((o) => o.role_ids.includes('2004'));
  assert.ok(opt);
  assert.equal(opt.emoji_name, '🌐');
  assert.equal(opt.title, 'New strings to translate');
  assert.match(opt.description, /Crowdin/i);
  assert.deepEqual(opt.role_ids, ['2004']);
  assert.deepEqual(opt.channel_ids, [channels.translations]);
});

test('onboardingBody: existing guild adds translator option idempotently without disturbing existing IDs or selections', () => {
  let n = 100;
  const current = {
    enabled: true,
    mode: 1,
    default_channel_ids: ['10'],
    prompts: [
      {
        id: 'p1',
        title: 'Want to be pinged?',
        options: [
          { id: 'o1', title: 'Big news', role_ids: ['r-news'], channel_ids: [], emoji: { id: null, name: '📣', animated: false } },
          { id: 'o2', title: 'Every release', role_ids: ['r-rel'], channel_ids: [], emoji: { id: null, name: '📦', animated: false } },
        ],
      },
    ],
  };

  // Without state.roles.translator: untouched.
  const noRole = setupSteps.onboardingBody({ channels: { translations: 'c-tr' }, roles: {} }, () => String(n++), current, cfg.HORIZON_GUILD_ID);
  assert.equal(noRole.prompts[0].options.length, 2);

  // With state.roles.translator: appended cleanly, keeping o1/o2 IDs intact.
  const added = setupSteps.onboardingBody(
    { channels: { translations: 'c-tr' }, roles: { translator: 'r-tr' } },
    () => String(n++),
    current,
    cfg.HORIZON_GUILD_ID,
  );
  assert.equal(added.prompts[0].options.length, 3);
  assert.deepEqual(added.prompts[0].options.slice(0, 2).map((o) => o.id), ['o1', 'o2']);
  const trOpt = added.prompts[0].options[2];
  assert.equal(trOpt.title, 'New strings to translate');
  assert.equal(trOpt.emoji_name, '🌐');
  assert.deepEqual(trOpt.role_ids, ['r-tr']);
  assert.deepEqual(trOpt.channel_ids, ['c-tr']);

  // Already has an option granting r-tr (even under a custom title): not duplicated.
  const already = {
    ...current,
    prompts: [
      {
        ...current.prompts[0],
        options: [
          ...current.prompts[0].options,
          { id: 'o3', title: 'Help translate Horizon', role_ids: ['r-tr'], channel_ids: ['c-tr'], emoji: { id: null, name: '🌐', animated: false } },
        ],
      },
    ],
  };
  const second = setupSteps.onboardingBody(
    { channels: { translations: 'c-tr' }, roles: { translator: 'r-tr' } },
    () => String(n++),
    already,
    cfg.HORIZON_GUILD_ID,
  );
  assert.equal(second.prompts[0].options.length, 3);
  assert.equal(second.prompts[0].options[2].id, 'o3');
});

// ── diffCatalogs & compact snapshots ─────────────────────────────────────────

test('diffCatalogs: counts added and changed keys per surface, ignores untouched and removed, caps samples at 5', () => {
  const prev = {
    game: {
      'horizon.a': 'Alpha',
      'horizon.b': 'Beta',
      'horizon.removed': 'Gone',
    },
    launcher: {
      'Play Horizon': 'Play Horizon',
      'Old label': 'Old label',
      'Removed launcher string': 'Removed launcher string',
    },
  };
  const next = {
    game: {
      'horizon.a': 'Alpha', // untouched
      'horizon.b': 'Beta v2', // changed
      'horizon.c': 'Gamma', // added
      'horizon.d': 'Delta', // added
      'horizon.e': 'Epsilon', // added
      'horizon.f': 'Zeta', // added
    },
    launcher: {
      'Play Horizon': 'Play Horizon', // untouched
      'Old label': 'Updated label', // changed
      'New launcher button': 'New launcher button', // added
      'Check @everyone safely': 'Check @everyone safely', // added with @
    },
  };

  const rawDiff = kit.diffCatalogs(prev, next);
  assert.deepEqual(rawDiff.game, { added: 4, changed: 1, total: 5 });
  assert.deepEqual(rawDiff.launcher, { added: 2, changed: 1, total: 3 });
  assert.equal(rawDiff.added, 6);
  assert.equal(rawDiff.changed, 2);
  assert.equal(rawDiff.total, 8);
  assert.equal(rawDiff.samples.length, 5);
  assert.ok(rawDiff.samples.some((s) => s.startsWith('Game:')), 'includes game sample');
  assert.ok(rawDiff.samples.some((s) => s.startsWith('Launcher:')), 'includes launcher sample');
  assert.ok(rawDiff.samples.every((s) => !s.includes('@everyone')), 'neutralizes @ mentions');

  // Compact hashed snapshot gives the exact same diff without storing full English strings.
  const snap = kit.snapshotCatalogs(prev);
  assert.equal(snap.hashed, true);
  assert.ok(!JSON.stringify(snap).includes('Play Horizon'), 'snapshot stores hashes, not raw strings');
  assert.ok(!JSON.stringify(snap).includes('Alpha'), 'snapshot stores hashes, not raw values');

  const snapDiff = kit.diffCatalogs(snap, next);
  assert.deepEqual(snapDiff, rawDiff);
});

// ── shouldPing ───────────────────────────────────────────────────────────────

test('shouldPing: enforces 15m settle delay, 7d cooldown, >=20 batch, and >=5 after 14d long-tail', () => {
  // Nothing pending.
  assert.deepEqual(kit.shouldPing({ totalPending: 0, now: T0 }), { ping: false, reason: 'none', nextAt: null });

  // Below long-tail floor (< 5), even after 30 days.
  assert.equal(
    kit.shouldPing({ totalPending: 4, firstPendingAt: T0 - 30 * DAY, lastPingAt: null, latestPushAt: T0 - HOUR, now: T0 }).ping,
    false,
  );
  assert.equal(
    kit.shouldPing({ totalPending: 4, firstPendingAt: T0 - 30 * DAY, lastPingAt: null, latestPushAt: T0 - HOUR, now: T0 }).reason,
    'below-threshold',
  );

  // Batch threshold (>= 20) blocked during 15m settle window.
  const settling = kit.shouldPing({
    totalPending: 20,
    firstPendingAt: T0 - 10 * MIN,
    lastPingAt: null,
    latestPushAt: T0 - (15 * MIN - 1_000),
    now: T0,
  });
  assert.equal(settling.ping, false);
  assert.equal(settling.reason, 'settling');
  assert.equal(settling.nextAt, T0 + 1_000);

  // Fires right at 15m settle boundary.
  const settled = kit.shouldPing({
    totalPending: 20,
    firstPendingAt: T0 - 20 * MIN,
    lastPingAt: null,
    latestPushAt: T0 - 15 * MIN,
    now: T0,
  });
  assert.equal(settled.ping, true);
  assert.equal(settled.reason, 'batch');

  // Hard 7-day cooldown blocks even 100 pending strings.
  const cooled = kit.shouldPing({
    totalPending: 100,
    firstPendingAt: T0 - 3 * DAY,
    lastPingAt: T0 - (7 * DAY - 1_000),
    latestPushAt: T0 - HOUR,
    now: T0,
  });
  assert.equal(cooled.ping, false);
  assert.equal(cooled.reason, 'cooldown');
  assert.equal(cooled.nextAt, T0 + 1_000);

  // Fires right at 7-day cooldown boundary.
  const uncooled = kit.shouldPing({
    totalPending: 20,
    firstPendingAt: T0 - 2 * DAY,
    lastPingAt: T0 - 7 * DAY,
    latestPushAt: T0 - HOUR,
    now: T0,
  });
  assert.equal(uncooled.ping, true);
  assert.equal(uncooled.reason, 'batch');

  // 19 strings is below batch threshold; waits for 14-day long-tail flush.
  const waitTail = kit.shouldPing({
    totalPending: 19,
    firstPendingAt: T0 - (14 * DAY - 1_000),
    lastPingAt: null,
    latestPushAt: T0 - HOUR,
    now: T0,
  });
  assert.equal(waitTail.ping, false);
  assert.equal(waitTail.reason, 'long-tail');
  assert.equal(waitTail.nextAt, T0 + 1_000);

  // 5 strings after 14 days triggers long-tail flush.
  const flushTail = kit.shouldPing({
    totalPending: 5,
    firstPendingAt: T0 - 14 * DAY,
    lastPingAt: T0 - 8 * DAY,
    latestPushAt: T0 - 20 * MIN,
    now: T0,
  });
  assert.equal(flushTail.ping, true);
  assert.equal(flushTail.reason, 'long-tail');

  // Long-tail flush still respects 7-day cooldown and 15-min settle delay.
  assert.equal(
    kit.shouldPing({ totalPending: 8, firstPendingAt: T0 - 20 * DAY, lastPingAt: T0 - 3 * DAY, latestPushAt: T0 - HOUR, now: T0 }).reason,
    'cooldown',
  );
  assert.equal(
    kit.shouldPing({ totalPending: 8, firstPendingAt: T0 - 20 * DAY, lastPingAt: T0 - 10 * DAY, latestPushAt: T0 - 5 * MIN, now: T0 }).reason,
    'settling',
  );
});

// ── formatDigest & pushTouchesCatalogs ───────────────────────────────────────

test('formatDigest: mentions only the translator role (never @everyone), includes breakdown, samples, Crowdin link, and footer', () => {
  const msg = kit.formatDigest({
    game: { added: 14, changed: 4, total: 18 },
    launcher: { added: 7, changed: 0, total: 7 },
    samples: ['Game: `horizon.a` — "Alpha"', 'Launcher: "Play"'],
    roleId: '999888777666555444',
    crowdinUrl: 'https://crowdin.com/project/horizon-client',
    note: 'Fresh Crowdin sync! @everyone check it out',
  });
  assert.match(msg.content, /^<@&999888777666555444>/);
  assert.match(msg.content, /25 new\/updated strings ready on Crowdin/);
  assert.deepEqual(msg.allowedMentions, { parse: [], roles: ['999888777666555444'] });
  const embed = msg.embeds[0].toJSON();
  assert.equal(embed.title, '25 new/updated strings ready on Crowdin');
  assert.equal(embed.url, 'https://crowdin.com/project/horizon-client');
  assert.match(embed.description, /\*\*Game\*\*: 18 \(14 new, 4 updated\)/);
  assert.match(embed.description, /\*\*Launcher\*\*: 7 new/);
  assert.match(embed.description, /Sample strings/);
  assert.match(embed.description, /https:\/\/crowdin\.com\/project\/horizon-client/);
  assert.doesNotMatch(embed.description, /@everyone/);
  assert.match(embed.footer.text, /once a week/i);
  assert.match(embed.footer.text, /#start-here/);

  // Without roleId: no role mention, empty roles array.
  const silent = kit.formatDigest({ game: { added: 1, changed: 0, total: 1 }, launcher: { added: 0, changed: 0, total: 0 }, roleId: null });
  assert.doesNotMatch(silent.content, /<@&/);
  assert.deepEqual(silent.allowedMentions, { parse: [], roles: [] });
});

test('pushTouchesCatalogs: matches only horizon main pushes touching en_us.json or launcher/lang/en.json', () => {
  const makePush = (files, extra = {}) => ({
    ref: 'refs/heads/main',
    repository: { name: 'horizon', default_branch: 'main', owner: { login: 'horizon-rust' } },
    commits: [{ added: [], modified: files, removed: [] }],
    ...extra,
  });
  assert.equal(kit.pushTouchesCatalogs('push', makePush([kit.CATALOG_PATHS.game])), true);
  assert.equal(kit.pushTouchesCatalogs('push', makePush([kit.CATALOG_PATHS.launcher])), true);
  assert.equal(kit.pushTouchesCatalogs('push', makePush(['README.md'])), false);
  assert.equal(kit.pushTouchesCatalogs('issues', makePush([kit.CATALOG_PATHS.game])), false);
  assert.equal(kit.pushTouchesCatalogs('push', makePush([kit.CATALOG_PATHS.game], { ref: 'refs/heads/feat/x' })), false);
  assert.equal(
    kit.pushTouchesCatalogs('push', makePush([kit.CATALOG_PATHS.game], { repository: { name: 'kira', default_branch: 'main', owner: { login: 'horizon-rust' } } })),
    false,
  );
  assert.equal(
    kit.pushTouchesCatalogs('push', makePush([kit.CATALOG_PATHS.game], { repository: { name: 'horizon', default_branch: 'main', owner: { login: 'other-org' } } })),
    false,
  );
});

// ── Feature integration: silent baseline, auto-ping lifecycle, /translations ──

function makeCatalog(count, prefix = 'key') {
  return Object.fromEntries(Array.from({ length: count }, (_, i) => [`${prefix}.${i}`, `String ${i}`]));
}

test('feature: first run initializes compact baseline silently, then auto-pings after 15m settle and respects 7d cooldown', async () => {
  let clock = T0;
  let currentCatalogs = { game: makeCatalog(10, 'game'), launcher: makeCatalog(5, 'launcher') };
  const store = { roles: { translator: '555000111222333444' }, channels: { translations: '1569353842317856778' } };
  const sent = [];
  const scheduled = [];
  let saved = 0;

  const feat = featureTest.createTranslationsFeature({
    store,
    persist: () => { saved++; },
    getChannel: () => ({ send: async (p) => { sent.push(p); return { id: 'm1', url: 'https://discord.com/channels/1/2/m1' }; } }),
    getRoleId: () => store.roles.translator,
    canPing: () => true,
    fetchCatalogs: async () => currentCatalogs,
    audit: async () => {},
    now: () => clock,
    timers: {
      set: (fn, ms) => { const h = { fn, ms, cleared: false }; scheduled.push(h); return h; },
      clear: (h) => { if (h) h.cleared = true; },
    },
    log: () => {},
  });

  // 1. First run: silent baseline initialization (no ping!).
  const init = await feat.check();
  assert.equal(init.action, 'initialized');
  assert.equal(sent.length, 0);
  assert.equal(store.translations.baseline.hashed, true);
  assert.ok(saved >= 1);

  // 2. Push lands with 22 new strings: settles for 15 minutes before pinging.
  clock += HOUR;
  currentCatalogs = {
    game: { ...currentCatalogs.game, ...makeCatalog(15, 'newgame') },
    launcher: { ...currentCatalogs.launcher, ...makeCatalog(7, 'newlauncher') },
  };
  const duringSettle = await feat.check({ fromPush: true });
  assert.equal(duringSettle.action, 'wait');
  assert.equal(duringSettle.decision.reason, 'settling');
  assert.equal(sent.length, 0);
  assert.equal(store.translations.pending.total, 22);
  assert.equal(scheduled.filter((t) => !t.cleared).length, 1, 'schedules a settle timer');

  // 3. After 15 minutes, settle check runs and posts one clean digest, resetting baseline.
  clock += 15 * MIN + 2_000;
  const pinged = await feat.check({ fromPush: false });
  assert.equal(pinged.action, 'pinged');
  assert.equal(sent.length, 1);
  assert.match(sent[0].content, /^<@&555000111222333444>/);
  assert.match(sent[0].content, /22 new\/updated strings ready on Crowdin/);
  assert.deepEqual(sent[0].allowedMentions, { parse: [], roles: ['555000111222333444'] });
  assert.equal(store.translations.pending.total, 0);
  assert.equal(store.translations.lastPingAt, clock);

  // 4. Another 25 strings land 2 days later: blocked by 7-day cooldown.
  clock += 2 * DAY;
  currentCatalogs = {
    game: { ...currentCatalogs.game, ...makeCatalog(25, 'batch2') },
    launcher: currentCatalogs.launcher,
  };
  const cooled = await feat.check({ fromPush: true });
  assert.equal(cooled.action, 'wait');
  assert.equal(cooled.decision.reason, 'cooldown');
  assert.equal(sent.length, 1);

  // 5. After 7 days total, next check fires the second digest.
  clock += 5 * DAY + 20 * MIN;
  const second = await feat.check({ fromPush: false });
  assert.equal(second.action, 'pinged');
  assert.equal(sent.length, 2);
  assert.match(sent[1].content, /25 new\/updated strings ready on Crowdin/);
});

test('/translations status and /translations ping: command schema, ephemeral status, staff gating, and 24h manual anti-spam guard', async () => {
  // Verify slash command definition exposes status + ping + announce (no top-level ManageMessages lock so anyone can use status and channel mods can use ping/announce).
  assert.equal(commands.length, 1);
  const cmdJson = commands[0].toJSON();
  assert.equal(cmdJson.name, 'translations');
  assert.equal(cmdJson.default_member_permissions, undefined);
  assert.deepEqual(cmdJson.options.map((o) => o.name), ['status', 'ping', 'announce']);

  let clock = T0;
  let currentCatalogs = { game: makeCatalog(5, 'g'), launcher: makeCatalog(5, 'l') };
  const store = { roles: { translator: '555000111222333444' }, channels: { translations: '1569353842317856778' } };
  const sent = [];
  const audits = [];

  const feat = featureTest.createTranslationsFeature({
    store,
    persist: () => {},
    getChannel: () => ({ send: async (p) => { sent.push(p); return { id: 'm9', url: 'https://discord.com/channels/1/2/m9' }; } }),
    getRoleId: () => store.roles.translator,
    canPing: (member) => !!member?.isStaff,
    fetchCatalogs: async () => currentCatalogs,
    audit: async (title, desc) => { audits.push({ title, desc }); },
    now: () => clock,
    log: () => {},
  });

  const invoke = async (sub, { isStaff = false, note = null } = {}) => {
    const out = { replies: [], edits: [], deferred: false };
    const interaction = {
      user: { id: isStaff ? 'staff-1' : 'member-1' },
      member: { isStaff },
      options: {
        getSubcommand: () => sub,
        getString: (k) => (k === 'note' ? note : null),
      },
      reply: async (r) => { out.replies.push(r); },
      deferReply: async (r) => { out.deferred = true; out.deferOpts = r; },
      editReply: async (r) => { out.edits.push(r); },
    };
    await feat.handlers.translations(interaction);
    return out;
  };

  // Anyone can run /translations status (ephemeral), before and after baseline initialization.
  const beforeInit = await invoke('status', { isStaff: false });
  assert.equal(beforeInit.replies[0].flags, MessageFlags.Ephemeral);
  assert.match(beforeInit.replies[0].embeds[0].toJSON().description, /Baseline not initialized/);

  await feat.check(); // initialize baseline
  clock += HOUR;
  currentCatalogs = {
    game: { ...currentCatalogs.game, 'g.extra1': 'One', 'g.extra2': 'Two', 'g.extra3': 'Three', 'g.extra4': 'Four', 'g.extra5': 'Five' },
    launcher: currentCatalogs.launcher,
  };
  await feat.check({ fromPush: true });

  const status = await invoke('status', { isStaff: false });
  assert.equal(status.replies[0].flags, MessageFlags.Ephemeral);
  const statusDesc = status.replies[0].embeds[0].toJSON().description;
  assert.match(statusDesc, /\*\*Pending strings since last ping:\*\* 5/);
  assert.match(statusDesc, /Game: 5 new/);
  assert.match(statusDesc, /\*\*Last ping:\*\* Never/);

  // Non-staff is refused for /translations ping.
  const denied = await invoke('ping', { isStaff: false, note: 'hi' });
  assert.equal(denied.replies[0].flags, MessageFlags.Ephemeral);
  assert.match(denied.replies[0].content, /Only senior staff, the Translations lead, or #translations moderators/);
  assert.equal(sent.length, 0);

  // Staff can send a manual ping with a note; baseline resets and audit is logged.
  const ok = await invoke('ping', { isStaff: true, note: 'Crowdin refreshed manually!' });
  assert.equal(ok.deferred, true);
  assert.equal(ok.deferOpts.flags, MessageFlags.Ephemeral);
  assert.match(ok.edits[0].content, /Posted in #translations/);
  assert.match(ok.edits[0].content, /5 pending strings; baseline reset/);
  assert.equal(sent.length, 1);
  assert.match(sent[0].content, /^<@&555000111222333444>/);
  assert.match(sent[0].embeds[0].toJSON().description, /Crowdin refreshed manually!/);
  assert.equal(store.translations.pending.total, 0);
  assert.equal(audits.length, 1);

  // Second manual ping within 24h is blocked by the 24h anti-spam guard.
  clock += 12 * HOUR;
  const blocked = await invoke('ping', { isStaff: true });
  assert.equal(blocked.replies[0].flags, MessageFlags.Ephemeral);
  assert.match(blocked.replies[0].content, /24h anti-spam guard/);
  assert.equal(sent.length, 1);

  // After 24h, manual ping is allowed again.
  clock += 12 * HOUR;
  const okAgain = await invoke('ping', { isStaff: true, note: 'Round 2' });
  assert.equal(okAgain.deferred, true);
  assert.equal(sent.length, 2);
  assert.match(sent[1].embeds[0].toJSON().description, /Round 2/);
});

// ── canManageTranslations & /translations announce ───────────────────────────

function makeMember({ id, roleIds = [], guildId = cfg.HORIZON_GUILD_ID, senior = false } = {}) {
  return {
    id,
    user: { id },
    guild: { id: guildId },
    roles: { cache: new Map(roleIds.map((r) => [r, { id: r }])) },
    _senior: senior,
  };
}

test('canManageTranslations: allows Senior Staff, lead-translations, and CHANNEL_MODS.translations on Horizon only; refuses ordinary members', () => {
  const cocoId = cfg.CHANNEL_MODS.translations[0];
  const leadId = cfg.GOVERNANCE.roles['lead-translations'];
  const seniorCheck = (m) => !!m?._senior;

  // CHANNEL_MODS.translations (Coco) without Senior Staff -> allowed on Horizon, refused on another guild.
  assert.equal(
    featureTest.canManageTranslations(makeMember({ id: cocoId }), { guildId: cfg.HORIZON_GUILD_ID, roles: {}, seniorStaff: seniorCheck }),
    true,
  );
  assert.equal(
    featureTest.canManageTranslations(makeMember({ id: cocoId, guildId: '999999999999999999' }), { guildId: '999999999999999999', roles: {}, seniorStaff: seniorCheck }),
    false,
  );

  // lead-translations role without Senior Staff -> allowed on Horizon; on another guild, only via its own state.roles binding.
  assert.equal(
    featureTest.canManageTranslations(makeMember({ id: '2001', roleIds: [leadId] }), { guildId: cfg.HORIZON_GUILD_ID, roles: {}, seniorStaff: seniorCheck }),
    true,
  );
  assert.equal(
    featureTest.canManageTranslations(makeMember({ id: '2001', roleIds: [leadId], guildId: '999999999999999999' }), { guildId: '999999999999999999', roles: {}, seniorStaff: seniorCheck }),
    false,
  );
  assert.equal(
    featureTest.canManageTranslations(makeMember({ id: '2001', roleIds: ['local-lead'], guildId: '999999999999999999' }), { guildId: '999999999999999999', roles: { 'lead-translations': 'local-lead' }, seniorStaff: seniorCheck }),
    true,
  );

  // Senior staff -> allowed anywhere.
  assert.equal(
    featureTest.canManageTranslations(makeMember({ id: '3001', senior: true, guildId: '999999999999999999' }), { guildId: '999999999999999999', roles: {}, seniorStaff: seniorCheck }),
    true,
  );

  // Ordinary member -> refused.
  assert.equal(
    featureTest.canManageTranslations(makeMember({ id: '4001' }), { guildId: cfg.HORIZON_GUILD_ID, roles: {}, seniorStaff: seniorCheck }),
    false,
  );
  assert.equal(featureTest.canManageTranslations(null, { seniorStaff: seniorCheck }), false);
});

test('/translations ping: CHANNEL_MODS.translations and lead-translations can ping; missing guild role does not emit broken mention', async () => {
  let clock = T0;
  const cocoId = cfg.CHANNEL_MODS.translations[0];
  const leadId = cfg.GOVERNANCE.roles['lead-translations'];
  const ROLE_ID = '555000111222333444';
  const store = { roles: { translator: ROLE_ID }, channels: { translations: '1569353842317856778' } };
  const guildRoles = new Map([[ROLE_ID, { id: ROLE_ID, name: '🌐 Translator', managed: false }]]);
  const sent = [];
  const audits = [];

  const feat = featureTest.createTranslationsFeature({
    guildId: cfg.HORIZON_GUILD_ID,
    store,
    persist: () => {},
    getChannel: () => ({
      guild: { id: cfg.HORIZON_GUILD_ID, roles: { cache: guildRoles, fetch: async (id) => guildRoles.get(id) ?? null } },
      send: async (p) => { sent.push(p); return { id: 'm10', url: 'https://discord.com/channels/1/2/m10' }; },
    }),
    getRoleId: () => store.roles.translator,
    canPing: (member) => featureTest.canManageTranslations(member, { guildId: cfg.HORIZON_GUILD_ID, roles: store.roles, seniorStaff: () => false }),
    fetchCatalogs: async () => ({ game: makeCatalog(3, 'g'), launcher: makeCatalog(2, 'l') }),
    audit: async (title, desc) => { audits.push({ title, desc }); },
    now: () => clock,
    log: () => {},
  });

  const runPing = async (member, note = null) => {
    const out = { replies: [], edits: [], deferred: false };
    await feat.handlers.translations({
      guildId: cfg.HORIZON_GUILD_ID,
      user: { id: member.id },
      member,
      options: { getSubcommand: () => 'ping', getString: (k) => (k === 'note' ? note : null) },
      reply: async (r) => out.replies.push(r),
      deferReply: async (r) => { out.deferred = true; out.deferOpts = r; },
      editReply: async (r) => out.edits.push(r),
    });
    return out;
  };

  // Ordinary member is refused.
  const denied = await runPing(makeMember({ id: '9001' }));
  assert.equal(denied.replies[0].flags, MessageFlags.Ephemeral);
  assert.equal(sent.length, 0);

  // Coco (CHANNEL_MODS.translations, no Senior Staff) can ping.
  const cocoRes = await runPing(makeMember({ id: cocoId }), 'New batch!');
  assert.equal(cocoRes.deferred, true);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].allowedMentions, { parse: [], roles: [ROLE_ID] });
  assert.equal(audits.length, 1);

  // After 24h, lead-translations can ping; if role is missing from guild, mention is safely omitted.
  clock += 24 * HOUR;
  guildRoles.clear();
  const leadRes = await runPing(makeMember({ id: '9002', roleIds: [leadId] }), 'Round 2');
  assert.equal(leadRes.deferred, true);
  assert.equal(sent.length, 2);
  assert.doesNotMatch(sent[1].content, /<@&/);
  assert.deepEqual(sent[1].allowedMentions, { parse: [], roles: [] });
});

test('/translations announce: modal -> preview -> confirm flow for CHANNEL_MODS.translations & lead-translations, ping cooldown, cancel, and re-check', async () => {
  let clock = T0;
  const cocoId = cfg.CHANNEL_MODS.translations[0];
  const leadId = cfg.GOVERNANCE.roles['lead-translations'];
  const ROLE_ID = '555000111222333444';
  const store = { roles: { translator: ROLE_ID }, channels: { translations: '1569353842317856778' } };
  const guildRoles = new Map([[ROLE_ID, { id: ROLE_ID, name: '🌐 Translator', managed: false }]]);
  const liveMembers = new Map([
    [cocoId, makeMember({ id: cocoId })],
    ['lead-user', makeMember({ id: 'lead-user', roleIds: [leadId] })],
    ['plain-user', makeMember({ id: 'plain-user' })],
  ]);
  const sent = [];
  const audits = [];
  let saved = 0;

  const guild = {
    id: cfg.HORIZON_GUILD_ID,
    roles: { cache: guildRoles, fetch: async (id) => guildRoles.get(id) ?? null },
    members: { fetch: async ({ user, force }) => { assert.equal(force, true); return liveMembers.get(user) ?? null; } },
  };

  const feat = featureTest.createTranslationsFeature({
    guildId: cfg.HORIZON_GUILD_ID,
    store,
    persist: () => { saved++; },
    getChannel: () => ({
      guild,
      send: async (p) => { sent.push(p); return { id: `m${sent.length}`, url: `https://discord.com/channels/1/2/m${sent.length}` }; },
    }),
    getRoleId: () => store.roles.translator,
    canPing: (member) => featureTest.canManageTranslations(member, { guildId: cfg.HORIZON_GUILD_ID, roles: store.roles, seniorStaff: () => false }),
    audit: async (title, desc) => { audits.push({ title, desc }); },
    now: () => clock,
    log: () => {},
  });

  const makeInteraction = ({ userId, ping = null, customId, title, body, id = 'evt-1' } = {}) => {
    const member = liveMembers.get(userId);
    const out = { replies: [], edits: [], updates: [], modals: [], deferred: false };
    const interaction = {
      id,
      guildId: cfg.HORIZON_GUILD_ID,
      guild,
      user: { id: userId },
      member,
      customId,
      options: { getSubcommand: () => 'announce', getString: (k) => (k === 'ping' ? ping : null) },
      fields: { getTextInputValue: (k) => (k === 'title' ? (title ?? '') : body) },
      isModalSubmit: () => body !== undefined,
      isButton: () => body === undefined,
      showModal: async (m) => out.modals.push(m.toJSON()),
      reply: async (r) => out.replies.push(r),
      deferReply: async (r) => { out.deferred = true; out.deferOpts = r; },
      editReply: async (r) => out.edits.push(r),
      deferUpdate: async () => { out.deferred = true; },
      update: async (r) => out.updates.push(r),
    };
    return { interaction, out };
  };

  const openAndPreview = async ({ userId, ping = null, title = '', body }) => {
    const start = makeInteraction({ userId, ping });
    await feat.handlers.translations(start.interaction);
    assert.equal(start.out.modals.length, 1);
    const form = makeInteraction({ userId, customId: start.out.modals[0].custom_id, title, body });
    await feat.interact(form.interaction);
    assert.equal(form.out.deferOpts?.flags, MessageFlags.Ephemeral);
    const preview = form.out.edits.at(-1);
    const [postId, cancelId] = preview.components[0].toJSON().components.map((b) => b.custom_id);
    return { preview, postId, cancelId };
  };

  // 1. Ordinary member is refused.
  const denied = makeInteraction({ userId: 'plain-user', ping: 'none' });
  await feat.handlers.translations(denied.interaction);
  assert.equal(denied.out.replies[0].flags, MessageFlags.Ephemeral);
  assert.equal(denied.out.modals.length, 0);

  // 2. Coco (CHANNEL_MODS.translations) posts an unpinged announcement with title + body.
  const noPing = await openAndPreview({
    userId: cocoId,
    ping: 'none',
    title: 'Crowdin glossary updated',
    body: 'Please check the updated terms! @everyone <@&12345>',
  });
  assert.deepEqual(noPing.preview.allowedMentions, { parse: [] }, 'preview is always silent');
  assert.equal(sent.length, 0, 'nothing posted before confirm');

  // Another user cannot click Coco's Post button.
  const wrongUser = makeInteraction({ userId: 'lead-user', customId: noPing.postId });
  await feat.interact(wrongUser.interaction);
  assert.match(wrongUser.out.replies[0].content, /expired or belongs to another person/);

  // Confirming posts once (even on double-click) with empty allowedMentions.roles and logs audit.
  const confirm1 = makeInteraction({ userId: cocoId, customId: noPing.postId, id: 'btn-1' });
  const confirm1Dup = makeInteraction({ userId: cocoId, customId: noPing.postId, id: 'btn-2' });
  await Promise.all([feat.interact(confirm1.interaction), feat.interact(confirm1Dup.interaction)]);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].content, '**Crowdin glossary updated**\n\nPlease check the updated terms! @everyone <@&12345>');
  assert.deepEqual(sent[0].allowedMentions, { parse: [], roles: [] });
  assert.equal(sent[0].nonce, 'btn-1');
  assert.equal(sent[0].enforceNonce, true);
  assert.equal(audits.length, 1);
  assert.match(audits[0].desc, /No ping/);

  // Non-ping announcements have no long cooldown: a second one posts immediately.
  const noPing2 = await openAndPreview({ userId: cocoId, ping: null, body: 'Quick follow-up note' });
  await feat.interact(makeInteraction({ userId: cocoId, customId: noPing2.postId, id: 'btn-3' }).interaction);
  assert.equal(sent.length, 2);

  // 3. lead-translations posts an announcement pinging 🌐 Translator.
  const withPing = await openAndPreview({
    userId: 'lead-user',
    ping: 'translator',
    title: 'v26.3 freeze',
    body: 'Please finish reviews by Friday! @everyone',
  });
  assert.match(withPing.preview.content, new RegExp(`^<@&${ROLE_ID}>\\n\\n\\*\\*v26\\.3 freeze\\*\\*`));
  await feat.interact(makeInteraction({ userId: 'lead-user', customId: withPing.postId, id: 'btn-4' }).interaction);
  assert.equal(sent.length, 3);
  assert.deepEqual(sent[2].allowedMentions, { parse: [], roles: [ROLE_ID] });
  assert.equal(store.translations.lastAnnouncePingAt, clock);
  assert.ok(saved >= 1);
  assert.equal(audits.length, 3);
  assert.match(audits[2].desc, /🌐 Translator ping/);

  // Ping cooldown blocks another ping announcement within 6h, while non-ping is still allowed.
  clock += 2 * HOUR;
  const blockedPing = makeInteraction({ userId: cocoId, ping: 'translator' });
  await feat.handlers.translations(blockedPing.interaction);
  assert.equal(blockedPing.out.modals.length, 0);
  assert.match(blockedPing.out.replies[0].content, /sent recently/);

  // After 6h, ping announcement works again; Cancel discards without posting.
  clock += 4 * HOUR;
  const canceled = await openAndPreview({ userId: cocoId, ping: 'translator', body: 'Never mind' });
  const cancelClick = makeInteraction({ userId: cocoId, customId: canceled.cancelId });
  await feat.interact(cancelClick.interaction);
  assert.match(cancelClick.out.updates[0].content, /cancelled/i);
  assert.equal(sent.length, 3);

  // Revoked permissions on fresh guild fetch stop confirmation.
  const revoked = await openAndPreview({ userId: 'lead-user', ping: 'none', body: 'Testing revoke' });
  liveMembers.set('lead-user', makeMember({ id: 'lead-user', roleIds: [] }));
  const confirmRevoked = makeInteraction({ userId: 'lead-user', customId: revoked.postId });
  await feat.interact(confirmRevoked.interaction);
  assert.match(confirmRevoked.out.edits[0].content, /Only senior staff, the Translations lead, or #translations moderators/);
  assert.equal(sent.length, 3);
});
