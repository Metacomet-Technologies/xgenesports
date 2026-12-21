// Staff-only endpoints, protected by the ADMIN_TOKEN secret.
// Send it as:  Authorization: Bearer <ADMIN_TOKEN>

import { DiscordApi } from './discord.js';
import { readConfig, announcementText, previousWeekId, weekId, rankWeek } from './challenge.js';
import { COMMANDS } from './interactions.js';
import { sync } from './sync.js';

const json = (data, status = 200) =>
  new Response(JSON.stringify(data, null, 2), { status, headers: { 'Content-Type': 'application/json' } });

export function safeEqual(a, b) {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] || 0) ^ (y[i] || 0);
  return diff === 0;
}

export async function handleAdmin(request, env, url) {
  const cfg = readConfig(env);
  const auth = request.headers.get('Authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  if (!cfg.adminToken || !token || !safeEqual(token, cfg.adminToken)) return json({ error: 'unauthorized' }, 401);
  const db = env.DB;
  const path = url.pathname.replace(/^\/api\/admin/, '');

  // List joins, e.g. ?status=unattributed to see the ones staff need to assign.
  if (request.method === 'GET' && path === '/joins') {
    const status = url.searchParams.get('status');
    const stmt = status
      ? db.prepare('SELECT * FROM invite_joins WHERE status = ? ORDER BY joined_at DESC LIMIT 200').bind(status)
      : db.prepare('SELECT * FROM invite_joins ORDER BY joined_at DESC LIMIT 200');
    return json((await stmt.all()).results);
  }

  // Assign a join to an inviter, or void one that looks fake.
  // Body: {"action":"assign","inviter_id":"123"} or {"action":"void","reason":"alt account"}
  const m = path.match(/^\/joins\/(\d+)$/);
  if (request.method === 'POST' && m) {
    const body = await request.json().catch(() => ({}));
    const now = new Date().toISOString();
    let res;
    if (body.action === 'assign' && /^\d+$/.test(body.inviter_id || '')) {
      res = await db
        .prepare(
          "UPDATE invite_joins SET inviter_id = ?, status = 'pending', reason = 'assigned by staff', qualified_at = NULL, week_id = NULL, updated_at = ? WHERE id = ? AND status IN ('unattributed', 'pending', 'voided')"
        )
        .bind(body.inviter_id, now, m[1])
        .run();
    } else if (body.action === 'void') {
      res = await db
        .prepare("UPDATE invite_joins SET status = 'voided', reason = ?, updated_at = ? WHERE id = ?")
        .bind(String(body.reason || 'voided by staff').slice(0, 200), now, m[1])
        .run();
    } else {
      return json({ error: 'action must be "assign" (with inviter_id) or "void"' }, 400);
    }
    return json({ updated: res.meta?.changes || 0 });
  }

  // Register the /challenge slash command in the server (run once after setup).
  if (request.method === 'POST' && path === '/register-commands') {
    const api = new DiscordApi(cfg.botToken);
    return json(await api.registerGuildCommands(cfg.applicationId, cfg.guildId, COMMANDS));
  }

  // Run a sync now instead of waiting for the next minute.
  if (request.method === 'POST' && path === '/sync') return json(await sync(env));

  // Preview the weekly Discord message without posting it.
  // ?week=current shows this week so far; default is last week's final results.
  if (request.method === 'GET' && path === '/announcement-preview') {
    const current = weekId(new Date(), cfg.timeZone);
    const wanted = url.searchParams.get('week') === 'current' ? current : previousWeekId(current);
    const saved = await db.prepare('SELECT standings FROM weekly_results WHERE week_id = ?').bind(wanted).first();
    const standings = saved
      ? JSON.parse(saved.standings)
      : rankWeek(
          (
            await db
              .prepare("SELECT inviter_id, qualified_at FROM invite_joins WHERE status = 'qualified' AND week_id = ?")
              .bind(wanted)
              .all()
          ).results
        );
    return new Response(announcementText(wanted, standings, cfg), { headers: { 'Content-Type': 'text/plain' } });
  }

  return json({ error: 'not found' }, 404);
}
