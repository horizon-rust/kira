// Moderator-invoked /clear-chat. Each clear is recorded in #mod-log.
import { SlashCommandBuilder, PermissionFlagsBits as P, MessageFlags, ChannelType } from 'discord.js';
import { CLEAR, LAYOUT, isRetiredChannel, channelBinding } from '../config.js';
import { state, modlog, quietDeletes } from '../core.js';
import { sortForClear, oldestId, batches, clearAllowed, clearLine } from '../clear-kit.js';

const running = new Set(); // channel ids being cleared: one clear at a time per channel
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const HOUR = 3_600_000;

// Deletes the messages of `ch` older than `olderThanMs`, newest page first. Messages under 14 days old go in bulk
// deletes; older ones one by one, paced (discord.js waits out the rate limits it is told about). Null if already running.
export async function clearChannel(ch, olderThanMs) {
  if (running.has(ch.id)) return null;
  running.add(ch.id);
  const counts = { deleted: 0, pinned: 0, threads: 0, failed: 0 };
  try {
    let before;
    for (;;) {
      const page = await ch.messages.fetch({ limit: 100, before, cache: false });
      if (!page.size) break;
      before = oldestId([...page.keys()]);
      // A thread's starter: the cached thread, or the flag Discord sets on it (archived threads aren't cached).
      const msgs = [...page.values()].map((m) => ({ id: m.id, createdTimestamp: m.createdTimestamp, pinned: m.pinned, hasThread: m.hasThread || !!m.flags?.has(MessageFlags.HasThread), deletable: m.deletable }));
      const pick = sortForClear(msgs, { now: Date.now(), olderThanMs });
      counts.pinned += pick.pinned; counts.threads += pick.threads; counts.failed += pick.undeletable;
      for (const ids of batches(pick.bulk)) {
        if (ids.length === 1) { pick.single.unshift(ids[0]); continue; }
        try { counts.deleted += (await ch.bulkDelete(ids, true)).size; } catch (e) { counts.failed += ids.length; console.error('chat clear: bulk', e.message); }
      }
      for (const id of pick.single) {
        quietDeletes.add(id); // not one "Message deleted" line per message in #mod-log
        try { await ch.messages.delete(id); counts.deleted++; } catch (e) { quietDeletes.delete(id); if (e.code !== 10008) { counts.failed++; console.error('chat clear: delete', e.message); } }
        await sleep(CLEAR.singlePaceMs);
      }
      if (page.size < 100) break;
    }
  } finally {
    running.delete(ch.id);
  }
  return counts;
}

const specs = new Map(LAYOUT.flatMap((g) => g.channels.map((c) => [c.key, { ...c, staff: c.staff || g.staff }])));
const specOf = (id) => id && specs.get([...specs.keys()].find((k) => channelBinding(state.channels, k) === id));

export const commands = [
  new SlashCommandBuilder().setName('clear-chat').setDescription(`Delete this channel's messages older than ${CLEAR.olderThanHours} h (pins stay)`)
    .setDefaultMemberPermissions(P.ManageMessages)
    .addIntegerOption((o) => o.setName('older_than').setDescription(`Hours (default ${CLEAR.olderThanHours})`).setMinValue(1).setMaxValue(24 * 90)),
];

const ephemeral = (content) => ({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });

export const handlers = {
  async 'clear-chat'(i) {
    const ch = i.channel;
    if (isRetiredChannel(ch)) return i.reply(ephemeral('This channel is outside chat cleanup.'));
    const ok = clearAllowed({ isText: ch?.type === ChannelType.GuildText, spec: specOf(ch?.id), staffParent: ch?.parentId === state.channels['cat:staff'] });
    if (!ok) return i.reply(ephemeral('Only in a chat channel: not in threads, forums, read-only or staff channels.'));
    const hours = i.options.getInteger('older_than') ?? CLEAR.olderThanHours;
    await i.reply(ephemeral(`Clearing the messages older than ${hours} h in <#${ch.id}>…`));
    const c = await clearChannel(ch, hours * HOUR);
    if (!c) return i.editReply('A clear is already running in this channel.').catch(() => {});
    const line = clearLine([[ch.id, c]], hours);
    await modlog('🧹 Chat clear', `${line} · by <@${i.user.id}>`, 0x5aa9ff);
    return i.editReply(`Done. ${line}`).catch(() => {}); // the reply can expire (15 minutes) on a long clear
  },
};
