// The GitHub releases Kira announces (REST API). The YouTube feed that lived here went with the
// server's old scope (2026-10-14).
import { GITHUB } from './config.js';
import { fresh } from './releases.js';

// Published releases and those still due for Discord, oldest first. `gh` is a client from github.js;
// `announced` the ids already posted for this repo, `earlier` those posted as Alpha before the single channel.
// Releases come every few minutes, so the list is the newest 100 releases plus a second page when the first is full.
export async function releaseFeed(gh, repo, announced, earlier = []) {
  const path = `/repos/${GITHUB.owner}/${repo}/releases?per_page=100`;
  const list = await gh.get(path);
  if (!list) return null;
  const second = list.length >= 100 ? await gh.get(`${path}&page=2`) : [];
  if (!second) return null;
  // A new release between requests can move one id onto both pages.
  const unique = [...new Map([...list, ...second].map((r) => [r.id, r])).values()];
  const published = fresh(unique, [], undefined, [], repo);
  // A missing history means a new installation or a lost state file. Seed it quietly.
  const pending = announced == null ? [] : fresh(unique, announced, undefined, earlier, repo);
  return { published, pending };
}
