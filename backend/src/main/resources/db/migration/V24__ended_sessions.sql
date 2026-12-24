-- Sessions ended by signing out. A session's token is refused while its id is listed here; rows are removed once the
-- token would have run out anyway.
CREATE TABLE ended_sessions (
  id         TEXT PRIMARY KEY,
  expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX ended_sessions_expiry ON ended_sessions (expires_at);

-- Counting a phone number's messages in the last day.
CREATE INDEX notifications_phone_day ON notifications (to_phone, created_at);
