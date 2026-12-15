import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  readConfig,
  weekId,
  previousWeekId,
  weekLabel,
  inviteDeltas,
  attribute,
  initialStatus,
  checkPending,
  rankWeek,
  snowflakeTime,
  announcementText,
} from '../worker/challenge.js';

const cfg = readConfig({ EXCLUDED_INVITE_CODES: 'site', EXCLUDED_INVITER_IDS: '999' });
const DAY = 86400000;
// A snowflake for an account created long ago, and one created "now".
const OLD_ID = '175928847299117063';
const idAt = (date) => String((BigInt(date.getTime()) - 1420070400000n) << 22n);

test('weeks run Monday to Sunday in Eastern time', () => {
  // Monday Dec 14 2026, 00:30 Eastern = 05:30 UTC
  assert.equal(weekId(new Date('2026-12-14T05:30:00Z')), '2026-12-14');
  // Sunday Dec 13 2026, 23:30 Eastern = Monday 04:30 UTC, still the previous week
  assert.equal(weekId(new Date('2026-12-14T04:30:00Z')), '2026-12-07');
  // Sunday Dec 20 late evening
  assert.equal(weekId(new Date('2026-12-21T04:00:00Z')), '2026-12-14');
  // Across daylight saving time (Mar 8 2026 is a Sunday)
  assert.equal(weekId(new Date('2026-03-09T12:00:00Z')), '2026-03-09');
  assert.equal(previousWeekId('2026-12-14'), '2026-12-07');
  assert.equal(weekLabel('2026-12-14'), 'Dec 14 – Dec 20');
});

test('invite deltas count new uses, new invites and used-up invites', () => {
  const prev = {
    a: { uses: 3, max_uses: 0, inviter_id: '1' },
    b: { uses: 4, max_uses: 5, inviter_id: '2' },
    c: { uses: 1, max_uses: 0, inviter_id: '3' },
  };
  const now = [
    { code: 'a', uses: 4, inviter: { id: '1' } },
    { code: 'd', uses: 1, inviter: { id: '4' } },
  ];
  const d = Object.fromEntries(inviteDeltas(prev, now).map((x) => [x.code, x.delta]));
  assert.deepEqual(d, { a: 1, d: 1, b: 1, c: 0 });
});

test('a single used invite gets the credit', () => {
  const deltas = [{ code: 'x', delta: 1, inviterId: '10', inviterIsBot: false }];
  const [m] = attribute([{ id: '20' }], deltas, {}, cfg);
  assert.equal(m.ownerId, '10');
  assert.equal(m.code, 'x');
});

test('personal bot invites credit their owner, other bot invites credit no one', () => {
  const deltas = [{ code: 'p', delta: 1, inviterId: 'bot', inviterIsBot: true }];
  assert.equal(attribute([{ id: '20' }], deltas, { p: '11' }, cfg)[0].ownerId, '11');
  const [m] = attribute([{ id: '20' }], deltas, {}, cfg);
  assert.equal(m.ownerId, null);
  assert.match(m.reason, /not tied to a member/);
});

test('two different links used at once is left for staff', () => {
  const deltas = [
    { code: 'x', delta: 1, inviterId: '10' },
    { code: 'y', delta: 1, inviterId: '11' },
  ];
  const out = attribute([{ id: '20' }, { id: '21' }], deltas, {}, cfg);
  assert.ok(out.every((m) => m.ownerId === null && /several invite links/.test(m.reason)));
});

test('two links from the same person used at once both count for them', () => {
  const deltas = [
    { code: 'x', delta: 1, inviterId: '10' },
    { code: 'y', delta: 1, inviterId: '10' },
  ];
  const out = attribute([{ id: '20' }, { id: '21' }], deltas, {}, cfg);
  assert.ok(out.every((m) => m.ownerId === '10'));
});

test('excluded links and inviters are marked excluded', () => {
  const site = attribute([{ id: '20' }], [{ code: 'site', delta: 1, inviterId: '10' }], {}, cfg)[0];
  assert.ok(site.excluded);
  const staff = attribute([{ id: '20' }], [{ code: 'z', delta: 1, inviterId: '999' }], {}, cfg)[0];
  assert.ok(staff.excluded);
});

test('joins with no invite used are unattributed', () => {
  const [m] = attribute([{ id: '20' }], [{ code: 'x', delta: 0, inviterId: '10' }], {}, cfg);
  assert.equal(m.ownerId, null);
  assert.match(m.reason, /no tracked invite/);
});

test('new accounts and self-invites are rejected', () => {
  const now = new Date('2026-12-15T12:00:00Z');
  const fresh = { user: { id: idAt(new Date(now - 2 * DAY)) } };
  assert.equal(initialStatus({ ownerId: '10' }, fresh, now, cfg).status, 'rejected');
  const old = { user: { id: OLD_ID } };
  assert.equal(snowflakeTime(OLD_ID).getUTCFullYear(), 2016);
  assert.equal(initialStatus({ ownerId: OLD_ID }, old, now, cfg).status, 'rejected');
  assert.equal(initialStatus({ ownerId: '10' }, old, now, cfg).status, 'pending');
});

test('pending invites qualify after 7 days once verified', () => {
  const joined = new Date('2026-12-01T12:00:00Z');
  const row = { invitee_id: '20', inviter_id: '10', joined_at: joined.toISOString() };
  const members = (invitee) => new Map([['10', { user: { id: '10' } }], ...(invitee ? [['20', invitee]] : [])]);
  const verified = { user: { id: '20' }, pending: false, roles: [] };
  const unverified = { user: { id: '20' }, pending: true, roles: [] };

  assert.equal(checkPending(row, members(verified), new Date(joined.getTime() + 3 * DAY), cfg), null);
  assert.equal(checkPending(row, members(null), new Date(joined.getTime() + 3 * DAY), cfg).status, 'left');
  assert.equal(checkPending(row, members(verified), new Date(joined.getTime() + 7 * DAY), cfg).status, 'qualified');
  assert.equal(checkPending(row, members(unverified), new Date(joined.getTime() + 8 * DAY), cfg), null);
  assert.equal(checkPending(row, members(unverified), new Date(joined.getTime() + 15 * DAY), cfg).status, 'rejected');

  const roleCfg = readConfig({ VERIFIED_ROLE_ID: 'r1' });
  const withRole = { user: { id: '20' }, pending: false, roles: ['r1'] };
  assert.equal(checkPending(row, members(verified), new Date(joined.getTime() + 7 * DAY), roleCfg), null);
  assert.equal(checkPending(row, members(withRole), new Date(joined.getTime() + 7 * DAY), roleCfg).status, 'qualified');

  const noInviter = new Map([['20', verified]]);
  assert.equal(checkPending(row, noInviter, new Date(joined.getTime() + 7 * DAY), cfg).status, 'rejected');
});

test('most invites wins and ties go to whoever got there first', () => {
  const s = rankWeek([
    { inviter_id: 'a', qualified_at: '2026-12-15T10:00:00Z' },
    { inviter_id: 'a', qualified_at: '2026-12-17T10:00:00Z' },
    { inviter_id: 'b', qualified_at: '2026-12-15T11:00:00Z' },
    { inviter_id: 'b', qualified_at: '2026-12-16T10:00:00Z' },
    { inviter_id: 'c', qualified_at: '2026-12-14T10:00:00Z' },
  ]);
  assert.deepEqual(s.map((e) => [e.user_id, e.count]), [['b', 2], ['a', 2], ['c', 1]]);
});

test('weekly message names the winner and the prize', () => {
  const text = announcementText('2026-12-14', [{ user_id: '10', count: 3 }], cfg);
  assert.match(text, /<@10>/);
  assert.match(text, /\$10 gift card/);
  assert.match(announcementText('2026-12-14', [], cfg), /no winner/);
});
