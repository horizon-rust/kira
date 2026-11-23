// /kira-setup: one selected setup step or migration, run from Discord by the people
// GOVERNANCE.md gives it to (Kira's host is a machine the team cannot reach: setup can't be run there). One step
// per call, a plan first (ephemeral, src/setup-plan.js), applied only when its caller confirms within 5 minutes and
// only if the plan is still the same. Rules in src/setup-command-kit.js. On by default, gated by role ids.
import { SlashCommandBuilder, PermissionFlagsBits as P, MessageFlags, ActionRowBuilder, ButtonBuilder, ButtonStyle, InteractionContextType, AttachmentBuilder, Routes } from 'discord.js';
import { GUILD_ID, OWNER_ID, SETUP_COMMAND } from '../config.js';
import { client, state, modlog } from '../core.js';
import { save, reloadSetup, isFrozen } from '../store.js';
import * as kit from '../setup-command-kit.js';
import { plan, apply, STEPS, MIGRATIONS, Refused } from '../setup-plan.js';
import { safeError } from '../safe-error.js';
import { log as decisions } from './poll.js';

const PREFIX = 'kira-setup:ok:';
const pending = kit.pendings();
const busy = kit.lock();
const ephemeral = (content, extra = {}) => ({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] }, ...extra });
let deps = { rest: () => client.rest, meId: () => client.user?.id, now: () => Date.now(), decisions: () => decisions };

// Setup's ids fresh from disk for every plan (the one shown and the one re-made on confirm). A save that can't happen
// (a restore froze the state) throws: a step never takes an unsaved record for a saved one.
const setupSave = () => {
  if (isFrozen()) throw new Error("Kira's state is frozen for a restore: nothing saved");
  save({ setup: true });
};
const ctx = () => (reloadSetup(), { rest: deps.rest(), guildId: GUILD_ID, meId: deps.meId(), ownerId: OWNER_ID, state, save: setupSave, log: console, decisions: deps.decisions() });
const rolesOf = (member) => [...(member?.roles?.cache?.keys?.() ?? member?.roles ?? [])];
const check = (i, step, roleId) => kit.gate({ step, roleId, guildId: i.guildId, wantGuild: GUILD_ID, memberRoles: rolesOf(i.member), ids: kit.roleIds(state) });

// #staff-log (setup's id, else the one in config.js) if Kira can post there and it is in this server, else #mod-log;
// and the process log.
async function audit(line) {
  console.log(line);
  const id = state.channels?.stafflog || SETUP_COMMAND.staffLog;
  const ch = client.channels.cache.get(id) ?? await client.channels.fetch(id).catch(() => null);
  const me = client.user;
  if (ch?.guildId === GUILD_ID && me && ch.permissionsFor?.(me)?.has([P.ViewChannel, P.SendMessages])) {
    const sent = await ch.send({ content: line, allowedMentions: { parse: [] } }).then(() => true, () => false);
    if (sent) return 'stafflog';
  }
  await modlog('🛠️ /kira-setup', line, 0x888888);
  return 'modlog';
}

export const commands = [
  new SlashCommandBuilder().setName('kira-setup').setDescription('Staff: one step of setup, shown as a plan first, applied when you confirm')
    // A first filter, the real check is by role id. Manage Messages: 🏛️ Council has it, 🔧 Server Manager doesn't, but
    // its holders also hold 🌌 Horizon Team or Council (survey 2026-11-22); Manage Channels would hide it from Council.
    .setDefaultMemberPermissions(P.ManageMessages)
    .setContexts(InteractionContextType.Guild)
    .addStringOption((o) => o.setName('step').setDescription('Which step').setRequired(true)
      .addChoices(
        { name: 'texts: start post, rules, FAQ, pins, forum guides and guidelines', value: 'texts' },
        { name: 'onboarding: default channels and questions', value: 'onboarding' },
        { name: 'layout: channels and categories (names, topics, overwrites, order)', value: 'layout' },
        { name: 'seats: who holds 🏛️ Council, from the council registry (council only)', value: 'seats' },
        { name: 'role-definitions: names, colours, permissions of the roles Kira defines (council only)', value: 'role-definitions' },
        { name: 'migration: preview a configured one-time change (council only)', value: 'migration' },
      ))
    .addRoleOption((o) => o.setName('role').setDescription('Preview one existing role for role-definitions'))
    .addStringOption((o) => o.setName('migration').setDescription('Which migration to preview')
      .addChoices(...Object.entries(MIGRATIONS).map(([value, { label }]) => ({ name: label, value }))))
    .addBooleanOption((o) => o.setName('undo').setDescription('Preview undo for a migration that supports it')),
];

// The plan, as the reply: the text, or a file when it is long; a Confirm button when there is anything to do.
function planReply(p, nonce) {
  const text = kit.planText(p);
  const call = kit.setupCall(p.step, p.selection);
  const footer = '\nConfirm within 5 minutes; only you can. Nothing changes until you do.';
  const button = nonce ? [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(PREFIX + nonce).setStyle(ButtonStyle.Danger).setLabel(`Apply ${p.ops.length} change${p.ops.length === 1 ? '' : 's'}`))] : [];
  if (!p.ops.length) return { content: [`**/kira-setup ${call}**: nothing to change.`, ...(p.notes ?? []).map((n) => `! ${n}`)].join('\n').slice(0, 1900), components: [], files: [] };
  if (text.length + footer.length <= 1900) return { content: text + footer, components: button, files: [] };
  const file = new AttachmentBuilder(Buffer.from(text, 'utf8'), { name: `kira-setup-${p.step}-${p.hash.slice(0, 12)}.txt` });
  return { content: `**/kira-setup ${call}**: ${p.ops.length} changes (${p.creates} create, ${p.edits} edit, ${p.deletes} delete), the full plan in the file · plan \`${p.hash.slice(0, 12)}\`${footer}`, components: button, files: [file] };
}

// What an apply did: every write done, the one that failed, the ones not done. A long report comes whole as a file.
function applyReply(step, out) {
  const report = [
    out.failed ? `**Step ${step} stopped at a failure**: ${out.failed.error}` : `**Step ${step} applied.**`,
    ...out.done.map((l) => `✓ ${l}`),
    ...(out.failed ? [`✗ ${out.failed.line}`, ...out.notDone.map((l) => `… not done: ${l}`)] : []),
  ].join('\n');
  if (report.length <= 1900) return { content: report, components: [], files: [] };
  const head = out.failed ? `**Step ${step} stopped at a failure**: ${out.failed.error}\n✗ ${out.failed.line}` : `**Step ${step} applied.**`;
  const file = new AttachmentBuilder(Buffer.from(report.replace(/\*\*/g, ''), 'utf8'), { name: `kira-setup-${step}-result.txt` });
  return { content: `${head}`.slice(0, 1700) + `\n${out.done.length} done${out.failed ? `, 1 failed, ${out.notDone.length} not done` : ''}: the whole result is in the file.`, components: [], files: [file] };
}

async function start(i) {
  const step = i.options.getString('step');
  const selection = {
    roleId: i.options.getRole('role')?.id,
    migration: i.options.getString('migration') ?? undefined,
    undo: i.options.getBoolean('undo') ?? undefined,
  };
  const no = check(i, step, selection.roleId);
  if (no) return i.reply(ephemeral(no));
  if (busy.busy) return i.reply(ephemeral('Another /kira-setup step is being applied right now. Try again when it is done.'));
  await i.deferReply({ flags: MessageFlags.Ephemeral });
  let p;
  try { p = await plan(step, ctx(), selection); } catch (e) {
    const why = e instanceof Refused ? e.message : `planning failed: ${safeError(e)}`;
    await audit(kit.auditLine({ phase: 'plan', step, selection, user: i.user.id, result: `refused: ${why}` }));
    return i.editReply({ content: `Nothing planned: ${why}` });
  }
  const notOwner = kit.ownerOnly({ ops: p.ops, userId: i.user.id, ownerId: OWNER_ID }); // shown, but with no Confirm button
  const nonce = p.ops.length && !notOwner ? pending.put({ user: i.user.id, step, selection, hash: p.hash, now: deps.now() }) : null;
  await audit(kit.auditLine({ phase: 'plan', step, selection, user: i.user.id, hash: p.hash, counts: p, result: p.ops.length ? (notOwner ? 'shown, no Confirm: owner only' : 'shown') : 'nothing to do' }));
  const reply = planReply(p, nonce);
  return i.editReply(notOwner ? { ...reply, content: `${notOwner}\n${reply.content}`.slice(0, 1990) } : reply);
}

async function confirm(i) {
  if (i.guildId !== GUILD_ID) return i.reply(ephemeral('Not in this server.'));
  const taken = pending.take(i.customId.slice(PREFIX.length), { user: i.user.id, now: deps.now() });
  if (!taken.ok) return i.reply(ephemeral(taken.why));
  const { step, selection, hash } = taken.record;
  const { roleId } = selection;
  const no = check(i, step, roleId); // again: roles can change in 5 minutes
  if (no) return i.reply(ephemeral(no));
  if (!busy.take(i.user.id)) return i.reply(ephemeral('Another /kira-setup step is being applied right now. Nothing was done; run the command again.'));
  try {
    await i.update({ content: `Applying step ${step}…`, components: [], files: [] });
    let p;
    try { p = await plan(step, ctx(), selection); } catch (e) {
      const why = e instanceof Refused ? e.message : `planning failed: ${safeError(e)}`;
      await audit(kit.auditLine({ phase: 'apply', step, selection, user: i.user.id, hash, result: `refused: ${why}` }));
      return i.editReply({ content: `Nothing applied: ${why}` });
    }
    if (p.hash !== hash) {
      const refreshedNotOwner = kit.ownerOnly({ ops: p.ops, userId: i.user.id, ownerId: OWNER_ID }); // the new plan may delete a channel
      const nonce = p.ops.length && !refreshedNotOwner ? pending.put({ user: i.user.id, step, selection, hash: p.hash, now: deps.now() }) : null;
      await audit(kit.auditLine({ phase: 'apply', step, selection, user: i.user.id, hash, counts: p, result: `refused: plan changed (now ${p.hash.slice(0, 12)})` }));
      const r = planReply(p, nonce);
      return i.editReply({ ...r, content: `Nothing applied: the server or Kira's code changed since the plan you confirmed. The plan now:\n${refreshedNotOwner ? `${refreshedNotOwner}\n` : ''}${r.content}`.slice(0, 1990) });
    }
    const notOwner = kit.ownerOnly({ ops: p.ops, userId: i.user.id, ownerId: OWNER_ID });
    if (notOwner) {
      await audit(kit.auditLine({ phase: 'apply', step, selection, user: i.user.id, hash, counts: p, result: `refused: ${notOwner}` }));
      return i.editReply({ content: `Nothing applied: ${notOwner}` });
    }
    // The caller's roles once more, fresh from Discord, right before the first write.
    const fresh = await deps.rest().get(Routes.guildMember(GUILD_ID, i.user.id)).catch(() => null);
    const now = fresh ? kit.gate({ step, roleId, guildId: i.guildId, wantGuild: GUILD_ID, memberRoles: fresh.roles ?? [], ids: kit.roleIds(state) }) : 'your roles could not be read just now.';
    if (now) {
      await audit(kit.auditLine({ phase: 'apply', step, selection, user: i.user.id, hash, counts: p, result: `refused: ${now}` }));
      return i.editReply({ content: `Nothing applied: ${now}` });
    }
    const out = await apply(p, ctx());
    const result = out.failed ? `failed at "${out.failed.line}": ${out.failed.error} (done ${out.done.length}, not done ${out.notDone.length + 1})` : `ok (${out.done.length} done)`;
    await audit(kit.auditLine({ phase: 'apply', step, selection, user: i.user.id, hash, counts: p, result }));
    return i.editReply(applyReply(step, out));
  } finally {
    busy.release();
  }
}

export const handlers = { 'kira-setup': start };

export function setup() {
  client.on('interactionCreate', (i) => {
    if (!i.isButton?.() || !i.customId.startsWith(PREFIX)) return;
    confirm(i).catch((e) => { console.error('kira-setup', safeError(e)); i.reply?.(ephemeral(`Something went wrong: ${safeError(e)}`.slice(0, 300))).catch(() => {}); });
  });
}

export const _test = { start, confirm, pending, busy, audit, applyReply, setDeps: (d) => { deps = { ...deps, ...d }; }, STEPS };
