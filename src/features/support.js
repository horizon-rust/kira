// #support (Ludovic, 2026-10-30): where players ask for help, apart from the bugs. A new post that follows its
// template gets Kira's first answer (when her AI is on, from her sources only) and a note for 🤝 Support, pinging the
// role at most once every SUPPORT.pingEveryMs. Only the poster, 🤝 Support and the staff write in a post: Kira removes
// other members' replies with a short note. Posts here are never GitHub issues (GITHUB.forums doesn't list the forum).
import { GUILD_ID, LAYOUT, SUPPORT } from '../config.js';
import { client, state, save, isStaff, modlog, clip, quietDeletes } from '../core.js';
import { onTemplateOk, isHelper } from './forums.js';
import { isOwnPost } from '../adopt.js';
import { linkify } from '../texts.js';
import { rateLimiter } from '../agents.js';
import { supportAnswer } from './ai.js';
import * as kit from '../support-kit.js';

const spec = LAYOUT.flatMap((g) => g.channels).find((c) => c.key === SUPPORT.forum);
const store = (state.support ??= { lastPing: 0, waiting: [] });
const notes = rateLimiter({ note: [1, SUPPORT.noteEveryMs] });
const inForum = (thread) => !!thread && thread.guildId === GUILD_ID && !!state.channels[SUPPORT.forum] && thread.parentId === state.channels[SUPPORT.forum];

// Whether at least one guild member currently holds 🤝 Support. Fails closed (true) when the role or member list
// cannot be verified so transient API errors never disable reply moderation.
let helperCache = { value: true, at: 0 };
let helperFetch = null;

async function hasSupportHelpers(guild, now = Date.now()) {
  const roleId = state.roles[SUPPORT.role];
  if (!roleId || !guild?.roles) return true;
  let role = guild.roles.cache?.get?.(roleId) ?? await guild.roles.fetch?.(roleId).catch(() => null);
  if (!role) return true;
  if ((role.members?.size ?? 0) > 0) {
    helperCache = { value: true, at: now };
    return true;
  }
  if (helperCache.at && now - helperCache.at < SUPPORT.helperCacheMs) return helperCache.value;
  const cachedAll = typeof guild.memberCount === 'number' && guild.memberCount > 0 && (guild.members?.cache?.size ?? 0) >= guild.memberCount;
  if (!cachedAll) {
    if (typeof guild.members?.fetch !== 'function') return true;
    try {
      helperFetch ??= guild.members.fetch().finally(() => { helperFetch = null; });
      await helperFetch;
    } catch (e) {
      console.error('support helpers fetch', e.message);
      return true;
    }
    role = guild.roles.cache?.get?.(roleId) ?? role;
  }
  const has = (role.members?.size ?? 0) > 0;
  helperCache = { value: has, at: now };
  return has;
}

// A post that follows the template: Kira's first answer, then the note for 🤝 Support (or an open-replies note
// while no member holds 🤝 Support).
export async function newPost(thread, starter, now = Date.now()) {
  if (!inForum(thread) || isOwnPost(thread, client.user?.id) || store.seen?.[thread.id]) return;
  (store.seen ??= {})[thread.id] = now;
  for (const [id, at] of Object.entries(store.seen)) if (now - at > 30 * 86_400_000) delete store.seen[id];
  save();
  await supportAnswer(thread, starter).catch((e) => console.error('support first answer', e.message));
  const hasHelpers = await hasSupportHelpers(thread.guild, now);
  const note = kit.supportNote({ roleId: state.roles[SUPPORT.role], threadId: thread.id, lastPing: store.lastPing, waiting: store.waiting, now, everyMs: SUPPORT.pingEveryMs, hasHelpers });
  store.waiting = note.waiting;
  if (note.ping) store.lastPing = now;
  save();
  await thread.send({ content: note.content, allowedMentions: { parse: [], roles: note.ping ? [state.roles[SUPPORT.role]] : [] } }).catch((e) => console.error('support note', e.message));
}

// A reply in someone else's post by a member who isn't 🤝 Support or staff: removed while 🤝 Support is staffed,
// allowed while no member holds 🤝 Support.
export async function onMessage(msg) {
  const thread = msg.channel;
  if (spec?.replies !== 'helpers' || msg.author?.bot || !thread?.isThread?.() || !inForum(thread) || msg.id === thread.id) return false;
  if (kit.mayReply({ isOwner: thread.ownerId === msg.author.id, isHelper: isHelper(spec, msg.member), isStaff: isStaff(msg.member), isBot: msg.author.bot })) return false;
  const hasHelpers = await hasSupportHelpers(thread.guild);
  if (kit.mayReply({ isOwner: false, isHelper: false, isStaff: false, isBot: false, hasHelpers })) return false;
  quietDeletes.add(msg.id); // the line below logs it, with its text: no second "Message deleted" line
  await msg.delete().catch((e) => { quietDeletes.delete(msg.id); console.error('support reply', e.message); });
  await modlog('🤝 Reply removed in #support', `<@${msg.author.id}> in <#${thread.id}> (not the poster, not 🤝 Support)\n> ${clip(msg.content, 300)}`);
  if (notes.take(msg.author.id, 'note')) {
    const note = await thread.send({ content: linkify(kit.replyNote(msg.author.id, state.roles[SUPPORT.role] ? `<@&${state.roles[SUPPORT.role]}>` : undefined), state), allowedMentions: { users: [msg.author.id] } }).catch(() => null);
    if (note) setTimeout(() => note.delete().catch(() => {}), SUPPORT.noteMs).unref?.();
  }
  return true;
}

export const commands = [];
export const handlers = {};
export const _test = { store, newPost, onMessage, hasSupportHelpers, resetHelperCache: () => { helperCache = { value: true, at: 0 }; helperFetch = null; } };

export function setup() {
  onTemplateOk((thread, starter) => newPost(thread, starter));
  client.on('messageCreate', (msg) => { onMessage(msg).catch((e) => console.error('support', e)); });
  client.on('guildMemberUpdate', (before, after) => {
    if (after.guild?.id !== GUILD_ID) return;
    const roleId = state.roles[SUPPORT.role];
    if (roleId && (before.roles?.cache?.has(roleId) !== after.roles?.cache?.has(roleId) || after.roles?.cache?.has(roleId))) helperCache.at = 0;
  });
  client.on('guildMemberRemove', (member) => {
    if (member.guild?.id !== GUILD_ID) return;
    const roleId = state.roles[SUPPORT.role];
    if (roleId && member.roles?.cache?.has(roleId)) helperCache.at = 0;
  });
}
