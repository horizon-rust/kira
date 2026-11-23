// /kira-setup's rules with no Discord connection (src/features/setupcmd.js does the talking): who may run which
// step, the one-use confirmations, the global lock, the audit line and the plan as text.
import { randomBytes } from 'node:crypto';
import { GOVERNANCE, AGE, HORIZON_GUILD_ID, SETUP_ROLE_GRANTS } from './config.js';

export const CONFIRM_MS = 5 * 60_000;
// Who may run each step, by role (never by name). `roles` is the council's alone: role rights follow council polls
// (GOVERNANCE.md): `seats` and `role-definitions`. 🔧 Server Manager and 🏛️ Council for the rest.
export const WHO = {
  texts: ['servermanager', 'council'], onboarding: ['servermanager', 'council'], layout: ['servermanager', 'council'], seats: ['council'], 'role-definitions': ['council'],
  // The moderator tiers (owner, 2026-11-23): their permissions, and the retired 🛡️ Mod (legacy)'s channel overwrites. The council's.
  'mod-tier-roles': ['council'], 'mod-tiers': ['council'], 'mod-tiers-undo': ['council'], 'mod-tier-automod': ['council'],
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
  if (step === 'role-definitions' && SETUP_ROLE_GRANTS[roleId]) {
    if (guildId !== HORIZON_GUILD_ID) return 'This step only applies to Horizon.';
    ids = { council: GOVERNANCE.roles.council };
  }
  const who = WHO[step];
  if (!who) return `Unknown step ${step}.`;
  const have = new Set(memberRoles ?? []);
  if (!who.some((k) => ids[k] && have.has(ids[k]))) return `Only ${who.map((k) => ROLE_NAMES[k]).join(' or ')} may run step ${step}.`;
  return null;
}

// Confirmations waiting: nonce → { user, step, hash, until }. Kept in memory only: a restart drops them (refused).
export function pendings() {
  const map = new Map();
  return {
    put({ user, step, roleId, hash, now = Date.now() }) {
      for (const [k, v] of map) if (v.until <= now) map.delete(k);
      const nonce = randomBytes(12).toString('hex');
      map.set(nonce, { user, step, roleId, hash, until: now + CONFIRM_MS });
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
export function auditLine({ phase, step, user, hash, counts = {}, result }) {
  const c = `creates=${counts.creates ?? 0} edits=${counts.edits ?? 0} deletes=${counts.deletes ?? 0}`;
  return `🛠️ /kira-setup ${phase} step=${step} by=<@${user}> plan=${hash ? hash.slice(0, 12) : '-'} ${c} result=${result}`;
}

const MARK = { create: '+', edit: '~', delete: '−', record: '·', note: '!' };
// The plan as text: notes first (what it found and leaves alone), then the changes; a deletion (only the old roles
// message) comes last, under its own heading. No step takes a role from anyone.
export function planText(p) {
  const head = `**/kira-setup step:${p.step}**: ${p.ops.length} change${p.ops.length === 1 ? '' : 's'} (${p.creates} create, ${p.edits} edit, ${p.deletes} delete) · plan \`${p.hash.slice(0, 12)}\``;
  const line = (o) => `${MARK[o.kind] ?? '~'} ${o.line}`;
  const removals = p.ops.filter((o) => o.kind === 'delete');
  return [
    head,
    ...(p.notes ?? []).map((n) => `! ${n}`),
    ...p.ops.filter((o) => o.kind !== 'delete').map(line),
    ...(removals.length ? [`**⚠️ DELETIONS (${removals.length}): confirming also does these**`, ...removals.map(line)] : []),
  ].join('\n');
}
