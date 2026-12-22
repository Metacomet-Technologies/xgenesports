// The every-minute job: reads the server's members and invites from Discord,
// records new joins, moves invites through the 7-day hold, and closes out weeks.

import { DiscordApi } from './discord.js';
import { COMMANDS } from './interactions.js';
import { getMeta, setMeta } from './meta.js';
import { syncPoints } from './points.js';
import { remindTournament } from './tournaments.js';
import {
  readConfig,
  isConfigured,
  inviteDeltas,
  snapshotOf,
  attribute,
  initialStatus,
  checkPending,
  rankWeek,
  weekId,
  previousWeekId,
  beforeAnnouncementTime,
  displayName,
  avatarUrl,
  announcementText,
} from './challenge.js';

const USER_REFRESH_MS = 6 * 60 * 60 * 1000;

const chunk = (arr, n) => {
  const out = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
};

// D1 allows at most 100 bound parameters per statement.
function insertSeen(db, ids, nowIso) {
  return chunk(ids, 50).map((part) =>
    db
      .prepare(
        `INSERT OR IGNORE INTO members_seen (user_id, first_seen_at) VALUES ${part.map(() => '(?, ?)').join(', ')}`
      )
      .bind(...part.flatMap((id) => [id, nowIso]))
  );
}

async function selectIn(db, sql, ids) {
  const rows = [];
  for (const part of chunk(ids, 90)) {
    const res = await db.prepare(sql.replace('(?)', `(${part.map(() => '?').join(', ')})`)).bind(...part).all();
    rows.push(...res.results);
  }
  return rows;
}

export async function sync(env, now = new Date()) {
  const cfg = readConfig(env);
  if (!isConfigured(cfg)) return { skipped: 'GUILD_ID or DISCORD_BOT_TOKEN is not set' };
  const db = env.DB;
  const api = new DiscordApi(cfg.botToken);
  const nowIso = now.toISOString();

  // Register (or update) the slash commands on their own, so nobody has to.
  if (cfg.applicationId) {
    const key = JSON.stringify([cfg.applicationId, cfg.guildId, COMMANDS]);
    if ((await getMeta(db, 'commands_key')) !== key) {
      try {
        if (await api.registerGuildCommands(cfg.applicationId, cfg.guildId, COMMANDS)) {
          await setMeta(db, 'commands_key', key).run();
        }
      } catch (err) {
        console.error('Could not register the slash commands', err);
      }
    }
  }

  // On its own, so a problem here can't stop invites and points, or the other way around.
  try {
    await remindTournament(db, api, cfg, now);
  } catch (err) {
    console.error('Could not post the tournament reminder', err);
  }

  const [members, invites] = await Promise.all([api.listMembers(cfg.guildId), api.listInvites(cfg.guildId)]);
  if (!members || !invites) throw new Error('Could not read members or invites; check the bot permissions');

  const memberMap = new Map(members.map((m) => [m.user.id, m]));
  const humanIds = members.filter((m) => !m.user.bot).map((m) => m.user.id);
  const snapshot = JSON.stringify(snapshotOf(invites));
  const present = JSON.stringify([...humanIds].sort());

  // First run: everyone already here is "seen" and can never count as a new invite.
  const startedAt = await getMeta(db, 'tracking_started_at');
  if (!startedAt) {
    await db.batch([
      ...insertSeen(db, humanIds, nowIso),
      setMeta(db, 'present_ids', present),
      setMeta(db, 'invite_snapshot', snapshot),
      setMeta(db, 'tracking_started_at', nowIso),
    ]);
    return { baseline: true, members: humanIds.length, invites: invites.length };
  }

  const prevPresentRaw = (await getMeta(db, 'present_ids')) || '[]';
  const prevSnapRaw = (await getMeta(db, 'invite_snapshot')) || '{}';
  const prevPresent = new Set(JSON.parse(prevPresentRaw));
  const prevSnap = JSON.parse(prevSnapRaw);

  const arrivalIds = humanIds.filter((id) => !prevPresent.has(id));
  const seenRows = arrivalIds.length
    ? await selectIn(db, 'SELECT user_id FROM members_seen WHERE user_id IN (?)', arrivalIds)
    : [];
  const seen = new Set(seenRows.map((r) => r.user_id));

  const personalRows = (await db.prepare('SELECT code, user_id FROM personal_invites').all()).results;
  const personal = Object.fromEntries(personalRows.map((r) => [r.code, r.user_id]));

  const arrivals = arrivalIds
    .map((id) => ({ id, joinedAt: memberMap.get(id).joined_at || nowIso }))
    .sort((a, b) => a.joinedAt.localeCompare(b.joinedAt));
  const matches = attribute(arrivals, inviteDeltas(prevSnap, invites), personal, cfg);

  const stmts = [];
  const newIds = [];
  let recorded = 0;
  for (const match of matches) {
    if (seen.has(match.id)) continue; // a rejoin never counts
    newIds.push(match.id);
    const member = memberMap.get(match.id);
    const init = initialStatus(match, member, now, cfg);
    stmts.push(
      db
        .prepare(
          `INSERT INTO invite_joins (invitee_id, inviter_id, invite_code, joined_at, status, reason, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(invitee_id) DO NOTHING`
        )
        .bind(match.id, match.ownerId, match.code, member.joined_at || nowIso, init.status, init.reason, nowIso)
    );
    recorded++;
  }
  stmts.push(...insertSeen(db, newIds, nowIso));

  // Move pending invites along.
  const pending = (await db.prepare("SELECT * FROM invite_joins WHERE status = 'pending'").all()).results;
  let qualified = 0;
  for (const row of pending) {
    const change = checkPending(row, memberMap, now, cfg);
    if (!change) continue;
    if (change.status === 'qualified') {
      qualified++;
      stmts.push(
        db
          .prepare(
            "UPDATE invite_joins SET status = 'qualified', qualified_at = ?, week_id = ?, reason = NULL, updated_at = ? WHERE id = ?"
          )
          .bind(nowIso, weekId(now, cfg.timeZone), nowIso, row.id)
      );
    } else {
      stmts.push(
        db
          .prepare('UPDATE invite_joins SET status = ?, reason = ?, updated_at = ? WHERE id = ?')
          .bind(change.status, change.reason, nowIso, row.id)
      );
    }
  }

  if (present !== prevPresentRaw) stmts.push(setMeta(db, 'present_ids', present));
  if (snapshot !== prevSnapRaw) stmts.push(setMeta(db, 'invite_snapshot', snapshot));
  stmts.push(...(await userRefreshStatements(db, memberMap, now)));

  if (stmts.length) await db.batch(stmts);

  const points = await syncPoints(db, api, cfg, members, now);
  const week = await closeOutWeek(db, api, cfg, now, startedAt);
  return { arrivals: arrivals.length, recorded, qualified, points, ...week };
}

/** Keep names and avatars fresh for everyone who can appear on the leaderboard. */
async function userRefreshStatements(db, memberMap, now) {
  const ids = (
    await db
      .prepare(
        "SELECT DISTINCT inviter_id FROM invite_joins WHERE inviter_id IS NOT NULL AND status IN ('pending', 'qualified')"
      )
      .all()
  ).results.map((r) => r.inviter_id);
  if (!ids.length) return [];
  const known = new Map(
    (await selectIn(db, 'SELECT user_id, updated_at FROM users WHERE user_id IN (?)', ids)).map((r) => [
      r.user_id,
      r.updated_at,
    ])
  );
  const out = [];
  for (const id of ids) {
    const member = memberMap.get(id);
    if (!member) continue;
    const last = known.get(id);
    if (last && now - Date.parse(last) < USER_REFRESH_MS) continue;
    out.push(upsertUser(db, member, now.toISOString()));
  }
  return out;
}

export function upsertUser(db, member, nowIso) {
  return db
    .prepare(
      `INSERT INTO users (user_id, username, display_name, avatar_url, updated_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET username = excluded.username, display_name = excluded.display_name,
       avatar_url = excluded.avatar_url, updated_at = excluded.updated_at`
    )
    .bind(member.user.id, member.user.username, displayName(member), avatarUrl(member.user), nowIso);
}

/** Once a week ends, save its final standings, and post them if an announcement channel is set. */
async function closeOutWeek(db, api, cfg, now, startedAt) {
  const prev = previousWeekId(weekId(now, cfg.timeZone));
  if (prev < weekId(new Date(startedAt), cfg.timeZone)) return {};

  // Last week stays open until the announcement time on Monday, so staff can
  // still void fake invites on Monday morning before the result is locked.
  if (beforeAnnouncementTime(now, cfg)) return {};

  let result = await db.prepare('SELECT * FROM weekly_results WHERE week_id = ?').bind(prev).first();
  if (!result) {
    const rows = (
      await db
        .prepare("SELECT inviter_id, qualified_at FROM invite_joins WHERE status = 'qualified' AND week_id = ?")
        .bind(prev)
        .all()
    ).results;
    const standings = rankWeek(rows);
    const winner = standings[0] || null;
    await db
      .prepare(
        `INSERT INTO weekly_results (week_id, winner_id, winner_count, standings, finalized_at)
         VALUES (?, ?, ?, ?, ?) ON CONFLICT(week_id) DO NOTHING`
      )
      .bind(prev, winner?.user_id || null, winner?.count || 0, JSON.stringify(standings), now.toISOString())
      .run();
    result = await db.prepare('SELECT * FROM weekly_results WHERE week_id = ?').bind(prev).first();
  }

  if (!cfg.announceChannelId || result.announced_at) return { finalized: prev };

  // Claim the announcement first so two overlapping runs can't both post.
  const claim = await db
    .prepare('UPDATE weekly_results SET announced_at = ? WHERE week_id = ? AND announced_at IS NULL')
    .bind(now.toISOString(), prev)
    .run();
  if (!claim.meta?.changes) return { finalized: prev };
  const standings = JSON.parse(result.standings);
  try {
    await api.sendMessage(
      cfg.announceChannelId,
      announcementText(prev, standings, cfg),
      standings[0] ? [standings[0].user_id] : []
    );
  } catch (err) {
    await db.prepare('UPDATE weekly_results SET announced_at = NULL WHERE week_id = ?').bind(prev).run();
    throw err;
  }
  return { finalized: prev, announced: prev };
}
