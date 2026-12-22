import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeD1, fakeDiscord, member, oldId } from './helpers/fakes.mjs';
import { sync } from '../worker/sync.js';
import { readConfig } from '../worker/challenge.js';
import { upcomingTournament } from '../worker/tournaments.js';

const env = (DB) => ({
  DB, GUILD_ID: 'g', DISCORD_BOT_TOKEN: 't', TOURNAMENTS_CHANNEL_ID: '55', TOURNAMENT_REMINDER_CHANNEL_ID: '77',
  TOURNAMENT_DAYS: 'Fri,Sat', TOURNAMENT_HOUR: '19',
});
const reminders = (discord) => discord.sent.filter((m) => m.content.includes('tournament tonight'));

test('the reminder window is 6 to 7 PM Eastern on Fridays and Saturdays, in winter and summer', () => {
  const cfg = readConfig(env());
  const at = (iso) => upcomingTournament(new Date(iso), cfg)?.startsAt.toISOString() ?? null;
  // Friday Dec 25 2026, 7 PM EST is midnight UTC on Saturday.
  assert.equal(at('2026-12-25T22:59:59Z'), null);
  assert.equal(at('2026-12-25T23:00:00Z'), '2026-12-26T00:00:00.000Z');
  assert.equal(at('2026-12-25T23:59:59Z'), '2026-12-26T00:00:00.000Z');
  assert.equal(at('2026-12-26T00:00:00Z'), null, 'not once it has started');
  assert.equal(at('2026-12-26T23:00:00Z'), '2026-12-27T00:00:00.000Z');
  assert.equal(at('2026-12-24T23:00:00Z'), null, 'Thursday');
  assert.equal(at('2026-12-27T23:00:00Z'), null, 'Sunday');
  // Summer time: 7 PM EDT is 11 PM UTC.
  assert.equal(at('2027-07-02T22:00:00Z'), '2027-07-02T23:00:00.000Z');
  assert.equal(at('2027-07-02T23:00:00Z'), null);
  assert.equal(upcomingTournament(new Date('2026-12-25T23:00:00Z'), { ...cfg, tournamentDays: [] }), null);
});

test('every minute of a weekend gives exactly one reminder per tournament, without pings', async () => {
  const discord = fakeDiscord();
  discord.members = [member(oldId(1))];
  const e = env(fakeD1());
  const posted = [];
  for (let t = Date.parse('2026-12-25T22:50:00Z'); t < Date.parse('2026-12-27T01:00:00Z'); t += 60000) {
    const before = reminders(discord).length;
    await sync(e, new Date(t));
    if (reminders(discord).length > before) posted.push(new Date(t).toISOString());
  }
  assert.deepEqual(posted, ['2026-12-25T23:00:00.000Z', '2026-12-26T23:00:00.000Z']);
  const [first] = reminders(discord);
  assert.match(first.content, new RegExp(`<t:${Date.parse('2026-12-26T00:00:00Z') / 1000}:R>`));
  assert.match(first.content, /<#55>/);
  assert.deepEqual(first.allowed_mentions, { parse: [], users: [] });
});

test('a failed post is tried again, and overlapping runs post once', async () => {
  const discord = fakeDiscord();
  discord.members = [member(oldId(1))];
  const e = env(fakeD1());
  await sync(e, new Date('2026-12-25T12:00:00Z'));
  const real = globalThis.fetch;
  globalThis.fetch = async (url, o = {}) =>
    String(url).endsWith('/channels/77/messages') ? new Response('no', { status: 403 }) : real(url, o);
  const r = await sync(e, new Date('2026-12-25T23:00:00Z'));
  assert.equal(r.arrivals, 0, 'the rest of the job still runs');
  globalThis.fetch = real;
  await Promise.all([sync(e, new Date('2026-12-25T23:01:00Z')), sync(e, new Date('2026-12-25T23:01:01Z'))]);
  assert.equal(reminders(discord).length, 1);
});
