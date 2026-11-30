-- Red-team findings 1 and 4: who added a restaurant (its owner may replace its menu) and
-- fixed-window counters for rate limits and daily caps on paid calls.
ALTER TABLE restaurants ADD COLUMN created_by TEXT;
CREATE TABLE IF NOT EXISTS usage_counters (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS usage_counters_expiry ON usage_counters(expires_at);
