// Public leaderboard data for the website.

import { readConfig, rankWeek, weekId, previousWeekId, weekLabel } from './challenge.js';
import { getMeta } from './meta.js';

async function usersById(db, ids) {
  if (!ids.length) return new Map();
  const rows = (
    await db
      .prepare(`SELECT user_id, display_name, avatar_url FROM users WHERE user_id IN (${ids.map(() => '?').join(', ')})`)
      .bind(...ids)
      .all()
  ).results;
  return new Map(rows.map((r) => [r.user_id, r]));
}

const publicEntry = (e, users, rank) => {
  const u = users.get(e.user_id);
  return {
    rank,
    name: u?.display_name || 'XGeN member',
    avatarUrl: u?.avatar_url || 'https://cdn.discordapp.com/embed/avatars/0.png',
    count: e.count,
    pending: e.pending || 0,
  };
};

export async function leaderboard(env, now = new Date()) {
  const cfg = readConfig(env);
  const db = env.DB;
  const current = weekId(now, cfg.timeZone);
  const last = previousWeekId(current);
  const startedAt = await getMeta(db, 'tracking_started_at');

  const qualifiedRows = (
    await db
      .prepare("SELECT inviter_id, qualified_at FROM invite_joins WHERE status = 'qualified' AND week_id = ?")
      .bind(current)
      .all()
  ).results;
  const pendingRows = (
    await db
      .prepare(
        "SELECT inviter_id, COUNT(*) AS n FROM invite_joins WHERE status = 'pending' AND inviter_id IS NOT NULL GROUP BY inviter_id"
      )
      .all()
  ).results;

  const standings = rankWeek(qualifiedRows);
  const byId = new Map(standings.map((e) => [e.user_id, e]));
  for (const p of pendingRows) {
    const e = byId.get(p.inviter_id);
    if (e) e.pending = p.n;
    else standings.push({ user_id: p.inviter_id, count: 0, reached_at: '', pending: p.n });
  }
  // Stable sort: keeps the tie-break order from rankWeek for counted invites,
  // and orders members with only waiting invites by how many are waiting.
  standings.sort((a, b) => b.count - a.count || (a.count === 0 ? (b.pending || 0) - (a.pending || 0) : 0));
  const top = standings.slice(0, 25);

  const recent = (
    await db.prepare('SELECT week_id, winner_id, winner_count, standings FROM weekly_results ORDER BY week_id DESC LIMIT 8').all()
  ).results;
  const lastResult = recent.find((r) => r.week_id === last) || null;
  const lastStandings = lastResult ? JSON.parse(lastResult.standings).slice(0, 10) : [];

  const ids = [
    ...new Set([...top.map((e) => e.user_id), ...lastStandings.map((e) => e.user_id), ...recent.map((r) => r.winner_id).filter(Boolean)]),
  ];
  const users = await usersById(db, ids);

  let rank = 0;
  return {
    tracking: Boolean(startedAt),
    prize: cfg.prizeText,
    holdDays: cfg.holdDays,
    minAccountAgeDays: cfg.minAccountAgeDays,
    timeZone: cfg.timeZone,
    week: { id: current, label: weekLabel(current) },
    standings: top.map((e) => publicEntry(e, users, e.count > 0 ? ++rank : null)),
    lastWeek: lastResult
      ? {
          id: last,
          label: weekLabel(last),
          standings: lastStandings.map((e, i) => publicEntry(e, users, i + 1)),
        }
      : null,
    winners: recent
      .filter((r) => r.winner_id)
      .map((r) => ({ week: weekLabel(r.week_id), ...publicEntry({ user_id: r.winner_id, count: r.winner_count }, users, 1) })),
    updatedAt: now.toISOString(),
  };
}
