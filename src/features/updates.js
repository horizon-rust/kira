// #dev-updates reads GitHub directly. Release entries come from bot.js's existing release poll.
import { GITHUB, GUILD_ID, LINKS, WORK } from '../config.js';
import { client, state, save, channel } from '../core.js';
import { makeGitHub } from '../github.js';
import { githubToken } from '../github-app.js';
import { fetchStored } from '../adopt.js';
import { feedPosts, mergeEntries, releaseEntries, takeEntries } from '../dev-updates.js';
import * as webhook from '../webhook.js';

const updates = (state.updates ??= {});
const gh = makeGitHub({ token: githubToken() });
const path = `/repos/${GITHUB.owner}/${WORK.repo}/pulls?state=closed&sort=updated&direction=desc&per_page=100`;

export async function post(source, entries, now = Date.now()) {
  const ch = channel('updates');
  if (!ch) return;
  const cursor = (updates[source] ??= {});
  const first = cursor.since == null;
  const batch = takeEntries(cursor, entries, now);
  if (source === 'merges') cursor.checkedAt = Math.max(now, cursor.checkedAt ?? 0);
  else if (!first && !batch.length) return;
  save();
  for (const payload of feedPosts(batch, { releases: state.channels.releases })) {
    await ch.send(payload).catch((e) => console.error('#dev-updates', e.message));
  }
}

// A game release stays pending until #releases accepts its notes. Link them only after delivery.
export async function postReleases(published, delivered, now = Date.now()) {
  const announced = new Set(delivered);
  await post('releases', releaseEntries(published.filter((r) => announced.has(r.id))), now);
}

// On a busy day a recent merge can be pushed off the first page by comments on older PRs.
// Page back to the last successful read, with overlap for delayed updates and a bounded cost.
export async function poll(github = gh, now = Date.now()) {
  if (!channel('updates')) return;
  const since = (updates.merges?.checkedAt ?? now) - WORK.refreshMs;
  const pulls = [];
  for (let page = 1; page <= 5; page++) {
    const list = await github.get(page === 1 ? path : `${path}&page=${page}`);
    if (!Array.isArray(list)) return;
    pulls.push(...list);
    if (list.length < 100 || Date.parse(list.at(-1).updated_at) < since) break;
  }
  await post('merges', mergeEntries(pulls), now);
}

// Retire only the recorded messages in this guild's updates channel. Later parts had no
// message text, just embeds. Leave unknown authors and unrelated pins entirely alone.
export async function retirePins() {
  const ids = state.roadmapPin?.ids;
  const ch = channel('updates');
  if (!Array.isArray(ids) || !ch || ch.guildId !== GUILD_ID || !client.user) return;
  const retry = [];
  for (const id of new Set(ids)) {
    if (typeof id !== 'string' || !id) continue;
    const msg = await fetchStored(ch, id);
    if (msg === 'missing') continue;
    if (msg === 'unknown') { retry.push(id); continue; }
    if (msg.author?.id !== client.user.id || msg.webhookId) continue;
    if (!msg.content?.startsWith("**Horizon's roadmap**") && !msg.embeds?.some((e) => e.description?.includes('playhorizon.dev/hub#'))) {
      console.warn('Unrecognized old pin left alone in #dev-updates', id);
      continue;
    }
    try {
      if (msg.pinned) await msg.unpin();
      await msg.edit({ content: `Follow Horizon development on [GitHub](<${LINKS.horizonPulls}>).`, embeds: [], allowedMentions: { parse: [] } });
    } catch (e) {
      console.error('retiring pin', id, e.message);
      retry.push(id);
    }
  }
  if (retry.length) state.roadmapPin.ids = retry;
  else delete state.roadmapPin;
  save();
}

export const commands = [];
export const handlers = {};

export function setup() {
  client.once('clientReady', () => {
    const run = () => poll().catch((e) => console.error('#dev-updates', e.message));
    const cleanup = () => retirePins().catch((e) => console.error('retiring pins', e.message));
    const soon = webhook.throttle(run, WORK.webhookGapMs, { delayMs: 5_000 });
    webhook.on((name, p) => {
      if (name === 'pull_request' && webhook.repoOf(p) === WORK.repo && p.action === 'closed' && p.pull_request?.merged) soon();
    });
    setTimeout(run, 20_000).unref?.();
    setTimeout(cleanup, 40_000).unref?.();
    setInterval(() => { run(); if (state.roadmapPin) cleanup(); }, WORK.refreshMs).unref?.();
  });
}
