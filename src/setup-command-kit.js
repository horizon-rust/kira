// /kira-setup's rules with no Discord connection (src/features/setupcmd.js does the talking): who may run which
// step, the one-use confirmations, the global lock, the audit line and the plan as text.
import { randomBytes } from 'node:crypto';
import { GOVERNANCE, AGE, HORIZON_GUILD_ID, SETUP_ROLE_GRANTS } from './config.js';

export const CONFIRM_MS = 5 * 60_000;
// Who may run each step, by role (never by name). `roles` is the council's alone: role rights follow council polls
// (GOVERNANCE.md): `seats`, `role-definitions` and `migration`. 🔧 Server Manager and 🏛️ Council for the rest.
export const WHO = {
  texts: ['servermanager', 'council'], onboarding: ['servermanager', 'council'], layout: ['servermanager', 'council'], seats: ['council'], 'role-definitions': ['council'],
  migration: ['council'],
};
export const ROLE_NAMES = { servermanager: '🔧 Server Manager', council: '🏛️ Council' };

// The role ids, resolved the way Kira resolves them elsewhere (src/features/poll.js, age.js): state, else config.
export const roleIds = (state) => ({
  council: state.roles?.council || GOVERNANCE.roles.council,
  servermanager: state.roles?.servermanager || AGE.extraRoles.servermanager,
});

// null when allowed, else why not. `memberRoles`: the caller's role ids.
export function gate({ step, roleId, guildId, wantGuild, memberRoles, ids }) {
  if (!guildId) return 'Only in the server, not in DMs.';
  if (guildId !== wantGuild) return 'Not in this server.';
  if (step === 'migration' || (step === 'role-definitions' && SETUP_ROLE_GRANTS[roleId])) {
    if (guildId !== HORIZON_GUILD_ID) return 'This step only applies to Horizon.';
    ids = { council: GOVERNANCE.roles.council };
  }
  const who = WHO[step];
  if (!who) return `Unknown step ${step}.`;
  const have = new Set(memberRoles ?? []);
  if (!who.some((k) => ids[k] && have.has(ids[k]))) return `Only ${who.map((k) => ROLE_NAMES[k]).join(' or ')} may run step ${step}.`;
  return null;
}

// A plan that deletes a channel is the owner's to confirm, whatever step it is in: null when allowed, else why not.
export const DELETES_CHANNELS = (ops) => (ops ?? []).some((o) => o.do === 'deleteChannel');
export function ownerOnly({ ops, userId, ownerId }) {
  return DELETES_CHANNELS(ops) && userId !== ownerId ? 'This plan deletes a channel: only the owner can confirm it.' : null;
}

// Confirmations waiting: nonce → { user, step, selection, hash, until }. A restart drops them.
export function pendings() {
  const map = new Map();
  return {
    put({ user, step, selection = {}, hash, now = Date.now() }) {
      for (const [k, v] of map) if (v.until <= now) map.delete(k);
      const nonce = randomBytes(12).toString('hex');
      map.set(nonce, { user, step, selection, hash, until: now + CONFIRM_MS });
      return nonce;
    },
    // One use: taken by its caller only, deleted before anything is applied. → { ok, record } | { ok: false, why }
    take(nonce, { user, now = Date.now() }) {
      const r = map.get(nonce);
      if (!r) return { ok: false, why: 'This plan is no longer waiting (used, expired, or Kira restarted). Run the command again.' };
      if (r.user !== user) return { ok: false, why: 'Only the person who asked for this plan can confirm it.' };
      map.delete(nonce);
      if (r.until <= now) return { ok: false, why: 'This plan expired (5 minutes). Run the command again.' };
      return { ok: true, record: r };
    },
    size: () => map.size,
  };
}

// One step at a time, server-wide.
export function lock() {
  let holder = null;
  return {
    take(who) { if (holder) return false; holder = who; return true; },
    release() { holder = null; },
    get busy() { return holder; },
  };
}

// One line per plan shown and per apply.
export function auditLine({ phase, step, selection = {}, user, hash, counts = {}, result }) {
  const c = `creates=${counts.creates ?? 0} edits=${counts.edits ?? 0} deletes=${counts.deletes ?? 0}`;
  const scope = selection.migration ? ` migration=${selection.migration} action=${selection.undo ? 'undo' : 'apply'}` : selection.roleId ? ` role=${selection.roleId}` : '';
  return `🛠️ /kira-setup ${phase} step=${step}${scope} by=<@${user}> plan=${hash ? hash.slice(0, 12) : '-'} ${c} result=${result}`;
}

const MARK = { create: '+', edit: '~', delete: '−', record: '·', note: '!' };
export function setupCall(step, { roleId, migration, undo } = {}) {
  const options = [`step:${step}`];
  if (roleId) options.push(`role:${roleId}`);
  if (migration) options.push(`migration:${migration}`);
  if (undo) options.push('undo:True');
  return options.join(' ');
}
// The plan as text: notes first (what it found and leaves alone), then the changes; a deletion (only the old roles
// message) comes last, under its own heading. No step takes a role from anyone.
export function planText(p) {
  const head = `**/kira-setup ${setupCall(p.step, p.selection)}**: ${p.ops.length} change${p.ops.length === 1 ? '' : 's'} (${p.creates} create, ${p.edits} edit, ${p.deletes} delete) · plan \`${p.hash.slice(0, 12)}\``;
  const line = (o) => `${MARK[o.kind] ?? '~'} ${o.line}`;
  const removals = p.ops.filter((o) => o.kind === 'delete');
  return [
    head,
    ...(p.notes ?? []).map((n) => `! ${n}`),
    ...p.ops.filter((o) => o.kind !== 'delete').map(line),
    ...(removals.length ? [`**⚠️ DELETIONS (${removals.length}): confirming also does these**`, ...removals.map(line)] : []),
  ].join('\n');
}
