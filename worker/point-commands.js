// Slash commands for server points.

import { FOUNDING_INVITES, foundingProgress } from './founders.js';
import { POINTS, award, pointStandings, tournamentEvents } from './points.js';
import { rewardRoleIds } from './rewards.js';
import { balance, nextReward } from './shop.js';

const USER = 6;
const STRING = 3;
const INTEGER = 4;
const MANAGE_SERVER = 1n << 5n;
const ADMINISTRATOR = 1n << 3n;
const STAFF_ONLY = String(MANAGE_SERVER);

const RESULTS = [
  { name: 'Played', value: 'played' },
  { name: '1st place', value: 'place1' },
  { name: '2nd place', value: 'place2' },
  { name: '3rd place', value: 'place3' },
];

export const POINT_COMMANDS = [
  {
    name: 'points',
    description: 'See your XGeN points and how to earn more',
    type: 1,
    options: [{ type: USER, name: 'member', description: 'Look up someone else' }],
  },
  { name: 'points-leaderboard', description: 'See who has the most XGeN points', type: 1 },
  {
    name: 'give-points',
    description: 'Staff: add points to a member, or take some away with a negative number',
    type: 1,
    default_member_permissions: STAFF_ONLY,
    options: [
      { type: USER, name: 'member', description: 'Who gets the points', required: true },
      { type: INTEGER, name: 'amount', description: 'How many', required: true, min_value: -10000, max_value: 10000 },
      { type: STRING, name: 'reason', description: 'What it is for', required: true, max_length: 200 },
    ],
  },
  {
    name: 'tournament-points',
    description: 'Staff: points for a special event. Weekly 2v2 points are automatic',
    type: 1,
    default_member_permissions: STAFF_ONLY,
    options: [
      {
        type: STRING,
        name: 'event',
        description: 'Tournament name. Use the same name each time for one event',
        required: true,
        max_length: 80,
      },
      { type: STRING, name: 'result', description: 'How they did', required: true, choices: RESULTS },
      { type: USER, name: 'player1', description: 'Player', required: true },
      ...[2, 3, 4, 5, 6, 7, 8].map((n) => ({ type: USER, name: `player${n}`, description: 'Another player' })),
    ],
  },
];

const STAFF_COMMANDS = new Set(['give-points', 'tournament-points']);
export const isStaff = (i) => (BigInt(i.member?.permissions || '0') & (MANAGE_SERVER | ADMINISTRATOR)) !== 0n;

/** Leaderboards and staff awards are posted for everyone; a member's own points are private. */
export function isPublicReply(interaction) {
  const name = interaction.data.name;
  return name === 'points-leaderboard' || (STAFF_COMMANDS.has(name) && isStaff(interaction));
}

const LABELS = {
  join: 'Joining',
  rules: 'Accepting the rules',
  rank: 'Picking your rank',
  early: 'Early member bonus',
  clip: 'Clips',
  match: 'Queue matches',
  win: 'Match wins',
  invite: 'Invites',
  tournament: 'Tournaments',
  placement: 'Tournament placings',
  staff: 'From staff',
};

const n = (x) => Number(x).toLocaleString('en-US');

export const howToEarn = (cfg) =>
  [
    '**How to earn**',
    `• Join: ${POINTS.join}, accept the rules: ${POINTS.rules}, pick your rank in #ranks: ${POINTS.rank} (once each)`,
    `• Post a clip${cfg.clipsChannelId ? ` in <#${cfg.clipsChannelId}>` : ''}: ${POINTS.clip} (one a day)`,
    `• Play a queue match: ${POINTS.match}, plus ${POINTS.win} if you win`,
    `• Invite someone who stays ${cfg.holdDays} days: ${POINTS.invite}`,
    `• Play in a tournament: ${POINTS.tournament}, plus ${n(POINTS.place1)} / ${POINTS.place2} / ${POINTS.place3} for 1st / 2nd / 3rd`,
  ].join('\n');

/** Runs a points command and returns the text to reply with. */
export async function handlePointCommand(env, cfg, interaction, now = new Date()) {
  const db = env.DB;
  const callerId = interaction.member?.user?.id;
  if (!callerId || interaction.guild_id !== cfg.guildId) return 'Use this command inside the XGeN server.';
  const name = interaction.data.name;
  const opts = Object.fromEntries((interaction.data.options || []).map((o) => [o.name, o.value]));
  const isBot = (id) => Boolean(interaction.data.resolved?.users?.[id]?.bot);

  if (name === 'points') {
    const userId = opts.member || callerId;
    const rows = (
      await db
        .prepare('SELECT kind, SUM(points) AS total FROM point_events WHERE user_id = ? GROUP BY kind ORDER BY total DESC')
        .bind(userId)
        .all()
    ).results;
    const total = rows.reduce((s, r) => s + r.total, 0);
    const place = (await pointStandings(db)).findIndex((r) => r.user_id === userId) + 1;
    const who = userId === callerId ? 'You have' : `<@${userId}> has`;
    const lines = [`${who} **${n(total)} points**${place ? ` (#${place} in the server)` : ''}.`];
    for (const r of rows) lines.push(`• ${LABELS[r.kind] || r.kind}: ${n(r.total)}`);
    const { left } = await balance(db, userId);
    if (left !== total) lines.push(`🛒 Left to spend: **${n(left)}**`);
    const next = nextReward(total, await rewardRoleIds(db));
    if (next) lines.push('', next);
    const founding = cfg.foundingRoleId ? await foundingProgress(db, userId) : null;
    if (founding) {
      const done = founding.invites >= FOUNDING_INVITES;
      lines.push(
        '',
        done
          ? `⭐ <@&${cfg.foundingRoleId}>: earned!`
          : `⭐ <@&${cfg.foundingRoleId}>: ${founding.invites} of ${FOUNDING_INVITES} invites. An invite counts once they've stayed ${cfg.holdDays} days.`
      );
    }
    return [...lines, '', howToEarn(cfg), '', 'Type **/shop** to spend them.'].join('\n');
  }

  if (name === 'points-leaderboard') {
    const top = await pointStandings(db);
    if (!top.length) return 'Nobody has points yet.';
    const lines = top.slice(0, 10).map((r, i) => `${i + 1}. <@${r.user_id}> with ${n(r.total)}`);
    return ['🏆 **XGeN points leaderboard**', '', ...lines, '', 'Type **/points** to see yours and how to earn more.'].join('\n');
  }

  // Discord hides these from everyone else, but server settings can change that, so check again.
  if (!isStaff(interaction)) return 'Only staff can do that.';

  if (name === 'give-points') {
    if (isBot(opts.member)) return "Bots can't have points.";
    if (!Number.isInteger(opts.amount) || opts.amount === 0) return 'Pick an amount other than 0.';
    await award(
      db,
      [{ userId: opts.member, key: `staff:${interaction.id}`, kind: 'staff', points: opts.amount, note: opts.reason, by: callerId }],
      now.toISOString()
    );
    const verb = opts.amount > 0 ? 'gave' : 'took';
    const dir = opts.amount > 0 ? 'to' : 'from';
    return `<@${callerId}> ${verb} **${n(Math.abs(opts.amount))} points** ${dir} <@${opts.member}>: ${opts.reason}`;
  }

  const players = [...new Set(Object.keys(opts).filter((k) => /^player\d$/.test(k)).map((k) => opts[k]))].filter((id) => !isBot(id));
  if (!players.length) return 'Pick at least one player who is not a bot.';
  const events = tournamentEvents(opts.event, opts.result, players, callerId);
  const lines = [];
  for (const id of players) {
    let added = 0;
    for (const e of events.filter((x) => x.userId === id)) if (await award(db, [e], now.toISOString())) added += e.points;
    lines.push(added ? `• <@${id}>: +${n(added)}` : `• <@${id}>: already had points for this`);
  }
  const label = RESULTS.find((r) => r.value === opts.result)?.name || 'Played';
  return [`🏆 **${opts.event.trim()}** (${label})`, ...lines].join('\n');
}
