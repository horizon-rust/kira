// Everything Kira knows about the server: its layout, its texts and its feeds.
// `npm run setup` creates what this file lists and the server lacks, and changes nothing that exists (README: Setup is
// additive); `--apply-layout --yes` makes the server match it. The bot reads the same file at runtime.
// Since 2026-10-14 the server is Horizon's alone: the channels about Ludovic's other projects, videos and
// music were deleted (their messages were exported first), and the roles of the old scope are gone (RETIRED_ROLES).

// GUILD_ID and KIRA_OWNER_ID override these two for a copy run against your own test server (README: Run your own copy).
const envId = (name) => (/^\d{17,20}$/.test((process.env[name] ?? '').trim()) ? process.env[name].trim() : null);
export const HORIZON_GUILD_ID = '1559227979002028052';
export const GUILD_ID = envId('GUILD_ID') ?? HORIZON_GUILD_ID;
export const OWNER_ID = envId('KIRA_OWNER_ID') ?? '437262688930889730'; // Kacper (kacpherek); Ludovic (622720516779802630) left the project
export const SERVER = {
  name: 'Horizon',
  description: 'Minecraft Java Edition rewritten in Rust. Bugs, ideas, releases. playhorizon.dev · Not affiliated with Mojang/Microsoft.', // 120 max
  // Kira's About me (the application's description, 400 max).
  about: "Kira, Horizon's front desk 🌅 /report a bug (it becomes a GitHub issue), ask /roadmap what's being built, /claim a task. I post every release and what changed in #dev-updates, and help the mods keep things friendly. /help for the rest, or DM me to reach the mods. playhorizon.dev/hub",
  // Horizon's mark (horizon repo, docs/media/brand/social): the server icon and Kira's own avatar, on violet so
  // Kira reads apart from the project. src/brand.js applies them when they change.
  icon: 'assets/horizon-icon.png', // Horizon's avatar.svg at 512 px (README: Discord brand assets)
  avatar: 'assets/kira-avatar.png', // from assets/kira-avatar.svg
};

export const LINKS = {
  horizon: 'https://github.com/horizon-rust/horizon',
  horizonSite: 'https://playhorizon.dev',
  hub: 'https://playhorizon.dev/hub', // the roadmap, the kanban, the journal and how to help
  horizonLauncher: 'https://github.com/horizon-rust/horizon/releases?q=launcher&expanded=true',
  horizonIssues: 'https://github.com/horizon-rust/horizon/issues',
  horizonPulls: 'https://github.com/horizon-rust/horizon/pulls',
  crowdin: 'https://crowdin.com/project/horizon-client',
};

export const COLOR = 0xf2a33a; // sunrise orange, for Horizon

// Kira's MCP endpoint, for contributors' agents: one value (KIRA_MCP_URL) used by /agent connect, /help and the
// announcements, which Kira edits in place when it changes.
export const MCP_URL = process.env.KIRA_MCP_URL || 'https://mcp.playhorizon.dev/mcp';

// How to add Kira to an agent. `token`: the real one (in /agent connect's private answer) or a placeholder.
export const agentSnippets = (url, token) => [
  '**Claude Code**',
  '```',
  `claude mcp add --transport http kira ${url} --header "Authorization: Bearer ${token}"`,
  '```',
  '**Codex** (`~/.codex/config.toml`), with the token in the `KIRA_TOKEN` environment variable:',
  '```toml',
  '[mcp_servers.kira]',
  `url = "${url}"`,
  'bearer_token_env_var = "KIRA_TOKEN"',
  '```',
  '**Cursor** (`.cursor/mcp.json` or `~/.cursor/mcp.json`), with `KIRA_TOKEN` set too:',
  '```json',
  `{ "mcpServers": { "kira": { "url": "${url}", "headers": { "Authorization": "Bearer \${env:KIRA_TOKEN}" } } } }`,
  '```',
].join('\n');

// Roles, from lowest to highest. `self`: members can pick it (Onboarding and the buttons in #start-here).
// `was`: the key it had before, so setup renames the role instead of making a new one. `about`: what it is and how
// you get it, for Kira's AI answers (the server guide, src/texts.js); level roles share one line there.
export const ROLES = [
  // Mods' /quarantine (2026-11-01, instead of most bans): it hides every channel but #appeal, where the member fills in
  // the appeal form. Kira adds the one deny overwrite it needs to each channel (src/features/modcases.js).
  { key: 'quarantined', name: '🔒 Quarantined', color: 0x4f545c, about: 'given by the mods instead of a ban: only #appeal is visible until the appeal is decided.' },
  { key: 'releases', name: '📦 Releases', color: 0x5aa9ff, self: true, label: 'Every release', about: 'follows new Horizon versions in #releases (no pings). A button in #start-here.' },
  { key: 'horizon', name: '📣 Big news', color: COLOR, self: true, label: 'Big news', about: 'pinged for big Horizon news in #announcements. A button in #start-here.' },
  { key: 'translator', name: '🌐 Translator', color: 0x2ecc71, self: true, label: 'Translations', about: 'pinged in #translations when a batch of new strings lands on Crowdin (at most once a week). Pick it in Channels & Roles or #start-here.' },
  // Not a role to pick: a merged PR in Horizon, verified with /verify-github (src/features/contributors.js). It opens #contributors.
  { key: 'contributor', was: 'ai', name: '🛠️ Contributor', color: 0x9b7bff, self: false, label: 'Contributor', about: 'for a merged pull request in Horizon, not a button: `/link-github`, then `/verify-github`. It lets you write in #contributors.' },
  { key: 'modder', name: '🧩 Modder', color: 0x4cc38a, self: true, label: 'Modder', about: 'you make or use Horizon mods. A button in #start-here.' },
  { key: 'lvl5', name: 'lvl 5', color: 0x95a5a6, level: 5 },
  { key: 'lvl10', name: 'lvl 10', color: 0x7ed6df, level: 10 },
  { key: 'lvl20', name: 'lvl 20', color: 0x22a6b3, level: 20 },
  { key: 'lvl30', name: 'lvl 30', color: 0xf0932b, level: 30 },
  { key: 'lvl50', name: 'lvl 50', color: 0xeb4d4b, level: 50, hoist: true },
  // Contributor ranks (Ludovic, 2026-11-09): Minecraft ores above 🛠️ Contributor, earned by the merged pull requests in
  // the configured Horizon repositories, summed (`CONTRIBUTORS.rankRepos` defines them). A member holds
  // only their highest one, plus 🛠️ Contributor. Hoisted above the level roles so they show in the member list; no
  // permissions. Made by POST /admin/contributor-ranks (src/features/contributors.js), or by setup.
  { key: 'iron', name: '⛏️ Iron', color: 0xc9ced6, hoist: true, rank: true, about: 'a contributor rank: 10 merged pull requests in Horizon core repositories, summed. `/rank` shows yours, `/ranks` the top 10.' },
  { key: 'gold', name: '🥇 Gold', color: 0xf5c542, hoist: true, rank: true, about: 'a contributor rank: 40 merged pull requests in Horizon core repositories, summed.' },
  { key: 'diamond', name: '💎 Diamond', color: 0x4fe3e8, hoist: true, rank: true, about: 'a contributor rank: 100 merged pull requests in Horizon core repositories, summed.' },
  { key: 'netherite', name: '🟪 Netherite', color: 0x76608a, hoist: true, rank: true, about: 'the highest contributor rank: 200 merged pull requests in Horizon core repositories, summed.' },
  { key: 'booster', managed: 'premium_subscriber', name: '💎 Booster', color: 0xf47fff, hoist: true, about: 'given by Discord to members who boost the server.' },
  { key: 'tester', name: '🧪 Horizon Tester', color: 0xffd166, hoist: true, about: 'given by the staff by hand.' },
  // Given by Ludovic by hand. 💚 Sponsor: who sponsors Horizon (Sculk Hosting's owner, 2026-10-27).
  { key: 'sponsor', name: '💚 Sponsor', color: 0x2ecc40, hoist: true, about: 'for those who support Horizon on its Open Collective: DM Kira and the mods give it. Every way to support Horizon is in #sponsors.' },
  // Ludovic, 2026-10-30: members who help players in #support. No permission of its own: it answers anywhere in
  // that forum and manages its posts (the solved tag, closing) there only (`helpers` in LAYOUT). Council recruits helpers directly by default.
  { key: 'support', name: '🤝 Support', color: 0x1abc9c, hoist: true, label: 'Support', about: 'members who help players in #support: they answer every post there and mark it solved. The mods give it.' },
  // The moderator tiers (owner, 2026-11-23; MOD_TIERS below): the one 🛡️ Mod role became three, and the old one is
  // retired. `bind`: the role is found by its pinned id only, never by name, and setup never makes, renames,
  // recolours or moves it; `/kira-setup step:role-definitions` (the council) may only bring its permissions back to
  // these, which are the live ones of 2026-11-23.
  {
    key: 'juniormod', bind: true, name: '🛡️ Mod',
    about: 'moderators for the day-to-day: warnings, deleting messages, threads, timeouts and timeout appeals. Kicks, bans and quarantines go to a Senior Mod or the Chief of Mods.',
    permissions: ['ViewAuditLog', 'ModerateMembers', 'ManageMessages', 'ManageThreads'],
  },
  {
    key: 'seniormod', bind: true, name: '🛡️ Senior Mod',
    about: 'moderators who also kick and ban, and take what a Mod escalates.',
    permissions: ['ViewAuditLog', 'ManageNicknames', 'KickMembers', 'BanMembers', 'ModerateMembers', 'ManageMessages', 'BypassSlowmode', 'ManageThreads', 'MuteMembers', 'DeafenMembers', 'MoveMembers', 'UseEmbeddedActivities', 'UseExternalApps', 'ManageChannels', 'ManageRoles'],
  },
  // Ludovic, 2026-11-02: pointofpressure leads the mods. The owner, 2026-11-23: a Senior Mod's permissions.
  {
    key: 'chiefmod', bind: true, name: '🛡️ Chief of Mods',
    about: "leads the moderators: a Senior Mod's permissions, and the first person to reach for moderation questions.",
    permissions: ['ViewAuditLog', 'ManageNicknames', 'KickMembers', 'BanMembers', 'ModerateMembers', 'ManageMessages', 'BypassSlowmode', 'ManageThreads', 'MuteMembers', 'DeafenMembers', 'MoveMembers', 'UseEmbeddedActivities', 'UseExternalApps', 'ManageChannels', 'ManageRoles'],
  },
  // The core contributors who review and merge (GitHub team horizon-team). Ludovic, 2026-10-28: they moderate too, with
  // the mods' permissions and the staff channels, and show above the mods. Writes in #contributors; the only role in
  // #horizon-team.
  {
    key: 'team', name: '🌌 Horizon Team', color: 0x9b59b6, hoist: true,
    about: "Horizon's maintainers and core contributors: they review and merge, and moderate too.",
    permissions: ['KickMembers', 'BanMembers', 'ModerateMembers', 'ManageMessages', 'ManageThreads', 'ManageNicknames', 'ViewAuditLog', 'MuteMembers', 'DeafenMembers', 'MoveMembers', 'BypassSlowmode', 'MentionEveryone', 'UseEmbeddedActivities', 'UseExternalApps'],
  },
  { key: 'owner', name: '👑 Founder', color: 0xf2a33a, hoist: true, owner: true, about: "Ludovic, who started Horizon and owns the server." },
];

// Roles of the old, all-projects server. Setup deletes each one nobody holds; one a member holds stays
// (renamed by nobody) until it can go without taking something away from someone.
export const RETIRED_ROLES = ['videos', 'beatmaker', 'rapper', 'singer', 'youtuber', 'editor', 'designer'];

// The moderator tiers' role ids on Horizon's server (src/mod-tiers-kit.js). `legacy`: the retired 🛡️ Mod (legacy). Kira never
// binds, makes, gives, pings or exempts it, and never deletes it either: a person does, by hand. Setup only forgets
// its old binding (state.roles.mod); the mod-tiers setup migration copies its channel overwrites to the tiers.
export const MOD_TIERS = {
  legacy: '1559242168864997537',
  roles: { juniormod: '1574263454804746270', seniormod: '1574263940219928696', chiefmod: '1566825954792181864' },
};

// Channel types: text, voice, forum, announcement. slowmode: seconds between two messages of a member (setup sets it).
// readonly: everyone reads, the Horizon Team posts (staffPost: the mods too), and existing member exceptions are kept.
// writers: everyone reads, only staff, Kira and these roles post. staff: only mods see it. posts: 'staff' → only staff open forum posts.
// locked: a voice channel nobody joins by themselves (Ludovic or a mod moves people in). lobby: join it to get your own room.
// Forums: `guide` is the post guidelines Discord shows above the forum (with the template) and the text of the
// locked, pinned HOWTO post (one per forum that has a template);
// `template` is what a post must look like; `check` is what Kira verifies on each new post (missing → it asks,
// still missing after an hour → the post is closed); `tags` are [emoji, name, staffOnly]; `done` is the tag
// /done puts on a post (solved, taken, found…); `react` the reactions Kira adds; `every` the minimum time
// between two posts by the same member (seconds); `gallery` for media forums.
// `was` on a category: the name it had, so setup moves it instead of making a new one.
// LAYOUT follows the live server (2026-11-22): `name` is the channel's exact name there, decoration included
// ("💬・general-chat"); texts write #general-chat. `aka`: names the channel or category went by, found by setup
// and by texts' #mentions. `id`: pins a channel that exists (setup never makes a second one). `bitrate`: a voice channel's.
// `keep`: a channel that lives outside its group's category on the live server: setup records its id and leaves it
// alone, even with --apply-layout (no move, rename, topic or permission change); made in the group only when missing.
// `keep` on a category (no channels): recorded when it exists, never made, edited, moved or deleted.
// Not in LAYOUT, so never made or touched: the channels archived on 2026-11-22 (introductions, horizon-info,
// join-server, in Archive), the SMP Server category (#join-server, #survival-chat, #server-chat), the Work groups
// category and its six opt-in channels (Launcher and UI merged into #horizon-gui on 2026-11-24; #launcher-archived,
// #memes, #hall-of-fame, #community-polls in Archive), #staff-log, #council, #council-votes.
// Archived on 2026-11-23 too (private, in Archive): #new-members, #discord-updates, #roadmap-suggestions, #agent-log.

const LINK_OR_FILE = 'a file or a link';
const HARDWARE_RE = /\b(os|windows|win\s?\d+|linux|mac|macos|osx|ubuntu|arch|fedora|debian|steamos|nixos|bazzite|gpu|cpu|ram|specs?|nvidia|amd|intel|radeon|geforce|rtx|gtx|rx\s?\d{3,4}|ryzen|core\s*i[3579]|i[3579]-?\d{3,5}|apple\s*m[1-5]|m[1-5]\s*(?:pro|max|ultra)?)\b/i;

// #staff-log (made by hand): Discord's "Community Updates" channel, since #discord-updates was archived (2026-11-23).
export const STAFF_LOG_CHANNEL_ID = '1569665379112853547';
export const GENERAL_CHAT_ID = '1559227979559731353';
export const PINNED_GENERAL_CHAT_ID = GUILD_ID === HORIZON_GUILD_ID ? GENERAL_CHAT_ID : undefined;
export const FORMER_HORIZON_CHAT_ID = '1559242412121919620';
// These channels keep their history and are managed outside Kira's layout.
export const UNMANAGED_CHANNEL_IDS = new Set([FORMER_HORIZON_CHAT_ID, '1559251825683730614']);
// The Archive category (2026-11-22): its channels are read-only history. The mod-tiers setup migration skips it.
export const ARCHIVE_CATEGORY_ID = '1573935978421293157';

// One-time merge of Launcher and UI into Horizon GUI (2026-11-24; /kira-setup step:migration migration:horizon-gui-merge).
export const HORIZON_GUI_MERGE = {
  fromRole: '1569448263873077393', // retired 🎛️ UI role (drained into toRole, then deleted)
  toRole: '1569448256658743427', // surviving 🎛️ Horizon GUI role (renamed from 🚀 Launcher)
  retiredLeadRole: '1569448242922393741', // retired 🧭 Launcher lead role (0 members; deleted when empty)
  guiChannel: '1569448295514902634', // surviving #🎛️・horizon-gui (renamed from #🎛️・ui)
  archivedChannel: '1569448279681278035', // #launcher-archived (renamed from #🚀・launcher)
  archivedName: 'launcher-archived',
  archiveCategory: ARCHIVE_CATEGORY_ID,
  batchSize: 250,
};

// Channels the owner asked to delete. `/kira-setup step:layout` lists each one in its plan and deletes it only on the
// owner's Confirm, and only while the live channel still has this name and type (voice = 2). Horizon's server only.
export const DELETE_CHANNELS = [
  { id: '1559251825683730614', name: '🎙️ ludovic', type: 2 }, // locked to the Administrator and the owner; Nikita, 2026-11-23
];

export const isRetiredChannel = (ch) => UNMANAGED_CHANNEL_IDS.has(ch?.id) || UNMANAGED_CHANNEL_IDS.has(ch?.parentId);

// Horizon's general chat has a fixed identity. A separate guild can still set up and use its own chat.
export function channelBinding(channels, key) {
  if (key === 'horizonchat' || key === 'ludovic') return undefined;
  if (key === 'general' && PINNED_GENERAL_CHAT_ID) return PINNED_GENERAL_CHAT_ID;
  const id = channels?.[key];
  return id === GENERAL_CHAT_ID || UNMANAGED_CHANNEL_IDS.has(id) ? undefined : id;
}

// Defaults for moderator-invoked /clear-chat.
export const CLEAR = {
  olderThanHours: 24,
  singlePaceMs: 300, // between single deletes for messages too old for bulk deletion
};

export const LAYOUT = [
  {
    // Read-only Server Guide Resource Page backing channels, at the top of the server (2026-11-24).
    key: 'serverguide', id: '1574581105397596190', category: 'Server Guide',
    channels: [
      // Text (not announcement) so it works as a Server Guide Resource Page (2026-11-23).
      { key: 'welcome', id: '1559242376747286549', name: '👋・start-here', aka: ['welcome', '🔔・ping-roles', 'ping-roles'], type: 'text', readonly: true, topic: 'Start here: what Horizon is, where everything is, how to play on the official server, and your roles (buttons below).' },
      { key: 'rules', name: '📜・rules', type: 'text', readonly: true, topic: 'The rules. Kira enforces them, day and night.' },
      { key: 'faq', name: '📋・faq', type: 'text', readonly: true, topic: 'Every question you might have, answered: downloading Horizon, posting a bug, contributing, roles, the mods.' },
      // On hold (owner, 2026-11-23): `keep`, so the layout never edits it (topic, permissions) until the owner decides.
      { key: 'sponsors', name: '💚・sponsors', aka: ['support-horizon'], keep: true, type: 'text', readonly: true, topic: 'Every way to support Horizon: its Open Collective (opencollective.com/horizonrust, every income and expense public) and Sculk server hosting (affiliate link).' },
    ],
  },
  {
    key: 'start', category: 'Important', aka: ['Start here', '👋 start here', 'PLAYHORIZON.DEV', 'Horizon Info'],
    channels: [
      { key: 'announcements', name: '📢・announcements', aka: ['📢│announcements'], type: 'announcement', readonly: true, topic: 'Big Horizon news. Pick the 📣 Big news role to get pinged.' },
      { key: 'releases', id: '1559242415188213790', name: '📦・releases', aka: ['📰│releases', '📰・releases'], type: 'text', readonly: true, topic: 'Every new Horizon version, posted by Kira. Launcher versions are in #dev-updates.' },
      // Kacper (kacpherek, Horizon Team) in #horizon-team, 2026-11-01: scam bots post in every channel, so one channel catches
      // them. Everyone sees it and can post in it (no flags: that is the trap). Whoever posts there is soft-banned (banned
      // with the last day of their messages deleted, then unbanned at once), src/features/moderation.js, MOD.honeypot.
      { key: 'honeypot', id: '1566413848678895626', name: '🚫・no-text', aka: ['do-not-post', '⚠️│do-not-post', '🚫│no-text'], keep: true, type: 'text', pin: 'honeypot', topic: '⚠️ DO NOT POST HERE. Anyone who posts in this channel is removed from the server instantly (banned, their last day of messages deleted, then unbanned). It exists to catch scam bots. You can rejoin, but please do not post.' },
    ],
  },
  {
    key: 'general', category: 'Community', aka: ['💬 general', 'GENERAL'],
    channels: [
      { key: 'general', id: GENERAL_CHAT_ID, name: '💬・general-chat', aka: ['💬・general', 'general', '☕・general-chat'], type: 'text', denyEmbeds: true, topic: 'Talk about Horizon or anything else: other games, music, AI coding, life. Need help (it won\'t start, it\'s slow, sign-in)? #support. Bugs go in #bugs and ideas in #suggestions. English please, so everyone can follow; other languages have their own channels in Languages.' },
      { key: 'botcommands', name: '🤖・bot-commands', type: 'text', topic: 'Use Kira here: /rank, /leaderboard, /working, /remind, /userinfo… Level-ups are announced here. No XP here.' },
      // Archived (2026-11-24) with `keep: true` so layout leaves its Archive location and ACL alone.
      { key: 'memes', name: '😂・memes', keep: true, type: 'text', topic: 'Memes and funny stuff (Minecraft ones welcome). SFW only. No XP here.' },
      // Archived (2026-11-24) with `keep: true` so Kira's starboard keeps posting by channel ID without moving or reopening it.
      { key: 'halloffame', name: '🏆・hall-of-fame', keep: true, type: 'text', readonly: true, topic: 'Messages that got 5 ⭐. React ⭐ to a message you love to send it here.' },
      // The official server's chat bridge (asked through Ludovic, 2026-10-31): moved into the role-gated SMP Server category (2026-11-24) with `keep: true` so layout preserves its category and role gate.
      { key: 'serverchat', id: '1566146381931094148', name: '🎮・server-chat', aka: ['server-chat', '🌐│server-chat'], keep: true, type: 'text', readonly: true, staffPost: true, topic: 'Live chat of the official server (play.playhorizon.dev), drawn as in game. Read-only: talk in game.' },
    ],
  },
  {
    key: 'horizon', was: 'mine', category: 'Horizon', aka: ['🌅 horizon', 'HORIZON-GENERAL', 'Horizon Client'],
    channels: [
      {
        key: 'showcase', was: 'videofeedback', name: '🖼️・showcase', type: 'forum', gallery: true, reaction: '🔥', react: ['🔥'],
        topic: 'Your Horizon creations: YouTube videos, clips, screenshots, builds, worlds, redstone, benchmarks. One post each, with the template.',
        tags: [['🎬', 'video'], ['📸', 'screenshot'], ['🏰', 'build'], ['🎞️', 'clip'], ['🔴', 'redstone'], ['🌍', 'world'], ['⚡', 'benchmark'], ['🧩', 'mod'], ['⭐', 'featured', true]],
        guide: 'Show what you made **in Horizon**: a video, a clip, screenshots, a build, a benchmark. One post per creation (updates go in your own post), one new post every hour at most. Your own YouTube videos about Horizon are welcome here: this is the place for them. A screenshot, a video or a link is required. Content that isn\'t about Horizon goes in #general-chat.',
        template: '**What it is:**\n**Horizon version:** release or commit (optional)\n+ a screenshot, a video or a link',
        // The title and a line of text say what it is; matching the words "what"/"this" closed complete posts.
        check: { media: true, min: 20 },
      },
      {
        key: 'horizonideas', name: '💡・suggestions', aka: ['horizon-ideas'], type: 'forum', react: ['👍', '👎'],
        topic: 'One idea per post, with the template. Vote with 👍 and 👎. Kira sends each idea to the suggestion queue; picked ones become roadmap items (playhorizon.dev/hub).',
        tags: [['⚡', 'performance'], ['🧩', 'modding'], ['🌐', 'multiplayer'], ['🤖', 'mcp / agents'], ['🎬', 'video studio'], ['🎮', 'gameplay'], ['🚀', 'launcher'], ['💡', 'other'], ['📌', 'planned', true], ['✅', 'done', true], ['❌', "won't do", true]],
        guide: 'One idea per post. **Search first** and vote 👍 on the existing post rather than making a new one. Title: the idea in a few words. Horizon aims at 100% vanilla behaviour first: ideas that change gameplay come after that. Kira closes posts without the template after an hour. Each post goes to the suggestion queue the maintainers read: this forum is the only way in from Discord. The ones they pick become items on the roadmap at playhorizon.dev/hub. Ideas are not GitHub issues.',
        template: '**The idea:**\n**Why:** what it makes better\n**How it could work:** (optional)',
        check: { min: 40, needs: [['The idea', /the idea|idea/i], ['Why', /why/i]] },
      },
      {
        // Ludovic, 2026-10-30: help with Horizon, apart from the bugs. Everyone opens posts and writes in their own;
        // 🤝 Support (and the staff) answer in every post, tag them solved and close them (`helpers`, src/permissions.js;
        // `replies: 'helpers'`: Kira removes other members' replies, src/features/support.js). Never GitHub issues.
        key: 'horizonsupport', name: '🆘・support', aka: ['horizon-support'], type: 'forum', helpers: ['support'], replies: 'helpers', done: '✅ solved',
        topic: 'Help with Horizon: it won\'t start, it runs slowly, the launcher, sign-in, multiplayer. One post per problem, with the template. Kira gives a first answer, 🤝 Support helps.',
        tags: [['🚀', 'launcher'], ['⛔', "can't start"], ['⚡', 'performance'], ['👤', 'account'], ['🌐', 'multiplayer'], ['❓', 'other'], ['✅', 'solved', true]],
        guide: '**Official Horizon builds only** (release, Nightly, or `horizon-rust/horizon` `main` — third-party forks are not supported here). Something not working? Ask here: Horizon or the launcher won\'t start or install, it runs slowly, sign-in fails, you can\'t join a server. **One problem per post**, and **search first**: someone may have had the same one. Title: the problem in a few words ("Black screen after Play on Windows 11"). Pick a tag. Kira may give a first answer from the FAQ and Horizon\'s docs; then a 🤝 Support member or a mod helps you (while no Support team is active, other community members can reply too). Solved? Type `/done` in it. A bug you can make happen again, with the steps, goes in #bugs instead.',
        template: '**What\'s wrong:**\n**What I tried:**\n**Game build / launcher version:** the Nightly next to the instance in the launcher / the launcher\'s version, bottom left\n**OS, CPU, GPU:**\n**Log:** attach latest.log (launcher → Open logs folder)\n+ a screenshot if you have one',
        // Lag or low FPS (2026-11-22): its own template, in the same post check (it starts with "What's wrong" and has the
        // system line). Shown after the main one in the guide, the how-to post and the forum's post guidelines.
        templates: [['Lag or low FPS? Use this one, and tag it ⚡ performance', '**What\'s wrong:** lag or low FPS\n**Where it lags:** menu / loading a world / in the world\n**FPS:** the F3 number, or "unplayable"\n**Settings:** render distance, fullscreen or window, any shader or resource pack\n**Game build / launcher version:**\n**OS, CPU, GPU, RAM:**\n**Laptop on battery, or two GPUs?**\n+ latest.log']],
        check: { min: 40, needs: [["What's wrong", /what'?s wrong|wrong|problem|issue|crash|error|lag|fps|won'?t|can'?t|cannot|fail|stuck|help|broken|not working|black screen|login|sign[\s-]?in/i], ['OS, CPU, GPU', HARDWARE_RE]] },
      },
      {
        key: 'horizonbugs', name: '🐞・bugs', aka: ['horizon-bugs'], type: 'forum',
        // Ludovic, 2026-10-30: confirmed, reproducible bugs only; "I can't start or play" goes to #support.
        topic: 'Reproducible bugs in the game or the launcher: something that goes wrong every time you do the same thing. One bug per post, with the template. Can\'t start or play, or need help? #support. Search first: if it\'s already reported, add your details in that post.',
        tags: [['💥', 'crash'], ['🖼️', 'rendering'], ['🎮', 'gameplay'], ['🌍', 'world gen'], ['⚡', 'performance'], ['🔊', 'sound'], ['🖥️', 'install / launch'], ['🔍', 'confirmed', true], ['🔁', 'duplicate', true], ['✅', 'fixed', true], ['📝', 'via /report', true]],
        guide: '**Official Horizon builds only** (release, Nightly, or `horizon-rust/horizon` `main` — third-party forks are not triaged here). For **bugs you can make happen again** in the game or the launcher, with the steps. Horizon won\'t start, runs slowly, sign-in fails, or you\'re not sure it\'s a bug? Ask in #support: posts here that are requests for help are pointed there. One bug per post. **Search first**: if someone already reported it, reply in their post instead. Update first: the launcher installs the newest Nightly by itself, and many bugs are already fixed there. Title: what\'s broken, in a few words ("Water renders black on AMD"). Pick a tag. Kira checks that the template is filled in; posts without it are closed after an hour. Each post becomes a GitHub issue, and you are pinged here when it is answered or fixed. `/report` (anywhere) opens a form that makes the post for you.',
        template: '**What I did:** the steps that make it happen, one per line\n**What happened:**\n**What I expected:**\n**Does it happen every time?**\n**Game build / launcher version:** as the game shows it (Nightly <date> · <commit>) / the launcher\'s version, bottom left\n**OS, CPU, GPU:**\n**Log:** attach latest.log (launcher → Open logs folder)\n+ a screenshot or a video if you have one',
        check: { min: 80, needs: [['What I did', /what i did|steps|repro(duce)?/i], ['What happened', /what happened|happen|actual|crash(es|ed|ing)?|freez(e|es|ing)|froze/i], ['What I expected', /expect|should\b/i], ['OS, CPU, GPU', HARDWARE_RE]] },
      },
    ],
  },
  {
    // Ludovic, 2026-10-28 ("rethink the architecture"): the contributors get a public dev area apart from players.
    // Private Team channels moved to Team (2026-11-23); opt-in work groups live in unmanaged Work groups.
    key: 'contributing', category: 'Development', aka: ['🛠️ contributing', '🛠️ CONTRIBUTORS'],
    channels: [
      // writers: everyone reads; only the mods and these roles write, open threads and write in them (src/permissions.js).
      { key: 'contributors', name: '🛠️・contributors', type: 'text', writers: ['contributor', 'team'], topic: "Where Horizon's contributors talk. Everyone can read. To write: have a merged PR, then `/link-github` + `/verify-github`." },
      { key: 'modding', id: '1566806648712855683', keep: true, name: '🧩・modding', aka: ['🧩│modding'], type: 'text', topic: 'Making Horizon mods: content mods (.hmod), native mods, porting Java mods, the registry. Ask for help, share work in progress, compare notes. Finished mods go in #showcase; published ones on playhorizon.dev/mods. Guides: docs/mods.md and docs/native-mods.md.' },
      { key: 'updates', id: '1563944017610408096', name: '📰・dev-updates', aka: ['📰│updates', '📰・updates', 'updates'], type: 'text', readonly: true, topic: 'What changed in Horizon: merged work grouped by roadmap item, releases, the weekly summary, and the board at a glance. The full kanban and roadmap: playhorizon.dev/hub. Talk about it in #general-chat.' },
    ],
  },
  {
    // Private Team & Council channels grouped below Development (2026-11-24); #council lives here too (unmanaged).
    key: 'team', id: '1574559677839056998', category: 'Team',
    channels: [
      // members: only these roles (and Kira, owner) see it, write and open threads (src/permissions.js).
      { key: 'horizonteam', name: '🌌・horizon-team', type: 'text', members: ['team'], topic: 'Horizon Team only: the maintainers and the core contributors.' },
      // Horizon Team only (and Kira, the owner), moved out of Staff on 2026-11-23: the mods and Chief of Mods no longer read it.
      { key: 'kirahandoffs', id: '1566489498056134771', name: 'kira-handoffs', type: 'text', members: ['team'], topic: "Kira's AI: the questions she passes to the team, her answers and their cost." },
    ],
  },
  {
    // Ludovic, 2026-10-28: players asked for their language (Russian speakers say they are ~40 %); then "add more
    // different language channels". Everyone sees all of them (default channels; Ludovic, 2026-10-28). Re-measured on
    // 2026-11-11: a channel with fewer than ~5 people writing is proposed for removal.
    key: 'languages', category: 'Languages', aka: ['🌍 languages', 'Translations & languages'],
    channels: [
      { key: 'translations', id: '1569353842317856778', name: '🌐・translations', type: 'text', topic: 'Chat about translating Horizon (game and launcher). Your language team and how to start: #translation-teams. Translating and fixing wrong strings happens in Crowdin, open to everyone: https://crowdin.com/project/horizon-client' },
      // Made by hand on 2026-11-22, one post per language team: Kira knows it (for #mentions) and leaves it as it is.
      { key: 'translationteams', id: '1574140487655231568', name: '🌐・translation-teams', keep: true, type: 'forum', topic: 'One post per language team: who translates Horizon into your language, and how to start.' },
      { key: 'russian', name: '🇷🇺・русский', type: 'text', topic: 'Общение на русском: Horizon и всё остальное. Баги — в #bugs, проблемы (не запускается, тормозит, вход в аккаунт) — в #support, идеи — в #suggestions.' },
      { key: 'portuguese', name: '🇵🇹・português', type: 'text', topic: 'Conversa em português: o Horizon e tudo mais. Bugs vão em #bugs, problemas (não abre, lento, login) em #support e ideias em #suggestions.' },
      { key: 'spanish', name: '🇪🇸・español', type: 'text', topic: 'Charla en español: Horizon y todo lo demás. Los bugs van en #bugs, los problemas (no arranca, va lento, inicio de sesión) en #support y las ideas en #suggestions.' },
      { key: 'french', name: '🇫🇷・français', type: 'text', topic: 'On parle français : Horizon et tout le reste. Les bugs vont dans #bugs, les problèmes (ne démarre pas, lent, connexion) dans #support et les idées dans #suggestions (en anglais).' },
      { key: 'german', name: '🇩🇪・deutsch', type: 'text', topic: 'Auf Deutsch: Horizon und alles andere. Bugs gehören in #bugs, Probleme (startet nicht, langsam, Anmeldung) in #support, Ideen in #suggestions (auf Englisch).' },
      { key: 'italian', name: '🇮🇹・italiano', type: 'text', topic: 'Si parla italiano: Horizon e tutto il resto. I bug vanno in #bugs, i problemi (non si avvia, è lento, accesso) in #support e le idee in #suggestions (in inglese).' },
      { key: 'dutch', name: '🇳🇱・nederlands', type: 'text', topic: 'Nederlands gesprek: Horizon en al het andere. Bugs gaan in #bugs, problemen (start niet, traag, inloggen) in #support en ideeën in #suggestions (in het Engels). Moderator: yn4p.' },
      { key: 'polish', name: '🇵🇱・polski', type: 'text', topic: 'Rozmowy po polsku: Horizon i wszystko inne. Błędy zgłaszaj w #bugs, problemy (nie uruchamia się, działa wolno, logowanie) w #support, pomysły w #suggestions (po angielsku).' },
      { key: 'turkish', name: '🇹🇷・türkçe', type: 'text', topic: 'Türkçe sohbet: Horizon ve diğer her şey. Hatalar #bugs kanalına, sorunlar (açılmıyor, yavaş, giriş) #support kanalına, fikirler #suggestions kanalına (İngilizce).' },
      { key: 'chinese', name: '🇨🇳・中文', type: 'text', topic: '用中文聊天：Horizon 和其他一切。Bug 请发到 #bugs，问题（无法启动、卡顿、登录）请发到 #support，想法请发到 #suggestions（用英文）。' },
      { key: 'japanese', name: '🇯🇵・日本語', type: 'text', topic: '日本語で話そう：Horizon のことも、それ以外も。バグは #bugs へ、困りごと（起動しない、重い、ログイン）は #support へ、アイデアは #suggestions へ（英語で）。' },
    ],
  },
  {
    key: 'staff', category: 'Staff', aka: ['🛡️ staff'], staff: true,
    channels: [
      { key: 'modchat', name: 'mod-chat', type: 'text', staff: true },
      { key: 'modlog', name: 'mod-log', type: 'text', staff: true, topic: 'Kira logs here: joins (and the invite they used), leaves, deleted and edited messages, warnings, timeouts, bans, raids, AutoMod.' },
      { key: 'reports', name: 'reports', type: 'text', staff: true, topic: 'Reports from members: /report-member and "Report to mods" on a message.' },
      { key: 'modmail', name: 'mod-mail', type: 'text', staff: true, topic: "Members DM Kira; each conversation is a thread here. Write in the thread to answer (start with // for a note they don't see, //close to close)." },
      // Only 🔒 Quarantined members (and the staff) see it, in the staff category; read and press the button only: Kira's pinned "Open appeal" form (src/features/modcases.js).
      { key: 'appeal', id: '1566489489743028314', name: 'appeal', type: 'text', quarantine: true, topic: 'Quarantined? Press "Open appeal" below: a short form the mods read and decide on.' },
      // mod-log split (pointofpressure, 2026-11-01): the numbered cases, joins and leaves, and Kira's AI lines each get their own.
      { key: 'modactions', id: '1566489494721396801', name: 'mod-actions', type: 'text', staff: true, topic: 'The numbered cases: every timeout, quarantine, ban, unban and kick, by a mod or by Kira, and the appeals\' outcomes. The one channel to watch.' },
      { key: 'joinleave', id: '1566489496818815089', name: 'join-leave', type: 'text', staff: true, topic: 'Joins (account age, the invite they used) and leaves, grouped every minute.' },
      // Batch moderation's flags and image checks with their buttons, and the weekly accuracy line (rdbt, 2026-11-09: #mod-chat is for the mods talking). Kira makes it at start when missing (src/features/modcases.js).
      { key: 'modflags', id: '1569153649572184208', name: 'mod-flags', type: 'text', staff: true, topic: "Kira's batch moderation: the flags (and image checks) with Confirm / Dismiss / Change action, CSAM alerts, and Monday's accuracy line. Mods decide here; talk in #mod-chat." },
    ],
  },
  {
    key: 'voice', category: 'Voice', aka: ['🔊 voice'],
    channels: [
      { key: 'lounge', name: '🎤・Lounge', type: 'voice', bitrate: 256000 },
      { key: 'lobby', name: '➕ ・Create A Room', aka: ['➕ create your room'], type: 'voice', bitrate: 256000, lobby: true },
    ],
  },
];

// The locked, pinned post at the top of each forum that has a template. Setup finds it again by this name.
// `tag` is the staff-only tag it carries (forums require a tag); `mention` is how texts name it.
export const HOWTO = { name: '📌 How to post here: read me first', tag: ['📌', 'read me', true], mention: 'the 📌 **How to post here** post' };

// What everyone sees in the channel list from the start; the Onboarding answers add the rest.
// `#🚫・no-text` (honeypot), archived `#😂・memes`/`#🏆・hall-of-fame`, `#🤖・bot-commands`, and `#📰・dev-updates` are omitted from defaults.
export const DEFAULT_CHANNELS = ['welcome', 'rules', 'faq', 'announcements', 'contributors', 'horizonbugs', 'horizonsupport', 'horizonideas', 'showcase', 'releases', 'general'];

// Existing Onboarding is managed in Discord. Retire only these verified defaults.
export const RETIRED_DEFAULT_IDS = [
  '1565382416787312804', // join-server
  '1559242405603967016', // horizon-info
  '1559242386897375326', // introductions
  '1563700249724461168', // ludovic-videos
  FORMER_HORIZON_CHAT_ID,
];

// A channel's own moderators, by Discord user id: setup gives each one Manage Messages, Manage Threads and Pin
// Messages in that channel only (src/permissions.js). yn4p moderates #nederlands (Ludovic, 2026-10-30);
// Coco (CocofireHD) moderates #translations (Nikita, 2026-11-24).
export const CHANNEL_MODS = {
  dutch: ['1308764088444260455'],
  translations: ['1255914081618235408'],
};

// Existing opt-in roles, keyed by their language chat. A copy uses its own state.roles bindings for these keys.
export const LANGUAGE_ROLES = {
  russian: '1569411948641001522',
  portuguese: '1569411949983305819',
  spanish: '1569411951111569443',
  french: '1569411952432783617',
  german: '1569411954282340506',
  italian: '1569411968190775296',
  dutch: '1569411969872699393',
  polish: '1569411956689993788',
  turkish: '1569411957931515944',
  chinese: '1569411959214837760',
  japanese: '1569411960510873641',
};

// Replaced by another channel (2026-10-25: #dev-updates replaces #work-board and #dev-log; 2026-10-30: #general-chat replaces
// #off-topic). Setup exports every message of each one, with its attachments, to scratch/ (not committed), then deletes
// it; if the export fails, the channel stays.
export const REPLACED = [{ key: 'workboard', name: 'work-board', by: 'updates' }, { key: 'devlog', name: 'dev-log', by: 'updates' }, { key: 'offtopic', name: 'off-topic', by: 'general' }];

// Deleted by setup when no member ever wrote in them (empty channels of the old scope).
export const RETIRED = ['tracks', 'chill', 'aicoding', 'rewrites', 'coding', 'creatorschat', 'editing', 'musicchat', 'studio'];

// Pinned messages in text channels.
export const PINS = {
  honeypot: '⚠️ **Do not post in this channel.** Anyone who posts here is removed from the server instantly: banned, their messages from the last day deleted, and unbanned right away so a real person can rejoin.\n\nThis channel is a trap for scam bots (fake giveaways, "free Nitro", crypto and MrBeast scams), which post in every channel they can write in. Nothing is ever discussed here. The mods and the Horizon Team are not affected. Chat in #general-chat; need help? #support.',
};

// Releases announced in #releases: Horizon's game (`v…` tags) and launcher (`launcher-v…` tags) only.
export const RELEASE_REPOS = ['horizon'];
export const RELEASE_EVERY_MS = 3 * 60 * 1000; // one GitHub API request each time
export const RELEASE_SLOW_MS = 30 * 60 * 1000; // while GitHub's webhook delivers (src/webhook.js): its release events say it at once

// Crowdin new-strings digest in #translations (src/translations-kit.js, src/features/translations.js).
// Watches the English source catalogs on horizon-rust/horizon main and pings 🌐 Translator at most once a week.
export const TRANSLATIONS = {
  on: !['0', 'off', 'false', 'no'].includes((process.env.KIRA_TRANSLATIONS ?? '').trim().toLowerCase()),
  repo: 'horizon',
  branch: 'main',
  channel: 'translations',
  channelId: '1569353842317856778',
  role: 'translator',
  crowdinUrl: LINKS.crowdin,
  files: {
    game: 'crates/horizon-client/assets/horizon/lang/en_us.json',
    launcher: 'launcher/lang/en.json',
  },
  settleMs: 15 * 60_000,            // wait for Crowdin workflow upload after a push
  cooldownMs: 7 * 24 * 3600_000,    // hard cap: at most one automatic ping per week
  manualCooldownMs: 24 * 3600_000,  // /translations ping anti-spam guard
  announcePingCooldownMs: 6 * 3600_000, // /translations announce ping:translator anti-spam guard
  batchThreshold: 20,               // trigger once 20+ new/updated strings accumulate
  longTailThreshold: 5,             // or 5+ strings after 14 days
  longTailMs: 14 * 24 * 3600_000,
  pollEveryMs: 6 * 3600_000,        // fallback periodic check
};

// Staff-written announcements. The command only targets these existing Horizon channels.
export const ANNOUNCE = {
  on: process.env.KIRA_ANNOUNCEMENTS === 'on',
  destinations: {
    announcements: { id: '1559242379163209909', name: '#announcements', bigNews: true },
    'dev-updates': { id: '1563944017610408096', name: '#dev-updates', bigNews: false },
  },
};

// One-off announcements Kira posts once (the key is remembered in state.oneOffs), for big releases.
// `role`: the only role pinged (none if absent). Posted when Kira starts; written by hand.
const V2026_10_13_1 = 'https://github.com/horizon-rust/horizon/releases/tag/v2026.10.13.1';
const AGENT_GUIDE = {
  title: '🤖 Connect your AI coding agent to the work board',
  description: [
    "Coding on Horizon with an AI agent (Claude Code, Codex, Cursor…)? Give it Kira's work board.",
    '',
    "**What it can do:** see the board and what Ludovic is working on, claim issues and move your own cards, post progress notes on them, and ask in #general-chat.",
    '',
    '**Start:** run `/agent connect` in any channel (scope `read`, or `write` to claim and update cards). Kira answers privately with your token and the setup for your tool:',
    '',
    agentSnippets(MCP_URL, '<your token>'),
    '',
    '**Your key** is personal: shown once, everything your agent does is in your name and logged, it expires in 90 days. `/agent tokens` lists yours, `/agent revoke` stops one at once.',
    '**Limits:** 8 claimed issues at a time, 6 claims an hour, 10 open cards of your own, 20 changes a minute.',
  ].join('\n'),
  footer: { text: `Endpoint: ${MCP_URL}` },
};

export const ONE_OFFS = [
  {
    key: 'horizon-v2026.10.13.1', channel: 'announcements', role: 'horizon',
    content: 'Horizon 2026.10.13.1 is out.',
    embed: {
      title: 'Horizon 2026.10.13.1: its own menus, graphics settings, much faster', url: V2026_10_13_1,
      description: [
        "A big update. Horizon now has menus of its own, real graphics settings, and it renders much faster.",
        '',
        "**Horizon's own menus.** A new title screen, world list, options and pause menu in the launcher's style, over a live landscape. Prefer the vanilla look? Options → Interface → Menu style → Classic.",
        '',
        '**Graphics settings, Simple or Advanced.** Pick a preset (Performance, Balanced, Quality, Ultra), or set every rendering, quality, display and performance option yourself, each with a short description and what it costs. There is a performance overlay too.',
        '',
        '**Much faster rendering.** Over a village at render distance 8, an RTX 4080 went from 363 to 2,409 FPS. Render distance 32 still stutters in places.',
      ].join('\n'),
      fields: [
        {
          name: 'Fixed',
          value: [
            '• No sound on Linux',
            '• Linux builds now run on ordinary distros (Arch, Ubuntu, …)',
            '• Windows no longer asks for a missing DLL: the launcher no longer needs the Visual C++ runtime',
            '• Memory growing near villages, and the frame rate dropping and staying low there',
            '• Preparing resources failing on Linux ("Missing … java-objc-bridge")',
            '• The hand and held item at high FOV, and the missing swing animations',
          ].join('\n'),
        },
        { name: 'New website', value: `${LINKS.horizonSite}: what Horizon is, and the download.` },
        {
          name: 'Get it with the launcher',
          value: `Already have the Horizon launcher? It installs this version by itself. New here? [Download the launcher](${LINKS.horizonLauncher}). You need your own copy of Minecraft: Java Edition 26.3.\n[Full release notes](${V2026_10_13_1}), known issues included.`,
        },
      ],
    },
  },
  {
    key: 'horizon-only', channel: 'announcements',
    content: 'This server is now all about Horizon.',
    embed: {
      title: 'This server is now all about Horizon', url: LINKS.horizonSite,
      description: [
        'From today this Discord is the home of **Horizon**, Minecraft Java Edition rewritten in Rust: playing it, bugs, ideas, releases, and who is building what.',
        '',
        'The channels about my other projects, music and AI coding are gone: those topics are welcome in #general-chat.',
        '',
        `**Get Horizon:** ${LINKS.horizonSite} · [the launcher](${LINKS.horizonLauncher}) · [GitHub](${LINKS.horizon})`,
        '**Found a bug?** #bugs · **An idea?** #suggestions · **Made something in it?** #showcase',
        '**Want to help build it?** #work-board shows who is on what: `/claim` an issue before you start.',
      ].join('\n'),
      footer: { text: 'Horizon is an unofficial fan project, not affiliated with Mojang or Microsoft.' },
    },
  },
  // /notify (src/features/notify.js), announced once in #contributors (2026-11-01).
  {
    key: 'notify-dms', channel: 'contributors', when: 'notify',
    content: '🔔 New: Kira can DM you when your Horizon pull requests and issues change.',
    embed: {
      title: '🔔 /notify: hear about your pull requests and issues at once',
      description: [
        'Run `/notify dm:on` and Kira DMs you when something happens on **your own** pull requests and issues in horizon and horizon-mods:',
        '• a review (approved, changes requested, comments) and new comments by others, agents included',
        '• merged, closed or reopened',
        '• a required check failing on your head (verify, parity), merge conflicts appearing',
        '• labels like needs-proof',
        '',
        'Several things at once come as one DM, at most one every 5 minutes, and nothing for what you did yourself. It needs your GitHub account linked and verified (`/link-github`, then `/verify-github`) and your DMs open for this server. `/notify` alone shows where you stand, `/notify dm:off` stops it.',
      ].join('\n'),
    },
  },
  // Posted once /agent connect is open (KIRA_AGENT_ISSUANCE=on); `editable`: edited in place at each start,
  // so a new endpoint (KIRA_MCP_URL) or text reaches the existing messages. `pin`: pinned where it's posted.
  { key: 'agents-live', channel: 'announcements', when: 'agents', editable: true, content: 'Contributors: your AI coding agent can now work with Horizon\'s board.', embed: AGENT_GUIDE },
];

// The official server's market and economy (src/features/smp.js): the pages the SMP mod POSTs once a minute with
// KIRA_SMP_INGEST_TOKEN, served to the hub, and the market's day posted once.
export const SMP = {
  summaryChannel: 'serverchat',
};

// The hub (playhorizon.dev/hub): the one public place for the roadmap, the kanban, the journal and how to help.
// Kira is its front desk on Discord, with the same verbs (src/hub.js, src/features/hub.js). The website publishes
// the roadmap and the journal as JSON (the horizon repo's roadmap/README.md). Suggestions come only from #suggestions
// posts and go to one private queue: #roadmap-suggestions, whose ID is ROADMAP_SUGGESTIONS_CHANNEL_ID (unset: off).
export const HUB = {
  url: process.env.HUB_URL || LINKS.hub,
  roadmapJson: process.env.HUB_ROADMAP_URL || 'https://playhorizon.dev/data/roadmap.json',
  journalJson: process.env.HUB_JOURNAL_URL || 'https://playhorizon.dev/data/journal.json',
  suggestionsChannel: process.env.ROADMAP_SUGGESTIONS_CHANNEL_ID?.trim() || null,
  cacheMs: 5 * 60_000, // the roadmap is fetched again at most every 5 minutes
  journalEveryMs: 60 * 60_000, // hourly journal batch for #dev-updates
  reportPerHour: 3, // bugs per member an hour (/report); the GitHub limits of GITHUB.rate apply too
};

// Forum posts → GitHub issues (src/features/github.js). Off until GITHUB_TOKEN is set (see the README).
// Per forum: the repo and kind. `fixed` / `notPlanned` / `duplicate`: the forum tags Kira applies when
// the issue is closed that way.
export const GITHUB = {
  owner: 'horizon-rust', // the GitHub org that owns Horizon's repos (moved from ludovic111, 2026-10-27)
  maintainer: 'ludovic111', // login whose comments on issues count as the maintainer's
  forums: {
    horizonbugs: { repo: 'horizon', kind: 'bug', fixed: 'fixed', duplicate: 'duplicate' },
    // queue: ideas go to the suggestion queue (HUB), not to GitHub; ideas sent before that keep their issue and answers.
    horizonideas: { repo: 'horizon', kind: 'idea', fixed: 'done', notPlanned: "won't do", queue: true },
  },
  private: [], // repos whose issues get no link in Discord (players can't open them)
  labels: { bug: 'bug', idea: 'enhancement', from: 'from-discord' },
  pollEveryMs: 5 * 60 * 1000,
  pollSlowMs: 30 * 60 * 1000, // while GitHub's webhook delivers: its issue and comment events trigger the poll
  rate: { perUser: 3, global: 20, windowMs: 60 * 60 * 1000 }, // issues opened per hour
  notifyByDm: false, // also DM the poster when their post gets an answer (the thread mention is the main channel)
};

// The work board (src/board.js, src/features/workboard.js): the board's summary at the top of #dev-updates (the kanban
// itself is on the hub), /claim, /unclaim, /working, /board, /move (maintainers), /link-github.
// `github`: Discord user → GitHub login known from the start; /link-github adds and overrides.
export const WORK = {
  repo: 'horizon',
  label: 'in progress', labelColor: 'fbca04',
  refreshMs: 10 * 60 * 1000,
  slowRefreshMs: 60 * 60 * 1000, // while GitHub's webhook delivers: its events trigger the refresh instead
  webhookGapMs: 60_000, // at most one refresh a minute from webhook events
  claimCooldownMs: 10 * 60 * 1000, // between a claim and an unclaim of the same issue (each writes to GitHub)
  maxClaims: 8, // issues a member may hold at once (maintainers: no limit)
  memberCooldownMs: 2 * 60 * 1000, // between two claims or unclaims by the same member, any issues
  expireDays: 14, remindDays: 3,  // a claim lapses after 14 days without activity; a DM 3 days before
  mergedDays: 7,                  // "merged in the last 7 days"
  github: {
    '622720516779802630': 'ludovic111', // Ludovic
    '1531466016054444261': 'Online5277', // Cosmic
  },
};

// The hub's org chart (src/org-chart.js, GET /staff.json). `roles`: the tiers' role ids as of 2026-11-02 (setup's ids
// win). `github`: Discord id → GitHub login for staff whose accounts are confirmed but who haven't run `/link-github
// credit:True` (Ludovic, 2026-11-02; levzzz5154 and pointofpressure: the same handle on both, and the same name).
// `jobs`: a short, factual job beside the role, when there is one.
export const ORG = {
  roles: { owner: '1559251767860920370', team: '1564768999655481485', ...MOD_TIERS.roles, support: '1565697648269205699' },
  github: {
    '663689837483655188': 'dezer-x',
    '777346923232886784': 'rdbtCVS', // rdbt
    '821858512975953993': 'levzzz5154', // levzzz
    '1130639426033295370': 'PointOfPressure', // pressure
  },
  jobs: {
    '663689837483655188': 'Design',
    '777346923232886784': 'Official server economy',
  },
};

// /apply (src/features/apply.js): Discord's way into the application form on the website (docs/staff-api.md). The
// staff side (the dashboards) owns the form, who may apply and the decisions; Kira DMs the form's link, and when a
// decision comes back she gives the role and DMs the member. `intro`: where a newly accepted member starts.
// The application system (/apply, the staff dashboards' application votes): off unless KIRA_APPLICATIONS=on. The
// council stopped it on 2026-11-09: it recruits the people it wants itself, nobody applies.
export const APPLICATIONS = { on: ['1', 'on', 'true', 'yes'].includes((process.env.KIRA_APPLICATIONS ?? '').trim().toLowerCase()) };

const applicationFormOpen = APPLICATIONS.on && process.env.APPLY_FORM_LIVE === '1';
export const recruitmentText = !APPLICATIONS.on
  ? 'Council recruits 🤝 Support members and 🛡️ Mods directly. Public applications are closed.'
  : applicationFormOpen
    ? 'Use `/apply` and choose 🤝 Support or 🛡️ Mod. Kira DMs you a one-time link to the form.'
    : 'Applications for 🤝 Support and 🛡️ Mod have not opened yet.';

export const APPLY = {
  perHour: 3, // links asked for per member an hour (each one voids the one before)
  roles: {
    support: { label: '🤝 Support', intro: 'Start in #support: you can answer in every post there, tag posts ✅ solved and close them (`/done` works on any post). Kira gives a first answer on new posts; yours is the one that counts.' },
    // An accepted Mod application gives 🛡️ Mod (owner, 2026-11-23; src/features/apply.js).
    mod: { label: '🛡️ Mod', intro: 'Start in #mod-chat: you can warn and time out members, delete messages and manage threads, and #mod-log, #reports and #mod-mail are open to you. Kicks, bans and quarantines go to a Senior Mod or the Chief of Mods.' },
    team: { label: '🌌 Horizon Team', intro: 'Start in #horizon-team. Only the Discord role was given: access to the GitHub organisation or its teams is set up by Ludovic by hand, and he has been told.' },
  },
};

// #support (src/features/support.js): a new post that follows its template gets Kira's first answer (when her AI
// is on) and a note for 🤝 Support, pinging the role at most once every `pingEveryMs` (later posts are named in the next
// ping). Replies from members other than the poster, 🤝 Support and the staff are removed with a short note, at most one
// note per member every `noteEveryMs`, once at least one member holds 🤝 Support (while 0 members hold it, community
// members may reply to help).
export const SUPPORT = {
  role: 'support', forum: 'horizonsupport',
  pingEveryMs: 15 * 60_000,
  noteEveryMs: 10 * 60_000,
  noteMs: 20_000, // the note under a removed reply goes after this long
  helperCacheMs: 5 * 60_000, // re-check whether 🤝 Support has members at most this often (also invalidated on role change)
};

// Contributors (src/features/contributors.js): 🛠️ Contributor = a member whose GitHub account is verified
// (/verify-github) and has at least one merged pull request in GITHUB.owner/WORK.repo. It opens #contributors.
export const CONTRIBUTORS = {
  role: 'contributor', channel: 'contributors',
  codeTtlMs: 30 * 60_000,       // a /verify-github code is valid this long
  graceDays: 7,                 // holders with a merged PR but no verification keep the role this long
  sweepEveryMs: 24 * 60 * 60_000, // the daily look for members who qualify and were missed
  verifyPerHour: 6,             // /verify-github answers per member an hour (each check reads GitHub)
  searchPaceMs: 2_200,          // between two searches (the search API allows 30 a minute)
  // Ludovic's trusted reviewers: the clean-up never removes their role without a DM and 7 days (kacpherek, rdbtCVS, Online5277).
  protectedLogins: ['kacpherek', 'rdbtCVS', 'Online5277'],
  // Discord id → login of Ludovic's trusted reviewers (found by hand). Nothing automatic ever takes the role from
  // them: the clean-up gives an unlinked one the DM and 7 days, and the sweep and a changed link leave them the role.
  protectedMembers: { '437262688930889730': 'kacpherek', '777346923232886784': 'rdbtCVS', '1531466016054444261': 'Online5277' },
  // The ranks count merged pull requests in the explicit Horizon repositories below, summed. The mod registry and
  // standalone mod repos stay out until deliberately added. 🛠️ Contributor itself still needs one merged in WORK.repo (horizon).
  // `countScope` names that rule. A stored rank written under another rule is rewritten silently by the next
  // settle (the count can only grow), so changing the rule never announces rank-ups; change the string with the rule.
  countScope: 'horizon-core',
  // The repositories that make up Horizon itself. The mod registry and standalone mod repos are separate projects,
  // so a new org repository is counted only after it is deliberately added here.
  rankRepos: ['horizon', 'horizon-server', 'horizon-site', 'kira', 'horizon-mixins', 'horizon-mod-template', 'horizon-plain', 'gpui-fast', '.github'],
  // Lowest first; the first is the base role. Stored ranks only move upward when this repository scope changes.
  ranks: [
    { key: 'contributor', min: 1 },
    { key: 'iron', min: 10 },
    { key: 'gold', min: 40 },
    { key: 'diamond', min: 100 },
    { key: 'netherite', min: 200 },
  ],
  rankRefreshMs: 60 * 60_000, // /rank reads GitHub again when the stored count is older than this
};

// /team-vote (src/features/teamvote.js, rules in src/team-vote-kit.js): the Horizon Team role is decided by a vote of
// the Team (dezer-x in #horizon-team, Ludovic agreed, 2026-11-09). A 48-hour native poll in #horizon-team; it passes
// with 2/3 Yes when at least half of the Team voted. Kira never gives or takes the role: a Chief of Mods or Ludovic does.
export const TEAM_VOTE = {
  channel: 'horizonteam', channelId: '1564769057880940574', // the key in state.channels, and the live id as a fallback
  role: 'team', roleId: '1564768999655481485',
  hours: 48,
  pass: 2 / 3, // Yes among the votes cast
  quorum: 1 / 2, // of the Team (its role holders and Ludovic, the member voted on left out) who must vote
  minRank: 'gold', // a candidate for propose holds this contributor rank or a higher one (Ludovic may skip it)
  checkEveryMs: 5 * 60_000,
};

// /kira-setup (src/features/setupcmd.js): setup's steps from Discord, for 🔧 Server Manager and 🏛️ Council (seats,
// role-definitions and migration: the council only). On by default. Its audit lines go to #staff-log
// when Kira can post there, else to #mod-log.
export const SETUP_COMMAND = { staffLog: '1569665379112853547' };

// Governance (horizon-rust/horizon GOVERNANCE.md): a council of equals decides by 24-hour polls, and Kira applies the
// role outcomes of passed polls. Everything that depends on it is off until the launch: KIRA_GOVERNANCE=on turns it
// on (src/governance-kit.js). The founding council (GOVERNANCE.md 4.1), Discord id → GitHub login. Later changes come
// from passed polls (state.council), never from editing this list.
export const GOVERNANCE = {
  on: ['1', 'on', 'true', 'yes'].includes((process.env.KIRA_GOVERNANCE ?? '').trim().toLowerCase()),
  founding: {
    '622720516779802630': 'ludovic111', // Ludovic (the founder: one vote, like everyone else)
    '437262688930889730': 'kacpherek',
    '821858512975953993': 'levzzz5154',
    '777346923232886784': 'rdbtCVS',
    '1531466016054444261': 'Online5277',
    '663689837483655188': 'dezer-x',
  },
  maxSize: 9, // seats; more only by a 2/3 poll that changes this
  // Council seats decided by a recorded vote outside Kira's polls (on GitHub), by GitHub login: /kira-setup step:seats
  // finds the member who proved that login themselves (/link-github, then /verify-github with the code; a mod's
  // verification doesn't count) and, once it is confirmed, logs the seat in the decisions log, gives 🏛️ Council and
  // enters them in the registry (state.council). One vote, one seat: once the decisions log names a seat, the command
  // never grants it again, to anyone (src/setup-plan.js, seats).
  seats: [
    { role: 'council', login: 'NikitaMGrimm', name: 'duckybertduck', ref: 'horizon#17573' }, // 2/3 vote, confirmed by levzzz5154
  ],
  // Discord, created hidden on 2026-11-09 (horizon-parity agent-state/governance-discord.md); state.roles/channels win.
  roles: {
    council: '1569448235008004291',
    team: '1564768999655481485', ...MOD_TIERS.roles, support: '1565697648269205699',
    'lead-modding': '1569448237025329243', 'lead-rendering': '1569448239055249408', 'lead-performance': '1569448240569520303',
    'lead-gui': '1569448252334678036', 'lead-server': '1569448244717682798', 'lead-translations': '1569448246449930300',
    'lead-website': '1569448248354144366', 'lead-parity': '1569448250560348221',
  },
  channels: { council: '1569448273112993836', polls: '1569137355774763081' },
};

// Elections and body votes (GOVERNANCE.md 2.1, 5.3 and 7; src/elections-kit.js, src/features/elections.js): `/elect`,
// `/vote body:`, the council's 24-hour veto, vacancies, the free-action log, `/grant` and the monthly reminders. Off
// unless KIRA_ELECTIONS=on, and only with KIRA_GOVERNANCE on. Kira never opens an election by herself, except the
// nominations of a seat that just became vacant (she never picks a candidate).
export const ELECTIONS = {
  on: ['1', 'on', 'true', 'yes'].includes((process.env.KIRA_ELECTIONS ?? '').trim().toLowerCase()),
  // Where each body votes (state.channels wins by key). #staff-log does not exist yet: KIRA_STAFF_LOG_CHANNEL, else
  // the free-action lines go to #mod-actions.
  channels: {
    mods: '1559242417796947988', // #mod-chat
    team: '1564769057880940574', // #horizon-team
    op: '1559242417796947988',   // the mods and the Server lead: #mod-chat (the Server lead also gets a DM)
    stafflog: (process.env.KIRA_STAFF_LOG_CHANNEL ?? '').trim() || '1566489494721396801', // #mod-actions until #staff-log exists
  },
  // The theme groups (GOVERNANCE.md 6.1): the role members pick, the group's channel, the labels that count as its
  // area on GitHub.
  groups: {
    modding: { name: 'Modding', role: '1559242163957534747', channel: '1566806648712855683', labels: ['mods'] },
    rendering: { name: 'Shaders and rendering', role: '1569448253664137410', channel: '1569448276602781766', labels: ['rendering'] },
    performance: { name: 'Performance', role: '1569448254993862817', channel: '1569448278322315415', labels: ['perf'] },
    gui: { name: 'Horizon GUI', role: '1569448256658743427', channel: '1569448295514902634', labels: ['launcher', 'ui', 'accessibility'] },
    server: { name: 'Server', role: '1569448257917026466', channel: '1569448281849729246', labels: ['server', 'multiplayer'] },
    translations: { name: 'Translations', role: '1569448259305611315', channel: '1569353842317856778', labels: ['roadmap:languages'] },
    website: { name: 'Website', role: '1569448261083861052', channel: '1569448283259281548', labels: ['website'] },
    parity: { name: 'Vanilla accuracy', role: '1569448262342283345', channel: '1569448293925392545', labels: ['parity', 'parity-regression', 'full-parity'] },
  },
  // GitHub team membership for a passed Team election: with KIRA_GITHUB_ORG_TOKEN (members:write on the org) Kira
  // does it herself; without it she lists the click for `clicks.github`. Server ops and panel sub-users are always
  // clicks for `clicks.server`. Discord ids of the people named (today the founder holds both accounts).
  github: { org: 'horizon-rust', team: 'horizon-team', token: (process.env.KIRA_GITHUB_ORG_TOKEN ?? '').trim() || null },
  clicks: { github: '622720516779802630', server: '622720516779802630' },
  // Free actions: who gives which role through `/grant` (GOVERNANCE.md 2.1). by: 'mods' or 'lead-<group>'; the
  // council may give any of them too.
  grants: {
    support: { role: '1565697648269205699', label: '🤝 Support', by: 'seniormods' }, // not a Mod (owner, 2026-11-23)
    proofreader: {
      role: '1574141586739175787', label: '✍️ Proofreader',
      grantors: { roles: [GOVERNANCE.roles['lead-translations']], members: CHANNEL_MODS.translations },
    },
  },
  searchPaceMs: 2_200, // between two GitHub searches (30 a minute)
};

// The 18+ declaration (GOVERNANCE.md section 9; src/age-kit.js, src/features/age.js). Its own switch, off by default,
// and only with KIRA_GOVERNANCE on: KIRA_AGE_DECLARATION=on. Kira keeps only the member id, "yes" and the time.
export const AGE = {
  on: ['1', 'on', 'true', 'yes'].includes((process.env.KIRA_AGE_DECLARATION ?? '').trim().toLowerCase()),
  days: 7, // current holders' time to declare, from the first DM
  // The roles of trust: their holders are asked, and Kira gives none of them without a declaration. Keys of
  // GOVERNANCE.roles, plus 🔧 Server Manager (Manage Roles and Channels). 🤝 Support has no age rule.
  roles: ['council', 'team', 'chiefmod', 'seniormod', 'juniormod', 'servermanager', 'lead-modding', 'lead-rendering', 'lead-performance', 'lead-gui', 'lead-server', 'lead-translations', 'lead-website', 'lead-parity'],
  extraRoles: { servermanager: '1566158122517790771' },
  dmGapMs: 1_500, // between two DMs of the sweep
};

// Explicitly scoped role-definitions grants. These roles keep all their other live permissions.
export const SETUP_ROLE_GRANTS = {
  [AGE.extraRoles.servermanager]: { key: 'servermanager', permission: 'ManageGuild', label: 'Manage Server' },
};

// /notify (src/features/notify.js): DMs to a verified contributor who opted in, about their own pull requests and
// issues in GITHUB.owner's repos (asked by Isloka, 2026-11-01): 'public' = every public repository of the org (levzzz,
// 2026-11-01), or a list of names. `checks`: per repo, the check runs whose failure is worth a DM (horizon's required
// one is verify), '*' for the other repos ('*' in a list: any check); `labels`: worth a DM when someone else adds them.
export const NOTIFY = {
  repos: 'public',
  checks: { horizon: ['verify', 'parity', 'launcher'], 'horizon-mods': ['check'], '*': ['*'] },
  labels: ['needs-proof', 'parity-regression', 'release-blocker', 'duplicate', 'invalid', 'wontfix', 'question'],
  windowMs: 3 * 60_000, // a member's events wait this long after the first one, then go as one DM
  gapMs: 5 * 60_000, // never two DMs to a member closer than this
  conflictDelayMs: 3 * 60_000, // after main moves, GitHub needs a moment to work out mergeability
};

// The website (horizon-rust/horizon-site, playhorizon.dev; src/features/site.js): when GitHub's webhook says something
// it shows changed, Kira calls its POST /api/revalidate with the matching cache tags (KIRA_SITE_REVALIDATE_SECRET, the
// site's REVALIDATE_SECRET), then loads the pages that show it once, so visitors get the new data within a minute.
export const SITE = {
  url: process.env.KIRA_SITE_URL || 'https://playhorizon.dev',
  gapMs: 30_000, // at most one call every 30 s per tag
  modsDelayMs: 3 * 60_000, // horizon-mods' registry index is published by a Pages build after the push
  warm: { // what to load after a tag expires
    'github:horizon:main': ['/', '/hub', '/docs', '/data/roadmap.json', '/data/journal.json'],
    'github:horizon:issues': ['/hub', '/data/journal.json'],
    'github:horizon:releases': ['/', '/releases', '/data/journal.json'],
    'github:horizon-mods:main': ['/mods', '/mods/policy'],
  },
};

// 💚 Sponsor for Open Collective contributors (src/features/sponsors.js): the mods give it by hand with /sponsor-grant
// after checking opencollective.com/horizonrust; Kira never takes it back. Ludovic, 2026-11-23: Open Collective is the
// only funding channel, so the GitHub Sponsors check (/sponsor) is gone.
export const SPONSORS = {
  role: 'sponsor',
};

// Team roles (src/features/teamroles.js, src/team-roles-kit.js): a team's leader gives and takes back their team's
// role with `/team add|remove member:`, and only that role. Ludovic, 2026-11-03: Discord's Manage Roles would also
// let them edit every channel's overwrites, so it goes through Kira. `managers`: member ids. The mods, the Chief of
// Mods and 👑 ludovic run it on any team role. A role that carries a permission (`DANGEROUS` in the kit) is refused.
export const TEAMS = {
  list: [
  ],
  staffRoles: [MOD_TIERS.roles.seniormod, MOD_TIERS.roles.chiefmod, ORG.roles.owner], // not Mod (owner, 2026-11-23)
  quarantinedRole: '1566489487654002763', // 🔒 Quarantined, when state.roles doesn't have it
  perHour: 30,                            // changes per member an hour
};

// Triage through Kira (src/features/triage.js): GitHub has no Triage role on a personal account's repo, and write
// access would let a branch push run workflows with the repo's secrets. So Ludovic's trusted reviewers label, close,
// reopen and mark duplicates in GITHUB.owner/WORK.repo with `/gh`, using Kira's token. Ludovic edits this list: a
// reviewer needs a GitHub login here and a verified link to it (/verify-github). `/gh pause` stops everyone.
export const TRIAGE = {
  reviewers: ['kacpherek', 'rdbtCVS', 'Online5277'], // the top three contributors by merged PRs (Ludovic, 2026-10-27)
  perDay: 60,                          // actions per reviewer in any 24 hours
  noLabels: /release/i,                // release-now, release-blocker, skip-release…: only Ludovic's side touches those
  keepLabels: ['in progress'],         // Kira's own claim label (WORK.label)
  ownPullsOf: 'ludovic111',            // pull requests by this login (Ludovic's own and his agents') are never touched
  // Who is pinged and assigned when an issue or pull request in WORK.repo gets one of these labels (one comment per item
  // and person). A ping and an assignment only: no role, no vote, no /gh rights. Off unless KIRA_LABEL_PINGS=on.
  labelOwners: {
    translations: [{ login: 'CocofireHD', title: 'Translations coordinator (interim)' }], // 2026-11-22
  },
  labelPings: ['1', 'on', 'true', 'yes'].includes((process.env.KIRA_LABEL_PINGS ?? '').trim().toLowerCase()),
};

// Third-party forks not supported in #support or triaged in #bugs (2026-11-24).
// Posts naming one of these are held from GitHub filing and pointed to the fork's own support/tracker
// unless the poster confirms an official Horizon build or staff answers.
export const FORKS = {
  forums: ['horizonsupport', 'horizonbugs'],
  names: ['Starling'],
};

// Moderation knobs.
export const MOD = {
  // 8 messages in 10 s: 6 in 8 s caught people typing one sentence over several lines (cases #44, #51, 2026-11-04/05).
  floodMessages: 8, floodWindowMs: 10_000,
  repeatCount: 3, repeatWindowMs: 60_000,        // the same message 3 times in a minute in ONE channel…
  // …but an announcement cross-posted to several channels is sharing, not spam: only at 5 distinct channels
  // (cases #61 and #63, 2026-11-05: one Fabric beta announcement in 3 channels timed out twice; the mods lifted both).
  // Below that the copies are left alone. The link flood below still catches scam bots that spray every channel.
  crossPostChannels: 5,
  // …but short talk ("no", "omfg", a ping: under 20 characters, no link, no heading) only at 5 (src/spam-kit.js).
  shortRepeatCount: 5, shortChars: 20,
  // Spam timeouts get longer each time within a day: 10 min, 1 h, 1 day.
  spamTimeoutsMs: [10 * 60_000, 60 * 60_000, 24 * 60 * 60_000],
  newAccountDays: 3,                             // accounts younger than this can't post links
  warnLimit: 3, warnWindowDays: 30, warnTimeoutMs: 60 * 60_000, // 3 warnings in 30 days → 1 h timeout
  capsMin: 25, capsRatio: 0.8,                   // a long message almost all in capitals is removed
  emojiMax: 15,                                  // more emojis than this in one message is removed
  dangerousFiles: /\.(exe|scr|bat|cmd|com|msi|ps1|vbs|jar|apk|dll|lnk|reg|hta|iso|img)$/i,
  // Raids are bursts of brand-new accounts, not a busy evening: 15 accounts younger than 7 days
  // joining within 2 minutes → raid mode (verified phone needed, DMs between members paused) for an hour.
  raidYoungDays: 7, raidJoins: 15, raidWindowMs: 120_000, raidHoldMs: 60 * 60_000,
  // Links: more than 5 in one message is removed; 5 messages with links in 30 s is a flood (deleted, spam timeout).
  linkMax: 5, linkFloodMessages: 5, linkWindowMs: 30_000,
  // No slowmode (Ludovic, 2026-10-28): none set (`slowmode` in LAYOUT would set one), none added when busy.
  // [[messages per minute, seconds of slowmode], …] turns the automatic one on.
  autoSlowmode: [],
  // Piracy (rule 3): a Discord AutoMod rule blocks these and alerts #mod-log; mods and the Horizon Team are exempt
  // (src/automod.js). `keywords` use Discord's wildcards (`word`: the whole word, `word*`: a word that starts with it,
  // `*word*`: anywhere). `patterns` are the Rust regexes Discord runs (10 at most, no lookaround), written so JavaScript
  // reads them the same: test/automod.test.js checks what they catch and what they must not. "crack" and "cracked"
  // alone are not here: they hit crackers and cracked deepslate.
  piracy: {
    keywords: ['tlauncher*', 't-launcher*', 'sklauncher*', 'sk-launcher*', 'tl legacy', 'ultimmc', 'pollymc', 'warez', 'тлаунчер*', 'пиратк*'],
    patterns: [
      // cracked minecraft, crack for mc, cracked version / launcher / account
      '(?i)\\bcrack(?:ed|ing|s)?\\s+(?:for\\s+|of\\s+|an?\\s+)?(?:minecraft|mc|horizon|launchers?|java|versions?|accounts?|clients?|copy)\\b',
      // minecraft cracked (at the end, or followed by version, launcher…)
      '(?i)\\b(?:minecraft|mc)\\s+(?:java\\s+)?crack(?:ed)?\\s*(?:$|[?!.,]|versions?\\b|launchers?\\b|download|accounts?\\b|clients?\\b|free\\b)',
      // offline mode + a way around buying the game
      '(?i)\\boffline[\\s-]*mode\\b.{0,40}\\b(?:bypass|crack|without\\s+(?:buying|paying|owning|an?\\s+account|an?\\s+licen[cs]e)|no\\s+(?:account|licen[cs]e)|for\\s+free)',
      // bypass the licence / premium / authentication / offline mode
      '(?i)\\b(?:bypass(?:ing)?|get\\s+around)\\b.{0,30}\\b(?:licen[cs]e|premium|ownership|account\\s+check|drm|authenticat|online[\\s-]*mode|offline[\\s-]*mode)',
      // shared or generated accounts
      '(?i)\\bfree\\s+(?:minecraft|mc|premium|java)\\s+accounts?\\b|\\b(?:minecraft|mc)\\s+(?:alts?|accounts?)\\s+gen(?:erator)?\\b',
      // Spanish and Portuguese: minecraft pirata, versión crackeada, no premium
      '(?i)\\b(?:minecraft|mc|launcher)\\s+(?:pirata|pirateado|crackeado|non?[\\s-]*premium)\\b|\\b(?:versi[oó]n|vers[aã]o|launcher)\\s+(?:pirata|crackead[oa])\\b',
    ],
    message: 'Piracy is not allowed here (rule 3): Horizon needs your own copy of Minecraft: Java Edition.',
  },
  // Honeypot channel (LAYOUT key `honeypot`): whoever posts in it is soft-banned (banned with `honeypotDeleteSeconds` of
  // their messages deleted, then unbanned at once). Bots, mods, the Horizon Team and Ludovic are exempt (their messages
  // there are only deleted). On unless KIRA_HONEYPOT=off; one soft-ban per user per `honeypotWindowMs`, however many messages.
  honeypot: !['0', 'off', 'false', 'no'].includes((process.env.KIRA_HONEYPOT ?? '').trim().toLowerCase()),
  honeypotDeleteSeconds: 24 * 60 * 60, honeypotWindowMs: 10 * 60_000,
  // Greetings and join logs are grouped when many people arrive at once.
  joinBatchMs: 60_000,
  // Forum posts that don't follow the template are closed after this long.
  formatGraceMs: 60 * 60_000,
};

// Levels: XP for talking (once a minute) and for time in voice with others.
export const LEVELS = {
  messageXp: [15, 25], messageCooldownMs: 60_000,
  voiceXpPerMinute: 10,
  noXp: ['botcommands', 'memes'], // channels that don't give XP
};
export const STARBOARD = { emoji: '⭐', threshold: 5 };

// The one start post in #start-here (setup, src/texts.js startPost): what Horizon is, where to post, then the official
// server (OFFICIAL_SERVER), the role buttons and the disclaimer (HORIZON.disclaimer), with the links below it.
export const WELCOME = {
  title: 'Welcome to Horizon',
  description: [
    '**Horizon** is Minecraft: Java Edition rewritten from scratch in Rust, checked against the real game so it plays exactly like vanilla, and faster. This is its server: players, testers and the people building it.',
    '',
    `**Get it**: download the launcher from ${LINKS.horizonSite} (the buttons below). It installs Horizon and keeps it up to date; you need your own copy of Minecraft: Java Edition.`,
    '',
    '**Where to post**',
    '• Need help? Horizon won\'t start, runs slowly, sign-in, multiplayer: a post in #support (not in the chats). Kira gives a first answer and 🤝 Support helps.',
    '• A bug you can make happen again: `/report`, or a post in #bugs (read its 📌 **How to post here** post first). It becomes a GitHub issue, and you hear back in your post.',
    '• An idea: a post in #suggestions; it goes to the suggestion queue. What you made in Horizon: #showcase.',
    '• Chat: #general-chat for Horizon and anything else, your language in Languages. Voice: join **➕ ・Create A Room** for your own channel.',
    '• News: #announcements · new versions: #releases · what changed: #dev-updates · the roadmap and the kanban: ' + LINKS.hub + ' (`/roadmap` here).',
    '• Contributing: #contributors. Pick a good first task on the hub, `/claim` it before you start, and open your pull request with "Fixes #<number>". Coding with an AI agent? `/agent connect` gives it the board.',
    '• Questions: #faq, or mention Kira. A mod: DM Kira.',
    '',
    '**Support Horizon**: every way to help pay for it is in #sponsors.',
    '',
    'Read #rules, then pick your roles with the buttons below.',
  ].join('\n'),
  links: [
    ['playhorizon.dev', LINKS.horizonSite], ['The hub', LINKS.hub], ['Download the launcher', LINKS.horizonLauncher], ['GitHub', LINKS.horizon],
  ],
};

export const RULES = [
  ['Be respectful', 'No harassment, hate speech, slurs, threats or personal attacks. Critique the work, never the person.'],
  ['No spam, no ads', 'No floods, no copy-pasted messages, no mass mentions, no unsolicited DMs. No ads for other servers, projects or products. Your own Horizon videos, screenshots and builds are welcome in #showcase; anything that isn\'t about Horizon goes in #general-chat.'],
  ['No piracy, no leaks', "Don't share or ask for game files, cracked launchers, accounts, leaked code or keys. Horizon needs your own legal copy of Minecraft: Java Edition, and it ships none of Mojang's files."],
  ['No scams or malware', 'No phishing, fake "free Nitro", or executables. Accounts younger than 3 days can\'t post links. Download Horizon only from playhorizon.dev or its GitHub releases.'],
  ['Keep it SFW', 'No NSFW, gore or shock content, anywhere: names, avatars and statuses included.'],
  ['Right channel, right format', 'Every channel says what it\'s for in its description. Help requests go in #support, not in the chats. Bugs, help and ideas have a template in their 📌 How to post here post, pinned at the top: posts without it are closed after an hour.'],
  ['Contributing', 'Working on an issue? `/claim` it first, so two people don\'t do the same work. Pull requests go to github.com/horizon-rust/horizon.'],
  ['English in the main channels', 'So everyone can follow. These languages have their own channels in Languages: #русский, #español, #português, #français, #deutsch, #italiano, #nederlands, #polski, #türkçe, #中文, #日本語.'],
  ['No drama with the mods in public', 'Disagree with a decision? DM Kira: it reaches the mods privately.'],
  ["Discord's rules apply", 'Follow the Discord Terms of Service and Community Guidelines (13+).'],
];
export const RULES_FOOTER = 'Kira enforces these day and night: spam gets a warning, then a timeout (10 min, then 1 h, then a day), then the mods warn, time out or ban. 3 warnings in 30 days = a 1-hour timeout.';

export const FAQ = [
  ['What is Horizon?', 'Minecraft: Java Edition rewritten from scratch in Rust, with AI agents, and checked against the real game with differential tests so it behaves exactly like vanilla. It uses the textures and sounds of your own copy of the game. More in #start-here.'],
  ['Where do I download it?', `Get the launcher from ${LINKS.horizonSite} (or the [launcher releases](${LINKS.horizonLauncher})). It installs Horizon and keeps it up to date. You need your own copy of Minecraft: Java Edition.`],
  ['Is it official?', 'No. Horizon is an unofficial fan project, not affiliated with, endorsed by or connected to Mojang Studios or Microsoft. It contains none of their code or files.'],
  ['Where do I post…?', '• a problem (it won\'t start, it\'s slow, sign-in, multiplayer) → #support\n• a bug you can make happen again → `/report` or #bugs · an idea → #suggestions (search first)\n• a video, clip, screenshot or build made in Horizon → #showcase\n• talking about Horizon or anything else → #general-chat\n• your language → its channel in Languages\n• new versions → #releases · what changed → #dev-updates'],
  ['What is being worked on?', `The hub, ${LINKS.hub}: what is being done now, what comes next, the kanban and the journal, in simple or technical words. \`/roadmap\` (or \`@Kira roadmap\`) sums it up here.`],
  ['What happens to my bug report?', 'Kira sends it to GitHub as an issue and pings you in your post when a maintainer answers, and when it is fixed (with the release it ships in). `/status` lists your reports.'],
  ['What happens to my idea?', 'It goes to the suggestion queue the maintainers read. Good ones become items on the roadmap; nothing is published by itself. Ideas are not GitHub issues.'],
  ['How do I contribute?', `Pick a good first task on the hub (or \`/goodfirst\`), then \`/claim <number>\` **before you start**, so nobody does the same work twice. Open your pull request with "Fixes #<number>". \`/link-github <username>\` shows your Discord name on your pull requests (\`credit:True\` also lists you on the hub's contributors page). Done or stuck? \`/unclaim <number>\`. Claims lapse after 14 days without activity.`],
  ['Microsoft sign-in? CurseForge?', 'Microsoft sign-in is in the launcher: click the account button at the top right → Sign in with Microsoft, then enter the code it shows at microsoft.com/link (online-mode servers need it). You can import CurseForge modpack zips and CurseForge app instances today; direct CurseForge browsing is not available yet.'],
  ['Why was my post closed?', 'Forum posts must follow the template in the forum\'s 📌 How to post here post (pinned at the top; the post guidelines have it too). Kira tells you in your post what\'s missing. Edit your first message (⋯ → Edit) within an hour and the post stays; otherwise it\'s closed, and you can post again with the template.'],
  ['How do I get roles?', 'With the buttons in #start-here (click again to remove), or in **Channels & Roles** at the top of the channel list. Level roles come by themselves. 🛠️ **Contributor** (writes in #contributors) is for a merged PR: `/link-github`, then `/verify-github`.'],
  ['What are levels?', 'You earn XP by talking (once a minute) and by hanging out in voice with other people. lvl 5, 10, 20, 30 and 50 give a role. `/rank` shows yours, `/leaderboard` the top 10. #memes and #bot-commands give no XP.'],
  ['How do I get my own voice channel?', 'Join **➕ ・Create A Room**: Kira makes you one and moves you in. `/room lock`, `/room invite @someone`, `/room private`, `/room limit 4`, `/room rename`. It disappears when it\'s empty.'],
  ['How do I reach the mods?', 'Send a DM to **Kira**: only the mods read it, and they answer through Kira. To report a message: right-click it → Apps → **Report to mods**, or `/report`.'],
  ['Why can\'t I post links?', 'Accounts younger than 3 days can\'t post links: that\'s how most scams arrive. It goes away by itself.'],
];

// The questions asked most in the two chats (2026-10-27): a second FAQ embed, under the first's 4096 characters.
export const FAQ_MORE = [
  ['How do I join the official server?', 'In Horizon: Multiplayer → Add Server, address `play.playhorizon.dev`. It is the Official Horizon SMP, hosted by Sculk; you need the Horizon client (Java is not supported). `/play` shows the address, #start-here has its commands and rules, and picking **Play on the SMP Server** in **Channels & Roles** unlocks the SMP Server channels.'],
  ['How do I help translate Horizon?', 'Game translations run on Crowdin (https://crowdin.com/project/horizon-client). Read the guide at https://playhorizon.dev/docs/translations, or head to #translations and #translation-teams to join your language team, become a proofreader, or report a wrong string (launcher translations are also tracked there).'],
  ['Do Java mods work? Fabric, Forge, OptiFine?', 'No: Horizon is not the Java game, so Java mods don\'t run in it. Horizon has its own mods: open **Mods** in the launcher, or browse https://playhorizon.dev/mods. Modders can port a Java mod to Horizon (with its author\'s licence or permission).'],
  ['Shaders?', 'Horizon has its own shader pack format (.hshader) plus supported packs in Horizon\'s registry: open **Mods** in the launcher or browse https://playhorizon.dev/mods. Arbitrary Java Iris or OptiFine shader packs from Modrinth or CurseForge don\'t run directly.'],
  ['Can I play on servers (2b2t, Hypixel…)?', 'Horizon is Minecraft Java Edition 26.3: it joins servers that accept 26.3 clients. Online-mode servers need Microsoft sign-in (see above). A server\'s own rules and anti-cheat still apply: check them before you join with a different client.'],
  ['Which computers? Linux, Mac, Windows?', 'Windows (x64 and ARM64), macOS 12+ (Apple Silicon), and Linux (x86_64), from https://playhorizon.dev. Phones, consoles, Bedrock, and app stores: no, Horizon is Java Edition for computers.'],
  ['Flatpak, Snap, AUR, a .deb?', 'No Flatpak, Snap or distro package for now. On Linux, download the launcher from https://playhorizon.dev: an AppImage or a .tar.gz (x86_64). It installs and updates the game itself.'],
  ['It crashes or closes when I click Play', 'Post it in #support with the template (your system, the launcher version, what happened, the log if you have it). If it turns out to be a bug in Horizon, it goes to #bugs and becomes a GitHub issue.'],
  ['Is it legal? Does Mojang approve it?', 'Horizon ships none of Mojang\'s code or files, and you need your own copy of Minecraft: Java Edition. Microsoft sign-in working doesn\'t mean Mojang or Microsoft endorse Horizon: it\'s an unofficial fan project.'],
  ['How do I support or sponsor Horizon?', 'Horizon is funded through Open Collective (https://opencollective.com/horizonrust), where all finances are public. After backing the project, DM Kira for the 💚 Sponsor role (more in #sponsors).'],
  ['How do I become a mod or 🤝 Support?', recruitmentText + (applicationFormOpen
    ? ' The mods and the Team read your application and send the decision by DM. To include your merged pull requests, link your GitHub account with `/link-github` and `/verify-github`. You can have one application per role at a time and apply again 14 days after a decline.'
    : '')],
  ['Where do I get help?', 'In #support: one post per problem. Kira gives a first answer, then 🤝 Support helps. Quick questions: mention @Kira anywhere. For something private, DM Kira: it reaches the mods.'],
];

export const HORIZON = {
  description: [
    '**Horizon** is Minecraft: Java Edition rewritten from scratch in Rust, with AI agents, and checked against the real game with differential tests so it behaves exactly like vanilla.',
    '',
    'Zero lines of Mojang\'s code: it uses the textures and sounds from **your own copy** of Minecraft Java Edition.',
  ].join('\n'),
  get: `Website: ${LINKS.horizonSite}\nLauncher: [download](${LINKS.horizonLauncher})\nCode: ${LINKS.horizon}`,
  disclaimer: 'Horizon is an unofficial fan project. It is not affiliated with, endorsed by, or connected to Mojang Studios or Microsoft. Minecraft is a trademark of Mojang and Microsoft; the game, its name, textures and sounds belong to them. Horizon contains none of Minecraft\'s code or files, and none are distributed. To play Horizon you must own a legal copy of Minecraft Java Edition. Horizon is a free, personal, educational project, not for sale, and used at your own risk.',
};

// Horizon's official survival server (rdbt's post of 2026-11-05, now in the start post; `/play`), and the game's and the
// launcher's Multiplayer lists.
export const OFFICIAL_SERVER = {
  name: 'Official Horizon SMP',
  address: 'play.playhorizon.dev',
  host: ['Sculk', 'https://sculkhosting.com/'],
  description: 'The official Horizon SMP, hosted by [Sculk](https://sculkhosting.com/). You need the Horizon client to join. Java is not supported.',
  join: 'In Horizon: Multiplayer → Add Server, then the address.',
  // In game (the server's own commands, not Kira's).
  commands: [
    'Economy: /balance, /shop, /ah, /pay <player> <amount>',
    'Claims: /claim protects the chunk from other players, /trust <player> lets other build.',
    'Homes: /sethome <name>, /home <name>',
    '/tpa <player> to teleport to friends',
    '/rtp teleports to a random location up to 10,000 blocks away from (0, 0)',
    '/report <player> <reason> reports to the admins.',
  ],
  // The same text as the server's own /rules and rdbt's post in #join-server.
  rules: [
    'Be respectful to everyone.',
    'No griefing or stealing in or near claimed land.',
    'No cheats or exploits, including xray and seed maps.',
    'No mods or macros that play for you, even if they only save one click. Rebinding keys and sorting your inventory are fine.',
    'No duping. Only TNT dupers are allowed.',
    'Never buy or sell coins for real money.',
  ],
  problems: 'Try the same thing in single player first: if it happens there too, post it in #bugs; if it only happens on the server, say so in your #bugs post.',
};

// Contributors' AI agents (src/agents.js, src/mcp.js, src/features/agents.js): the MCP endpoint and its tokens.
export const AGENTS = {
  url: MCP_URL,
  // /agent connect hands out tokens only when KIRA_AGENT_ISSUANCE=on (off until the security review is done).
  issuance: process.env.KIRA_AGENT_ISSUANCE === 'on',
  defaultDays: 90, maxDays: 365, maxPerUser: 5, maxPerDay: 3, // tokens: live at once, issued per 24 h (revoked ones count)
  maxOpenCards: 10, // Kira cards a member may have open
  ludovicLogin: 'ludovic111',
};

// Kira answering on her own with the Claude API (src/ai.js, src/features/ai.js). KIRA_AI: unset or 0, off;
// `mentions` (or 1), a message that mentions Kira or replies to her; `all`, also a question in AI.helpChannels.
// It also needs ANTHROPIC_API_KEY. `/kira-ai off` (Ludovic and the mods) stops it without a deploy.
export const AI = {
  mode: (() => {
    const v = (process.env.KIRA_AI ?? '').trim().toLowerCase();
    return v === 'all' ? 'all' : ['1', 'on', 'mentions'].includes(v) ? 'mentions' : null;
  })(),
  dailyUsd: Number(process.env.KIRA_AI_DAILY_USD) > 0 ? Number(process.env.KIRA_AI_DAILY_USD) : 3, // then she passes questions to the team until midnight UTC
  perMemberHour: 5, // questions answered per member an hour
  helpChannels: [], // LAYOUT keys where a question needs no mention (mode `all`); none yet: added once the #mod-log lines are read
  contextMessages: 4, // the reply chain the model sees (the messages being replied to), at most
  handoffsKept: 200, // questions passed to the team that the orchestrator can read (MCP ai_handoffs)
  // Hand-offs nobody closed (src/features/ai.js remindHandoffs): one reminder in #kira-handoffs pinging the Team and
  // Support once a question waited this long, at most one every `everyMs`, questions older than `maxAgeMs` left out.
  // KIRA_HANDOFF_REMINDERS=off turns it off.
  handoffRemind: {
    on: !['0', 'off', 'false', 'no'].includes((process.env.KIRA_HANDOFF_REMINDERS ?? '').trim().toLowerCase()),
    afterMs: 6 * 3_600_000, everyMs: 12 * 3_600_000, maxAgeMs: 7 * 86_400_000, max: 10,
  },
  daysKept: 62, // daily usage kept for GET /ai-usage
  // KIRA_AI_BUGS=1: a bug report is read by the model before it's filed (src/features/github.js): a title, the
  // version and OS from the report, a duplicate check against open issues, one ask for what's missing.
  bugs: ['1', 'on'].includes((process.env.KIRA_AI_BUGS ?? '').trim().toLowerCase()),
  pendingMs: 30 * 60_000, // a "maybe the same as #N" waits this long for the reporter's yes or no, then is filed as new
  // Moderation in every language (src/features/moderation.js): messages in the Languages channels, in `modChannels`,
  // and non-English messages anywhere are read by Haiku, in batches per channel. On whenever KIRA_AI is (Ludovic,
  // 2026-10-28: "use Kira for it" rather than AutoMod regexes per language); KIRA_AI_MOD=0 turns it off for good,
  // `/kira-ai mod off` for now. Same daily budget as the answers.
  mod: !['0', 'off', 'false', 'no'].includes((process.env.KIRA_AI_MOD ?? '').trim().toLowerCase()),
  modChannels: ['general'], // every message in #general-chat, any language
  modBatchMs: 4_000, // messages of one channel arriving within this are read in one call
  modBatchMax: 10,
  modPauseMs: 5 * 60_000, // after an API error, the check pauses this long (the filters still run)
};

// Batch moderation (src/features/batchmod.js, rules in src/batch-kit.js; pointofpressure's proposal, Ludovic's decision of
// 2026-11-08: two steps). Every public channel is read in windows: the new messages since the last window plus ~50
// earlier ones for context, one model call per window. A window closes after a random 10 to 30 minutes (so it can't be
// timed) or 200 new messages. KIRA_BATCH: unset or off, nothing; `dry`, windows are read and logged (console only),
// nothing is posted; `on`, step 1: each incident is a flag in #mod-flags with Confirm / Dismiss / Change action, and a
// numbered case. Kira acts on her own only in step 2, KIRA_BATCH_AUTO=1 (off; a later decision, after a week of
// step-1 numbers). Same AI switches and daily budget as the rest of Kira's AI.
const envOn = (name) => ['1', 'on', 'true', 'yes'].includes((process.env[name] ?? '').trim().toLowerCase());
const ladder = (process.env.KIRA_BATCH_LADDER ?? '').split(',').map((s) => s.trim()).filter(Boolean);
export const BATCH = {
  mode: (() => {
    const v = (process.env.KIRA_BATCH ?? '').trim().toLowerCase();
    return v === 'dry' ? 'dry' : ['1', 'on', 'live'].includes(v) ? 'on' : 'off';
  })(),
  windowMinMs: 10 * 60_000,
  windowMaxMs: 30 * 60_000,
  windowMaxMessages: 200,
  contextMessages: 50, // earlier messages read with each window, for context only
  userLookbackMs: 60 * 60_000, // the per-user summary: what each author wrote in other channels in the last hour
  textMax: 600, // characters of one message the model reads
  flagFrom: 0.70, // below: a note in the member's history only, no flag
  // The day's AI budget (AI.dailyUsd) is shared with Kira's answers: the batch lane pauses when less than this is left,
  // so a busy day never stops her answers (measured 2026-11-08: about $0.6 a day of batch reading on top of ~$1.1-2.7).
  reserveUsd: 0.75,
  csamFrom: 0.50, // a CSAM suspicion alerts the mods and the Team from this confidence
  // Step 2, prepared and OFF (Ludovic, 2026-11-08): at confidence ≥ autoFrom, only these categories, Kira deletes the
  // messages and times out (the ladder) or quarantines (lifted by mods only). Never bans, never staff or the Horizon
  // Team, never messages older than maxAgeMs. `undo case #N` reverses it; a category with more than overturnLimit of
  // its week's auto actions overturned falls back to flag-only until a mod restores it (/kira-batch).
  auto: envOn('KIRA_BATCH_AUTO'),
  autoFrom: 0.95,
  autoCategories: ['spam', 'scam', 'raid'],
  ladder: ladder.length ? ladder : ['1h', '24h', '7d'], // first timeout, second within ladderWindowDays, third and after
  ladderWindowDays: 30,
  maxAgeMs: 24 * 60 * 60_000,
  overturnLimit: 0.05,
  // CSAM from the text alone: an alert with buttons for the mods (KIRA_BATCH_CSAM_AUTO stays off: text can't show it).
  csamAuto: envOn('KIRA_BATCH_CSAM_AUTO'),
  // The image lane (Ludovic, 2026-11-08; src/image-kit.js): every image posted where this lane reads gets one Haiku
  // vision call, downscaled first (long side imageMaxSide px, through Discord's media proxy). On with the batch lane;
  // KIRA_BATCH_IMAGES=off stops it. Categories csam, sexual_gore, scam, none. CSAM at ≥ imageCsamAutoFrom is the one
  // automatic action: the message deleted at once, the author quarantined, the mods and the Team alerted with ids,
  // times and a jump link only; the image is never stored, reposted, attached, hashed or described
  // (KIRA_BATCH_IMAGE_CSAM_AUTO=off makes it an alert with buttons). Everything else is a flag (≥ imageFlagFrom) or a
  // note, never an action. Same daily budget and reserve as the windows (measured 2026-11-08: 541 images, ~$0.11 a day).
  images: !['0', 'off', 'false', 'no'].includes((process.env.KIRA_BATCH_IMAGES ?? '').trim().toLowerCase()),
  imageCsamAuto: !['0', 'off', 'false', 'no'].includes((process.env.KIRA_BATCH_IMAGE_CSAM_AUTO ?? '').trim().toLowerCase()),
  imageCsamAutoFrom: 0.90,
  imageFlagFrom: 0.70,
  imageMaxSide: 1024, // ~1,000 image tokens at most; small text in scam screenshots stays readable
  imageMaxBytes: 3 * 1024 * 1024, // the downscaled JPEG; larger is skipped
  imagesPerMessage: 4,
  imageQueueMax: 200, // a burst past this (a raid of images) drops the oldest waiting ones, logged
  imageConcurrency: 2,
  // Never read: the staff category, tickets (mod-mail and appeal threads live in staff channels), the honeypot,
  // and any channel @everyone can't see (checked live).
  excluded: ['appeal', 'honeypot', 'reports', 'modmail', 'horizonteam'],
};
