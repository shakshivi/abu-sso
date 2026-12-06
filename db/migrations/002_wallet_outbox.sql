-- Transactional outbox: events are written in the same database transaction as the change they describe,
-- then relayed to the message queue later, so no audit event is lost if the queue is down (TRD section 5).
CREATE TABLE IF NOT EXISTS wallet.outbox (
  event_id     UUID PRIMARY KEY,
  event_type   TEXT NOT NULL,
  user_id      UUID,
  payload      JSONB NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  published_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS outbox_unpublished_idx ON wallet.outbox (created_at) WHERE published_at IS NULL;
