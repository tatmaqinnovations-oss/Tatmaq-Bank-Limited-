-- 001_core.sql
-- Identity and access control, customers, savings products, accounts and the immutable double-entry ledger.
-- Amounts are stored as BIGINT minor units (cents). Interest accruals use micro-units (1e-6 of a cent).

CREATE SEQUENCE ref_seq START 100001;
CREATE SEQUENCE customer_no_seq START 1001;
CREATE SEQUENCE account_no_seq START 1000001;
CREATE SEQUENCE staff_no_seq START 101;
CREATE SEQUENCE loan_no_seq START 1001;

-- ---------------------------------------------------------------- users & access

CREATE TABLE users (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('CUSTOMER', 'STAFF')),
  username TEXT NOT NULL,
  email TEXT,
  phone TEXT,
  password_hash TEXT NOT NULL,
  pin_hash TEXT,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('PENDING', 'ACTIVE', 'DISABLED')),
  failed_logins INT NOT NULL DEFAULT 0,
  locked_until TIMESTAMPTZ,
  pin_failed INT NOT NULL DEFAULT 0,
  pin_locked_until TIMESTAMPTZ,
  mfa_required BOOLEAN NOT NULL DEFAULT FALSE,
  must_change_password BOOLEAN NOT NULL DEFAULT FALSE,
  notification_prefs JSONB NOT NULL DEFAULT '{"sms": true, "email": true}',
  last_login_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_username_ci ON users (lower(username));
CREATE UNIQUE INDEX users_email_ci ON users (lower(email)) WHERE email IS NOT NULL;
CREATE UNIQUE INDEX users_phone_uq ON users (phone) WHERE phone IS NOT NULL;

CREATE TABLE roles (
  code TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT
);
CREATE TABLE permissions (
  code TEXT PRIMARY KEY,
  description TEXT NOT NULL
);
CREATE TABLE role_permissions (
  role_code TEXT NOT NULL REFERENCES roles (code) ON DELETE CASCADE,
  permission_code TEXT NOT NULL REFERENCES permissions (code) ON DELETE CASCADE,
  PRIMARY KEY (role_code, permission_code)
);
CREATE TABLE user_roles (
  user_id BIGINT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  role_code TEXT NOT NULL REFERENCES roles (code),
  PRIMARY KEY (user_id, role_code)
);
CREATE TABLE employees (
  user_id BIGINT PRIMARY KEY REFERENCES users (id),
  staff_number TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL,
  job_title TEXT,
  department TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE sessions (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  user_id BIGINT NOT NULL REFERENCES users (id),
  csrf_token TEXT NOT NULL,
  device_id TEXT,
  ip TEXT,
  user_agent TEXT,
  mfa_verified BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ
);
CREATE INDEX sessions_user_idx ON sessions (user_id) WHERE revoked_at IS NULL;

CREATE TABLE trusted_devices (
  user_id BIGINT NOT NULL REFERENCES users (id),
  device_id TEXT NOT NULL,
  label TEXT,
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, device_id)
);

CREATE TABLE otp_codes (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users (id),
  purpose TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  context_hash TEXT,
  attempts INT NOT NULL DEFAULT 0,
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX otp_user_idx ON otp_codes (user_id, purpose, created_at DESC);

CREATE TABLE login_events (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id BIGINT REFERENCES users (id),
  username TEXT,
  success BOOLEAN NOT NULL,
  reason TEXT,
  ip TEXT,
  user_agent TEXT,
  device_id TEXT,
  at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE idempotency_keys (
  user_id BIGINT NOT NULL REFERENCES users (id),
  key TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  status_code INT,
  response JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, key)
);

-- ---------------------------------------------------------------- customers

CREATE TABLE customers (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id BIGINT NOT NULL UNIQUE REFERENCES users (id),
  customer_number TEXT UNIQUE,
  type TEXT NOT NULL DEFAULT 'INDIVIDUAL' CHECK (type IN ('INDIVIDUAL', 'BUSINESS')),
  full_name TEXT NOT NULL,
  date_of_birth DATE,
  national_id TEXT,
  id_document_type TEXT NOT NULL DEFAULT 'NATIONAL_ID',
  phone TEXT NOT NULL,
  email TEXT,
  address TEXT NOT NULL,
  next_of_kin JSONB NOT NULL,
  business JSONB,
  employment JSONB,
  status TEXT NOT NULL DEFAULT 'PENDING_APPROVAL'
    CHECK (status IN ('PENDING_APPROVAL', 'ACTIVE', 'SUSPENDED', 'RESTRICTED', 'CLOSED', 'REJECTED')),
  kyc_status TEXT NOT NULL DEFAULT 'PENDING' CHECK (kyc_status IN ('PENDING', 'VERIFIED', 'REJECTED')),
  kyc_tier TEXT NOT NULL DEFAULT 'TIER1' CHECK (kyc_tier IN ('TIER1', 'TIER2', 'TIER3', 'BUSINESS')),
  kyc_verified_by BIGINT REFERENCES users (id),
  kyc_verified_at TIMESTAMPTZ,
  approved_by BIGINT REFERENCES users (id),
  approved_at TIMESTAMPTZ,
  rejection_reason TEXT,
  status_reason TEXT,
  risk_rating TEXT NOT NULL DEFAULT 'LOW' CHECK (risk_rating IN ('LOW', 'MEDIUM', 'HIGH')),
  is_simulated BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (approved_by IS NULL OR approved_by <> user_id)
);
CREATE UNIQUE INDEX customers_national_id_uq ON customers (upper(national_id)) WHERE national_id IS NOT NULL;
CREATE INDEX customers_status_idx ON customers (status);

-- ---------------------------------------------------------------- products & accounts

CREATE TABLE savings_products (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('CURRENT', 'SAVINGS', 'FIXED_TERM', 'BUSINESS')),
  currency TEXT NOT NULL CHECK (currency IN ('USD', 'ZWG')),
  annual_rate_bps INT NOT NULL DEFAULT 0 CHECK (annual_rate_bps BETWEEN 0 AND 10000),
  interest_method TEXT NOT NULL DEFAULT 'DAILY_BALANCE' CHECK (interest_method IN ('DAILY_BALANCE', 'NONE')),
  day_count INT NOT NULL DEFAULT 365,
  payout_frequency TEXT NOT NULL DEFAULT 'MONTHLY' CHECK (payout_frequency IN ('MONTHLY', 'QUARTERLY', 'AT_MATURITY')),
  min_opening_deposit BIGINT NOT NULL DEFAULT 0,
  min_balance BIGINT NOT NULL DEFAULT 0,
  min_balance_for_interest BIGINT NOT NULL DEFAULT 0,
  term_days INT,
  early_withdrawal_penalty_bps INT NOT NULL DEFAULT 0 CHECK (early_withdrawal_penalty_bps BETWEEN 0 AND 10000),
  withdrawal_notice_days INT NOT NULL DEFAULT 0,
  free_withdrawals_per_month INT,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  description TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE accounts (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  customer_id BIGINT NOT NULL REFERENCES customers (id),
  account_number TEXT NOT NULL UNIQUE,
  category TEXT NOT NULL CHECK (category IN ('CURRENT', 'SAVINGS', 'FIXED_TERM', 'BUSINESS')),
  currency TEXT NOT NULL CHECK (currency IN ('USD', 'ZWG')),
  product_id BIGINT REFERENCES savings_products (id),
  nickname TEXT,
  status TEXT NOT NULL DEFAULT 'PENDING_APPROVAL'
    CHECK (status IN ('PENDING_APPROVAL', 'ACTIVE', 'SUSPENDED', 'RESTRICTED', 'CLOSED')),
  overdraft_limit BIGINT NOT NULL DEFAULT 0 CHECK (overdraft_limit >= 0),
  term_days INT,
  maturity_date DATE,
  principal_locked BIGINT NOT NULL DEFAULT 0,
  matured_at TIMESTAMPTZ,
  opened_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  opened_on DATE NOT NULL DEFAULT current_date,
  closed_at TIMESTAMPTZ,
  ledger_account_id BIGINT UNIQUE
);
CREATE INDEX accounts_customer_idx ON accounts (customer_id);

-- ---------------------------------------------------------------- ledger

CREATE TABLE ledger_accounts (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  class TEXT NOT NULL CHECK (class IN ('ASSET', 'LIABILITY', 'EQUITY', 'INCOME', 'EXPENSE')),
  normal_side TEXT NOT NULL CHECK (normal_side IN ('DEBIT', 'CREDIT')),
  is_contra BOOLEAN NOT NULL DEFAULT FALSE,
  currency TEXT NOT NULL CHECK (currency IN ('USD', 'ZWG')),
  kind TEXT NOT NULL DEFAULT 'SYSTEM' CHECK (kind IN ('SYSTEM', 'CUSTOMER')),
  customer_account_id BIGINT UNIQUE REFERENCES accounts (id),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (id, currency),
  CHECK (
    is_contra
    OR (class IN ('ASSET', 'EXPENSE') AND normal_side = 'DEBIT')
    OR (class IN ('LIABILITY', 'EQUITY', 'INCOME') AND normal_side = 'CREDIT')
  )
);
ALTER TABLE accounts
  ADD CONSTRAINT accounts_ledger_fk FOREIGN KEY (ledger_account_id) REFERENCES ledger_accounts (id);

CREATE TABLE ledger_balances (
  ledger_account_id BIGINT PRIMARY KEY REFERENCES ledger_accounts (id),
  net_debit BIGINT NOT NULL DEFAULT 0,
  max_net_debit BIGINT,
  min_net_debit BIGINT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT ledger_balance_max_ck CHECK (max_net_debit IS NULL OR net_debit <= max_net_debit),
  CONSTRAINT ledger_balance_min_ck CHECK (min_net_debit IS NULL OR net_debit >= min_net_debit)
);

CREATE TABLE journal_entries (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  reference TEXT NOT NULL UNIQUE,
  entry_type TEXT NOT NULL,
  description TEXT NOT NULL,
  currency TEXT NOT NULL CHECK (currency IN ('USD', 'ZWG')),
  business_date DATE NOT NULL,
  posted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by BIGINT REFERENCES users (id),
  approved_by BIGINT REFERENCES users (id),
  idempotency_key TEXT UNIQUE,
  reverses_entry_id BIGINT UNIQUE REFERENCES journal_entries (id),
  source_type TEXT,
  source_id BIGINT,
  is_simulated BOOLEAN NOT NULL DEFAULT FALSE,
  metadata JSONB NOT NULL DEFAULT '{}'
);
CREATE INDEX journal_entries_date_idx ON journal_entries (business_date);
CREATE INDEX journal_entries_type_idx ON journal_entries (entry_type, business_date);
CREATE INDEX journal_entries_source_idx ON journal_entries (source_type, source_id);

CREATE TABLE ledger_lines (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  entry_id BIGINT NOT NULL REFERENCES journal_entries (id),
  line_no INT NOT NULL,
  ledger_account_id BIGINT NOT NULL,
  currency TEXT NOT NULL,
  debit BIGINT NOT NULL DEFAULT 0 CHECK (debit >= 0),
  credit BIGINT NOT NULL DEFAULT 0 CHECK (credit >= 0),
  memo TEXT,
  CHECK ((debit = 0) <> (credit = 0)),
  FOREIGN KEY (ledger_account_id, currency) REFERENCES ledger_accounts (id, currency),
  UNIQUE (entry_id, line_no)
);
CREATE INDEX ledger_lines_account_idx ON ledger_lines (ledger_account_id, id);
CREATE INDEX ledger_lines_entry_idx ON ledger_lines (entry_id);

-- Append-only: posted ledger history can never be edited or deleted. Corrections are made by reversal entries.
CREATE FUNCTION forbid_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% on % is not allowed: this table is append-only', TG_OP, TG_TABLE_NAME
    USING ERRCODE = 'integrity_constraint_violation';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER journal_entries_append_only BEFORE UPDATE OR DELETE ON journal_entries
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER ledger_lines_append_only BEFORE UPDATE OR DELETE ON ledger_lines
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER journal_entries_no_truncate BEFORE TRUNCATE ON journal_entries
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER ledger_lines_no_truncate BEFORE TRUNCATE ON ledger_lines
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();

-- Every journal entry must balance (debits = credits) per currency by the end of its transaction.
CREATE FUNCTION check_entry_balanced() RETURNS trigger AS $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT currency, SUM(debit) AS d, SUM(credit) AS c
    FROM ledger_lines WHERE entry_id = NEW.entry_id GROUP BY currency
  LOOP
    IF r.d <> r.c THEN
      RAISE EXCEPTION 'journal entry % is not balanced in %: debit % credit %', NEW.entry_id, r.currency, r.d, r.c
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  END LOOP;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER ledger_lines_balanced AFTER INSERT ON ledger_lines
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_entry_balanced();

-- Running balances are maintained by the database itself so they cannot drift from the lines.
CREATE FUNCTION apply_ledger_line() RETURNS trigger AS $$
BEGIN
  UPDATE ledger_balances
     SET net_debit = net_debit + NEW.debit - NEW.credit, updated_at = now()
   WHERE ledger_account_id = NEW.ledger_account_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ledger account % has no balance row', NEW.ledger_account_id;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER ledger_lines_apply AFTER INSERT ON ledger_lines
  FOR EACH ROW EXECUTE FUNCTION apply_ledger_line();
