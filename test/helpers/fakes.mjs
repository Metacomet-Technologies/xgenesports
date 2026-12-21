// A fake Discord API, and in-memory SQLite standing in for Cloudflare D1.
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

export function fakeD1() {
  const db = new DatabaseSync(':memory:');
  const dir = new URL('../../migrations/', import.meta.url);
  for (const f of readdirSync(dir).sort()) db.exec(readFileSync(new URL(f, dir), 'utf8'));
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    first: async () => db.prepare(sql).get(...args) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...args).changes) } }),
  });
  return {
    raw: db,
    prepare: (sql) => stmt(sql),
    batch: async (stmts) => {
      db.exec('BEGIN');
      try {
        const out = [];
        for (const s of stmts) out.push(await s.run());
        db.exec('COMMIT');
        return out;
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    },
  };
}

const OLD = '175928847299117063'; // an account from 2016
export const oldId = (n) => String(BigInt(OLD) + BigInt(n));
export const member = (id, extra = {}) => ({
  user: { id, username: `user${id.slice(-3)}`, global_name: `Player ${id.slice(-3)}`, avatar: null },
  joined_at: new Date().toISOString(),
  roles: [],
  pending: false,
  ...extra,
});

export function fakeDiscord() {
  const state = { members: [], invites: [], sent: [], commandPuts: 0, roles: [], messages: [], appFlags: 1 << 19, replies: [], rolePuts: [] };
  globalThis.fetch = async (url, opts = {}) => {
    const u = new URL(url);
    const ok = (data) => new Response(JSON.stringify(data), { status: 200 });
    if (u.pathname.endsWith('/members')) {
      const after = u.searchParams.get('after') || '0';
      return ok(state.members.filter((m) => BigInt(m.user.id) > BigInt(after)));
    }
    if (u.pathname.endsWith('/invites') && (opts.method || 'GET') === 'GET') return ok(state.invites);
    if (u.pathname.endsWith('/commands') && opts.method === 'PUT') {
      state.commandPuts++;
      return ok(JSON.parse(opts.body));
    }
    if (u.pathname.endsWith('/messages') && opts.method === 'POST') {
      state.sent.push(JSON.parse(opts.body));
      return ok({ id: '1' });
    }
    const put = u.pathname.match(/\/members\/(\d+)\/roles\/(\d+)$/);
    if (put && opts.method === 'PUT') {
      state.rolePuts.push(put[1]);
      state.members.find((m) => m.user.id === put[1]).roles.push(put[2]);
      return new Response(null, { status: 204 });
    }
    if (u.pathname.endsWith('/roles')) return ok(state.roles);
    if (u.pathname.endsWith('/applications/@me')) return ok({ flags: state.appFlags });
    if (u.pathname.endsWith('/messages') && (opts.method || 'GET') === 'GET') {
      // Like Discord: newest first; without message content access the contents are blank.
      const after = BigInt(u.searchParams.get('after') || 0);
      const list = state.messages
        .filter((m) => BigInt(m.id) > after)
        .sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? 1 : -1));
      return ok(state.appFlags ? list : list.map((m) => ({ ...m, content: '', attachments: [], embeds: [] })));
    }
    if (u.pathname.endsWith('/messages/@original')) {
      state.replies.push(JSON.parse(opts.body).content);
      return ok({});
    }
    return new Response('not found', { status: 404 });
  };
  return state;
}
