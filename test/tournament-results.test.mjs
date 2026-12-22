import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeD1, fakeDiscord, member, oldId } from './helpers/fakes.mjs';
import { sync } from '../worker/sync.js';

const ids = Array.from({ length: 25 }, (_, i) => oldId(i + 1));
const NAME = 'XGeN 2v2';

function setup() {
  const discord = fakeDiscord();
  discord.members = ids.map((id) => member(id));
  const discordFetch = globalThis.fetch;
  const nq = { list: [], full: {}, history: {}, calls: 0, down: null };
  globalThis.fetch = async (url, opts) => {
    const u = new URL(url);
    if (u.host !== 'api.neatqueue.com') return discordFetch(url, opts);
    nq.calls++;
    if (nq.down?.(u)) return new Response('busy', { status: 429 });
    const user = u.pathname.match(/\/users\/(\d+)\//);
    if (user) return Response.json({ items: nq.history[user[1]] || [] });
    const slug = u.pathname.match(/\/tournaments\/(.+)$/);
    if (slug) return Response.json(nq.full[slug[1]]);
    return Response.json({ items: nq.list });
  };
  const finish = (id, teams, { guild = 'g', channel = '55' } = {}) => {
    nq.list.push({ id, name: NAME, slug: `s${id}`, status: 'complete' });
    nq.full[`s${id}`] = { discord: { guild_id: guild, channel_id: channel } };
    teams.forEach((team, i) =>
      team.forEach((p) => (nq.history[p] ||= []).push({ id, name: NAME, status: 'complete', placement: i + 1 }))
    );
  };
  const DB = fakeD1();
  const env = { DB, GUILD_ID: 'g', DISCORD_BOT_TOKEN: 't', TOURNAMENTS_CHANNEL_ID: '55', TOURNAMENT_NAME: NAME };
  const run = async (from, minutes) => {
    for (let i = 0; i < minutes; i++) await sync(env, new Date(Date.parse(from) + i * 60000));
  };
  const earned = () =>
    Object.fromEntries(
      DB.raw.prepare("SELECT user_id, SUM(points) AS t FROM point_events WHERE kind IN ('tournament', 'placement') GROUP BY user_id").all()
        .map((r) => [r.user_id, r.t])
    );
  return { nq, finish, run, earned, env };
}
const pay = (teams, amounts) => Object.fromEntries(teams.flatMap((t, i) => t.map((p) => [p, amounts[i]])));
const teams = [[ids[0], ids[24]], [ids[3], ids[12]], [ids[5], ids[6]], [ids[8], ids[20]]];
const AMOUNTS = [1250, 850, 550, 250];

test('both teammates are paid from noon the next day, once, with few requests', async () => {
  const { nq, finish, run, earned } = setup();
  await run('2026-12-25T15:00:00Z', 2);
  finish(7, teams); // Friday night
  await run('2026-12-26T16:55:00Z', 5); // up to 11:59 AM Saturday
  assert.deepEqual(earned(), {});
  assert.equal(nq.calls, 0);
  await run('2026-12-26T17:00:00Z', 5);
  assert.deepEqual(earned(), pay(teams, AMOUNTS));
  assert.equal(nq.calls, 1 + 1 + 25);
  await run('2026-12-26T17:05:00Z', 30);
  assert.equal(nq.calls, 27, 'nothing more to ask that day');

  // Saturday's tournament is paid on Sunday, on top, and Friday's isn't paid again.
  finish(8, [teams[3]]);
  await run('2026-12-27T17:00:00Z', 6);
  assert.deepEqual(earned(), pay(teams, [1250, 850, 550, 1500]));
});

test("another server's tournament with the same name, or one from another channel, pays nothing", async () => {
  const { finish, run, earned } = setup();
  await run('2026-12-26T15:00:00Z', 1);
  finish(1, teams, { guild: 'other' });
  finish(2, teams, { channel: '99' });
  await run('2026-12-26T17:00:00Z', 5);
  assert.deepEqual(earned(), {});
});

test('it picks up where it stopped when NeatQueue is down', async () => {
  const { nq, finish, run, earned } = setup();
  await run('2026-12-26T15:00:00Z', 1);
  finish(7, teams);
  nq.down = () => true;
  await run('2026-12-26T17:00:00Z', 2);
  nq.down = (u) => u.pathname.includes(ids[12]);
  await run('2026-12-26T17:02:00Z', 4);
  assert.equal(earned()[ids[12]], undefined);
  nq.down = null;
  await run('2026-12-26T17:06:00Z', 4);
  assert.deepEqual(earned(), pay(teams, AMOUNTS));
});
