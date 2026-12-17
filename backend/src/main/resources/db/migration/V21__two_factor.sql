-- Two-factor sign-in for platform owners (phase B): passkeys, an authenticator app, one-time recovery codes.
ALTER TABLE users ADD COLUMN mfa_enabled_at TIMESTAMPTZ;  -- set once a first method is added; platform owners need it
ALTER TABLE users ADD COLUMN totp_secret    TEXT;         -- encrypted (SecretBox); the confirmed authenticator app
ALTER TABLE users ADD COLUMN totp_pending   TEXT;         -- encrypted; being set up, not yet confirmed with a code
ALTER TABLE users ADD COLUMN totp_last_step BIGINT;       -- the last 30-second step used, so a code works only once
ALTER TABLE users ADD COLUMN last_seen_at   TIMESTAMPTZ;  -- platform sessions end after 30 minutes without activity

CREATE TABLE user_passkeys (
  id            UUID PRIMARY KEY,
  user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  credential_id TEXT NOT NULL UNIQUE,  -- base64url
  data          BYTEA NOT NULL,        -- attested credential data (AAGUID, id, public key)
  sign_count    BIGINT NOT NULL DEFAULT 0,
  name          TEXT NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_used_at  TIMESTAMPTZ
);
CREATE INDEX user_passkeys_user ON user_passkeys(user_id);

CREATE TABLE recovery_codes (
  id        UUID PRIMARY KEY,
  user_id   UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL,             -- SHA-256 of the normalised code
  used_at   TIMESTAMPTZ
);
CREATE INDEX recovery_codes_user ON recovery_codes(user_id);

-- One-time passkey challenges (registration, sign-in, confirming).
CREATE TABLE webauthn_challenges (
  id         UUID PRIMARY KEY,
  user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose    TEXT NOT NULL,
  challenge  BYTEA NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at    TIMESTAMPTZ
);
CREATE INDEX webauthn_challenges_user ON webauthn_challenges(user_id, purpose);

-- The 5-minute token between a correct password and the second step.
ALTER TABLE auth_tokens DROP CONSTRAINT auth_tokens_purpose_check;
ALTER TABLE auth_tokens ADD CONSTRAINT auth_tokens_purpose_check CHECK (purpose IN ('verify_email','reset_password','mfa_login'));
