// Roles members get automatically for points they've earned, and the shop's name color roles.
// The bot creates these roles once and gives them out. It never takes a reward role away.

import { getMeta, setMeta } from './meta.js';

export const REWARDS = [
  { key: 'regular', name: 'Regular', points: 1000, color: 0, hoist: false },
  { key: 'veteran', name: 'Veteran', points: 2500, color: 0x1abc9c, hoist: false },
  { key: 'allstar', name: 'All-Star', points: 5000, color: 0xe67e22, hoist: true },
  { key: 'legend', name: 'Legend', points: 10000, color: 0xf1c40f, hoist: true },
];

export const NAME_COLORS = [
  { key: 'red', name: 'Red', color: 0xe74c3c },
  { key: 'orange', name: 'Orange', color: 0xff8c1a },
  { key: 'yellow', name: 'Yellow', color: 0xffd93d },
  { key: 'green', name: 'Green', color: 0x2ecc71 },
  { key: 'cyan', name: 'Cyan', color: 0x22d3ee },
  { key: 'blue', name: 'Blue', color: 0x3b82f6 },
  { key: 'purple', name: 'Purple', color: 0xa855f7 },
  { key: 'pink', name: 'Pink', color: 0xff6ec7 },
];

const ROLE_SPECS = [
  ...REWARDS,
  ...NAME_COLORS.map((c) => ({ key: `color:${c.key}`, name: `${c.name} Name`, color: c.color, hoist: false })),
];

// Keep one run well inside Cloudflare's limits; the rest wait for the next minute.
const CREATE_PER_RUN = 4;
const GRANTS_PER_RUN = 15;

/** Role IDs by key ('regular', 'color:red', ...). A key is missing until its role has been created. */
export async function rewardRoleIds(db) {
  return JSON.parse((await getMeta(db, 'reward_roles')) || '{}');
}

/** New positions that put topIds, in order, right below the bot's own role. Empty if nothing has to move. */
export function rolePositions(roles, botRole, topIds) {
  const below = roles
    .filter((r) => r.position > 0 && r.position < botRole.position)
    .sort((a, b) => b.position - a.position || (BigInt(a.id) < BigInt(b.id) ? -1 : 1));
  const ids = new Set(below.map((r) => r.id));
  const top = topIds.filter((id) => ids.has(id));
  const order = [...top, ...below.map((r) => r.id).filter((id) => !top.includes(id))];
  if (order.every((id, i) => below[i].id === id)) return [];

  // The bot can only use positions below its own, and new roles all start out sharing position 1, so
  // there can be more roles than positions. Roles that share one are listed oldest (lowest ID) first,
  // so neighbors already in that order can share.
  const share = order.length >= botRole.position;
  const positions = [];
  let position = 1;
  for (let i = order.length - 1; i >= 0; i--) {
    const next = order[i + 1];
    if (next && !(share && BigInt(order[i]) < BigInt(next))) position++;
    positions.unshift({ id: order[i], position });
  }
  if (position >= botRole.position) throw new Error('Not enough room below the bot to put its roles in order');
  return positions;
}

/** Discord shows the color of a member's highest colored role, so what they paid for goes on top. */
export async function placeRoles(db, api, cfg) {
  const roles = await api.listRoles(cfg.guildId);
  const botRole = roles.find((r) => r.tags?.bot_id === cfg.applicationId);
  if (!botRole) throw new Error("Could not find the bot's own role");
  const ids = await rewardRoleIds(db);
  const custom = (
    await db.prepare("SELECT role_id FROM shop_purchases WHERE item = 'custom-role' AND status = 'done' AND role_id IS NOT NULL").all()
  ).results.map((r) => r.role_id);
  const top = [
    ...custom,
    ...NAME_COLORS.map((c) => ids[`color:${c.key}`]),
    cfg.foundingRoleId,
    ...REWARDS.map((r) => ids[r.key]).reverse(),
  ].filter(Boolean);
  const positions = rolePositions(roles, botRole, top);
  if (positions.length) await api.setRolePositions(cfg.guildId, positions);
}

/** Create the roles the first time. A role staff delete later stays deleted. */
async function setUpRoles(db, api, cfg) {
  const ids = await rewardRoleIds(db);
  const missing = ROLE_SPECS.filter((s) => !ids[s.key]);
  for (const s of missing.slice(0, CREATE_PER_RUN)) {
    const role = await api.createRole(cfg.guildId, { name: s.name, color: s.color, hoist: s.hoist }, 'Points rewards and shop');
    ids[s.key] = role.id;
    // Saved one at a time, so a failure partway can't create the same role twice.
    await setMeta(db, 'reward_roles', JSON.stringify(ids)).run();
  }
  if (missing.length <= CREATE_PER_RUN && (await getMeta(db, 'reward_roles_placed')) === null) {
    try {
      await placeRoles(db, api, cfg);
      await setMeta(db, 'reward_roles_placed', '1').run();
    } catch (err) {
      // Members can still get their roles; the order is tried again next minute.
      console.error('Could not put the reward roles in order', String(err));
      await setMeta(db, 'reward_roles_error', String(err).slice(0, 300)).run();
    }
  }
  return ids;
}

/** Runs every minute: give members the reward roles they've reached, and put back shop roles after a rejoin. */
export async function syncRewards(db, api, cfg, members) {
  const ids = await setUpRoles(db, api, cfg);
  const existing = new Set(((await api.listRoles(cfg.guildId)) || []).map((r) => r.id));
  const totals = (
    await db
      .prepare('SELECT user_id, SUM(points) AS total FROM point_events GROUP BY user_id HAVING total >= ?')
      .bind(REWARDS[0].points)
      .all()
  ).results;
  const owned = (
    await db.prepare("SELECT user_id, role_id FROM shop_purchases WHERE status = 'done' AND role_id IS NOT NULL").all()
  ).results;

  const wanted = [
    ...totals.flatMap((t) =>
      REWARDS.filter((r) => t.total >= r.points).map((r) => [t.user_id, ids[r.key], `Earned ${r.points} points`])
    ),
    ...owned.map((o) => [o.user_id, o.role_id, 'Bought in the points shop']),
  ];
  const byId = new Map(members.filter((m) => !m.user.bot).map((m) => [m.user.id, m]));
  const todo = wanted.filter(([userId, roleId]) => {
    const member = byId.get(userId);
    return member && existing.has(roleId) && !(member.roles || []).includes(roleId);
  });
  let given = 0;
  for (const [userId, roleId, reason] of todo.slice(0, GRANTS_PER_RUN)) {
    try {
      await api.addRole(cfg.guildId, userId, roleId, reason);
      given++;
    } catch (err) {
      console.error('Could not give a role', userId, roleId, err);
    }
  }
  return given;
}
