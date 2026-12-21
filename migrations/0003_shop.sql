-- Points shop. What a member can spend is everything they earned (point_events) minus these prices.
-- Spending never touches point_events, so reward roles and the leaderboard aren't affected.
CREATE TABLE IF NOT EXISTS shop_purchases (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    TEXT NOT NULL,
  item       TEXT NOT NULL,      -- name-color | custom-role
  price      INTEGER NOT NULL,
  status     TEXT NOT NULL,      -- pending | approving | done | declined (declined gives the points back)
  detail     TEXT,               -- custom role: JSON {name, color}
  role_id    TEXT,               -- the Discord role this gave them
  created_at TEXT NOT NULL,
  decided_by TEXT,               -- staff member who approved or declined a custom role
  decided_at TEXT
);
-- One of each item per member, so a double click can't charge twice.
CREATE UNIQUE INDEX IF NOT EXISTS shop_purchases_one ON shop_purchases (user_id, item) WHERE status != 'declined';
