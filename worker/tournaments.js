// Posts a reminder an hour before each weekly tournament. NeatQueue runs the tournaments themselves.

import { localDateId } from './challenge.js';
import { POINTS } from './points.js';

const HOUR_MS = 60 * 60 * 1000;
const n = (x) => x.toLocaleString('en-US');

/** The tournament starting within the next hour, as { id, startsAt }, or null. */
export function upcomingTournament(now, cfg) {
  // Tournaments start on the hour, so the only candidate is the next full hour.
  const startsAt = new Date((Math.floor(now / HOUR_MS) + 1) * HOUR_MS);
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone: cfg.timeZone, weekday: 'short', hour: '2-digit', hourCycle: 'h23' })
      .formatToParts(startsAt)
      .map((p) => [p.type, p.value])
  );
  if (!cfg.tournamentDays.includes(parts.weekday) || Number(parts.hour) !== cfg.tournamentHour) return null;
  return { id: localDateId(startsAt, cfg.timeZone), startsAt };
}

/** Discord shows <t:...> in each reader's own time zone, and the countdown stays right if this posts late. */
export function reminderText({ startsAt }, cfg) {
  const t = Math.floor(startsAt / 1000);
  return [
    '# 🏆 2v2 tournament tonight!',
    `Starts <t:${t}:R>, at <t:${t}:t> your time. Best of 3, up to 16 teams.`,
    '',
    '**How to play**',
    '1. Type **/party create**, then **/party invite** to add your teammate',
    `2. Press **Join Tournament** in <#${cfg.tournamentsChannelId}> before it starts`,
    '',
    `🎁 Everyone who plays gets ${n(POINTS.tournament)} points. The top 3 teams get ${n(POINTS.place1)} / ${n(POINTS.place2)} / ${n(POINTS.place3)} more per player. The bot adds them the next day.`,
  ].join('\n');
}

/** Runs every minute. Posts once per tournament. */
export async function remindTournament(db, api, cfg, now) {
  if (!cfg.tournamentReminderChannelId) return null;
  const next = upcomingTournament(now, cfg);
  if (!next) return null;

  // Claim it first so two overlapping runs can't both post.
  const claim = await db
    .prepare(
      `INSERT INTO meta (key, value) VALUES ('tournament_reminder', ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value WHERE meta.value != excluded.value`
    )
    .bind(next.id)
    .run();
  if (!claim.meta?.changes) return null;
  try {
    const sent = await api.sendMessage(cfg.tournamentReminderChannelId, reminderText(next, cfg));
    if (!sent) throw new Error('The tournament reminder channel was not found');
  } catch (err) {
    // Let the next minute try again.
    await db.prepare("DELETE FROM meta WHERE key = 'tournament_reminder' AND value = ?").bind(next.id).run();
    throw err;
  }
  return next.id;
}
