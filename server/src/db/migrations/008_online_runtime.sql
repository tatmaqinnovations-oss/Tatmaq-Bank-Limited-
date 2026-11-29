-- Runtime support for running online (serverless or long-lived): documents in the database, shared rate limits,
-- a real message queue and a log of scheduled jobs.

-- Encrypted documents live in Postgres by default so they are covered by every database backup and need no writable disk.
-- documents.storage_path is 'db' for these rows; rows written by earlier versions still point at a file.
CREATE TABLE document_blobs (
  document_id BIGINT PRIMARY KEY REFERENCES documents (id),
  data BYTEA NOT NULL
);

-- Serverless instances do not share memory, so request-rate counters live here.
CREATE TABLE rate_limits (
  key TEXT PRIMARY KEY,
  hits INT NOT NULL,
  reset_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX rate_limits_reset_idx ON rate_limits (reset_at);

-- Real providers fail sometimes. Messages are queued inside the business transaction and delivered after it commits; failures are retried.
ALTER TABLE outbox_messages DROP CONSTRAINT outbox_messages_status_check;
ALTER TABLE outbox_messages ADD CONSTRAINT outbox_messages_status_check CHECK (status IN ('SIMULATED', 'QUEUED', 'SENT', 'FAILED'));
ALTER TABLE outbox_messages
  ADD COLUMN attempts INT NOT NULL DEFAULT 0,
  ADD COLUMN last_error TEXT,
  ADD COLUMN sent_at TIMESTAMPTZ,
  ADD COLUMN provider TEXT;
CREATE INDEX outbox_pending_idx ON outbox_messages (status, created_at) WHERE status IN ('QUEUED', 'FAILED');

-- Scheduled work (end of day, message retries, housekeeping). The health page and the go-live checks read this.
CREATE TABLE job_runs (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  job TEXT NOT NULL,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ,
  ok BOOLEAN,
  detail JSONB,
  error TEXT
);
CREATE INDEX job_runs_job_idx ON job_runs (job, started_at DESC);
