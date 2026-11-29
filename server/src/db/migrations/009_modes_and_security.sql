-- The three modes of an installation, authenticator-app sign-in for staff, and bank statement imports.

-- ---------------------------------------------------------------------------------------------------------------------------------
-- Mode. SIMULATION is demo data only. SETUP is online with real records but customer money locked. PRODUCTION handles real money.
-- A mode only ever moves forward, SETUP to PRODUCTION, and only once a GO_LIVE request has been approved by a second person.
-- ---------------------------------------------------------------------------------------------------------------------------------
-- Every installation before this release ran in simulation (the old build could not run in any other mode and never wrote the mode down).
-- One that already has people in it keeps that identity. A database with no people has not been set up yet and stays that way.
INSERT INTO system_settings (key, value)
SELECT 'system.mode', to_jsonb('SIMULATION'::text)
 WHERE NOT EXISTS (SELECT 1 FROM system_settings WHERE key = 'system.mode') AND EXISTS (SELECT 1 FROM users);

CREATE FUNCTION protect_system_mode() RETURNS trigger AS $$
DECLARE
  old_mode TEXT;
  new_mode TEXT;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.key = 'system.mode' THEN
      RAISE EXCEPTION 'The system mode cannot be deleted' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF NEW.key <> 'system.mode' THEN
    RETURN NEW;
  END IF;
  new_mode := NEW.value #>> '{}';
  IF new_mode IS NULL OR new_mode NOT IN ('SIMULATION', 'SETUP', 'PRODUCTION') THEN
    RAISE EXCEPTION 'Unknown system mode %', new_mode USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF new_mode = 'PRODUCTION' THEN
      RAISE EXCEPTION 'A new installation cannot start in PRODUCTION mode' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN NEW;
  END IF;
  old_mode := OLD.value #>> '{}';
  IF old_mode = new_mode THEN
    RETURN NEW;
  END IF;
  IF old_mode = 'SETUP' AND new_mode = 'PRODUCTION' THEN
    IF EXISTS (
      SELECT 1 FROM approval_requests
       WHERE type = 'GO_LIVE' AND status = 'APPROVED' AND decided_by IS NOT NULL AND decided_by <> requested_by
    ) THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Going live needs an approved GO_LIVE request that a second person decided' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RAISE EXCEPTION 'The system mode cannot change from % to %', old_mode, new_mode USING ERRCODE = 'integrity_constraint_violation';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER system_mode_one_way BEFORE INSERT OR UPDATE OR DELETE ON system_settings
  FOR EACH ROW EXECUTE FUNCTION protect_system_mode();
CREATE TRIGGER system_settings_no_truncate BEFORE TRUNCATE ON system_settings
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();

-- In SETUP mode no entry may touch a customer's account or the account that holds customers' safeguarded funds.
CREATE FUNCTION enforce_setup_money_lock() RETURNS trigger AS $$
DECLARE
  current_mode TEXT;
  customer_money BOOLEAN;
BEGIN
  SELECT value #>> '{}' INTO current_mode FROM system_settings WHERE key = 'system.mode';
  IF current_mode = 'SETUP' THEN
    SELECT (kind = 'CUSTOMER' OR code LIKE '1010-%') INTO customer_money FROM ledger_accounts WHERE id = NEW.ledger_account_id;
    IF customer_money THEN
      RAISE EXCEPTION 'MONEY_LOCKED: customer money cannot move while the system is in SETUP mode' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER ledger_lines_setup_lock BEFORE INSERT ON ledger_lines
  FOR EACH ROW EXECUTE FUNCTION enforce_setup_money_lock();

-- ---------------------------------------------------------------------------------------------------------------------------------
-- Authenticator-app second factor (RFC 6238) for staff, with single-use recovery codes. Secrets are encrypted by the application.
-- ---------------------------------------------------------------------------------------------------------------------------------
CREATE TABLE staff_totp (
  user_id BIGINT PRIMARY KEY REFERENCES users (id),
  secret_enc TEXT,
  pending_secret_enc TEXT,
  confirmed_at TIMESTAMPTZ,
  last_step BIGINT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (secret_enc IS NOT NULL OR pending_secret_enc IS NOT NULL)
);

CREATE TABLE staff_recovery_codes (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users (id),
  code_hash TEXT NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX staff_recovery_user_idx ON staff_recovery_codes (user_id) WHERE used_at IS NULL;

-- ---------------------------------------------------------------------------------------------------------------------------------
-- Bank statement imports: the finance team uploads the safeguarding bank's statement and reconciliation matches it to the ledger.
-- ---------------------------------------------------------------------------------------------------------------------------------
CREATE TABLE statement_imports (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  file_name TEXT NOT NULL,
  file_sha256 TEXT NOT NULL,
  currency TEXT NOT NULL CHECK (currency IN ('USD', 'ZWG')),
  channel TEXT NOT NULL,
  rows_total INT NOT NULL,
  rows_new INT NOT NULL,
  rows_duplicate INT NOT NULL,
  rows_matched INT NOT NULL DEFAULT 0,
  imported_by BIGINT REFERENCES users (id),
  imported_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE channel_statement_lines
  ADD COLUMN import_id BIGINT REFERENCES statement_imports (id),
  ADD COLUMN line_hash TEXT;
CREATE UNIQUE INDEX channel_lines_hash_uq ON channel_statement_lines (line_hash) WHERE line_hash IS NOT NULL;
