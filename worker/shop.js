// The points shop: a name color, and a custom role that staff approve.

import { DiscordApi } from './discord.js';
import { NAME_COLORS, REWARDS, placeRoles, rewardRoleIds } from './rewards.js';

export const PRICES = { 'name-color': 1000, 'custom-role': 5000 };

const STRING = 3;
const n = (x) => Number(x).toLocaleString('en-US');

export const SHOP_COMMANDS = [
  { name: 'shop', description: 'See what you can get with your XGeN points', type: 1 },
  {
    name: 'name-color',
    description: `Color your name: ${n(PRICES['name-color'])} points once, then switch colors for free`,
    type: 1,
    options: [
      {
        type: STRING,
        name: 'color',
        description: 'Your new name color',
        required: true,
        choices: [...NAME_COLORS.map((c) => ({ name: c.name, value: c.key })), { name: 'No color', value: 'none' }],
      },
    ],
  },
  {
    name: 'custom-role',
    description: `Ask for your own role: ${n(PRICES['custom-role'])} points, given back if staff say no`,
    type: 1,
    options: [
      { type: STRING, name: 'name', description: 'What the role is called', required: true, min_length: 2, max_length: 32 },
      { type: STRING, name: 'color', description: 'A hex color like #ff8800', max_length: 7 },
    ],
  },
];

/** What a member has earned in total, and what they still have to spend. */
export async function balance(db, userId) {
  const row = await db
    .prepare(
      `SELECT (SELECT COALESCE(SUM(points), 0) FROM point_events WHERE user_id = ?) AS earned,
              (SELECT COALESCE(SUM(price), 0) FROM shop_purchases WHERE user_id = ? AND status != 'declined') AS spent`
    )
    .bind(userId, userId)
    .first();
  return { earned: row.earned, left: Math.max(0, row.earned - row.spent) };
}

const purchaseOf = (db, userId, item) =>
  db.prepare("SELECT * FROM shop_purchases WHERE user_id = ? AND item = ? AND status != 'declined'").bind(userId, item).first();

/** Charge for an item in one step, so two requests at once can't overspend. Returns true if it was bought. */
async function buy(db, userId, item, status, detail, nowIso) {
  const res = await db
    .prepare(
      `INSERT OR IGNORE INTO shop_purchases (user_id, item, price, status, detail, created_at)
       SELECT ?, ?, ?, ?, ?, ?
       WHERE (SELECT COALESCE(SUM(points), 0) FROM point_events WHERE user_id = ?)
           - (SELECT COALESCE(SUM(price), 0) FROM shop_purchases WHERE user_id = ? AND status != 'declined') >= ?`
    )
    .bind(userId, item, PRICES[item], status, detail, nowIso, userId, userId, PRICES[item])
    .run();
  return Boolean(res.meta?.changes);
}

const undo = (db, userId, item) =>
  db.prepare("DELETE FROM shop_purchases WHERE user_id = ? AND item = ? AND status IN ('pending', 'done')").bind(userId, item).run();

const tooFew = async (db, userId, item) =>
  `That costs **${n(PRICES[item])} points** and you have **${n((await balance(db, userId)).left)}** to spend. Type **/points** to see how to earn more.`;

/** The next automatic role for a total, as a line of text. */
export function nextReward(total, ids) {
  const next = REWARDS.find((r) => total < r.points);
  if (!next) return null;
  const role = ids[next.key] ? `<@&${ids[next.key]}>` : `**${next.name}**`;
  return `🎖️ Next role: ${role} at ${n(next.points)} points (${n(next.points - total)} to go)`;
}

export const cleanRoleName = (name) => String(name || '').normalize('NFKC').replace(/[\p{C}\s]+/gu, ' ').trim();

export function parseColor(text) {
  if (!text) return 0;
  const hex = /^#?([0-9a-f]{6})$/i.exec(text.trim());
  // Discord treats pure black as "no color".
  return hex ? parseInt(hex[1], 16) || 0x010101 : null;
}

async function setNameColor(db, api, cfg, interaction, userId, color, now) {
  const ids = await rewardRoleIds(db);
  const roleId = color === 'none' ? null : ids[`color:${color}`];
  if (color !== 'none' && !roleId) return 'Name colors are still being set up. Please try again in a few minutes.';
  if (roleId && !((await api.listRoles(cfg.guildId)) || []).some((r) => r.id === roleId)) {
    return "That color isn't available right now. Please pick another one.";
  }

  let bought = false;
  if (!(await purchaseOf(db, userId, 'name-color'))) {
    if (color === 'none') return "You don't have a name color yet.";
    bought = await buy(db, userId, 'name-color', 'done', null, now.toISOString());
    if (!bought && !(await purchaseOf(db, userId, 'name-color'))) return tooFew(db, userId, 'name-color');
  }
  try {
    if (roleId) await api.addRole(cfg.guildId, userId, roleId, 'Name color from the points shop');
  } catch (err) {
    if (bought) await undo(db, userId, 'name-color');
    throw err;
  }
  await db.prepare("UPDATE shop_purchases SET role_id = ? WHERE user_id = ? AND item = 'name-color'").bind(roleId, userId).run();
  const colorRoles = new Set(NAME_COLORS.map((c) => ids[`color:${c.key}`]));
  for (const id of interaction.member.roles || []) {
    if (colorRoles.has(id) && id !== roleId) await api.removeRole(cfg.guildId, userId, id, 'Changed name color');
  }
  if (!roleId) return 'Your name color is off. You can turn one back on for free with **/name-color**.';
  const paid = bought ? ` That cost ${n(PRICES['name-color'])} points, and you have ${n((await balance(db, userId)).left)} left.` : '';
  return `🎨 Your name color is now <@&${roleId}>.${paid} Switching colors is free from here on.`;
}

async function requestCustomRole(db, api, cfg, userId, opts, now) {
  if (!cfg.requestsChannelId) return 'Custom roles are not set up yet. Please ask staff.';
  const have = await purchaseOf(db, userId, 'custom-role');
  if (have?.status === 'done') return 'You already have a custom role. To change it, please ask staff.';
  if (have) return 'Staff are still looking at your last request.';

  const name = cleanRoleName(opts.name);
  if (name.length < 2 || name.length > 32) return 'Pick a name from 2 to 32 characters long.';
  const color = parseColor(opts.color);
  if (color === null) return "That color didn't work. Use a hex color like **#ff8800**, or leave it out.";
  const roles = (await api.listRoles(cfg.guildId)) || [];
  if (roles.some((r) => cleanRoleName(r.name).toLowerCase() === name.toLowerCase())) {
    return 'There is already a role with that name. Please pick another one.';
  }

  if (!(await buy(db, userId, 'custom-role', 'pending', JSON.stringify({ name, color }), now.toISOString()))) {
    return tooFew(db, userId, 'custom-role');
  }
  try {
    const { id } = await purchaseOf(db, userId, 'custom-role');
    const button = (action, style, label) => ({ type: 2, style, label, custom_id: `custom-role:${action}:${id}` });
    const sent = await api.sendMessage(cfg.requestsChannelId, requestText(userId, { name, color }), [], [
      { type: 1, components: [button('approve', 3, 'Approve'), button('decline', 4, 'Decline')] },
    ]);
    if (!sent) throw new Error('The role requests channel was not found');
  } catch (err) {
    await undo(db, userId, 'custom-role');
    throw err;
  }
  return `✅ Staff will look at your role **${escapeText(name)}**. ${n(PRICES['custom-role'])} points are set aside, and you get them back if they say no.`;
}

const escapeText = (s) => s.replace(/([\\*_~`|<>@#:[\]()])/g, '\\$1');

const requestText = (userId, { name, color }) =>
  `🎖️ <@${userId}> wants a custom role: **${escapeText(name)}**${color ? ` in #${color.toString(16).padStart(6, '0')}` : ' with no color'}`;

/** Runs a shop command and returns the text to reply with. */
export async function handleShopCommand(env, cfg, interaction, now = new Date()) {
  const db = env.DB;
  const userId = interaction.member?.user?.id;
  if (!userId || interaction.guild_id !== cfg.guildId) return 'Use this command inside the XGeN server.';
  const api = new DiscordApi(cfg.botToken);
  const opts = Object.fromEntries((interaction.data.options || []).map((o) => [o.name, o.value]));

  if (interaction.data.name === 'name-color') return setNameColor(db, api, cfg, interaction, userId, opts.color, now);
  if (interaction.data.name === 'custom-role') return requestCustomRole(db, api, cfg, userId, opts, now);

  const { earned, left } = await balance(db, userId);
  const ids = await rewardRoleIds(db);
  const color = await purchaseOf(db, userId, 'name-color');
  const custom = await purchaseOf(db, userId, 'custom-role');
  const customNote = !custom ? '' : custom.status === 'done' ? ' (you have this)' : ' (waiting for staff)';
  return [
    '🛒 **XGeN points shop**',
    `You have **${n(left)} points** to spend.`,
    '',
    `• **Name color**: ${n(PRICES['name-color'])}${color ? ' (you have this)' : ''}. Type **/name-color**. Switching later is free.`,
    `• **Your own custom role**: ${n(PRICES['custom-role'])}${customNote}. Type **/custom-role**. Staff check each one.`,
    '',
    '**Roles you get automatically**',
    ...REWARDS.map((r) => `• ${ids[r.key] ? `<@&${ids[r.key]}>` : r.name}: ${n(r.points)} earned${earned >= r.points ? ' ✅' : ''}`),
    '',
    'Spending never lowers your role or your leaderboard place.',
  ].join('\n');
}

export const isShopButton = (interaction) => /^custom-role:(approve|decline):\d+$/.test(interaction.data?.custom_id || '');

/** A staff member pressed Approve or Decline. Returns the text to replace the request with, or null to leave it. */
export async function decideCustomRole(env, cfg, interaction, now = new Date()) {
  const db = env.DB;
  const api = new DiscordApi(cfg.botToken);
  const [, action, id] = interaction.data.custom_id.split(':');
  const staffId = interaction.member.user.id;
  const nowIso = now.toISOString();
  const row = await db.prepare("SELECT * FROM shop_purchases WHERE id = ? AND item = 'custom-role'").bind(id).first();
  if (!row) return 'This request is gone.';
  const request = JSON.parse(row.detail);
  const text = requestText(row.user_id, request);

  if (action === 'decline') {
    const res = await db
      .prepare("UPDATE shop_purchases SET status = 'declined', decided_by = ?, decided_at = ? WHERE id = ? AND status = 'pending'")
      .bind(staffId, nowIso, id)
      .run();
    if (!res.meta?.changes) return null;
    await notify(api, row.user_id, `Staff said no to your custom role **${escapeText(request.name)}**. Your ${n(row.price)} points are back.`);
    return `${text}\n❌ Declined by <@${staffId}>. The points were given back.`;
  }

  // Claim it first so two clicks can't make two roles. A claim left behind by a crash expires.
  const stale = new Date(now - 5 * 60 * 1000).toISOString();
  const claim = await db
    .prepare(
      `UPDATE shop_purchases SET status = 'approving', decided_by = ?, decided_at = ?
       WHERE id = ? AND (status = 'pending' OR (status = 'approving' AND decided_at < ?))`
    )
    .bind(staffId, nowIso, id, stale)
    .run();
  if (!claim.meta?.changes) return null;
  let role;
  try {
    role = await api.createRole(cfg.guildId, { name: request.name, color: request.color, hoist: false }, `Custom role for ${row.user_id}`);
  } catch (err) {
    await db.prepare("UPDATE shop_purchases SET status = 'pending' WHERE id = ?").bind(id).run();
    throw err;
  }
  await db.prepare("UPDATE shop_purchases SET status = 'done', role_id = ? WHERE id = ?").bind(role.id, id).run();
  // The role exists and is theirs now. If either of these fails, the every-minute job still gives it to them.
  for (const step of [
    () => placeRoles(db, api, cfg),
    () => api.addRole(cfg.guildId, row.user_id, role.id, 'Custom role from the points shop'),
  ]) {
    await step().catch((err) => console.error('custom role follow-up failed', err));
  }
  await notify(api, row.user_id, `🎖️ Staff approved your custom role **${escapeText(request.name)}** in XGeN eSports. Enjoy!`);
  return `${text}\n✅ Approved by <@${staffId}>.`;
}

/** Tell the member by DM. Some people have DMs off, and that's fine. */
async function notify(api, userId, text) {
  try {
    await api.sendDirectMessage(userId, text);
  } catch (err) {
    console.log('Could not DM a member about their role', String(err).slice(0, 120));
  }
}
