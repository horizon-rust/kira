// The same GitHub releases as Discord. Independent delivery history and daily limit.
import { takeEntries } from '../dev-updates.js';
import { state, save } from '../core.js';
import { dataFile } from '../store.js';
import { loadTokens, makePoster, xText } from '../xposter.js';

const FILE = dataFile('x-tokens.json');
const DRY = process.env.X_DRY_RUN === '1';
const tokens = loadTokens(FILE);
export const enabled = DRY || !!tokens;
const PER_DAY = 10;
let poster = enabled ? makePoster({ tokens: tokens ?? {}, file: FILE, dryRun: DRY }) : null;

export async function onReleases(entries, now = Date.now()) {
  const X = (state.x ??= {});
  const day = new Date(now).toISOString().slice(0, 10);
  if (X.day?.date !== day) X.day = { date: day, count: 0 };
  const posts = takeEntries(X.github ??= {}, entries, now, Math.max(0, Math.min(3, PER_DAY - X.day.count)));
  X.day.count += posts.length;
  save();
  for (const e of posts) {
    try {
      const r = await poster.post(xText(e));
      console.log(`x: ${e.id} ${r.dryRun ? 'printed (dry run)' : `posted ${r.id ?? ''}`}`);
    } catch (err) {
      console.error('x', e.id, err.message);
    }
  }
}

export const commands = []; // bot.js gathers every feature's commands and handlers
export const handlers = {};

export const _test = { setPoster: (p) => { poster = p; } };

export function setup() {
  if (!enabled) return console.log('x: off (no X credentials)');
  console.log(`x: on${DRY ? ' (dry run: posts are printed)' : ''}`);
}
