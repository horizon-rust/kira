// Bugs: /report makes a post in #bugs in the member's name and sends it to GitHub like any other post,
// so the answer comes back in that post.
import {
  SlashCommandBuilder, MessageFlags, ModalBuilder, TextInputBuilder, TextInputStyle, ActionRowBuilder, ButtonBuilder, ButtonStyle,
} from 'discord.js';
import { GITHUB, GUILD_ID, WORK } from '../config.js';
import { client, state, save, channel } from '../core.js';
import { rateLimiter } from '../agents.js';
import * as intake from '../intake.js';
import * as board from '../board.js';
import { cardLine } from '../workkit.js';
import * as wb from './workboard.js';
import * as github from './github.js';
import { linkify } from '../texts.js';

const ephemeral = (content) => ({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
const nameOf = (member, user) => member?.displayName ?? user.globalName ?? user.username;
const limits = rateLimiter({ report: [GITHUB.reportPerHour, 3_600_000] });

// ── Bug reports ──────────────────────────────────────────────────────────────

export function reportModal() {
  return new ModalBuilder().setCustomId('hub:report').setTitle('Report a Horizon bug').addComponents(intake.REPORT_FIELDS.map((f) => new ActionRowBuilder().addComponents(
    new TextInputBuilder().setCustomId(f.id).setLabel(f.label).setStyle(f.style === 'short' ? TextInputStyle.Short : TextInputStyle.Paragraph).setMaxLength(f.max).setRequired(f.required),
  )));
}
const reportButton = () => new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('hub:report').setStyle(ButtonStyle.Primary).setEmoji('🐛').setLabel('Report a bug'));

// The form's answers → a post in #bugs (Kira's, in the member's name) → a GitHub issue they own.
async function submitReport(i) {
  if (!limits.take(i.user.id, 'report')) return i.reply(ephemeral(`That's ${GITHUB.reportPerHour} reports this hour: add more details in your earlier posts, or report again later.`));
  const forum = channel('horizonbugs');
  if (!forum) return i.reply(ephemeral('The bugs forum is not set up yet.'));
  await i.deferReply({ flags: MessageFlags.Ephemeral });
  const fields = Object.fromEntries(intake.REPORT_FIELDS.map((f) => [f.id, i.fields.getTextInputValue(f.id) ?? '']));
  const text = intake.reportBody(fields);
  const tag = forum.availableTags?.find((t) => t.name === 'via /report');
  const title = fields.title.replace(/\s+/g, ' ').trim().slice(0, 100) || 'Bug report';
  const thread = await forum.threads.create({
    name: title,
    message: { content: `Reported by <@${i.user.id}> with /report.\n\n${text}`, allowedMentions: { parse: [] } },
    appliedTags: tag ? [tag.id] : [],
  });
  const entry = github.enabled ? await github.reportIssue(thread, { authorId: i.user.id, author: nameOf(i.member, i.user), text }).catch((e) => { console.error('report', e.message); return null; }) : null;
  return i.editReply(ephemeral(`🐛 Thanks! Your report is ${thread.url}${entry ? ` and GitHub issue #${entry.number}` : ''}. Add a screenshot, a video or the log file in the post; you'll be pinged there when it's answered.`));
}

// ── Status ───────────────────────────────────────────────────────────────────

const issueUrl = (n) => `https://github.com/${GITHUB.owner}/${WORK.repo}/issues/${n}`;
const columnName = (key) => board.COLUMNS.find((c) => c.key === key)?.name ?? key;

// `of`: an issue or pull request ("#123"). Without it: the member's own status, claims
// and reports.
export async function statusText(userId, of) {
  const what = String(of ?? '').trim();
  if (what) {
    const ref = board.parseRef(what);
    if (ref) {
      const card = wb.current() && board.find(wb.current(), ref);
      return card ? `**${columnName(card.column)}**: ${cardLine(card)}` : `#${ref.number} isn't on the board (open issues and pull requests, and what closed this week): <${issueUrl(ref.number)}>`;
    }
    return 'Give an issue or pull request number, for example `/status of:#123`.';
  }
  const work = wb.workState();
  const mine = work.statuses?.[userId];
  const claims = Object.entries(work.claims).filter(([, c]) => c.user === userId);
  const reports = github.reportsOf(userId).slice(0, 8);
  const lines = [
    mine ? `📍 You're on: ${intake.plainText(mine.text, 200)} (\`/status text:\` changes it, \`/status clear:True\` clears it)` : '📍 No status set: `/status text:<what you are on>`.',
    claims.length ? `🔨 Your claims: ${claims.map(([n, c]) => `[#${n}](<${c.url ?? issueUrl(n)}>)`).join(', ')}` : '🔨 No claimed issues.',
    reports.length ? `🐛 Your reports:\n${reports.map((r) => `• <#${r.thread}> → #${r.number} · ${r.state === 'closed' ? 'closed' : 'open'}`).join('\n')}` : '🐛 No reports sent to GitHub.',
  ];
  return lines.join('\n').slice(0, 1990);
}

// ── "@Kira <verb>" ───────────────────────────────────────────────────────────

const reply = (msg, payload) => msg.reply({ allowedMentions: { parse: [], repliedUser: false }, ...(typeof payload === 'string' ? { content: payload } : payload) }).catch(() => {});

export async function onMessage(msg) {
  const parsed = client.user && intake.parseVerb(msg.content, client.user.id);
  if (!parsed) return false;
  const { verb, rest } = parsed;
  if (verb === 'suggest') await reply(msg, intake.ideasElsewhere(state.channels.horizonideas));
  else if (verb === 'report') await reply(msg, { content: 'Click to fill in the bug form (it becomes a post in #bugs and a GitHub issue):', components: [reportButton()] });
  else if (verb === 'claim') {
    const n = board.parseRef(rest);
    if (!wb.enabled) await reply(msg, 'Claims are off right now.');
    else if (!n || n.kind === 'card') await reply(msg, 'Which issue? `@Kira claim 123`.');
    else await reply(msg, await wb.claim(msg.author, msg.member, n.number));
  } else if (verb === 'status') await reply(msg, await statusText(msg.author.id, rest));
  else await reply(msg, linkify(intake.helpText(), state));
  return true;
}

// ── Commands ─────────────────────────────────────────────────────────────────

export const commands = [
  new SlashCommandBuilder().setName('report').setDescription('Report a Horizon bug: a form, then a post in #bugs and a GitHub issue'),
  new SlashCommandBuilder().setName('status').setDescription('Your claims and reports, an issue or pull request, or say what you are on')
    .addStringOption((o) => o.setName('of').setDescription('An issue or pull request (#123)').setMaxLength(60))
    .addStringOption((o) => o.setName('text').setDescription('Set what you are on right now (agents and /working show it)').setMaxLength(200))
    .addBooleanOption((o) => o.setName('clear').setDescription('Clear what you are on')),
];

export const handlers = {
  report: (i) => i.showModal(reportModal()),
  async status(i) {
    const text = i.options.getString('text')?.trim();
    const work = wb.workState();
    if (text || i.options.getBoolean('clear')) {
      work.statuses ??= {};
      if (text) work.statuses[i.user.id] = { text, at: Date.now() };
      else delete work.statuses[i.user.id];
      save();
      return i.reply(ephemeral(text ? `📍 Status set: ${intake.plainText(text, 200)}` : 'Status cleared.'));
    }
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    return i.editReply(ephemeral(await statusText(i.user.id, i.options.getString('of'))));
  },
};

export const _test = { submitReport, limits };

export function setup() {
  // Keep the existing custom id so buttons on earlier replies still open the form.
  client.on('interactionCreate', async (i) => {
    if (i.guildId !== GUILD_ID) return;
    try {
      if (i.isButton() && i.customId === 'hub:report') await i.showModal(reportModal());
      else if (i.isModalSubmit() && i.customId === 'hub:report') await submitReport(i);
    } catch (e) {
      console.error('report', e);
      const answer = ephemeral(`Something went wrong: ${e.message}`.slice(0, 300));
      await (i.deferred || i.replied ? i.editReply(answer) : i.reply(answer)).catch(() => {});
    }
  });
}
