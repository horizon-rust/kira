// Makes the server have everything config.js lists: roles, categories, channels, Community, texts, AutoMod, Onboarding, invite.
// ADDITIVE: it creates what is missing and never changes what exists (found by the ID it got the first time, in
// data/state.json, else by its name). The live server is the truth: on 2026-11-01 a plain run applied a stale LAYOUT to
// it. Changing what exists takes an explicit flag:
//   npm run setup                        creates what is missing, touches nothing else
//   npm run setup -- --apply-layout      prints what would change (channels, roles) and stops
//   npm run setup -- --apply-layout --yes   applies it: renames, retypes, topics, bitrates, overwrites, order,
//                                        roles, Onboarding, server guide, AutoMod rules, screening, Community settings
import {
  Client, GatewayIntentBits, ChannelType, PermissionFlagsBits as P, Routes,
  GuildVerificationLevel, GuildExplicitContentFilter, GuildDefaultMessageNotifications,
} from 'discord.js';
import { TEAMS, GUILD_ID, OWNER_ID, GOVERNANCE, SERVER, ROLES, RETIRED_ROLES, LAYOUT, RETIRED, REPLACED, RULES, HOWTO, GENERAL_CHAT_ID, PINNED_GENERAL_CHAT_ID, UNMANAGED_CHANNEL_IDS, channelBinding } from './config.js';
import { screeningBody, screeningUpToDate } from './screening.js';
import { applyAutomod } from './automod.js';
import { overwrites as permissionOverwrites } from './permissions.js';
import { load, save, claim } from './store.js';
import { unique, isCopy, ensureThread } from './adopt.js';
import { howToPost } from './texts.js';
import { tierIds, allTierIds, protection, channelProtectionScope } from './mod-tiers-kit.js';
import { parseArgs, findChannel, findCategory, syncedKeepChild, layoutDiff, rolesDiff, leaveAlone, keepQuarantine } from './layout-diff.js';
import { TYPES, updatesChannelId, channelData, hasOnboarding, onboardingBody, textPosts, forumGuides } from './setup-steps.js';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { exportChannel } from './archive.js';
import { createHash } from 'node:crypto';

// Set by main(): importing this file runs nothing (src/setup-steps.js holds what /kira-setup shares with it).
let options;
// APPLY: may change what exists. Without it, setup only creates what is missing.
let APPLY = false;
let state;
let client;
const log = (...a) => console.log('·', ...a);
const madeHere = new Set(); // the channels this run created (ensureChannels runs twice: before and after Community)

async function ensureRoles(guild) {
  const me = guild.members.me;
  await guild.members.fetch();
  // Roles of the old scope: deleted when nobody holds them, else kept as they are (never lossy).
  for (const key of RETIRED_ROLES) {
    const role = guild.roles.cache.get(state.roles[key]);
    if (role && !APPLY) continue; // deleting is a change to what exists
    if (role?.members.size) { log('kept retired role', role.name, `(${role.members.size} members hold it)`); continue; }
    if (role) { await role.delete('No longer used: the server is Horizon\'s only'); log('role removed', role.name); }
    delete state.roles[key];
  }
  save();
  for (const spec of ROLES) {
    if (spec.bind) {
      // A moderator tier: by its pinned id only. Never made, renamed or moved; --apply-layout sets its permissions.
      const id = tierIds(state.roles, guild.id)[spec.key];
      const role = id && guild.roles.cache.get(id);
      if (!role) { log('no', spec.name, `role (${id ?? 'no id'}); Kira never makes it`); continue; }
      if (APPLY) await role.edit({ permissions: spec.permissions.map((p) => P[p]) });
      state.roles[spec.key] = role.id;
      continue;
    }
    let role = guild.roles.cache.get(state.roles[spec.key] ?? state.roles[spec.was]);
    if (spec.managed) role ??= guild.roles.cache.find((r) => r.tags?.premiumSubscriberRole);
    role ??= guild.roles.cache.find((r) => r.name === spec.name);
    const hasGradient = role && (role.colors?.secondaryColor != null || role.colors?.tertiaryColor != null || role.colors?.secondary_color != null || role.colors?.tertiary_color != null);
    const data = { name: spec.name, ...(hasGradient ? {} : { colors: { primaryColor: spec.color } }), hoist: !!spec.hoist, mentionable: !!spec.mentionable };
    if (!spec.managed) data.permissions = (spec.permissions ?? []).map((p) => P[p]);
    if (role) { if (APPLY) await role.edit(data); }
    else if (spec.managed) { log('no', spec.name, 'role yet (Discord makes it)'); continue; }
    else { role = await guild.roles.create(data); log('role created', spec.name); }
    state.roles[spec.key] = role.id;
    if (spec.was) delete state.roles[spec.was];
  }
  // Order: the list is lowest first, with Kira's own role above all of them (so it can moderate everyone).
  const ordered = ROLES.filter((spec) => !spec.bind && state.roles[spec.key]);
  if (APPLY) {
    await guild.roles.setPositions([
      ...ordered.map((spec, i) => ({ role: state.roles[spec.key], position: i + 1 })),
      { role: me.roles.botRole.id, position: ordered.length + 1 },
    ]);
  }
  // The governed chart uses the actual title holders. Only the legacy chart identifies the server owner.
  if (!GOVERNANCE.on) {
    const owner = await guild.members.fetch(OWNER_ID);
    if (!owner.roles.cache.has(state.roles.owner)) await owner.roles.add(state.roles.owner);
  }
  save();
}

const overwrites = (guild, spec, staffCategory, existing) => permissionOverwrites(
  { everyone: guild.roles.everyone.id, kira: guild.members.me.id, owner: OWNER_ID, roles: state.roles }, spec, staffCategory,
  { existing });
// The 🔒 Quarantined role (src/features/modcases.js): its deny on an existing channel is kept when LAYOUT is applied.
const quarantineId = () => state.roles?.quarantined || state.ownRoles?.quarantined || TEAMS.quarantinedRole;
const existingOverwrites = (ch) => [...(ch?.permissionOverwrites?.cache.values() ?? [])];
const channelScope = (guild, channels = [...guild.channels.cache.values()]) => {
  const group = LAYOUT.find((g) => g.staff);
  const staff = new Set([state.channels['cat:' + group?.key], ...(group?.channels ?? []).flatMap((spec) => [state.channels[spec.key], spec.id])].filter(Boolean));
  return channelProtectionScope(state, channels, { guildId: guild.id, everyoneView: guild.roles.everyone.permissions.has(P.ViewChannel), staff });
};

// Channels another one replaced (REPLACED): every message exported to scratch/replaced-channels-<date>/ (not
// committed), then the channel deleted. A failed export keeps the channel (setup stops, nothing is lost).
async function replaced(guild) {
  if (!APPLY) return; // deleting channels is a change to what exists
  const dir = fileURLToPath(new URL(`../scratch/replaced-channels-${new Date().toISOString().slice(0, 10)}/`, import.meta.url));
  for (const { key, name, by } of REPLACED) {
    const ch = guild.channels.cache.get(channelBinding(state.channels, key)) ?? unique([...guild.channels.cache.filter((c) => c.id !== GENERAL_CHAT_ID && !UNMANAGED_CHANNEL_IDS.has(c.id) && c.name === name && c.isTextBased() && !c.isVoiceBased()).values()], `channel #${name}`);
    if (ch) {
      if (protection(ch, channelScope(guild))) continue;
      const n = await exportChannel(ch, name, dir);
      log('exported', `#${name}:`, n, 'messages →', dir);
      await ch.delete(`Replaced by #${by}`);
      log('removed', name, `(replaced by #${by})`);
    }
    delete state.channels[key];
    save();
  }
  if (state.messages.workguide) { delete state.messages.workguide; save(); } // the guide of #work-board
}

async function ensureChannels(guild, community) {
  const bitrate = guild.maximumBitrate; // 128 kbps with the server's boosts
  for (const key of RETIRED) {
    const ch = guild.channels.cache.get(channelBinding(state.channels, key));
    if (ch && (!APPLY || protection(ch, channelScope(guild)))) continue;
    if (ch) {
      const humans = ch.isTextBased() && !ch.isVoiceBased() ? (await ch.messages.fetch({ limit: 50 })).filter((m) => !m.author.bot).size : ch.members?.size ?? 0;
      if (humans) { log('kept retired', ch.name, '(members wrote in it)'); continue; }
      await ch.delete('No longer in the layout'); log('removed', ch.name);
    }
    delete state.channels[key];
  }
  for (const group of LAYOUT) {
    const ckey = 'cat:' + group.key;
    state.channels[ckey] ??= state.channels['cat:' + group.was];
    if (group.was) delete state.channels['cat:' + group.was];
    let cat = findCategory(group, guild.channels.cache.values(), state);
    if (cat && !state.channels[ckey]) log('category found', group.category);
    // A `keep` category (empty on the live server, kept by hand): recorded, never made, edited, moved or deleted.
    if (group.keep) { if (cat) { state.channels[ckey] = cat.id; save(); } continue; }
    if (cat && channelScope(guild).excluded.has(String(cat.id))) continue;
    const catData = { name: group.category, type: ChannelType.GuildCategory, permissionOverwrites: group.staff ? overwrites(guild, { staff: true }) : [] };
    if (cat) {
      const held = APPLY && syncedKeepChild(LAYOUT, cat, [...guild.channels.cache.values()], state);
      if (held) log('category left alone', `${group.category}: #${held.name} is kept and synced to its permissions`);
      if (APPLY && !held && !protection(cat, channelScope(guild))) {
        await cat.edit({ ...catData, permissionOverwrites: keepQuarantine(catData.permissionOverwrites, existingOverwrites(cat), quarantineId()) });
      } else if (APPLY && cat.name !== group.category) {
        // Renaming a category does not replace the permissions shared with a reserved child.
        await cat.setName(group.category);
      }
    } else { cat = await guild.channels.create(catData); log('category created', group.category); }
    state.channels[ckey] = cat.id;
    save();

    for (const spec of group.channels) {
      const wanted = TYPES[spec.type];
      // Forums and announcement channels need Community: until it's on, announcements is a text channel and forums wait.
      if (!community && spec.type === 'forum') continue;
      const type = !community && spec.type === 'announcement' ? ChannelType.GuildText : wanted;
      if (spec.was && !state.channels[spec.key] && state.channels[spec.was]) { state.channels[spec.key] = state.channels[spec.was]; delete state.channels[spec.was]; delete state.messages['howto:' + spec.was]; }
      // By the ID in state, else the one in LAYOUT, else by name. Horizon's #general-chat uses its pinned ID.
      // An existing channel is never touched unless APPLY; a missing one is made in its category.
      // Announcement channels may stand where LAYOUT says text (and the other way round), when Community was off at the time.
      let ch = findChannel(spec, guild.channels.cache.values(), state, { type, skip: (c) => !!state.rooms?.[c.id] });
      if (ch && !state.channels[spec.key]) log('channel found', spec.name);
      const scope = channelScope(guild);
      if (ch && (leaveAlone(spec, ch, { apply: APPLY, madeHere }) || protection(ch, scope) || (ch.parentId !== cat.id && protection(cat, { ...scope, channels: [] })))) {
        state.channels[spec.key] = ch.id;
        save();
        continue;
      }
      const existing = ch ? existingOverwrites(ch) : undefined;
      const data = channelData({ spec, cat, ch, state, overwrites: overwrites(guild, spec, group.staff, existing), existing, quarantine: quarantineId(), bitrate });
      if (ch && ch.type !== type) await ch.setType(type);
      if (ch) await ch.edit(data);
      else { ch = await guild.channels.create({ ...data, type }); madeHere.add(ch.id); log('channel created', spec.name); }
      state.channels[spec.key] = ch.id;
      save(); // right away: a crash later must not make it create the channel again
    }
  }
  save();
}

// Puts categories and channels in the order of LAYOUT; removes empty categories that are no longer in it.
async function order(guild) {
  if (!APPLY) return; // moving and removing categories is a change to what exists
  await guild.channels.fetch();
  const keep = new Set(LAYOUT.map((g) => state.channels['cat:' + g.key]));
  const rooms = new Set(Object.keys(state.rooms ?? {}));
  // Only categories Kira made (or Discord's defaults), never one made by hand.
  const mine = new Map(Object.entries(state.channels).filter(([k]) => k.startsWith('cat:')).map(([k, v]) => [v, k]));
  const scope = channelScope(guild);
  for (const cat of guild.channels.cache.filter((c) => c.type === ChannelType.GuildCategory).values()) {
    if (keep.has(cat.id) || protection(cat, scope) || guild.channels.cache.some((c) => c.parentId === cat.id)) continue;
    if (!mine.has(cat.id) && !['Text Channels', 'Voice Channels'].includes(cat.name)) continue;
    await cat.delete('No longer in the layout'); log('removed category', cat.name);
    if (mine.has(cat.id)) delete state.channels[mine.get(cat.id)];
  }
  save();
  const positions = [];
  LAYOUT.forEach((group, i) => {
    if (!group.keep) positions.push({ channel: state.channels['cat:' + group.key], position: i });
    group.channels.forEach((spec, j) => { if (!spec.keep) positions.push({ channel: state.channels[spec.key], position: j }); });
  });
  await guild.channels.setPositions(positions.filter((p) => p.channel && !rooms.has(p.channel) && !protection(guild.channels.cache.get(p.channel) ?? { id: p.channel }, scope)));
}

// What every member can do by default. No @everyone, no TTS, no threads in text channels (forum posts
// and replies still work), no user-installed apps posting in channels.
const EVERYONE = [
  'ViewChannel', 'CreateInstantInvite', 'ChangeNickname', 'SendMessages', 'SendMessagesInThreads', 'EmbedLinks',
  'AttachFiles', 'AddReactions', 'UseExternalEmojis', 'UseExternalStickers', 'ReadMessageHistory', 'UseApplicationCommands',
  'SendVoiceMessages', 'SendPolls', 'Connect', 'Speak', 'Stream', 'UseVAD', 'RequestToSpeak', 'UseEmbeddedActivities', 'UseSoundboard',
];

async function enableCommunity(guild) {
  const scope = channelScope(guild);
  // On a guild with no default View Channel, a reserved room can rely on that restriction.
  const keepViewOff = !scope.everyoneView && scope.channels.some((ch) => protection(ch, scope));
  const defaults = keepViewOff ? EVERYONE.filter((p) => p !== 'ViewChannel') : EVERYONE;
  await guild.roles.everyone.setPermissions(defaults.map((p) => P[p]), 'safe defaults');
  const settings = {
    verificationLevel: GuildVerificationLevel.High, // verified e-mail, account older than 5 minutes, 10 minutes on the server before talking
    explicitContentFilter: GuildExplicitContentFilter.AllMembers,
    defaultMessageNotifications: GuildDefaultMessageNotifications.OnlyMentions,
    systemChannel: null, // Kira greets newcomers itself
    rulesChannel: state.channels.rules,
    publicUpdatesChannel: updatesChannelId(guild, state), // Discord's Community Updates: staff-only
    afkChannel: null,
    name: SERVER.name,
    description: SERVER.description,
    preferredLocale: 'en-US',
  };
  if (!guild.features.includes('COMMUNITY')) settings.features = [...guild.features, 'COMMUNITY'];
  await guild.edit(settings);
  log('community', settings.features ? 'enabled' : 'on');
  // Kira's About me: the application's description.
  const app = await client.rest.get(Routes.currentApplication());
  if (app.description !== SERVER.about) {
    await client.rest.patch(Routes.currentApplication(), { body: { description: SERVER.about } });
    log('about me updated');
  }
  // The server icon: uploaded again only when the file changes (state.icon is its hash).
  const icon = readFileSync(new URL(`../${SERVER.icon}`, import.meta.url));
  const hash = createHash('sha256').update(icon).digest('hex');
  if (state.icon !== hash || !guild.icon) {
    await guild.setIcon(icon);
    state.icon = hash;
    save();
    log('server icon set');
  }
}

// Sends a message once and keeps editing that same message on later runs.
async function upsert(guild, key, channelKey, payload) {
  const ch = guild.channels.cache.get(state.channels[channelKey]);
  let msg = state.messages[key] && await ch.messages.fetch(state.messages[key]).catch(() => null);
  if (!msg) {
    const copies = [...(await ch.messages.fetch({ limit: 50 })).filter((m) => isCopy(m, client.user.id, payload)).values()];
    msg = unique(copies, `the message ${key}`);
    if (msg) log('message found', key);
  }
  if (msg) await msg.edit(payload);
  else { msg = await ch.send(payload); log('posted', key); }
  state.messages[key] = msg.id;
  save();
  return msg;
}

// The guide of one forum: found by the ID in the state, else by its name among Kira's posts of that forum
// (active and archived), else made. Found twice → setup stops. Then locked and pinned.
async function howTo(guild, spec) {
  const forum = guild.channels.cache.get(state.channels[spec.key]);
  const key = 'howto:' + spec.key;
  const payload = howToPost(spec, state);
  const readMe = forum.availableTags.find((t) => t.name === HOWTO.tag[1])?.id;
  const { thread, created } = await ensureThread({
    id: state.messages[key],
    fetchById: (id) => guild.channels.fetch(id),
    list: async () => {
      const active = (await forum.threads.fetchActive()).threads;
      const archived = (await forum.threads.fetchArchived({ type: 'public', limit: 100 })).threads;
      return [...active.values(), ...archived.values()];
    },
    match: (t) => t.parentId === forum.id && t.ownerId === client.user.id && t.name === HOWTO.name,
    create: () => forum.threads.create({ name: HOWTO.name, message: payload, appliedTags: readMe ? [readMe] : [] }),
    label: `the "${HOWTO.name}" post of #${spec.name}`,
  });
  state.messages[key] = thread.id;
  save(); // right away: a crash later must not make it post the guide again
  if (created) log('how-to posted', spec.name);
  else {
    if (thread.archived) await thread.setArchived(false).catch(() => {});
    const starter = await thread.fetchStarterMessage().catch(() => null);
    if (starter) await starter.edit(payload);
    if (thread.name !== HOWTO.name) await thread.setName(HOWTO.name).catch(() => {});
    log('how-to found', spec.name);
  }
  if (!thread.locked) await thread.setLocked(true).catch(() => {});
  if (!thread.flags.has('Pinned')) await thread.pin().catch((e) => log('pin', spec.name, e.message));
}

async function posts(guild) {
  // One start post (2026-11-22): the welcome, the official server, the role buttons and the disclaimer. The separate
  // roles message it replaces is Kira's own and is deleted once; the old #horizon-info and #join-server posts stay
  // where they are (archived) and are no longer edited.
  const [welcome, ...rest] = textPosts(state);
  await upsert(guild, welcome.key, welcome.channel, welcome.payload);
  if (state.messages.roles) {
    const old = await guild.channels.cache.get(state.channels.welcome)?.messages.fetch(state.messages.roles).catch(() => null);
    if (old?.author.id === client.user.id) { await old.delete().catch(() => {}); log('removed', 'the old roles message (now in the start post)'); }
    delete state.messages.roles;
  }
  for (const key of ['horizon', 'officialserver', 'pin:introductions']) delete state.messages[key];
  for (const post of rest) {
    const msg = await upsert(guild, post.key, post.channel, post.payload);
    if (post.pin && !msg.pinned) await msg.pin().catch(() => {});
  }
  for (const spec of forumGuides()) await howTo(guild, spec);
  // The old catalogue of Ludovic's projects (#projects) was deleted with the server's old scope.
  for (const key of Object.keys(state.messages)) if (key.startsWith('project:')) delete state.messages[key];
  save();
}

// Missing rules are made; existing ones are edited only with APPLY.
const automod = (guild) => applyAutomod(guild, { modlog: state.channels.modlog, mods: allTierIds(state.roles, guild.id), team: state.roles.team }, log, { update: APPLY });

async function onboarding(guild) {
  // An Onboarding that already has questions is managed manually: replaced only with --apply-layout --yes.
  const current = await client.rest.get(Routes.guildOnboarding(guild.id));
  if (!APPLY && hasOnboarding(current)) return log('onboarding: left as it is');
  let n = 0;
  const id = () => String(((BigInt(Date.now()) - 1420070400000n) << 22n) + BigInt(n++));
  const body = onboardingBody(state, id, current, guild.id);
  await client.rest.put(Routes.guildOnboarding(guild.id), { body });
  log('onboarding:', body.prompts.length, 'questions');
}

// The Server Guide (Discord's "home" for newcomers): project welcome, starter tasks, and Resource Pages.
async function serverGuide(guild) {
  if (!APPLY) return;
  const c = state.channels;
  const action = (key, type, title, description, emoji) => ({ channel_id: c[key], action_type: type, title, description, emoji: { name: emoji } });
  const res = (key, title, description, emoji) => ({ channel_id: c[key], title, description, emoji: { name: emoji } });
  const body = {
    enabled: true,
    welcome_message: {
      author_ids: [client.user?.id ?? OWNER_ID],
      message: "Welcome to Horizon! We’re building a community-led rewrite of Minecraft: Java Edition in Rust. Use the Resource Pages below to download Horizon, read the rules, and pick your roles — then come say hi in #general-chat. Unofficial fan project, not affiliated with Mojang or Microsoft.",
    },
    new_member_actions: [
      action('showcase', 0, 'Check out player builds in #showcase', 'Screenshots, clips, builds, and mods made in Horizon', '🖼️'),
      action('horizonideas', 0, 'Browse or vote on ideas in #suggestions', 'Upvote ideas or share your own', '💡'),
      action('general', 1, 'Say hi in #general-chat', 'Talk about Horizon or hang out', '💬'),
    ],
    // Resource pages must be regular read-only text channels (not announcement channels).
    resource_channels: [
      res('welcome', '🚀 PLAY HORIZON & PICK ROLES', 'Download the launcher, join play.playhorizon.dev, and grab your ping & modder roles.', '🚀'),
      res('rules', '📜 SERVER RULES', 'READ FIRST. Moderation rules and how warnings, timeouts, and bans work.', '📜'),
      res('faq', '❓ QUICK FAQ', 'Downloads, crashes, bug reports, mods, and contributing.', '❓'),
      res('sponsors', '💚 SUPPORT HORIZON', 'Back Horizon on Open Collective (all finances public) or Sculk Hosting.', '💚'),
    ],
  };
  try {
    await client.rest.put(`/guilds/${guild.id}/new-member-welcome`, { body });
    log('server guide on');
  } catch (e) {
    log('server guide: bots cannot set it ("Bots cannot use this endpoint"): a server administrator applies state.serverGuide by hand in Server Settings → Onboarding');
    state.serverGuide = body; // so it can be applied another way
    save();
  }
}

// Rules screening: new members read the rules and agree before they talk. Built from RULES, only ever turned on.
async function screening(guild) {
  const route = `/guilds/${guild.id}/member-verification`;
  const body = screeningBody(RULES);
  try {
    if (!APPLY && guild.features.includes('MEMBER_VERIFICATION_GATE_ENABLED')) return log('rules screening: left as it is');
    const current = await client.rest.get(route).catch(() => null);
    if (screeningUpToDate(current, body, guild.features.includes('MEMBER_VERIFICATION_GATE_ENABLED'))) return log('rules screening up to date');
    await client.rest.patch(route, { body });
    log('rules screening on,', body.form_fields[0].values.length, 'rules');
  } catch (e) {
    log('rules screening:', e.message); // setup goes on; screening is left as it is (never switched off)
  }
}

async function invite(guild) {
  const welcome = guild.channels.cache.get(state.channels.welcome);
  const invites = await guild.invites.fetch();
  let inv = state.invite && invites.get(state.invite);
  inv ??= invites.find((i) => i.inviterId === client.user.id && i.maxAge === 0 && i.maxUses === 0 && i.channelId === state.channels.welcome);
  if (!inv) {
    inv = await welcome.createInvite({ maxAge: 0, maxUses: 0, unique: true, reason: 'Permanent invite (playhorizon.dev, README)' });
    state.invite = inv.code;
    save();
  }
  return `https://discord.gg/${inv.code}`;
}

// --apply-layout without --yes: what applying LAYOUT and ROLES would change, and nothing else happens.
async function dryRun(guild) {
  const live = await client.rest.get(Routes.guildChannels(guild.id));
  const roles = await client.rest.get(Routes.guildRoles(guild.id));
  const bitrate = guild.maximumBitrate;
  const ids = { everyone: guild.roles.everyone.id, kira: guild.members.me.id, owner: OWNER_ID, roles: state.roles };
  const wantedOverwrites = (spec, group, kind, existing) => kind === 'category'
    ? (group.staff ? permissionOverwrites(ids, { staff: true }, undefined) : [])
    : permissionOverwrites(ids, spec, group.staff, { existing });
  const lines = [...layoutDiff({ layout: LAYOUT, live, state, wantedOverwrites, bitrate, quarantine: quarantineId(), scope: channelScope(guild, live) }), ...rolesDiff({ roles: ROLES, live: roles, state, guildId: guild.id })];
  for (const l of lines) console.log('~', l);
  console.log(lines.length ? `${lines.length} change(s) to channels and roles.` : 'Channels and roles already match LAYOUT.');
  console.log('Also re-applied by --yes: Onboarding questions, server guide, AutoMod rules, rules screening, Community settings, role order, channel order, retired and replaced channels.');
  console.log('Dry run: nothing changed. Add --yes to apply.');
}

export function main(argv = process.argv.slice(2)) {
  try { options = parseArgs(argv); } catch (e) { console.error(e.message); process.exit(2); }
  APPLY = options.mode === 'apply';
  claim('setup');
  state = load();
  client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers] });
  client.once('clientReady', run);
  client.login(process.env.DISCORD_TOKEN);
}

async function run() {
  try {
    const guild = await client.guilds.fetch(GUILD_ID);
    await guild.channels.fetch();
    await guild.roles.fetch();
    if (options.mode === 'diff') { await guild.members.fetchMe(); return await dryRun(guild); }
    if (PINNED_GENERAL_CHAT_ID && !guild.channels.cache.has(PINNED_GENERAL_CHAT_ID)) {
      throw new Error(`#general-chat is missing (${PINNED_GENERAL_CHAT_ID}); setup stopped before writes`);
    }
    await ensureRoles(guild);
    await ensureChannels(guild, guild.features.includes('COMMUNITY'));
    // Community settings (verification level, @everyone's permissions, icon…): set once, when Community is turned on.
    if (APPLY || !guild.features.includes('COMMUNITY')) await enableCommunity(guild);
    await guild.fetch();
    await ensureChannels(guild, true); // forums and the announcement channel, now that Community is on
    await replaced(guild); // after the channels that replace them exist
    await onboarding(guild);
    await serverGuide(guild);
    await order(guild);
    await posts(guild);
    await automod(guild);
    await screening(guild);
    console.log('invite', await invite(guild));
    console.log('done');
  } catch (e) {
    console.error(e.rawError ? JSON.stringify(e.rawError.errors ?? e.rawError, null, 1) : e);
    process.exitCode = 1;
  } finally {
    client.destroy();
  }
}

// `npm run setup` (node src/setup.js): run. Imported (tests, tools): nothing happens.
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) main();
