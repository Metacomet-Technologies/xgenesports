// Receives match results from NeatQueue (set up with /webhooks add in the queue channel).

import { readConfig } from './challenge.js';
import { award, matchEvents } from './points.js';
import { safeEqual } from './admin.js';

export async function handleNeatQueue(request, env, now = new Date()) {
  const cfg = readConfig(env);
  const token = request.headers.get('Authorization') || '';
  if (!cfg.neatQueueSecret || !safeEqual(token, cfg.neatQueueSecret)) return new Response('unauthorized', { status: 401 });

  const body = await request.text();
  let payload;
  try {
    payload = JSON.parse(body);
  } catch {
    return new Response('bad request', { status: 400 });
  }
  if (String(payload?.guild) !== cfg.guildId || payload.action !== 'MATCH_COMPLETED') return new Response('ignored');

  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body)));
  const hash = [...digest.slice(0, 12)].map((b) => b.toString(16).padStart(2, '0')).join('');
  const added = await award(env.DB, matchEvents(payload, hash, now), now.toISOString());
  console.log('neatqueue match', payload.queue, payload.match_number, 'awards', added);
  return new Response('ok');
}
