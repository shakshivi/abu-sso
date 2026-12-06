-- One credential per user, single-use QR token ids (replay protection), and an outbox for audit events.
CREATE UNIQUE INDEX IF NOT EXISTS qr_credentials_user_uidx ON access.qr_credentials (user_id);

CREATE TABLE IF NOT EXISTS access.used_tokens (
  jti     UUID PRIMARY KEY,
  used_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS access.outbox (
  event_id     UUID PRIMARY KEY,
  event_type   TEXT NOT NULL,
  user_id      UUID,
  payload      JSONB NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  published_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS access_outbox_unpublished_idx ON access.outbox (created_at) WHERE published_at IS NULL;
