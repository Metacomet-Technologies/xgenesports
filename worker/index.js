// XGeN website Worker. Static pages are served straight from the assets;
// this script handles the invite challenge, server points and the every-minute sync.

import { sync } from './sync.js';
import { leaderboard } from './leaderboard.js';
import { handleInteraction } from './interactions.js';
import { handleAdmin } from './admin.js';
import { handleNeatQueue } from './neatqueue.js';

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (url.pathname === '/api/invite-challenge' && request.method === 'GET') {
      try {
        return new Response(JSON.stringify(await leaderboard(env)), {
          headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=30' },
        });
      } catch (err) {
        console.error('leaderboard failed', err);
        return new Response(JSON.stringify({ error: 'leaderboard unavailable' }), {
          status: 503,
          headers: { 'Content-Type': 'application/json' },
        });
      }
    }

    if (url.pathname === '/api/discord/interactions' && request.method === 'POST') {
      return handleInteraction(request, env, ctx);
    }

    if (url.pathname === '/api/neatqueue' && request.method === 'POST') return handleNeatQueue(request, env);

    if (url.pathname.startsWith('/api/admin/')) return handleAdmin(request, env, url);

    return env.ASSETS.fetch(request);
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(
      sync(env).then(
        (result) => console.log('invite challenge sync', JSON.stringify(result)),
        (err) => console.error('invite challenge sync failed', err)
      )
    );
  },
};
