// Pure logic for the XGeN Weekly Invite Challenge. No I/O here, so it can be unit tested.

const DISCORD_EPOCH = 1420070400000n;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Read settings from the Worker environment, with defaults. */
export function readConfig(env = {}) {
  const list = (v) =>
    String(v || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  const int = (v, d) => {
    const n = parseInt(v, 10);
    return Number.isFinite(n) ? n : d;
  };
  return {
    guildId: env.GUILD_ID || '',
    botToken: env.DISCORD_BOT_TOKEN || '',
    applicationId: env.DISCORD_APPLICATION_ID || '',
    publicKey: env.DISCORD_PUBLIC_KEY || '',
    adminToken: env.ADMIN_TOKEN || '',
    inviteChannelId: env.INVITE_CHANNEL_ID || '',
    announceChannelId: env.ANNOUNCE_CHANNEL_ID || '',
    verifiedRoleId: env.VERIFIED_ROLE_ID || '',
    excludedCodes: new Set(list(env.EXCLUDED_INVITE_CODES)),
    excludedInviters: new Set(list(env.EXCLUDED_INVITER_IDS)),
    holdDays: int(env.HOLD_DAYS, 7),
    verifyGraceDays: int(env.VERIFY_GRACE_DAYS, 7),
    minAccountAgeDays: int(env.MIN_ACCOUNT_AGE_DAYS, 14),
    announceHour: int(env.ANNOUNCE_HOUR, 12),
    clipsChannelId: env.CLIPS_CHANNEL_ID || '',
    foundingRoleId: env.FOUNDING_ROLE_ID || '',
    requestsChannelId: env.ROLE_REQUESTS_CHANNEL_ID || '',
    tournamentsChannelId: env.TOURNAMENTS_CHANNEL_ID || '',
    tournamentReminderChannelId: env.TOURNAMENT_REMINDER_CHANNEL_ID || '',
    tournamentName: env.TOURNAMENT_NAME || '',
    tournamentDays: list(env.TOURNAMENT_DAYS),
    tournamentHour: int(env.TOURNAMENT_HOUR, 19),
    neatQueueSecret: env.NEATQUEUE_SECRET || '',
    timeZone: env.TIME_ZONE || 'America/New_York',
    prizeText: env.PRIZE_TEXT || '$10 gift card',
    siteUrl: (env.SITE_URL || 'https://xgenesports.com').replace(/\/+$/, ''),
  };
}

/** True when the bot has what it needs to sync with Discord. */
export function isConfigured(cfg) {
  return Boolean(cfg.guildId && cfg.botToken);
}

/** When a Discord account was created, from its snowflake ID. */
export function snowflakeTime(id) {
  return new Date(Number((BigInt(id) >> 22n) + DISCORD_EPOCH));
}

export function zonedParts(date, timeZone) {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
    hour: '2-digit',
    hourCycle: 'h23',
  });
  const out = {};
  for (const p of fmt.formatToParts(date)) out[p.type] = p.value;
  return {
    year: Number(out.year),
    month: Number(out.month),
    day: Number(out.day),
    hour: Number(out.hour),
    weekday: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(out.weekday),
  };
}

const isoDate = (ms) => new Date(ms).toISOString().slice(0, 10);

/** The local calendar date (YYYY-MM-DD) in the given time zone. */
export function localDateId(date, timeZone = 'America/New_York') {
  const p = zonedParts(date, timeZone);
  return isoDate(Date.UTC(p.year, p.month - 1, p.day));
}

/**
 * The challenge week a moment falls in: the Monday (local date, YYYY-MM-DD)
 * that starts that Monday-to-Sunday week in the challenge time zone.
 */
export function weekId(date, timeZone = 'America/New_York') {
  const p = zonedParts(date, timeZone);
  const localMidnight = Date.UTC(p.year, p.month - 1, p.day);
  return isoDate(localMidnight - p.weekday * DAY_MS);
}

export function previousWeekId(id) {
  return isoDate(Date.parse(`${id}T00:00:00Z`) - 7 * DAY_MS);
}

/** "Dec 14 – Dec 20" style label for a week ID. */
export function weekLabel(id) {
  const start = Date.parse(`${id}T00:00:00Z`);
  const end = start + 6 * DAY_MS;
  const f = (ms) =>
    new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  return `${f(start)} – ${f(end)}`;
}

/** True on Monday before the announcement hour, when last week's post should wait. */
export function beforeAnnouncementTime(date, cfg) {
  const p = zonedParts(date, cfg.timeZone);
  return p.weekday === 0 && p.hour < cfg.announceHour;
}

/**
 * Compare the last invite snapshot with the current invite list and work out
 * how many times each invite was used since the last sync.
 *
 * prev:  { [code]: { uses, max_uses, inviter_id } }
 * invites: Discord invite objects
 */
export function inviteDeltas(prev, invites) {
  const out = [];
  const seen = new Set();
  for (const inv of invites) {
    seen.add(inv.code);
    const before = prev[inv.code];
    const delta = before ? Math.max(0, inv.uses - before.uses) : inv.uses;
    out.push({
      code: inv.code,
      delta,
      inviterId: inv.inviter?.id || null,
      inviterIsBot: Boolean(inv.inviter?.bot),
    });
  }
  // An invite with a use limit disappears the moment its last use is taken.
  for (const [code, before] of Object.entries(prev)) {
    if (seen.has(code)) continue;
    const delta =
      before.max_uses > 0 && before.uses + 1 >= before.max_uses ? before.max_uses - before.uses : 0;
    out.push({ code, delta, inviterId: before.inviter_id || null, inviterIsBot: false, vanished: true });
  }
  return out;
}

/** Turn the current invite list into the snapshot we keep for next time. */
export function snapshotOf(invites) {
  const snap = {};
  for (const inv of invites) {
    snap[inv.code] = { uses: inv.uses, max_uses: inv.max_uses || 0, inviter_id: inv.inviter?.id || null };
  }
  return snap;
}

/**
 * Who should get credit for an invite code.
 * Returns { ownerId } or { excluded: reason } or { ownerId: null }.
 */
export function resolveOwner(delta, personal, cfg) {
  if (cfg.excludedCodes.has(delta.code)) return { excluded: 'invite link is excluded from the challenge' };
  const ownerId = personal[delta.code] || (delta.inviterIsBot ? null : delta.inviterId);
  if (!ownerId) return { ownerId: null };
  if (cfg.excludedInviters.has(ownerId)) return { excluded: 'inviter is excluded from the challenge' };
  return { ownerId };
}

/**
 * Match people who arrived since the last sync to the invites that were used.
 * Discord does not say which invite a member used, so we only give credit when
 * the match is certain; anything else is left for staff to sort out.
 *
 * arrivals: [{ id, joinedAt }] (new members and rejoiners, bots removed)
 * deltas:   output of inviteDeltas
 * returns:  [{ id, code, ownerId, excluded, reason }]
 */
export function attribute(arrivals, deltas, personal, cfg) {
  if (arrivals.length === 0) return [];
  const used = deltas.filter((d) => d.delta > 0);
  const total = used.reduce((s, d) => s + d.delta, 0);
  const assignAll = (d) => {
    const owner = resolveOwner(d, personal, cfg);
    return arrivals.map((a) => ({
      id: a.id,
      code: d.code,
      ownerId: owner.ownerId || null,
      excluded: owner.excluded || null,
      reason: owner.excluded || (owner.ownerId ? null : 'invite link is not tied to a member (made by a bot)'),
    }));
  };

  if (total === 0) {
    return arrivals.map((a) => ({
      id: a.id,
      code: null,
      ownerId: null,
      excluded: null,
      reason: 'no tracked invite was used (vanity link, Server Discovery, or an expired invite)',
    }));
  }
  if (used.length === 1 && (total === arrivals.length || arrivals.length === 1)) {
    return assignAll(used[0]);
  }
  if (total === arrivals.length) {
    const owners = used.map((d) => resolveOwner(d, personal, cfg));
    const first = owners[0];
    if (first.ownerId && owners.every((o) => o.ownerId === first.ownerId && !o.excluded)) {
      return assignAll(used[0]);
    }
  }
  const codes = used.map((d) => d.code).join(', ');
  return arrivals.map((a) => ({
    id: a.id,
    code: null,
    ownerId: null,
    excluded: null,
    reason: `several invite links were used at the same time (${codes}); staff can assign it`,
  }));
}

/** Status for a brand-new join row, before the hold period. */
export function initialStatus(match, member, now, cfg) {
  if (match.excluded) return { status: 'excluded', reason: match.excluded };
  if (!match.ownerId) return { status: 'unattributed', reason: match.reason };
  if (match.ownerId === member.user.id) return { status: 'rejected', reason: 'used their own invite' };
  const ageDays = (now - snowflakeTime(member.user.id)) / DAY_MS;
  if (ageDays < cfg.minAccountAgeDays) {
    return { status: 'rejected', reason: `account is newer than ${cfg.minAccountAgeDays} days` };
  }
  return { status: 'pending', reason: null };
}

export function isVerified(member, cfg) {
  if (!member) return false;
  if (cfg.verifiedRoleId) return (member.roles || []).includes(cfg.verifiedRoleId);
  return member.pending !== true;
}

/**
 * Decide what happens to a pending join on this sync.
 * Returns null (no change) or { status, reason }.
 */
export function checkPending(row, members, now, cfg) {
  const invitee = members.get(row.invitee_id);
  if (!invitee) return { status: 'left', reason: `left before ${cfg.holdDays} days` };
  const heldDays = (now - Date.parse(row.joined_at)) / DAY_MS;
  if (heldDays < cfg.holdDays) return null;
  if (!members.has(row.inviter_id)) return { status: 'rejected', reason: 'inviter is no longer in the server' };
  if (isVerified(invitee, cfg)) return { status: 'qualified', reason: null };
  if (heldDays >= cfg.holdDays + cfg.verifyGraceDays) {
    return { status: 'rejected', reason: 'never finished verification' };
  }
  return null;
}

/**
 * Rank a week's qualified invites. Most invites wins; a tie goes to whoever
 * reached that count first.
 * rows: [{ inviter_id, qualified_at }]
 */
export function rankWeek(rows) {
  const by = new Map();
  for (const r of rows) {
    const e = by.get(r.inviter_id) || { user_id: r.inviter_id, count: 0, reached_at: '' };
    e.count += 1;
    if (r.qualified_at > e.reached_at) e.reached_at = r.qualified_at;
    by.set(r.inviter_id, e);
  }
  return [...by.values()].sort(
    (a, b) => b.count - a.count || a.reached_at.localeCompare(b.reached_at) || a.user_id.localeCompare(b.user_id)
  );
}

export function displayName(member) {
  const u = member?.user || {};
  return member?.nick || u.global_name || u.username || 'Unknown member';
}

export function avatarUrl(user) {
  if (user?.avatar) return `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.png?size=64`;
  const idx = user?.id ? Number((BigInt(user.id) >> 22n) % 6n) : 0;
  return `https://cdn.discordapp.com/embed/avatars/${idx}.png`;
}

/** The weekly results message posted in Discord (when an announcement channel is set). */
export function announcementText(weekIdValue, standings, cfg) {
  const lines = [`🏆 **XGeN Weekly Invite Challenge: ${weekLabel(weekIdValue)}**`, ''];
  if (standings.length === 0) {
    lines.push('No invites counted this week, so there is no winner. A new week has started!');
  } else {
    const w = standings[0];
    const s = w.count === 1 ? '' : 's';
    lines.push(`Congrats <@${w.user_id}>, you win the ${cfg.prizeText} with ${w.count} invite${s}! Staff will reach out to you.`);
    lines.push('', '**Top 5**');
    standings.slice(0, 5).forEach((e, i) => lines.push(`${i + 1}. <@${e.user_id}> with ${e.count}`));
    lines.push('', 'A new week has started.');
  }
  lines.push(`Type **/challenge** to get your invite link. Live leaderboard: ${cfg.siteUrl}/invite-challenge`);
  return lines.join('\n');
}
