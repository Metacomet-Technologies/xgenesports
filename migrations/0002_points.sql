-- XGeN server points. One row per award; a member's total is the sum of their rows.
-- event_key makes each award happen only once (for example 'join', 'clip:2026-12-21').
CREATE TABLE IF NOT EXISTS point_events (
  user_id    TEXT NOT NULL,
  event_key  TEXT NOT NULL,
  kind       TEXT NOT NULL,   -- join | rules | rank | clip | match | win | invite | tournament | placement | staff
  points     INTEGER NOT NULL,
  note       TEXT,
  created_by TEXT,            -- staff member who gave it, for awards made by hand
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, event_key)
);
CREATE INDEX IF NOT EXISTS point_events_kind ON point_events (kind);
