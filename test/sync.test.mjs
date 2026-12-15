// End-to-end check of the sync job and leaderboard against a fake Discord API
// and an in-memory SQLite database standing in for Cloudflare D1.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { sync } from '../worker/sync.js';
import { leaderboard } from '../worker/leaderboard.js';
import { verifyDiscordRequest } from '../worker/interactions.js';

function fakeD1() {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../migrations/0001_invite_challenge.sql', import.meta.url), 'utf8'));
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    first: async () => db.prepare(sql).get(...args) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...args).changes) } }),
  });
  return {
    raw: db,
    prepare: (sql) => stmt(sql),
    batch: async (stmts) => {
      db.exec('BEGIN');
      try {
        const out = [];
        for (const s of stmts) out.push(await s.run());
        db.exec('COMMIT');
        return out;
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    },
  };
}

const OLD = '175928847299117063'; // an account from 2016
const oldId = (n) => String(BigInt(OLD) + BigInt(n));
const member = (id, extra = {}) => ({
  user: { id, username: `user${id.slice(-3)}`, global_name: `Player ${id.slice(-3)}`, avatar: null },
  joined_at: new Date().toISOString(),
  roles: [],
  pending: false,
  ...extra,
});

function fakeDiscord() {
  const state = { members: [], invites: [], sent: [], commandPuts: 0 };
  globalThis.fetch = async (url, opts = {}) => {
    const u = new URL(url);
    const ok = (data) => new Response(JSON.stringify(data), { status: 200 });
    if (u.pathname.endsWith('/members')) {
      const after = u.searchParams.get('after') || '0';
      return ok(state.members.filter((m) => BigInt(m.user.id) > BigInt(after)));
    }
    if (u.pathname.endsWith('/invites') && (opts.method || 'GET') === 'GET') return ok(state.invites);
    if (u.pathname.endsWith('/commands') && opts.method === 'PUT') {
      state.commandPuts++;
      return ok(JSON.parse(opts.body));
    }
    if (u.pathname.endsWith('/messages') && opts.method === 'POST') {
      state.sent.push(JSON.parse(opts.body));
      return ok({ id: '1' });
    }
    return new Response('not found', { status: 404 });
  };
  return state;
}

const DAY = 86400000;

test('tracks a join through the hold, ranks it, and posts the weekly result once', async () => {
  const discord = fakeDiscord();
  const DB = fakeD1();
  const env = {
    DB,
    GUILD_ID: 'g',
    DISCORD_BOT_TOKEN: 't',
    DISCORD_APPLICATION_ID: 'app',
    ANNOUNCE_CHANNEL_ID: 'c',
    EXCLUDED_INVITE_CODES: 'site',
  };
  const inviter = oldId(1);
  const existing = oldId(2);
  const newbie = oldId(3);
  discord.members = [member(inviter), member(existing)];
  discord.invites = [
    { code: 'abc', uses: 0, max_uses: 0, inviter: { id: inviter } },
    { code: 'site', uses: 50, max_uses: 0, inviter: { id: existing } },
  ];

  // Monday Dec 14 2026, 10:00 Eastern
  const t0 = new Date('2026-12-14T15:00:00Z');
  assert.equal((await sync(env, t0)).baseline, true);
  assert.equal(discord.commandPuts, 1, 'registers /challenge on the first run');

  // Someone already in the server never counts, even if they leave and come back.
  discord.members = [member(inviter)];
  await sync(env, new Date(t0.getTime() + 60000));
  discord.members = [member(inviter), member(existing)];
  discord.invites[0].uses = 1;
  let r = await sync(env, new Date(t0.getTime() + 120000));
  assert.equal(r.recorded, 0);

  // A brand-new member joins with the inviter's link.
  discord.members.push(member(newbie, { pending: true }));
  discord.invites[0].uses = 2;
  r = await sync(env, new Date(t0.getTime() + 180000));
  assert.equal(r.recorded, 1);
  let row = DB.raw.prepare('SELECT * FROM invite_joins WHERE invitee_id = ?').get(newbie);
  assert.equal(row.status, 'pending');
  assert.equal(row.inviter_id, inviter);

  // Joins through the website's link don't earn anyone credit.
  const viaSite = oldId(4);
  discord.members.push(member(viaSite));
  discord.invites[1].uses = 51;
  await sync(env, new Date(t0.getTime() + 240000));
  assert.equal(DB.raw.prepare('SELECT status FROM invite_joins WHERE invitee_id = ?').get(viaSite).status, 'excluded');

  // Seven days later, still not verified: stays pending.
  const t7 = new Date(t0.getTime() + 7 * DAY + 300000);
  await sync(env, t7);
  assert.equal(DB.raw.prepare('SELECT status FROM invite_joins WHERE invitee_id = ?').get(newbie).status, 'pending');

  // Verified the next morning (Tuesday Dec 22): counts for the week of Dec 21.
  discord.members.find((m) => m.user.id === newbie).pending = false;
  const t8 = new Date(t0.getTime() + 8 * DAY);
  r = await sync(env, t8);
  assert.equal(r.qualified, 1);
  row = DB.raw.prepare('SELECT * FROM invite_joins WHERE invitee_id = ?').get(newbie);
  assert.equal(row.week_id, '2026-12-21');

  const board = await leaderboard(env, t8);
  assert.equal(board.tracking, true);
  assert.equal(board.standings[0].name, `Player ${inviter.slice(-3)}`);
  assert.equal(board.standings[0].count, 1);
  assert.equal(board.lastWeek.standings.length, 0); // week of Dec 14 closed with no winner

  // The week of Dec 14 was announced once, at noon on Monday Dec 21 or later.
  const noWinnerPosts = discord.sent.length;
  assert.equal(noWinnerPosts, 1);
  assert.match(discord.sent[0].content, /no winner/);

  // Monday Dec 28, 11:00 Eastern: week of Dec 21 is closed but not posted before noon.
  await sync(env, new Date('2026-12-28T16:00:00Z'));
  assert.equal(discord.sent.length, 1);
  await sync(env, new Date('2026-12-28T17:05:00Z'));
  assert.equal(discord.sent.length, 2);
  assert.match(discord.sent[1].content, new RegExp(`<@${inviter}>`));
  assert.deepEqual(discord.sent[1].allowed_mentions, { parse: [], users: [inviter] });
  await sync(env, new Date('2026-12-28T17:06:00Z'));
  assert.equal(discord.sent.length, 2);

  assert.equal(discord.commandPuts, 1, 'registers /challenge only once');

  const after = await leaderboard(env, new Date('2026-12-28T17:06:00Z'));
  assert.equal(after.lastWeek.standings[0].count, 1);
  assert.equal(after.winners[0].count, 1);
});

test('does nothing until the bot is configured', async () => {
  const r = await sync({ DB: fakeD1() });
  assert.ok(r.skipped);
});

test('rejects slash command requests that Discord did not sign', async () => {
  const { publicKey, privateKey } = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  const raw = Buffer.from(await crypto.subtle.exportKey('raw', publicKey)).toString('hex');
  const body = JSON.stringify({ type: 1 });
  const ts = '1700000000';
  const sig = Buffer.from(await crypto.subtle.sign('Ed25519', privateKey, new TextEncoder().encode(ts + body))).toString('hex');
  const req = (s) =>
    new Request('https://x/api/discord/interactions', {
      method: 'POST',
      body,
      headers: { 'X-Signature-Ed25519': s, 'X-Signature-Timestamp': ts },
    });
  assert.equal((await verifyDiscordRequest(req(sig), raw)).ok, true);
  assert.equal((await verifyDiscordRequest(req(sig.replace(/^../, '00')), raw)).ok, false);
});
