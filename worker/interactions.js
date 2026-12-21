// Discord slash command endpoint for the XGeN bot.

import { DiscordApi } from './discord.js';
import { readConfig, rankWeek, weekId } from './challenge.js';
import { POINT_COMMANDS, handlePointCommand, isPublicReply } from './point-commands.js';

const hex = (s) => new Uint8Array((s.match(/.{1,2}/g) || []).map((b) => parseInt(b, 16)));

export async function verifyDiscordRequest(request, publicKey) {
  const signature = request.headers.get('X-Signature-Ed25519');
  const timestamp = request.headers.get('X-Signature-Timestamp');
  const body = await request.text();
  if (!signature || !timestamp || !publicKey) return { ok: false, body };
  try {
    const key = await crypto.subtle.importKey('raw', hex(publicKey), { name: 'Ed25519' }, false, ['verify']);
    const ok = await crypto.subtle.verify('Ed25519', key, hex(signature), new TextEncoder().encode(timestamp + body));
    return { ok, body };
  } catch {
    return { ok: false, body };
  }
}

export const COMMANDS = [
  {
    name: 'challenge',
    description: 'Get your personal invite link and see where you stand in the weekly invite challenge',
    type: 1,
  },
  ...POINT_COMMANDS,
];

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });

export async function handleInteraction(request, env, ctx) {
  const cfg = readConfig(env);
  const { ok, body } = await verifyDiscordRequest(request, cfg.publicKey);
  if (!ok) return new Response('invalid request signature', { status: 401 });
  const interaction = JSON.parse(body);

  if (interaction.type === 1) return json({ type: 1 }); // PING

  if (interaction.type === 2 && interaction.data?.name === 'challenge') {
    // Answer right away (only the member sees it), then fill in the details.
    ctx.waitUntil(
      challengeReply(env, cfg, interaction).catch(async (err) => {
        console.error('challenge command failed', err);
        await editReply(cfg, interaction, 'Sorry, something went wrong getting your link. Please try again in a minute.');
      })
    );
    return json({ type: 5, data: { flags: 64 } });
  }

  const name = interaction.data?.name;
  if (interaction.type === 2 && POINT_COMMANDS.some((c) => c.name === name)) {
    ctx.waitUntil(
      handlePointCommand(env, cfg, interaction)
        .catch((err) => {
          console.error(`${name} command failed`, err);
          return 'Sorry, something went wrong. Please try again in a minute.';
        })
        .then((content) => editReply(cfg, interaction, content))
    );
    return json({ type: 5, data: isPublicReply(interaction) ? {} : { flags: 64 } });
  }
  return json({ type: 4, data: { content: 'Unknown command.', flags: 64 } });
}

async function editReply(cfg, interaction, content) {
  await fetch(`https://discord.com/api/v10/webhooks/${cfg.applicationId}/${interaction.token}/messages/@original`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content, allowed_mentions: { parse: [] } }),
  });
}

async function challengeReply(env, cfg, interaction) {
  const userId = interaction.member?.user?.id;
  if (!userId || interaction.guild_id !== cfg.guildId) {
    return editReply(cfg, interaction, 'Use this command inside the XGeN server.');
  }
  const db = env.DB;
  const api = new DiscordApi(cfg.botToken);

  let code = null;
  const existing = (
    await db.prepare('SELECT code FROM personal_invites WHERE user_id = ? ORDER BY created_at DESC').bind(userId).all()
  ).results;
  for (const row of existing) {
    if (await api.getInvite(row.code)) {
      code = row.code;
      break;
    }
  }
  if (!code) {
    if (!cfg.inviteChannelId) return editReply(cfg, interaction, 'Invite links are not set up yet. Please ask staff.');
    const invite = await api.createInvite(cfg.inviteChannelId, `Invite challenge link for ${userId}`);
    code = invite.code;
    await db
      .prepare('INSERT INTO personal_invites (code, user_id, created_at) VALUES (?, ?, ?)')
      .bind(code, userId, new Date().toISOString())
      .run();
  }

  const week = weekId(new Date(), cfg.timeZone);
  const rows = (
    await db
      .prepare("SELECT inviter_id, qualified_at FROM invite_joins WHERE status = 'qualified' AND week_id = ?")
      .bind(week)
      .all()
  ).results;
  const standings = rankWeek(rows);
  const idx = standings.findIndex((e) => e.user_id === userId);
  const mine = idx >= 0 ? standings[idx].count : 0;
  const pending = (
    await db
      .prepare("SELECT COUNT(*) AS n FROM invite_joins WHERE status = 'pending' AND inviter_id = ?")
      .bind(userId)
      .first()
  ).n;

  const lines = [
    `🔗 Your invite link: https://discord.gg/${code}`,
    `Share it, and everyone who joins with it is tracked for you. Invites made with Discord's own Invite People button count too.`,
    '',
    `This week: **${mine}** counted${idx >= 0 ? ` (#${idx + 1} on the leaderboard)` : ''}, **${pending}** still in their ${cfg.holdDays}-day hold.`,
    `Top inviter each week wins a ${cfg.prizeText}. Rules and live leaderboard: ${cfg.siteUrl}/invite-challenge`,
  ];
  return editReply(cfg, interaction, lines.join('\n'));
}
