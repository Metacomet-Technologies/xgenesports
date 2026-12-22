// XGeN server points: what earns them, and the automatic awards.
// Points are for taking part. They are separate from NeatQueue's skill rating.

import { localDateId } from './challenge.js';
import { grantFoundingRole } from './founders.js';
import { getMeta, setMeta } from './meta.js';
import { syncRewards } from './rewards.js';
import { payTournaments } from './tournament-results.js';

export const POINTS = {
  join: 100,
  rules: 50,
  rank: 50,
  early: 500,
  clip: 25,
  match: 50,
  win: 25,
  invite: 200,
  tournament: 250,
  place1: 1000,
  place2: 600,
  place3: 300,
};

// Everyone who was here when points launched (through Dec 21, 2026 Eastern) gets the early member bonus.
export const EARLY_CUTOFF = '2026-12-22T05:00:00.000Z';

const RANK_ROLES = new Set([
  'bronze',
  'silver',
  'gold',
  'platinum',
  'diamond',
  'champion',
  'grand champion',
  'supersonic legend',
]);

const CLIP_LINK =
  /https?:\/\/(?:[\w-]+\.)*(?:youtube\.com|youtu\.be|clips\.twitch\.tv|twitch\.tv\/\S+\/clip|streamable\.com|medal\.tv|gifyourgame\.com|tiktok\.com)\//i;

// GATEWAY_MESSAGE_CONTENT and GATEWAY_MESSAGE_CONTENT_LIMITED application flags.
const MESSAGE_CONTENT_FLAGS = (1 << 18) | (1 << 19);

/** Save awards. An award whose event_key a member already has is skipped. Returns how many were new. */
export async function award(db, events, nowIso) {
  if (!events.length) return 0;
  // One JSON parameter keeps this a single statement however many awards there are.
  const res = await db
    .prepare(
      `INSERT OR IGNORE INTO point_events (user_id, event_key, kind, points, note, created_by, created_at)
       SELECT json_extract(value, '$.userId'), json_extract(value, '$.key'), json_extract(value, '$.kind'),
              json_extract(value, '$.points'), json_extract(value, '$.note'), json_extract(value, '$.by'), ?
       FROM json_each(?)`
    )
    .bind(nowIso, JSON.stringify(events))
    .run();
  return res.meta?.changes || 0;
}

/** One-time awards for being here, accepting the rules and picking a rank. */
export function memberEvents(members, rankRoleIds, have) {
  const out = [];
  for (const m of members) {
    if (m.user.bot) continue;
    const add = (kind) => {
      if (!have.has(`${m.user.id}:${kind}`)) out.push({ userId: m.user.id, key: kind, kind, points: POINTS[kind] });
    };
    add('join');
    if (m.pending !== true) add('rules');
    if ((m.roles || []).some((id) => rankRoleIds.has(id))) add('rank');
  }
  return out;
}

export function isClip(message) {
  if (message.author?.bot || message.webhook_id) return false;
  const video = (message.attachments || []).some(
    (a) => (a.content_type || '').startsWith('video/') || /\.(mp4|mov|webm|mkv)$/i.test(a.filename || '')
  );
  return video || CLIP_LINK.test(message.content || '');
}

const looksBlank = (m) => !m.author?.bot && !m.content && !m.attachments?.length && !m.embeds?.length;

const newestId = (messages) => messages.reduce((max, m) => (BigInt(m.id) > BigInt(max) ? m.id : max), '0');

/** Award new posts in the clips channel, one per member per day. */
async function awardClips(db, api, cfg, nowIso) {
  if (!cfg.clipsChannelId) return 0;
  const cursor = await getMeta(db, 'clips_after');
  const messages = (await api.listMessages(cfg.clipsChannelId, cursor)) || [];
  if (cursor === null) {
    // First run: only clips posted from now on count.
    await setMeta(db, 'clips_after', newestId(messages)).run();
    return 0;
  }
  if (!messages.length) return 0;
  if (messages.some(looksBlank)) {
    const app = await api.getApplication();
    if (!((app?.flags || 0) & MESSAGE_CONTENT_FLAGS)) {
      // Keep our place, so these clips are still counted once the setting is on.
      console.error('Clips are waiting: turn on Message Content Intent for the bot in the Discord developer portal');
      return 0;
    }
  }
  const events = messages.filter(isClip).map((m) => ({
    userId: m.author.id,
    key: `clip:${localDateId(new Date(m.timestamp), cfg.timeZone)}`,
    kind: 'clip',
    points: POINTS.clip,
  }));
  const added = await award(db, events, nowIso);
  await setMeta(db, 'clips_after', newestId(messages)).run();
  return added;
}

/** Match invite points to the invite challenge: added when an invite counts, removed if staff void it. */
async function syncInvitePoints(db, nowIso) {
  await db.batch([
    db.prepare(
      `DELETE FROM point_events WHERE kind = 'invite' AND NOT EXISTS (
         SELECT 1 FROM invite_joins j WHERE j.status = 'qualified'
         AND j.inviter_id = point_events.user_id AND 'invite:' || j.invitee_id = point_events.event_key)`
    ),
    db
      .prepare(
        `INSERT OR IGNORE INTO point_events (user_id, event_key, kind, points, created_at)
         SELECT inviter_id, 'invite:' || invitee_id, 'invite', ?, ? FROM invite_joins
         WHERE status = 'qualified' AND inviter_id IS NOT NULL`
      )
      .bind(POINTS.invite, nowIso),
  ]);
}

/** One-time bonus for everyone who was already here when points launched. */
async function awardEarlyMembers(db, nowIso) {
  const res = await db
    .prepare(
      `INSERT OR IGNORE INTO point_events (user_id, event_key, kind, points, created_at)
       SELECT user_id, 'early', 'early', ?, ? FROM members_seen WHERE first_seen_at < ?`
    )
    .bind(POINTS.early, nowIso, EARLY_CUTOFF)
    .run();
  return res.meta?.changes || 0;
}

/** Runs every minute after the invite sync. One part failing doesn't stop the others. */
export async function syncPoints(db, api, cfg, members, now) {
  const nowIso = now.toISOString();
  const result = {};
  const part = async (name, fn) => {
    try {
      result[name] = await fn();
    } catch (err) {
      console.error(`points: ${name} failed`, err);
      result[name] = 'failed';
    }
  };
  await part('members', async () => {
    const roles = (await api.listRoles(cfg.guildId)) || [];
    const rankIds = new Set(roles.filter((r) => RANK_ROLES.has(r.name.trim().toLowerCase())).map((r) => r.id));
    const rows = (await db.prepare("SELECT user_id, kind FROM point_events WHERE kind IN ('join', 'rules', 'rank')").all())
      .results;
    return award(db, memberEvents(members, rankIds, new Set(rows.map((r) => `${r.user_id}:${r.kind}`))), nowIso);
  });
  await part('early', () => awardEarlyMembers(db, nowIso));
  await part('founders', () => grantFoundingRole(db, api, cfg, members));
  await part('invites', () => syncInvitePoints(db, nowIso));
  await part('clips', () => awardClips(db, api, cfg, nowIso));
  await part('tournaments', () => payTournaments(db, cfg, members, now));
  await part('rewards', () => syncRewards(db, api, cfg, members));
  return result;
}

/** Awards for a NeatQueue MATCH_COMPLETED webhook. Cancelled matches earn nothing; a tie has no winner. */
export function matchEvents(payload, bodyHash, now) {
  const teams = Array.isArray(payload.teams) ? payload.teams : [];
  const winner = payload.winning_team_index;
  if (!Number.isInteger(winner) || winner < 0) return [];
  // Match numbers can start over if a queue is reset, so the day is part of the key.
  const id =
    payload.match_number != null
      ? `${payload.queue}:${payload.match_number}:${now.toISOString().slice(0, 10)}`
      : `${payload.queue}:${bodyHash}`;
  const out = [];
  teams.forEach((team, i) => {
    for (const p of Array.isArray(team) ? team : []) {
      const userId = String(p?.id ?? '');
      if (!/^\d{15,21}$/.test(userId)) continue;
      out.push({ userId, key: `match:${id}`, kind: 'match', points: POINTS.match });
      if (i === winner) out.push({ userId, key: `win:${id}`, kind: 'win', points: POINTS.win });
    }
  });
  return out;
}

export function tournamentEvents(eventName, result, userIds, by) {
  const slug = eventName.trim().toLowerCase().replace(/\s+/g, ' ');
  return userIds.flatMap((userId) => {
    const out = [
      { userId, key: `tournament:${slug}`, kind: 'tournament', points: POINTS.tournament, note: eventName.trim(), by },
    ];
    if (POINTS[result] && result.startsWith('place')) {
      out.push({ userId, key: `placement:${slug}`, kind: 'placement', points: POINTS[result], note: eventName.trim(), by });
    }
    return out;
  });
}

/** Everyone still in the server with points, highest first. A tie goes to whoever got there first. */
export async function pointStandings(db) {
  const rows = (
    await db
      .prepare(
        `SELECT user_id, SUM(points) AS total, MAX(created_at) AS last_at FROM point_events
         GROUP BY user_id HAVING total > 0 ORDER BY total DESC, last_at, user_id`
      )
      .all()
  ).results;
  const present = new Set(JSON.parse((await getMeta(db, 'present_ids')) || '[]'));
  return rows.filter((r) => present.has(r.user_id));
}
