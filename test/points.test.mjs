import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeD1, fakeDiscord, member, oldId } from './helpers/fakes.mjs';
import { sync } from '../worker/sync.js';
import { handleNeatQueue } from '../worker/neatqueue.js';
import { handlePointCommand, isPublicReply, POINT_COMMANDS } from '../worker/point-commands.js';
import { handleInteraction } from '../worker/interactions.js';
import { readConfig } from '../worker/challenge.js';

const GUILD = '946360555797626890';
const makeEnv = (DB) => ({
  DB,
  GUILD_ID: GUILD,
  DISCORD_BOT_TOKEN: 't',
  DISCORD_APPLICATION_ID: 'app',
  CLIPS_CHANNEL_ID: '55',
  NEATQUEUE_SECRET: 's3cret',
});
const [A, B, C, D] = [1, 2, 3, 4].map(oldId);
const total = (DB, id, kind) =>
  DB.raw
    .prepare(`SELECT COALESCE(SUM(points), 0) AS t FROM point_events WHERE user_id = ?${kind ? ' AND kind = ?' : ''}`)
    .get(...(kind ? [id, kind] : [id])).t;
const at = (iso) => new Date(iso);
const post = (id, author, when, extra = {}) => ({
  id: String(id),
  author: { id: author },
  content: '',
  attachments: [{ filename: 'goal.mp4', content_type: 'video/mp4' }],
  embeds: [],
  timestamp: when,
  ...extra,
});

const earned = (DB, id) => total(DB, id) - total(DB, id, 'early');

test('joining, accepting the rules and picking a rank each pay once', async () => {
  const discord = fakeDiscord();
  const DB = fakeD1();
  const env = makeEnv(DB);
  discord.roles = [{ id: 'r1', name: 'Gold' }, { id: 'r2', name: 'Diamond' }, { id: 'r3', name: 'Donator' }];
  discord.members = [member(A, { roles: ['r1'] }), member(B, { pending: true, roles: ['r3'] })];
  await sync(env, at('2026-12-21T15:00:00Z')); // first run only records who is here
  await sync(env, at('2026-12-21T15:01:00Z'));
  assert.equal(earned(DB, A), 200);
  assert.equal(earned(DB, B), 100); // rules not accepted; Donator is not a rank

  discord.members[0].roles = ['r2']; // switching rank pays nothing more
  discord.members[1].pending = false;
  await sync(env, at('2026-12-21T15:02:00Z'));
  await sync(env, at('2026-12-21T15:03:00Z'));
  assert.equal(earned(DB, A), 200);
  assert.equal(earned(DB, B), 150);

  // Leaving and coming back pays nothing more.
  const [a] = discord.members.splice(0, 1);
  await sync(env, at('2026-12-21T15:04:00Z'));
  discord.members.push(a);
  await sync(env, at('2026-12-21T15:05:00Z'));
  assert.equal(earned(DB, A), 200);
});

test('clips pay once per Eastern day, ignore chat and old posts, and wait for message access', async () => {
  const discord = fakeDiscord();
  const DB = fakeD1();
  const env = makeEnv(DB);
  discord.members = [member(A), member(B)];
  discord.messages = [post(100, A, '2026-12-20T15:00:00Z')];
  await sync(env, at('2026-12-21T15:00:00Z'));
  await sync(env, at('2026-12-21T15:01:00Z'));
  assert.equal(total(DB, A, 'clip'), 0, 'clips from before tracking do not count');

  discord.messages.push(
    post(101, A, '2026-12-21T15:02:00Z'),
    post(102, A, '2026-12-21T15:03:00Z'),
    post(103, B, '2026-12-21T15:03:00Z', { attachments: [], content: 'nice shot' })
  );
  await sync(env, at('2026-12-21T15:04:00Z'));
  assert.equal(total(DB, A, 'clip'), 25);
  assert.equal(total(DB, B, 'clip'), 0);

  // 03:00 UTC on Dec 22 is still Dec 21 in New York.
  discord.messages.push(post(104, A, '2026-12-22T03:00:00Z'));
  await sync(env, at('2026-12-22T03:01:00Z'));
  assert.equal(total(DB, A, 'clip'), 25);

  // Without message access nothing is lost; it is counted once access is on.
  discord.appFlags = 0;
  discord.messages.push(post(105, B, '2026-12-22T16:00:00Z', { attachments: [], content: 'https://medal.tv/games/x' }));
  await sync(env, at('2026-12-22T16:01:00Z'));
  assert.equal(total(DB, B, 'clip'), 0);
  discord.appFlags = 1 << 19;
  await sync(env, at('2026-12-22T16:02:00Z'));
  assert.equal(total(DB, B, 'clip'), 25);
});

test('invite points follow the invite challenge, including voids', async () => {
  const discord = fakeDiscord();
  const DB = fakeD1();
  const env = makeEnv(DB);
  discord.members = [member(A), member(B)];
  await sync(env, at('2026-12-21T15:00:00Z'));
  DB.raw
    .prepare("INSERT INTO invite_joins (invitee_id, inviter_id, joined_at, status, updated_at) VALUES (?, ?, 'x', 'qualified', 'x')")
    .run(B, A);
  await sync(env, at('2026-12-21T15:01:00Z'));
  await sync(env, at('2026-12-21T15:02:00Z'));
  assert.equal(total(DB, A, 'invite'), 200);
  DB.raw.prepare("UPDATE invite_joins SET status = 'voided'").run();
  await sync(env, at('2026-12-21T15:03:00Z'));
  assert.equal(total(DB, A, 'invite'), 0);
});

test('match results pay players once and need the secret', async () => {
  const DB = fakeD1();
  const env = makeEnv(DB);
  const now = at('2026-12-21T20:00:00Z');
  const match = (extra = {}) => ({
    action: 'MATCH_COMPLETED',
    queue: 'XGeN 2v2',
    channel: '1',
    guild: GUILD,
    teams: [[{ id: A }, { id: B }], [{ id: C }, { id: D }]],
    winning_team_index: 0,
    match_number: 7,
    ...extra,
  });
  const send = (body, auth = 's3cret', e = env) =>
    handleNeatQueue(
      new Request('https://x/api/neatqueue', { method: 'POST', headers: { Authorization: auth }, body: JSON.stringify(body) }),
      e,
      now
    );

  assert.equal((await send(match(), 'wrong')).status, 401);
  assert.equal((await send(match(), '', { ...env, NEATQUEUE_SECRET: '' })).status, 401);
  await send(match({ guild: '1' }));
  await send(match({ action: 'MATCH_STARTED' }));
  await send(match({ winning_team_index: -1 })); // cancelled
  assert.equal(total(DB, A), 0);

  assert.equal((await send(match())).status, 200);
  await send(match()); // the same match again
  assert.equal(total(DB, A), 75);
  assert.equal(total(DB, C), 50);

  await send(match({ match_number: 8, winning_team_index: 2 })); // a tie
  assert.equal(total(DB, A), 125);

  const noNumber = match({ match_number: undefined });
  await send(noNumber);
  await send(noNumber);
  assert.equal(total(DB, C), 150);
});

test('point commands: totals, leaderboard, and staff-only awards', async () => {
  const DB = fakeD1();
  const env = makeEnv(DB);
  const cfg = readConfig(env);
  DB.raw.prepare("INSERT INTO meta (key, value) VALUES ('present_ids', ?)").run(JSON.stringify([A, B]));
  let id = 0;
  const cmd = (name, options = {}, { user = A, permissions = '0' } = {}) => ({
    id: String(++id),
    type: 2,
    guild_id: GUILD,
    member: { user: { id: user }, permissions },
    data: { name, options: Object.entries(options).map(([k, value]) => ({ name: k, value })) },
  });
  const run = (i) => handlePointCommand(env, cfg, i);
  const staff = { permissions: String(1 << 5) };

  const sneaky = cmd('give-points', { member: A, amount: 500, reason: 'me' });
  assert.equal(await run(sneaky), 'Only staff can do that.');
  assert.equal(isPublicReply(sneaky), false);
  assert.equal(await run(cmd('tournament-points', { event: 'Cup', result: 'place1', player1: A })), 'Only staff can do that.');
  assert.equal(total(DB, A), 0);

  await run(cmd('tournament-points', { event: 'Winter Cup', result: 'played', player1: A, player2: B }, staff));
  await run(cmd('tournament-points', { event: ' winter  cup', result: 'place1', player1: A }, staff));
  const again = await run(cmd('tournament-points', { event: 'Winter Cup', result: 'place2', player1: A }, staff));
  assert.match(again, /already had points/);
  assert.equal(total(DB, A), 1250);
  assert.equal(total(DB, B), 250);

  await run(cmd('give-points', { member: B, amount: -50, reason: 'fix' }, staff));
  await run(cmd('give-points', { member: C, amount: 9000, reason: 'left the server' }, staff));
  const board = await run(cmd('points-leaderboard'));
  assert.match(board, new RegExp(`1\\. <@${A}> with 1,250\\n2\\. <@${B}> with 200`));
  assert.doesNotMatch(board, new RegExp(C));
  assert.match(await run(cmd('points', {}, { user: B })), /You have \*\*200 points\*\* \(#2/);
  assert.ok((await run(cmd('points'))).length < 2000);
});

test('/points works through the signed Discord endpoint', async () => {
  const discord = fakeDiscord();
  const keys = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  const env = {
    ...makeEnv(fakeD1()),
    DISCORD_PUBLIC_KEY: Buffer.from(await crypto.subtle.exportKey('raw', keys.publicKey)).toString('hex'),
  };
  const body = JSON.stringify({ id: '1', type: 2, token: 'tok', guild_id: GUILD, member: { user: { id: A } }, data: { name: 'points' } });
  const sig = Buffer.from(await crypto.subtle.sign('Ed25519', keys.privateKey, new TextEncoder().encode('1' + body))).toString('hex');
  const waits = [];
  const res = await handleInteraction(
    new Request('https://x', { method: 'POST', body, headers: { 'X-Signature-Ed25519': sig, 'X-Signature-Timestamp': '1' } }),
    env,
    { waitUntil: (p) => waits.push(p) }
  );
  assert.deepEqual(await res.json(), { type: 5, data: { flags: 64 } });
  await Promise.all(waits);
  assert.match(discord.replies[0], /You have \*\*0 points\*\*/);
});

test('command definitions fit Discord limits', () => {
  for (const c of POINT_COMMANDS) {
    assert.match(c.name, /^[a-z0-9-]{1,32}$/);
    for (const x of [c, ...(c.options || [])]) assert.ok(x.description.length <= 100, x.name);
  }
});

test('everyone here at launch gets the early bonus once, later members do not', async () => {
  const discord = fakeDiscord();
  const DB = fakeD1();
  const env = makeEnv(DB);
  discord.members = [member(A)];
  await sync(env, at('2026-12-21T15:00:00Z'));
  await sync(env, at('2026-12-21T15:01:00Z'));
  await sync(env, at('2026-12-21T15:02:00Z'));
  assert.equal(total(DB, A, 'early'), 500);
  discord.members.push(member(B));
  await sync(env, at('2026-12-22T15:00:00Z'));
  await sync(env, at('2026-12-22T15:01:00Z'));
  assert.equal(total(DB, B, 'early'), 0);
  assert.equal(total(DB, B, 'join'), 100);
});

test('Founding Member needs 5 counted invites and being here before 2027', async () => {
  const discord = fakeDiscord();
  const DB = fakeD1();
  const env = { ...makeEnv(DB), FOUNDING_ROLE_ID: '777' };
  const cfg = readConfig(env);
  const founders = () => discord.rolePuts.filter((p) => p.role === '777').map((p) => p.user);
  discord.members = [member(A)];
  await sync(env, at('2026-12-21T15:00:00Z'));
  discord.members.push(member(B));
  await sync(env, at('2027-01-01T04:59:00Z')); // 11:59 PM Eastern on Dec 31
  discord.members.push(member(C));
  await sync(env, at('2027-01-01T05:00:00Z')); // midnight Eastern on Jan 1
  const invite = (by, n, status = 'qualified') =>
    DB.raw
      .prepare("INSERT INTO invite_joins (invitee_id, inviter_id, joined_at, status, updated_at) VALUES (?, ?, 'x', ?, 'x')")
      .run(`${by}-${n}`, by, status);
  for (const by of [A, B, C]) for (let n = 1; n <= 4; n++) invite(by, n);
  invite(A, 5, 'voided');
  invite(C, 5);
  await sync(env, at('2027-06-01T12:00:00Z'));
  assert.deepEqual(founders(), [], 'four counted invites is not enough, and C joined too late');

  invite(B, 5);
  await sync(env, at('2027-06-01T12:01:00Z'));
  await sync(env, at('2027-06-01T12:02:00Z'));
  assert.deepEqual(founders(), [B], 'given once');

  const ask = (user) =>
    handlePointCommand(env, cfg, { id: '1', guild_id: GUILD, member: { user: { id: user } }, data: { name: 'points' } });
  assert.match(await ask(A), /<@&777>: 4 of 5 invites/);
  assert.match(await ask(B), /<@&777>: earned!/);
  assert.doesNotMatch(await ask(C), /<@&777>/);

  // Leaving takes the role off; it comes back when they do.
  discord.members = discord.members.filter((m) => m.user.id !== B);
  await sync(env, at('2027-06-01T12:03:00Z'));
  discord.members.push(member(B));
  await sync(env, at('2027-06-01T12:04:00Z'));
  assert.deepEqual(founders(), [B, B]);
});
