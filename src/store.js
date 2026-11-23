// Kira's state, in data/state.json: the IDs setup created, the feed items already posted, warnings.
import { readFileSync, writeFileSync, mkdirSync, renameSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const FILE = process.env.KIRA_STATE || join(dirname(fileURLToPath(import.meta.url)), '..', 'data', 'state.json');
// Other files Kira writes, next to the state (data/board.json…).
export const dataFile = (name) => join(dirname(FILE), name);

// `npm run setup` owns the IDs of what it made; the bot owns everything else (XP, warnings, feeds…).
// Both write the same file, so each save first takes the other side's keys from disk: a bot that was
// running during a setup must not put its old copy of the IDs back (that is how copies got made twice).
const SETUP_KEYS = ['channels', 'roles', 'messages', 'invite', 'serverGuide', 'icon'];
let owner = 'bot';
export const claim = (who) => { owner = who; };

// Bindings of retired roles (config.js MOD_TIERS: the old 🛡️ Mod (legacy), owner 2026-11-23), dropped wherever the state is
// read, so nothing resolves, gives, pings or exempts them. Only the binding: the role on Discord is never touched.
const RETIRED_BINDINGS = ['mod'];
const dropRetired = (s) => { for (const k of RETIRED_BINDINGS) if (s.roles && k in s.roles) delete s.roles[k]; };

let state;
export function load() {
  if (state) return state;
  try {
    state = JSON.parse(readFileSync(FILE, 'utf8'));
  } catch {
    state = {};
  }
  state.roles ??= {};
  dropRetired(state);
  state.channels ??= {};
  state.messages ??= {};
  state.seen ??= {};
  state.warnings ??= {};
  return state;
}

// After a restore (src/admin.js) the process exits without writing its old state over the new files.
let frozen = false;
export const freeze = () => { frozen = true; };
export const isFrozen = () => frozen;

// /kira-setup (src/features/setupcmd.js) writes setup's keys from the bot: before it plans it takes them fresh from disk
// (a CLI run may have changed them since), and its saves (`setup: true`) put its copy, then the newest, on disk.
// The CLI's own saves are unchanged.
export function reloadSetup() {
  try {
    const disk = JSON.parse(readFileSync(FILE, 'utf8'));
    for (const key of SETUP_KEYS) if (key in disk) state[key] = disk[key];
  } catch { /* no file yet */ }
  dropRetired(state);
}
export function save({ setup = false } = {}) {
  if (frozen) return;
  mkdirSync(dirname(FILE), { recursive: true });
  try {
    const disk = JSON.parse(readFileSync(FILE, 'utf8'));
    for (const key of Object.keys(disk)) {
      if (setup && owner === 'bot' && SETUP_KEYS.includes(key)) continue;
      if (SETUP_KEYS.includes(key) === (owner === 'bot')) state[key] = disk[key];
    }
  } catch { /* no file yet */ }
  dropRetired(state); // the disk's copy may still have one (written before 2026-11-23)
  writeFileSync(FILE + '.tmp', JSON.stringify(state, null, 2));
  renameSync(FILE + '.tmp', FILE);
}
