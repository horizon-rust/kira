#!/usr/bin/env node
// Preview GitHub releases on X without posting. Pass a saved REST releases array to work offline.
import { readFileSync } from 'node:fs';
import { GITHUB, WORK } from '../src/config.js';
import { fresh } from '../src/releases.js';
import { releaseEntries } from '../src/dev-updates.js';
import { xText } from '../src/xposter.js';

const list = process.argv[2] ? JSON.parse(readFileSync(process.argv[2], 'utf8'))
  : await (await fetch(`https://api.github.com/repos/${GITHUB.owner}/${WORK.repo}/releases`)).json();
for (const e of releaseEntries(fresh(list))) {
  const text = xText(e);
  console.log(`── ${e.id} (${text.length} characters)\n${text}\n`);
}
