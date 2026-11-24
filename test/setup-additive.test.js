// `npm run setup` is additive: it makes what is missing and never changes what exists unless --apply-layout --yes.
// (2026-11-01: a plain run applied a stale LAYOUT to the live server.) The decisions live in src/layout-diff.js, texts.js
// and automod.js, with no Discord connection so they can be tested here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PermissionFlagsBits } from 'discord.js';

process.env.KIRA_STATE = join(mkdtempSync(join(tmpdir(), 'kira-additive-')), 'state.json');
const { LAYOUT, ROLES, GUILD_ID, OWNER_ID, GENERAL_CHAT_ID, FORMER_HORIZON_CHAT_ID, UNMANAGED_CHANNEL_IDS } = await import('../src/config.js');
const { parseArgs, findChannel, findCategory, layoutDiff, layoutOps, trustedChannels, rolesDiff, rolesOps, overwriteLines, TYPE_OF, leaveAlone, keepQuarantine, forumTags, requiresTag } = await import('../src/layout-diff.js');
const { HOWTO } = await import('../src/config.js');
const { channelData } = await import('../src/setup-steps.js');
const { protection, channelProtectionScope } = await import('../src/mod-tiers-kit.js');
const { linkify, handles, plain, channelTopic } = await import('../src/texts.js');
const { applyAutomod, automodRules } = await import('../src/automod.js');
const { overwrites } = await import('../src/permissions.js');

// 2026-11-22 v3: rebuilt from notes, not a REST export: the earlier 2026-11-22 fixture with the names, categories, order and
// ids of layout v3 as the restructure notes record them (horizon-ops discord-restructure). Channels recorded without an id
// are left out of it. No topics: the planner lists every topic as differing.
const live = JSON.parse(readFileSync(new URL('./fixtures/live-channels-2026-11-22-v3.json', import.meta.url), 'utf8'));
const live1101 = JSON.parse(readFileSync(new URL('./fixtures/live-channels-2026-11-01.json', import.meta.url), 'utf8'));
const specs = LAYOUT.flatMap((g) => g.channels);
const spec = (key) => specs.find((c) => c.key === key);
const group = (key) => LAYOUT.find((g) => g.key === key);
const NEW_CHANNELS = ['create category Team', 'create category Server Guide'];
// Made after 2026-11-01 (#modding, the mod-case channels, the two translation channels).
const SKIPPED = ['appeal', 'joinleave', 'kirahandoffs', 'modactions', 'modding', 'modflags', 'translations', 'translationteams'];
// Recorded, never moved or edited: outside their group's category (no-text) or managed by hand.
const KEPT = ['sponsors', 'honeypot', 'memes', 'halloffame', 'serverchat', 'modding', 'translationteams']; // kept channels: outside their group's category, archived, or on hold
const structure = (lines) => lines.filter((l) => /^(rename|retype|move|bitrate)/.test(l) || / category /.test(l));

test('layout preserves a category ACL when a reserved channel is synced to it', () => {
  const acl = [{ id: GUILD_ID, type: 0, allow: '0', deny: String(PermissionFlagsBits.ViewChannel) }];
  const cat = { id: '901', type: 4, name: 'Staff', permission_overwrites: acl };
  const other = { id: '903', type: 4, name: 'Community', permission_overwrites: acl };
  const bound = { channels: { 'cat:staff': cat.id, 'cat:community': other.id, council: '902' } };
  const child = { id: '902', type: 0, name: 'council', parent_id: cat.id, permission_overwrites: acl };
  const channels = [cat, child, other];
  const layout = [{ key: 'staff', category: 'Staff', channels: [] }, { key: 'community', category: 'Community', channels: [] }];
  const args = { layout, live: channels, state: bound, wantedOverwrites: () => [] };
  for (const trusted of [true, false]) {
    const ops = layoutOps({ ...args, trusted });
    const writes = ops.filter((o) => o.body?.permission_overwrites);
    assert.deepEqual(writes.map((o) => o.id), [other.id]);
    assert.ok(ops.some((o) => o.kind === 'note' && o.line.includes('#council')));
  }
  const native = [cat, { ...child, parent_id: undefined, parentId: cat.id }, other];
  const scope = channelProtectionScope(bound, native);
  assert.match(protection(cat, scope), /#council/);
  assert.equal(protection(other, scope), null);
});

test('layout protects unnamed Team-only archives in both REST and discord.js shapes', () => {
  const { ViewChannel } = PermissionFlagsBits;
  const team = '700', council = '701';
  const state = { channels: { 'cat:staff': '901' }, roles: { team, council } };
  const acl = [{ id: team, type: 0, allow: String(ViewChannel), deny: '0' }];
  const cat = { id: '901', type: 4, name: 'Staff', permission_overwrites: acl };
  const child = { id: '902', type: 0, name: 'older Team archive', parent_id: cat.id, permission_overwrites: acl };
  const channels = [cat, child];
  const layout = [{ key: 'staff', category: 'Staff', channels: [] }];
  const wantedOverwrites = () => [{ id: GUILD_ID, type: 0, allow: ViewChannel, deny: 0n }];
  const scope = channelProtectionScope(state, channels, { guildId: GUILD_ID, everyoneView: false, staff: new Set([cat.id]) });
  for (const trusted of [true, false]) {
    const ops = layoutOps({ layout, live: channels, state, trusted, wantedOverwrites, scope });
    assert.ok(!ops.some((o) => o.body?.permission_overwrites));
    assert.ok(ops.some((o) => o.kind === 'note' && o.line.includes(child.name)));
  }
  const native = { ...child, parent_id: undefined, permission_overwrites: undefined, parentId: cat.id,
    permissionOverwrites: { cache: new Map([[team, { ...acl[0], allow: { bitfield: ViewChannel, valueOf: () => ViewChannel } }]]) } };
  assert.match(protection(cat, channelProtectionScope(state, [cat, native], { everyoneView: false, staff: new Set([cat.id]) })), /older Team archive/);

  // Team can have View from its guild role, with no allow in this ACL. Clearing a different role's deny would widen it.
  const denyOther = [{ id: '702', type: 0, allow: '0', deny: String(ViewChannel) }];
  cat.permission_overwrites = denyOther;
  child.permission_overwrites = denyOther;
  for (const trusted of [true, false]) {
    const ops = layoutOps({ layout, live: channels, state, trusted, wantedOverwrites, scope });
    assert.ok(!ops.some((o) => o.body?.permission_overwrites));
    assert.ok(ops.some((o) => o.kind === 'note' && o.line.includes(child.name)));
  }
});

test('arguments: nothing is additive; --apply-layout prints the diff; it only acts with --yes too', () => {
  assert.equal(parseArgs([]).mode, 'additive');
  assert.equal(parseArgs(['--apply-layout']).mode, 'diff');
  assert.equal(parseArgs(['--apply-layout', '--yes']).mode, 'apply');
  assert.equal(parseArgs(['--yes', '--apply-layout']).mode, 'apply');
  assert.throws(() => parseArgs(['--yes']), /--yes only goes with --apply-layout/); // alone it would silently do nothing
  assert.throws(() => parseArgs(['--apply']), /unknown option --apply/);
});

test('setup.js refuses a bad command line before it touches anything', () => {
  for (const args of [['--yes'], ['--force']]) {
    const r = spawnSync(process.execPath, ['src/setup.js', ...args], { cwd: new URL('..', import.meta.url), encoding: 'utf8', env: { ...process.env, DISCORD_TOKEN: '' }, timeout: 20_000 });
    assert.equal(r.status, 2, args.join(' '));
    assert.match(r.stderr, /--yes only goes with|unknown option/);
  }
});

test('LAYOUT changes the 2026-11-22 v3 fixture by retyping #start-here, renaming Start here → Important and general chat, and creating Team and Server Guide (2026-11-23/24)', () => {
  const state = { channels: {}, roles: {} };
  assert.deepEqual(structure(layoutDiff({ layout: LAYOUT, live, state })), [
    'create category Server Guide',
    'retype #👋・start-here: announcement → text',
    'move #👋・start-here to Server Guide',
    'move #📜・rules to Server Guide',
    'move #📋・faq to Server Guide',
    'rename category "Start here" → "Important"',
    'rename #💬・general → "💬・general-chat"',
    'move #💬・general to Community',
    'create category Team',
    'move #kira-handoffs to Team',
  ]);
  assert.ok(!layoutDiff({ layout: LAYOUT, live, state }).some((l) => /overwrites|topic of #(🚫・no-text|🌐・translation-teams)/.test(l)));
  assert.ok(layoutDiff({ layout: LAYOUT, live, state }).includes('category order differs'), 'categories reordered');
  // …found by name alone, with an empty state: only the new Team and Server Guide categories would be created
  assert.deepEqual(layoutDiff({ layout: LAYOUT, live, state }).filter((l) => l.startsWith('create')), ['create category Server Guide', 'create category Team']);
});

test('the names and types the live server has today', () => {
  const name = (key) => spec(key).name;
  assert.equal(name('general'), '💬・general-chat');
  assert.equal(name('horizonbugs'), '🐞・bugs');
  assert.equal(name('horizonsupport'), '🆘・support');
  assert.equal(name('horizonideas'), '💡・suggestions');
  assert.equal(name('updates'), '📰・dev-updates');
  assert.equal(name('releases'), '📦・releases');
  assert.equal(name('announcements'), '📢・announcements');
  assert.equal(name('welcome'), '👋・start-here');
  assert.equal(name('translations'), '🌐・translations');
  assert.equal(name('translationteams'), '🌐・translation-teams');
  assert.equal(spec('translationteams').type, 'forum');
  assert.equal(name('sponsors'), '💚・sponsors');
  assert.equal(name('honeypot'), '🚫・no-text');
  assert.equal(name('serverchat'), '🎮・server-chat');
  assert.equal(spec('welcome').type, 'text');
  assert.deepEqual(LAYOUT.map((g) => g.category), ['Server Guide', 'Important', 'Community', 'Horizon', 'Development', 'Team', 'Languages', 'Staff', 'Voice']);
  // gone from the public layout (2026-11-22): setup neither makes nor unhides them, and posts nothing there
  for (const key of ['introductions', 'horizoninfo', 'officialserver', 'gaming', 'horizonchat', 'ludovic']) assert.ok(!spec(key), key);
  // ids recorded from the live server
  for (const [key, id] of [['appeal', '1566489489743028314'], ['modactions', '1566489494721396801'], ['joinleave', '1566489496818815089'], ['kirahandoffs', '1566489498056134771'], ['modflags', '1569153649572184208'], ['releases', '1559242415188213790'], ['translationteams', '1574140487655231568']]) assert.equal(spec(key).id, id, key);
  assert.ok(spec('lounge').bitrate > 0, 'voice bitrates are LAYOUT\'s, not "the most the boosts allow"');
});

test('#server-chat: the existing channel is found, with or without state, so setup never makes a second one', () => {
  const chat = spec('serverchat');
  assert.equal(chat.id, '1566146381931094148');
  assert.equal(findChannel(chat, live, { channels: {} }).id, chat.id);                       // empty state: LAYOUT's id
  assert.equal(findChannel({ ...chat, id: undefined }, live, { channels: {} }).id, chat.id); // …or its name
  assert.equal(findChannel({ ...chat, id: undefined, name: 'x', aka: ['server-chat'] }, [{ id: '5', name: 'server-chat', type: 0 }], { channels: {} }).id, '5'); // the old name
  const otherChannel = '1559242379163209909';
  assert.equal(findChannel(chat, live, { channels: { serverchat: otherChannel } }).id, otherChannel, 'the state wins for other managed channels');
  const stateWithMissing = { channels: { serverchat: 'deleted' } };
  assert.equal(findChannel(chat, live, stateWithMissing).id, chat.id, 'a stale id falls back to the name');
  assert.ok(group('general').channels.includes(chat), 'its category is Community, where it is');
});

test('chat consolidation renames the surviving history in place and skips both retired channels', () => {
  const general = spec('general');
  const state = { channels: { general: FORMER_HORIZON_CHAT_ID, horizonchat: GENERAL_CHAT_ID, ludovic: '1559251825683730614', offtopic: GENERAL_CHAT_ID } };
  assert.equal(findChannel(general, live1101, state)?.id, GENERAL_CHAT_ID);
  assert.equal(trustedChannels(LAYOUT, live, state).channels.general, GENERAL_CHAT_ID);
  for (const trusted of [true, false]) {
    const boundState = { channels: { ...state.channels, 'cat:general': '1559242380631351466' } };
    const ops = layoutOps({ layout: LAYOUT, live, state: boundState, trusted });
    assert.ok(ops.some((o) => o.id === GENERAL_CHAT_ID && o.body?.name === '💬・general-chat'));
    assert.ok(!ops.some((o) => UNMANAGED_CHANNEL_IDS.has(o.id) || (Array.isArray(o.body) && o.body.some(({ id }) => UNMANAGED_CHANNEL_IDS.has(id)))));
    assert.ok(!ops.some((o) => o.kind === 'delete' || (o.kind === 'create' && o.spec === 'general')));
  }
  const survivingChannelMissing = live.filter((c) => c.id !== GENERAL_CHAT_ID).map((c) => c.id === FORMER_HORIZON_CHAT_ID ? { ...c, name: general.name } : c);
  assert.equal(findChannel(general, survivingChannelMissing, state), null);
  assert.equal(trustedChannels(LAYOUT, survivingChannelMissing, state).channels.general, undefined);
  assert.ok(!layoutOps({ layout: LAYOUT, live: survivingChannelMissing, state }).some((o) => o.kind === 'create' && o.spec === 'general'));
});

test('every channel of 2026-11-01 is still found by name alone (its old names are in aka), as the same channel', () => {
  const skipped = [];
  for (const s of specs) {
    const now = findChannel(s, live, { channels: {} });
    if (!now || !live1101.some((c) => c.id === now.id)) { skipped.push(s.key); continue; }
    const byName = { ...s, id: undefined }; // the pinned id removed: only the names count
    assert.equal(findChannel(byName, live1101, { channels: {} })?.id, now.id, `${s.key}: its 2026-11-01 name is still one of its names`);
    assert.equal(findChannel(byName, live, { channels: {} })?.id, now.id, `${s.key}: its live name`);
  }
  // SKIPPED: made after 2026-11-01, or not live
  assert.deepEqual(skipped.sort(), SKIPPED);
  for (const g of LAYOUT.filter((g) => !g.keep && g.key !== 'team' && g.key !== 'serverguide')) {
    const then = findCategory(g, live1101, { channels: {} }), now = findCategory(g, live, { channels: {} });
    assert.ok(then && now, g.key);
    assert.equal(then.id, now.id, g.key);
  }
});

test('keep: a channel outside its group\'s category is recorded, never moved, renamed or given new overwrites', () => {
  assert.deepEqual(specs.filter((s) => s.keep).map((s) => s.key), KEPT);
  const state = { channels: {}, roles: {} };
  const moved = structuredClone(live);
  const teams = moved.find((c) => c.id === '1574140487655231568');
  teams.name = 'teams-elsewhere'; teams.parent_id = '1559242380631351466'; teams.position = 99; teams.topic = 'x';
  const wanted = () => [{ id: GUILD_ID, type: 0, allow: '0', deny: '1024' }];
  const recorded = { channels: { translationteams: '1574140487655231568' }, roles: {} }; // setup's state: kept channels are found by id
  const lines = layoutDiff({ layout: LAYOUT, live: moved.map((c) => ({ ...c, permission_overwrites: [] })), state: recorded, wantedOverwrites: wanted });
  // (the kept channel was moved under Community and is synced to it: the category is left alone, a note says so)
  const about = (l) => /teams/.test(l) && !/^category Community: permission overwrites left alone \(#teams-elsewhere is kept and synced/.test(l);
  assert.ok(!lines.some(about), lines.filter(about).join('\n'));
  assert.ok(lines.some((l) => /^permission overwrites of #📜・rules/.test(l)), 'other channels still get them');
  // a kept channel that is missing is still made
  assert.ok(layoutDiff({ layout: LAYOUT, live: live.filter((c) => c.id !== '1574140487655231568'), state }).includes('create #🌐・translation-teams in Languages'));
  // and a channel without keep is still moved back
  const away = structuredClone(live); away.find((c) => c.id === GENERAL_CHAT_ID).parent_id = '1573936465371598878';
  assert.ok(layoutDiff({ layout: LAYOUT, live: away, state }).includes('move #💬・general to Community'));
});

test('apply keeps the 🔒 Quarantined deny on every managed channel and category; the planner agrees', () => {
  const Q = '1566489487654002763';
  const deny = { id: Q, type: 0, allow: '0', deny: '3072' };
  const ids = { everyone: GUILD_ID, mod: 'MOD', kira: 'KIRA', owner: OWNER_ID, roles: { team: 'TEAM', quarantined: Q } };
  const wanted = (s, g, kind) => (kind === 'category' ? (g.staff ? overwrites(ids, { staff: true }) : []) : overwrites(ids, s, g.staff));
  // every channel and category already as LAYOUT wants it, plus the deny modcases.js added at start (not on #appeal)
  const byId = new Map(specs.filter((s) => s.id).map((s) => [s.id, s]));
  const groupOf = (s) => LAYOUT.find((g) => g.channels.includes(s));
  const json = (list) => JSON.parse(JSON.stringify(list, (k, v) => (typeof v === 'bigint' ? v.toString() : v)));
  const withDeny = live.map((c) => {
    const s = byId.get(c.id) ?? specs.find((x) => !x.id && findChannel(x, live, { channels: {} })?.id === c.id);
    const g = c.type === 4 ? LAYOUT.find((x) => findCategory(x, live, { channels: {} })?.id === c.id) : null;
    const base = s ? wanted(s, groupOf(s), 'channel') : g ? wanted(null, g, 'category') : [];
    return { ...c, permission_overwrites: [...json(base), ...(s?.quarantine ? [] : [deny])] };
  });
  const lines = layoutDiff({ layout: LAYOUT, live: withDeny, state: { channels: {}, roles: {} }, wantedOverwrites: wanted, quarantine: Q });
  assert.deepEqual(lines.filter((l) => /overwrites/.test(l)), [], 'nothing to change: the deny is kept');
  // without the rule, applying would drop it from #translations and the others
  assert.ok(layoutDiff({ layout: LAYOUT, live: withDeny, state: { channels: {}, roles: {} }, wantedOverwrites: wanted }).some((l) => /^permission overwrites of #🌐・translations differ/.test(l)));
  // keepQuarantine: REST overwrites and discord.js ones (bitfields); never a second one; nothing to keep, nothing added
  const want = overwrites(ids, spec('translations'), false);
  assert.deepEqual(keepQuarantine(want, [deny], Q).at(-1), deny);
  assert.deepEqual(keepQuarantine(want, [{ id: Q, type: 0, allow: { bitfield: 0n }, deny: { bitfield: 3072n } }], Q).at(-1), deny);
  assert.equal(keepQuarantine(want, [], Q), want);
  assert.equal(keepQuarantine(want, [deny], null), want);
  const appeal = overwrites(ids, spec('appeal'), true);
  assert.equal(keepQuarantine(appeal, [deny], Q), appeal, '#appeal: LAYOUT\'s own overwrite for the role wins');
  // setup applies it to category edits, and to channel edits through channelData (shared with /kira-setup)
  const src = readFileSync(new URL('../src/setup.js', import.meta.url), 'utf8');
  assert.match(src, /cat\.edit\(\{ \.\.\.catData, permissionOverwrites: keepQuarantine\(/);
  const data = channelData({ spec: spec('translations'), cat: { id: 'cat' }, state: { channels: {} }, overwrites: want, existing: [deny], quarantine: Q });
  assert.deepEqual(data.permissionOverwrites.at(-1), deny, 'channelData keeps the existing deny');
});

test('a kept forum with no tags (#translation-teams) is made when missing, without stopping setup', () => {
  const teams = spec('translationteams');
  assert.equal(teams.type, 'forum');
  assert.equal(teams.tags, undefined);
  assert.deepEqual(forumTags(teams, [], HOWTO.tag), []);
  assert.equal(requiresTag(teams, forumTags(teams, [], HOWTO.tag)), false, 'no RequireTag without tags: people can still post');
  assert.equal(requiresTag(spec('horizonsupport'), forumTags(spec('horizonsupport'), [], HOWTO.tag)), true);
  assert.equal(channelData({ spec: teams, cat: { id: 'cat' }, state: { channels: {} }, overwrites: [] }).flags, 0, 'setup sets no RequireTag on it');
  assert.ok(channelData({ spec: spec('horizonsupport'), cat: { id: 'cat' }, state: { channels: {} }, overwrites: [] }).flags > 0);
  assert.ok(layoutDiff({ layout: LAYOUT, live: live.filter((c) => c.id !== teams.id), state: { channels: {}, roles: {} } }).includes('create #🌐・translation-teams in Languages'));
  for (const s of specs.filter((x) => x.type === 'forum')) assert.ok(Array.isArray(forumTags(s, [], HOWTO.tag)), s.key);
  const support = forumTags(spec('horizonsupport'), [{ id: '9', name: 'launcher' }], HOWTO.tag);
  assert.equal(support[0].name, HOWTO.tag[1]);
  assert.equal(support.find((t) => t.name === 'launcher').id, '9', 'existing tags keep their id');
});

test('keep categories (a kept, empty category such as Official server or Topics): recorded when there, never made, renamed, re-permissioned or reordered', () => {
  // No kept group is in LAYOUT now (both categories were deleted live): try the mechanism on two of the same shape.
  const layout = [...LAYOUT, { key: 'smp', category: 'Official server', keep: true, channels: [] }, { key: 'topics', category: 'Topics', keep: true, channels: [] }];
  const state = { channels: {}, roles: {} };
  const gone = live.filter((c) => !['1566158354420736030', '1573936465371598878'].includes(c.id));
  assert.ok(!layoutDiff({ layout, live: gone, state }).some((l) => /Official server|Topics/.test(l)), 'missing kept categories: not made');
  const odd = structuredClone(live).map((c) => ({ ...c, permission_overwrites: ['😂・memes', '🏆・hall-of-fame', '🎮・server-chat'].includes(c.name) ? [{ id: GUILD_ID, type: 0, allow: '0', deny: '2048' }] : [] }));
  Object.assign(odd.find((c) => c.id === '1573936465371598878'), { name: 'topics-old', position: 99 });
  Object.assign(odd.find((c) => c.id === '1566158354420736030'), { position: 0 });
  const wanted = (s, g, kind) => (kind === 'category' ? [{ id: GUILD_ID, type: 0, allow: '0', deny: '1024' }] : []);
  const lines = layoutDiff({ layout, live: odd, state, wantedOverwrites: wanted });
  assert.ok(!lines.some((l) => /Topics|topics-old|Official server/.test(l)), lines.join('\n'));
  assert.ok(lines.some((l) => /^category Community: permission overwrites differ/.test(l)), 'other categories still compared');
  // setup.js: a keep group only records its category, and order() leaves its position alone
  const src = readFileSync(new URL('../src/setup.js', import.meta.url), 'utf8');
  assert.match(src, /if \(group\.keep\) \{ if \(cat\) \{ state\.channels\[ckey\] = cat\.id; save\(\); \} continue; \}/);
  assert.match(src, /if \(!group\.keep\) positions\.push/);
});

test('findChannel: state, then LAYOUT id, then the only match by name; copies stop setup; temporary rooms are skipped', () => {
  const text = (id, name, type = 0) => ({ id, name, type });
  const s = { key: 'k', name: '💬│chat', type: 'text' };
  assert.equal(findChannel(s, [text('1', 'chat')], { channels: {} }).id, '1', 'the name without its decoration');
  assert.equal(findChannel(s, [text('1', 'chat'), text('2', 'other')], { channels: { k: '2' } }).id, '2');
  assert.equal(findChannel(s, [text('1', 'other')], { channels: {} }), null, 'missing → setup creates it');
  assert.equal(findChannel(s, [text('1', '💬│chat', 2)], { channels: {} }), null, 'a voice channel is not a text channel');
  assert.equal(findChannel(s, [text('1', 'chat', 5)], { channels: {} }).id, '1', 'text and announcement channels stand for each other');
  assert.throws(() => findChannel(s, [text('1', 'chat'), text('2', '💬│chat')], { channels: {} }), /2 copies of channel/);
  assert.equal(findChannel({ key: 'v', name: 'Lounge', type: 'voice' }, [text('1', 'Lounge', 2), text('2', 'Lounge', 2)], { channels: {} }, { skip: (c) => c.id === '2' }).id, '1');
});

test('findCategory: by state, else by its name or the name it had', () => {
  const g = group('start');
  assert.equal(findCategory(g, live, { channels: {} }).name, 'Start here');
  assert.equal(findCategory(g, live1101, { channels: {} }).name, 'PLAYHORIZON.DEV', 'the name of 2026-11-01 (aka)');
  assert.equal(findCategory(g, [{ id: '9', name: '👋 start here', type: 4 }], { channels: {} }).id, '9', 'old name (aka)');
  assert.equal(findCategory(g, live, { channels: { 'cat:start': '1559242413732536381' } }).name, 'Horizon', 'the state wins');
  assert.equal(findCategory(g, [{ id: '9', name: 'nothing', type: 4 }], { channels: {} }), null);
  // A stale state binding pointing at a text channel is ignored by both findCategory and trustedChannels
  const teamGroup = group('team');
  const mixed = [
    { id: '555', name: 'some-text', type: 0 },
    { id: teamGroup.id, name: 'Team', type: 4 },
  ];
  assert.equal(findCategory(teamGroup, mixed, { channels: { 'cat:team': '555' } })?.id, teamGroup.id);
  assert.equal(trustedChannels([teamGroup], mixed, { channels: { 'cat:team': '555' } }).channels['cat:team'], teamGroup.id);
});

test('layoutDiff lists every change --apply-layout --yes would make', () => {
  const state = { channels: {}, roles: {} };
  const stale = structuredClone(live);
  const by = (id) => stale.find((c) => c.id === id);
  by('1559227979559731353').name = 'general-chat';         // renamed
  by('1559242379163209909').type = 0;                      // retyped
  by('1559242415188213790').parent_id = '1559242413732536381'; // moved
  by('1559227979559731354').bitrate = 384000;              // bitrate
  by('1559242374948061214').name = '👋 start here';        // category renamed
  stale.push({ id: '777', name: 'Extra', type: 2, parent_id: null, position: 0 });
  const lines = layoutDiff({ layout: LAYOUT, live: stale, state });
  assert.ok(lines.includes('rename #general-chat → "💬・general-chat"'), lines.join('\n'));
  assert.ok(lines.some((l) => /^retype #📢・announcements: text → announcement/.test(l)));
  assert.ok(lines.some((l) => /^move #📦・releases to Important/.test(l)));
  assert.ok(lines.includes('bitrate of #🎤・Lounge: 384000 → 256000'));
  assert.ok(lines.includes('rename category "👋 start here" → "Important"'));
  assert.deepEqual(layoutDiff({ layout: LAYOUT, live, state }).filter((l) => l.startsWith('create')), ['create category Server Guide', 'create category Team']);
  // a channel that is missing is a creation; a changed topic and a changed order show
  const fewer = live.filter((c) => c.id !== '1566413848678895626');
  assert.ok(layoutDiff({ layout: LAYOUT, live: fewer, state }).includes('create #🚫・no-text in Important'));
  const moved = structuredClone(live); moved.find((c) => c.id === '1559242379163209909').position = 99;
  assert.ok(layoutDiff({ layout: LAYOUT, live: moved, state }).includes('channel order in Important differs'));
});

test('layoutDiff: topics (with their #mentions) and permission overwrites are compared too', () => {
  const state = { channels: {}, roles: {} };
  const topics = structuredClone(live);
  const chat = topics.find((c) => c.id === GENERAL_CHAT_ID);
  const want = channelTopic(spec('general'), { channels: { horizonsupport: '1565697670901800980', horizonbugs: '1559242573552558210', horizonideas: '1559242571929354364' } });
  chat.topic = want;
  assert.ok(!layoutDiff({ layout: LAYOUT, live: topics, state }).includes('topic of #💬・general differs'), 'the mentions resolve to the live ids');
  chat.topic = 'something else';
  assert.ok(layoutDiff({ layout: LAYOUT, live: topics, state }).includes('topic of #💬・general differs'));

  const ids = { everyone: GUILD_ID, mod: 'MOD', kira: 'KIRA', owner: OWNER_ID, roles: { team: 'TEAM' } };
  const wanted = (s, g, kind) => (kind === 'category' ? [] : overwrites(ids, s, g.staff));
  const withOw = live.map((c) => ({ ...c, permission_overwrites: [] }));
  const lines = layoutDiff({ layout: LAYOUT, live: withOw, state, wantedOverwrites: wanted });
  assert.ok(lines.some((l) => /^permission overwrites of #📜・rules differ: \+\[/.test(l)));
  assert.equal(overwriteLines([{ id: '1', type: 0, allow: '0', deny: '0' }]).length, 0, 'an empty overwrite is none');
  assert.deepEqual(overwriteLines([{ id: '1', type: 1, allow: '2048', deny: '0' }]), ['member:1 +2048 -0']);
});

test('rolesDiff: names, colours, hoist and permissions (preserves Boost gradients)', () => {
  const roles = [{ id: 'r1', name: '🧪 Horizon Tester', color: 0, hoist: false, mentionable: false, permissions: '8' }];
  const lines = rolesDiff({ roles: ROLES.filter((r) => r.key === 'tester'), live: roles, state: { roles: { tester: 'r1' } } });
  assert.ok(lines.some((l) => /^permissions of role/.test(l)));
  assert.ok(lines.some((l) => /^colour of role/.test(l)));
  assert.ok(rolesDiff({ roles: ROLES.filter((r) => r.key === 'tester'), live: [], state: { roles: {} } })[0].startsWith('create role'));
  // Boost Gradient / Holographic roles keep their colours rather than getting reset to a flat solid hex.
  const teamSpec = ROLES.find((r) => r.key === 'team');
  const bits = (names) => String(names.reduce((a, n) => a | PermissionFlagsBits[n], 0n));
  const gradientTeam = { id: 'rt', name: teamSpec.name, color: 0x9e6bff, colors: { primary_color: 0x9e6bff, secondary_color: 0x9fc1ff, tertiary_color: null }, hoist: true, mentionable: false, permissions: bits(teamSpec.permissions) };
  assert.deepEqual(rolesOps({ roles: [teamSpec], live: [gradientTeam], state: { roles: { team: 'rt' } } }), []);
  const ownerSpec = ROLES.find((r) => r.key === 'owner');
  const holoOwner = { id: 'ro', name: ownerSpec.name, color: 0xa9c9ff, colors: { primary_color: 0xa9c9ff, secondary_color: 0xffbbec, tertiary_color: 0xffc3a0 }, hoist: true, mentionable: false, permissions: '0' };
  assert.deepEqual(rolesOps({ roles: [ownerSpec], live: [holoOwner], state: { roles: { owner: 'ro' } } }), []);
});

test('rolesDiff: a moderator tier is found by its pinned id only; only its permissions are compared; never made, renamed or recoloured', () => {
  const junior = ROLES.find((r) => r.key === 'juniormod');
  const JUNIOR = '1574263454804746270';
  const bits = (names) => String(names.reduce((a, n) => a | PermissionFlagsBits[n], 0n));
  // the live role under its pinned id, with another name, colour and one more permission: only the permission line
  const live = [{ id: JUNIOR, name: 'Junior', color: 5, hoist: false, mentionable: true, permissions: bits([...junior.permissions, 'KickMembers']) }];
  const ops = rolesOps({ roles: [junior], live, state: { roles: {} } });
  assert.deepEqual(ops.map((o) => [o.do, o.id, Object.keys(o.body)]), [['patchRole', JUNIOR, ['permissions']]]);
  assert.match(ops[0].line, /KickMembers removed/);
  // a role with its name but another id is never adopted; a missing tier is never made
  assert.deepEqual(rolesOps({ roles: [junior], live: [{ ...live[0], id: '999', name: junior.name }], state: { roles: { juniormod: '999' } } }), []);
  assert.deepEqual(rolesOps({ roles: [junior], live: [], state: { roles: {} } }), []);
  // the retired role (its own id) is not in ROLES: nothing compares, makes or renames it. The name 🛡️ Mod now belongs to
  // the first rank, which is bound by id: a role named so under another id (the retired one) is never taken for it.
  assert.equal(ROLES.some((r) => r.key === 'mod'), false);
  assert.deepEqual(ROLES.filter((r) => r.name === '🛡️ Mod').map((r) => [r.key, r.bind]), [['juniormod', true]]);
  assert.deepEqual(rolesOps({ roles: [junior], live: [{ ...live[0], id: '1559242168864997537', name: '🛡️ Mod' }], state: { roles: { juniormod: '1559242168864997537' } } }), []);
});

test('texts: mentions resolve by the name without its decoration and by the names a channel had', () => {
  assert.deepEqual(handles({ name: '💬│horizon-chat' }), ['💬│horizon-chat', 'horizon-chat']);
  assert.deepEqual(handles({ name: '💬・horizon-chat' }), ['💬・horizon-chat', 'horizon-chat']);
  assert.equal(plain('plain'), 'plain');
  const state = { channels: { ...Object.fromEntries(specs.map((c, i) => [c.key, String(i + 1)])), general: FORMER_HORIZON_CHAT_ID, horizonchat: FORMER_HORIZON_CHAT_ID } };
  const id = (key) => `<#${state.channels[key]}>`;
  const general = `<#${GENERAL_CHAT_ID}>`;
  assert.equal(linkify('#horizon-chat #general-chat #general #sponsors #support-horizon #ping-roles #welcome #start-here #updates #dev-updates #horizon-support #support', state),
    [general, general, general, id('sponsors'), id('sponsors'), id('welcome'), id('welcome'), id('welcome'), id('updates'), id('updates'), id('horizonsupport'), id('horizonsupport')].join(' '));
  assert.equal(linkify('#join-server #horizon-info #introductions', state), '#join-server #horizon-info #introductions', 'channels that left the layout stay plain text');
  assert.equal(linkify('#no-text #do-not-post', state), `${id('honeypot')} ${id('honeypot')}`);
  // every handle of the layout belongs to one channel only
  const seen = new Map();
  for (const c of specs.filter((s) => s.type !== 'voice')) for (const h of handles(c)) { assert.ok(!seen.has(h) || seen.get(h) === c.key, `${h} names two channels`); seen.set(h, c.key); }
});

test('nothing at runtime finds a channel by its name: the bot uses the IDs in state', () => {
  const dir = new URL('../src/', import.meta.url);
  const files = [...readdirSync(dir).filter((f) => f.endsWith('.js')).map((f) => f), ...readdirSync(new URL('features/', dir)).map((f) => `features/${f}`)]
    .filter((f) => !['setup.js', 'layout-diff.js'].includes(f));
  for (const f of files) {
    const text = readFileSync(new URL(f, dir), 'utf8');
    assert.doesNotMatch(text, /(channels|channels\.cache)\.(find|filter|some)\([^\n]*\.name\b/, `${f} looks a channel up by its name`);
    assert.doesNotMatch(text, /channels\.cache\.find\(\([a-z]+\) => [a-z]+\.name/, `${f} looks a channel up by its name`);
  }
  // …and the honeypot is the ID setup stored under its LAYOUT key
  assert.match(readFileSync(new URL('features/moderation.js', dir), 'utf8'), /msg\.channelId !== state\.channels\.honeypot/);
});

test('#server-chat: Ludovic has no overwrite of his own there, as on the live server', () => {
  const ids = { everyone: 'ev', mod: 'mod', kira: 'kira', owner: OWNER_ID, roles: { team: 'team' } };
  assert.ok(!overwrites(ids, spec('serverchat'), false).some((o) => o.id === OWNER_ID));
  assert.ok(overwrites(ids, spec('rules'), false).some((o) => o.id === OWNER_ID), 'other read-only channels keep it');
});

test('automod: existing rules are left alone unless update is asked; missing ones are made', async () => {
  const rules = automodRules({ modlog: '1', mods: ['2'], team: '3' });
  const calls = { edit: [], create: [] };
  const found = { name: rules[0].name, edit: async (d) => calls.edit.push(d.name) };
  const guild = { autoModerationRules: { fetch: async () => ({ find: (fn) => [found].find(fn) }), create: async (d) => calls.create.push(d.name) } };
  await applyAutomod(guild, { modlog: '1', mods: ['2'], team: '3' }, () => {}, { update: false });
  assert.deepEqual(calls.edit, []);
  assert.deepEqual(calls.create, rules.slice(1).map((r) => r.name));
  calls.create.length = 0;
  await applyAutomod(guild, { modlog: '1', mods: ['2'], team: '3' }, () => {}); // the default (scripts/apply-moderation.js) updates
  assert.deepEqual(calls.edit, [rules[0].name]);
});

test('every channel type LAYOUT uses is known', () => {
  for (const c of specs) assert.ok(c.type in TYPE_OF, c.key);
});

test('#💚・sponsors is on hold (owner): bound, with a different topic and overwrites, no layout write ever touches it', () => {
  const SPONSORS = '1564991842863419537';
  const drifted = structuredClone(live).map((c) => (c.id === SPONSORS ? { ...c, topic: 'older text', permission_overwrites: [{ id: GUILD_ID, type: 0, allow: '0', deny: '0' }] } : c));
  const state = { channels: { sponsors: SPONSORS }, roles: {} };
  const wanted = () => [{ id: GUILD_ID, type: 0, allow: '0', deny: '1024' }];
  const ops = layoutOps({ layout: LAYOUT, live: drifted, state, wantedOverwrites: wanted, trusted: true });
  assert.ok(!ops.some((o) => o.id === SPONSORS || /sponsors/.test(o.line)), ops.filter((o) => /sponsors/.test(o.line)).map((o) => o.line).join('\n'));
  assert.equal(LAYOUT.flatMap((g) => g.channels).find((c) => c.key === 'sponsors').keep, true);
});

test('Community updates channel: a text channel only staff roles can see: #staff-log on Horizon, else the #mod-log LAYOUT makes; none is an error, never null', async () => {
  const { updatesChannelId } = await import('../src/setup-steps.js');
  const { room, overwrite, V } = await import('./room-fake.js');
  const { MOD_TIERS } = await import('../src/config.js');
  const guild = (rooms) => ({ id: GUILD_ID, roles: { everyone: { id: GUILD_ID } }, channels: { cache: new Map(Object.entries(rooms)) } });
  const staff = (o = {}) => room({ acl: 'old-staff', ...o });
  const STAFF_LOG = '1569665379112853547';
  assert.equal(updatesChannelId(guild({ [STAFF_LOG]: staff(), ML: staff() }), { channels: { modlog: 'ML' } }), STAFF_LOG, "Horizon's guild");
  assert.equal(updatesChannelId(guild({ SL: staff(), [STAFF_LOG]: staff() }), { channels: { stafflog: 'SL' } }), 'SL', "setup's own #staff-log wins");
  assert.equal(updatesChannelId(guild({ ML: staff() }), { channels: { modlog: 'ML' } }), 'ML', 'a fresh guild: the #mod-log its layout made');
  assert.equal(updatesChannelId(guild({ ML: staff() }), { channels: { stafflog: 'GONE', modlog: 'ML' } }), 'ML', 'a stale binding is not used');
  assert.equal(updatesChannelId(guild({ PUB: room({ acl: 'public' }), ML: staff() }), { channels: { stafflog: 'PUB', modlog: 'ML' } }), 'ML', 'a public text channel is skipped');
  assert.equal(updatesChannelId(guild({ VC: staff({ type: 2 }), ML: staff() }), { channels: { stafflog: 'VC', modlog: 'ML' } }), 'ML', 'a voice channel is skipped');
  const optIn = room({ overwrites: [overwrite(GUILD_ID, { deny: V }), overwrite(MOD_TIERS.roles.juniormod, { allow: V }), overwrite('1559242163957534747', { allow: V })] }); // hidden from @everyone, but an ordinary opt-in role sees it
  assert.equal(updatesChannelId(guild({ OPT: optIn, ML: staff() }), { channels: { stafflog: 'OPT', modlog: 'ML' } }), 'ML', 'a channel an opt-in role may view is skipped');
  for (const acl of ['member-grant', 'shared-role']) {
    assert.equal(updatesChannelId(guild({ BAD: room({ acl }), ML: staff() }), { channels: { stafflog: 'BAD', modlog: 'ML' } }), 'ML', `${acl}: skipped`);
  }
  assert.equal(updatesChannelId(guild({ OK: room({ acl: 'kira-and-owner' }) }), { channels: { stafflog: 'OK' } }), 'OK', 'Kira, the owner and her managed bot role are fine');
  assert.throws(() => updatesChannelId(guild({ OPT: optIn }), { channels: { modlog: 'OPT' } }), /no staff-only channel/);
  assert.throws(() => updatesChannelId(guild({}), { channels: { modlog: 'ML' } }), /no staff-only channel/);
  assert.ok(spec('modlog').staff, '#mod-log is staff-only');
});
test('#💚・sponsors on hold also keeps its category: Start here is not re-permissioned while sponsors is synced to it', () => {
  const SPONSORS = '1564991842863419537', START = '1559242374948061214';
  const synced = [{ id: GUILD_ID, type: 0, allow: '0', deny: '2048' }];
  const wanted = (spec, group, kind) => (kind === 'category' ? [] : [{ id: GUILD_ID, type: 0, allow: '0', deny: '2048' }]);
  const make = (sponsorsOverwrites) => structuredClone(live).map((c) => (c.id === START ? { ...c, name: 'Important', permission_overwrites: synced } : c.id === SPONSORS ? { ...c, permission_overwrites: sponsorsOverwrites } : c));
  const state = { channels: { 'cat:start': START, sponsors: SPONSORS }, roles: {} };
  const plan = (liveChannels) => layoutOps({ layout: LAYOUT, live: liveChannels, state, wantedOverwrites: wanted, trusted: true });
  const touched = (ops) => ops.filter((o) => o.id === START || o.id === SPONSORS);
  assert.deepEqual(touched(plan(make(synced))), [], 'synced: neither is edited');
  assert.ok(plan(make(synced)).some((o) => o.kind === 'note' && /Important: permission overwrites left alone \(#💚・sponsors is kept and synced/.test(o.line)));
  assert.ok(touched(plan(make([]))).some((o) => o.id === START), 'not synced: the category is still planned as before');
});

test('syncedKeepChild reads discord.js channels too (the command-line apply), and a kept channel moved under any other category still holds it', async () => {
  const { syncedKeepChild } = await import('../src/layout-diff.js');
  const { PermissionsBitField } = await import('discord.js');
  const ow = (allow) => ({ id: GUILD_ID, type: 0, allow: new PermissionsBitField(allow), deny: new PermissionsBitField(0n) });
  const chan = (id, parentId, name, list) => ({ id, name, parentId, type: 0, permissionOverwrites: { cache: new Map(list.map((o) => [o.id, o])) } });
  const cat = (id, name) => chan(id, null, name, [ow(1024n)]);
  const sponsors = (parent, list) => chan('1564991842863419537', parent, '💚・sponsors', list);
  const state = { channels: { sponsors: '1564991842863419537' } };
  assert.equal(syncedKeepChild(LAYOUT, cat('CAT', 'Start here'), [cat('CAT', 'Start here'), sponsors('CAT', [ow(1024n)])], state)?.name, '💚・sponsors', 'synced');
  assert.equal(syncedKeepChild(LAYOUT, cat('CAT', 'Start here'), [sponsors('CAT', [ow(2048n)])], state), null, 'its own overwrites');
  const community = cat('COM', 'Community'); // moved under Community, not the category its LAYOUT group names
  assert.equal(syncedKeepChild(LAYOUT, community, [community, sponsors('COM', [ow(1024n)])], state)?.name, '💚・sponsors');
});
