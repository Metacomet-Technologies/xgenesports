-- XGeN Weekly Invite Challenge

-- Small key/value store for job state: when tracking started, who was in the
-- server on the last sync, and the invite use counts from the last sync.
CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Every Discord user we have ever seen in the server. Seeded with all current
-- members on the first run, so only people who are new to the server can count.
CREATE TABLE IF NOT EXISTS members_seen (
  user_id       TEXT PRIMARY KEY,
  first_seen_at TEXT NOT NULL
);

-- Display info for people who show up on the leaderboard.
CREATE TABLE IF NOT EXISTS users (
  user_id      TEXT PRIMARY KEY,
  username     TEXT,
  display_name TEXT,
  avatar_url   TEXT,
  updated_at   TEXT NOT NULL
);

-- Personal invite links the XGeN bot made with /challenge, mapped to their owner.
CREATE TABLE IF NOT EXISTS personal_invites (
  code       TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS personal_invites_user ON personal_invites (user_id);

-- One row per new member who joined after tracking started.
-- status: pending | qualified | left | rejected | excluded | unattributed | voided
CREATE TABLE IF NOT EXISTS invite_joins (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  invitee_id   TEXT NOT NULL UNIQUE,
  inviter_id   TEXT,
  invite_code  TEXT,
  joined_at    TEXT NOT NULL,
  status       TEXT NOT NULL,
  reason       TEXT,
  qualified_at TEXT,
  week_id      TEXT,
  updated_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS invite_joins_status ON invite_joins (status);
CREATE INDEX IF NOT EXISTS invite_joins_week ON invite_joins (week_id, status);

-- Final results for each finished week.
CREATE TABLE IF NOT EXISTS weekly_results (
  week_id     TEXT PRIMARY KEY,
  winner_id   TEXT,
  winner_count INTEGER NOT NULL DEFAULT 0,
  standings   TEXT NOT NULL,          -- JSON array of {user_id, count, reached_at}
  finalized_at TEXT NOT NULL,
  announced_at TEXT
);
