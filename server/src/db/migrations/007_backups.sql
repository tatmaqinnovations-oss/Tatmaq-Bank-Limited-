-- A record of every backup attempt: when, by whom, how big, whether it was proven restorable. The files themselves are encrypted on disk.
CREATE TABLE backup_runs (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'RUNNING' CHECK (status IN ('RUNNING', 'OK', 'FAILED')),
  trigger TEXT NOT NULL DEFAULT 'SCHEDULED' CHECK (trigger IN ('SCHEDULED', 'MANUAL')),
  triggered_by BIGINT REFERENCES users (id),
  file_name TEXT,
  size_bytes BIGINT,
  sha256 TEXT,
  summary JSONB,
  verified_at TIMESTAMPTZ,
  verified_ok BOOLEAN,
  error TEXT,
  pruned_at TIMESTAMPTZ
);
CREATE INDEX backup_runs_started_idx ON backup_runs (started_at DESC);
