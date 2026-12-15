// What `npm run setup` (src/setup.js) and `/kira-setup` (src/features/setupcmd.js) both build from config.js: a
// channel's settings, the Onboarding body, Kira's own text posts. Pure: no Discord connection, nothing runs on import.
import { ChannelType, ForumLayoutType, SortOrderType, ChannelFlags, EmbedBuilder } from 'discord.js';
import { COLOR, RULES, RULES_FOOTER, LAYOUT, PINS, HOWTO, GUILD_ID, HORIZON_GUILD_ID, DEFAULT_CHANNELS, RETIRED_DEFAULT_IDS, GENERAL_CHAT_ID, FORMER_HORIZON_CHAT_ID, STAFF_LOG_CHANNEL_ID, ORG, MOD_TIERS, GOVERNANCE, AGE, TEAM_VOTE } from './config.js';
import { onlyViewableBy } from './room-acl.js';
import { linkify, faqMessages, channelTopic, startPost, linkRows } from './texts.js';
import { keepQuarantine, forumTags, requiresTag } from './layout-diff.js';

// Discord's "Community Updates" channel: a staff-only text channel (text type, hidden from @everyone) that exists in this guild, in order #staff-log (setup's
// id, else Horizon's), then #mod-log, which LAYOUT makes everywhere. Discord refuses to turn Community on without one.
export function updatesChannelId(guild, state) {
  // A candidate must be a text channel @everyone cannot see (a public one would show the updates to everybody).
  // ...and no role but the staff's is granted View Channel on it (not an opt-in or ping role).
  const staff = new Set([
    ...Object.entries(ORG.roles).filter(([k]) => k !== 'support').map(([, id]) => id), MOD_TIERS.legacy, GOVERNANCE.roles.council,
    ...Object.values(AGE.extraRoles), TEAM_VOTE.roleId,
    ...['team', 'council', 'servermanager', 'juniormod', 'seniormod', 'chiefmod'].map((k) => state.roles?.[k]),
  ].filter(Boolean));
  const there = (id) => {
    const ch = id && guild.channels.cache.get(id);
    return ch && ch.type === ChannelType.GuildText && onlyViewableBy(ch, staff) ? id : null;
  };
  const id = there(state.channels?.stafflog) ?? there(STAFF_LOG_CHANNEL_ID) ?? there(state.channels?.modlog);
  if (!id) throw new Error('no staff-only channel to send Discord\'s Community updates to (#staff-log or #mod-log); setup stopped before turning Community on');
  return id;
}

export const TYPES = { text: ChannelType.GuildText, voice: ChannelType.GuildVoice, forum: ChannelType.GuildForum, announcement: ChannelType.GuildAnnouncement };

// A channel's settings as setup sets them (discord.js names): `overwrites` the LAYOUT overwrites, `existing` the
// channel's current overwrites (its 🔒 Quarantined deny is kept), `ch` the channel when it exists (forum tag ids kept).
export function channelData({ spec, cat, ch, state, overwrites, existing = [], quarantine, bitrate }) {
  const data = { name: spec.name, parent: cat.id, permissionOverwrites: keepQuarantine(overwrites, existing, quarantine) };
  if (spec.type === 'voice') data.bitrate = spec.bitrate ?? bitrate;
  else { data.topic = spec.topic ?? null; data.rateLimitPerUser = spec.slowmode ?? 0; }
  if (spec.type === 'forum') {
    data.availableTags = forumTags(spec, ch?.availableTags ?? [], HOWTO.tag); // the guide post carries the "read me" tag
    data.topic = channelTopic(spec, state);
    data.defaultForumLayout = spec.gallery ? ForumLayoutType.GalleryView : ForumLayoutType.ListView;
    data.defaultSortOrder = SortOrderType.CreationDate;
    data.defaultReactionEmoji = spec.reaction ? { id: null, name: spec.reaction } : null;
    data.rateLimitPerUser = Math.min(spec.every ?? 0, 21600);            // time between two posts by the same member
    data.defaultThreadRateLimitPerUser = 0;              // and between two replies inside a post (none)
    data.flags = requiresTag(spec, data.availableTags) ? ChannelFlags.RequireTag : 0;
  } else if (spec.type !== 'voice' && spec.topic) data.topic = channelTopic(spec, state);
  return data;
}

// Onboarding PUT replaces the whole document. GET nests each option's emoji.
// Preserve the live prompts and their IDs so existing members keep their answers.
export const TRANSLATOR_ONBOARDING = {
  emoji: '🌐',
  title: 'New strings to translate',
  description: 'Pinged in #translations when new strings land on Crowdin (at most weekly)',
};
export const hasOnboarding = (current) => current.enabled || current.prompts.length > 0 || current.default_channel_ids.length > 0;
export function onboardingBody(state, id, current, guildId = GUILD_ID) {
  const c = state.channels ?? {}, r = state.roles ?? {};
  const option = (emoji, title, description, roles, channels) => ({ id: id(), emoji_name: emoji, title, description, role_ids: roles.filter(Boolean), channel_ids: channels.filter(Boolean) });
  if (current && hasOnboarding(current)) {
    const translatorRole = r.translator;
    const hasTranslator = !!translatorRole && current.prompts.some((p) => p.options.some((o) => o.role_ids?.includes(translatorRole)));
    const prompts = current.prompts.map(({ options, ...prompt }) => {
      const nextOptions = options.filter((o) => !(guildId === HORIZON_GUILD_ID && prompt.title === 'Want to be pinged?' && o.title === 'New videos')).map(({ emoji, ...opt }) => {
        if (emoji) Object.assign(opt, { emoji_id: emoji.id, emoji_name: emoji.name, emoji_animated: emoji.animated });
        if (opt.channel_ids.includes(FORMER_HORIZON_CHAT_ID)) {
          if (c.general !== GENERAL_CHAT_ID) throw new Error('Onboarding needs the recorded general-chat channel to redirect horizon-chat');
          opt.channel_ids = [...new Set(opt.channel_ids.map((v) => v === FORMER_HORIZON_CHAT_ID ? c.general : v))];
        }
        return opt;
      });
      if (translatorRole && !hasTranslator && prompt.title === 'Want to be pinged?') {
        nextOptions.push(option(TRANSLATOR_ONBOARDING.emoji, TRANSLATOR_ONBOARDING.title, TRANSLATOR_ONBOARDING.description, [translatorRole], [c.translations]));
      }
      return { ...prompt, options: nextOptions };
    });
    return { enabled: current.enabled, mode: current.mode, prompts, default_channel_ids: current.default_channel_ids.filter((v) => !RETIRED_DEFAULT_IDS.includes(v)) };
  }
  return {
    enabled: true,
    mode: 0,
    // Everyone sees these; the answers below add the rest.
    default_channel_ids: DEFAULT_CHANNELS.map((k) => c[k]),
    prompts: [
      {
        id: id(), type: 0, title: 'What brings you to Horizon?', single_select: false, required: false, in_onboarding: true,
        options: [
          option('🎮', 'Playing it', 'Download, help, chat, share your creations', [], [c.welcome, c.horizonsupport, c.general, c.showcase]),
          option('🐛', 'Testing and bug reports', 'Find bugs and report them', [], [c.horizonbugs, c.releases]),
          option('💡', 'Ideas', 'Suggest and vote on what comes next', [], [c.horizonideas]),
          // No role: 🛠️ Contributor is earned with a merged PR and /verify-github (src/features/contributors.js).
          option('🛠️', 'Contributing code', 'Claim an issue, follow what gets merged, connect your AI agent', [], [c.updates, c.contributors]),
          option('🧩', 'Modding', 'Make or use mods for Horizon', [r.modder], [c.horizonideas]),
          option('👀', 'Just following', 'News and hanging out', [], [c.general, c.announcements]),
        ],
      },
      {
        id: id(), type: 0, title: 'Want to be pinged?', single_select: false, required: false, in_onboarding: true,
        options: [
          option('📣', 'Big news', 'Major Horizon announcements', [r.horizon], []),
          option('📦', 'Every release', 'Each new Horizon version', [r.releases], []),
          option(TRANSLATOR_ONBOARDING.emoji, TRANSLATOR_ONBOARDING.title, TRANSLATOR_ONBOARDING.description, [r.translator], [c.translations]),
        ],
      },
    ],
  };
}
// The channel and role keys the Onboarding names: all must resolve before it is sent.
export const ONBOARDING_CHANNELS = [...new Set([...DEFAULT_CHANNELS, 'welcome', 'horizonsupport', 'showcase', 'horizonbugs', 'releases', 'horizonideas', 'updates', 'contributors', 'general', 'announcements', 'translations'])];
export const ONBOARDING_ROLES = ['modder', 'horizon', 'releases', 'translator'];

// Kira's own messages, in the order setup posts them: { key (state.messages), channel (LAYOUT key), payload, pin }.
// The forum guides ("How to post here") are threads, listed by forumGuides().
export function textPosts(state) {
  const L = (t) => linkify(t, state);
  const [faq, faqMore] = faqMessages(state);
  const out = [
    { key: 'welcome', channel: 'welcome', payload: startPost(state) },
    {
      key: 'rules', channel: 'rules', payload: {
        embeds: [new EmbedBuilder().setColor(COLOR).setTitle('Rules')
          .setDescription(L(RULES.map(([t, d], i) => `**${i + 1}. ${t}**\n${d}`).join('\n\n')))
          .setFooter({ text: RULES_FOOTER })],
        components: linkRows([['Discord Community Guidelines', 'https://discord.com/guidelines']]),
      },
    },
    // Two messages: Discord refuses a message whose embeds add up to more than 6000 characters (2026-10-30).
    { key: 'faq', channel: 'faq', payload: faq },
    { key: 'faqmore', channel: 'faq', payload: faqMore },
  ];
  for (const group of LAYOUT) for (const spec of group.channels) {
    if (spec.pin) out.push({ key: 'pin:' + spec.key, channel: spec.key, payload: { content: L(PINS[spec.pin]) }, pin: true });
  }
  return out;
}
// Each forum with a template gets ONE locked, pinned "How to post here" post: its guide and template.
export const forumGuides = () => LAYOUT.flatMap((g) => g.channels).filter((spec) => spec.type === 'forum' && spec.template);
