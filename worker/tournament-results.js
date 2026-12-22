// Gives tournament points by itself the day after. NeatQueue publishes finished brackets, and each
// player's own history says where their team placed (teammates included), so no token is needed.

import { localDateId, zonedParts } from './challenge.js';
import { getMeta, setMeta } from './meta.js';
import { POINTS, award } from './points.js';

const API = 'https://api.neatqueue.com/public';
const STATE = 'tournament_points';
// NeatQueue allows 60 requests a minute, and one Worker run can only make so many.
const PLAYERS_PER_RUN = 10;

async function get(path) {
  const res = await fetch(`${API}${path}`, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; discord-bot)' } });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`NeatQueue ${path.split('?')[0]} answered ${res.status}`);
  return res.json();
}

/** Finished tournaments from our own #tournaments channel that haven't been paid out yet. */
async function findFinished(cfg, done) {
  const list = await get(`/tournaments?status=complete&q=${encodeURIComponent(cfg.tournamentName)}`);
  if (!Array.isArray(list?.items)) throw new Error('NeatQueue sent an unexpected tournament list');
  const out = [];
  for (const t of list.items) {
    if (t.name !== cfg.tournamentName || t.status !== 'complete' || done.includes(t.id)) continue;
    // Anyone can use the same name, so check it really is ours.
    const full = await get(`/tournaments/${encodeURIComponent(t.slug)}`);
    if (full?.discord?.guild_id !== cfg.guildId || full.discord.channel_id !== cfg.tournamentsChannelId) continue;
    out.push(t.id);
  }
  return out;
}

export function resultEvents(userId, history, ids, name) {
  return (history?.items || [])
    .filter((t) => ids.includes(t.id) && t.status === 'complete')
    .flatMap((t) => {
      const out = [{ userId, key: `tournament:neatqueue:${t.id}`, kind: 'tournament', points: POINTS.tournament, note: name }];
      const place = POINTS[`place${t.placement}`];
      if (place) out.push({ userId, key: `placement:neatqueue:${t.id}`, kind: 'placement', points: place, note: name });
      return out;
    });
}

/** Runs every minute, but only looks for results once a day from noon, then works through the members. */
export async function payTournaments(db, cfg, members, now) {
  if (!cfg.tournamentName || !cfg.tournamentsChannelId) return 0;
  const state = { checked: null, done: [], paying: null, after: '', ...JSON.parse((await getMeta(db, STATE)) || '{}') };
  const save = () => setMeta(db, STATE, JSON.stringify(state)).run();

  if (!state.paying) {
    const today = localDateId(now, cfg.timeZone);
    if (state.checked === today || zonedParts(now, cfg.timeZone).hour < cfg.announceHour) return 0;
    const ids = await findFinished(cfg, state.done);
    state.checked = today;
    if (ids.length) Object.assign(state, { paying: ids, after: '' });
    await save();
    if (!ids.length) return 0;
  }

  const next = members
    .filter((m) => !m.user.bot && m.user.id > state.after)
    .map((m) => m.user.id)
    .sort()
    .slice(0, PLAYERS_PER_RUN);
  const histories = await Promise.all(next.map((id) => get(`/users/${id}/tournaments`)));
  const events = next.flatMap((id, i) => resultEvents(id, histories[i], state.paying, cfg.tournamentName));
  const added = await award(db, events, now.toISOString());
  // Saved after the points, so a failure repeats these members; nobody can be paid twice.
  if (next.length) state.after = next.at(-1);
  if (next.length < PLAYERS_PER_RUN) {
    state.done = [...state.done, ...state.paying].slice(-100);
    state.paying = null;
  }
  await save();
  return added;
}
