CREATE TABLE IF NOT EXISTS push_subscriptions (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL DEFAULT 'futari' CHECK (household_id = 'futari'),
  member_id TEXT NOT NULL CHECK (member_id IN ('a', 'b')),
  endpoint TEXT NOT NULL,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  created_at_utc TEXT NOT NULL,
  updated_at_utc TEXT NOT NULL,
  UNIQUE (household_id, endpoint)
);

CREATE INDEX IF NOT EXISTS push_subscriptions_member_enabled
  ON push_subscriptions (household_id, member_id, enabled);

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL DEFAULT 'futari' CHECK (household_id = 'futari'),
  member_id TEXT NOT NULL CHECK (member_id IN ('a', 'b')),
  kind TEXT NOT NULL,
  entity_type TEXT,
  entity_id TEXT,
  send_at_utc TEXT NOT NULL,
  expire_at_utc TEXT NOT NULL,
  dedupe_key TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued', 'sending', 'sent', 'retry', 'invalid', 'expired')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 3),
  lock_until_utc TEXT,
  next_attempt_at_utc TEXT,
  last_error_code TEXT,
  payload_json TEXT NOT NULL,
  created_at_utc TEXT NOT NULL,
  updated_at_utc TEXT NOT NULL,
  UNIQUE (household_id, dedupe_key)
);

CREATE INDEX IF NOT EXISTS notifications_due
  ON notifications (household_id, status, send_at_utc, next_attempt_at_utc, lock_until_utc);
CREATE INDEX IF NOT EXISTS notifications_member
  ON notifications (household_id, member_id, created_at_utc);
