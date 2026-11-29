-- 002_operations.sql
-- Holds, deposits, withdrawals, transfers, charges, limits and the generic maker-checker approval queue.

CREATE TABLE balance_holds (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id BIGINT NOT NULL REFERENCES accounts (id),
  amount BIGINT NOT NULL CHECK (amount > 0),
  reason TEXT NOT NULL,
  reference TEXT,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'RELEASED', 'CAPTURED')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  released_at TIMESTAMPTZ
);
CREATE INDEX balance_holds_active_idx ON balance_holds (account_id) WHERE status = 'ACTIVE';

CREATE TABLE deposits (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  reference TEXT NOT NULL UNIQUE,
  account_id BIGINT NOT NULL REFERENCES accounts (id),
  customer_id BIGINT NOT NULL REFERENCES customers (id),
  amount BIGINT NOT NULL CHECK (amount > 0),
  currency TEXT NOT NULL CHECK (currency IN ('USD', 'ZWG')),
  channel TEXT NOT NULL CHECK (channel IN ('CASH_OFFICE', 'BANK_TRANSFER', 'MOBILE_MONEY', 'PARTNER_BANK', 'OTHER')),
  channel_reference TEXT,
  payer_name TEXT,
  proof_document_id BIGINT,
  status TEXT NOT NULL DEFAULT 'PENDING_VERIFICATION'
    CHECK (status IN ('PENDING_VERIFICATION', 'VERIFIED', 'POSTED', 'REJECTED', 'CANCELLED')),
  initiated_by BIGINT NOT NULL REFERENCES users (id),
  receiving_officer_id BIGINT REFERENCES users (id),
  verified_by BIGINT REFERENCES users (id),
  verified_at TIMESTAMPTZ,
  verification_notes TEXT,
  approved_by BIGINT REFERENCES users (id),
  approved_at TIMESTAMPTZ,
  rejection_reason TEXT,
  channel_confirmed BOOLEAN NOT NULL DEFAULT FALSE,
  journal_entry_id BIGINT REFERENCES journal_entries (id),
  is_simulated BOOLEAN NOT NULL DEFAULT TRUE,
  business_date DATE NOT NULL DEFAULT current_date,
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  posted_at TIMESTAMPTZ,
  CHECK (verified_by IS NULL OR verified_by <> initiated_by),
  CHECK (approved_by IS NULL OR approved_by <> initiated_by),
  CHECK (approved_by IS NULL OR verified_by IS NULL OR approved_by <> verified_by)
);
CREATE INDEX deposits_status_idx ON deposits (status, submitted_at);
CREATE INDEX deposits_account_idx ON deposits (account_id);

CREATE TABLE withdrawals (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  reference TEXT NOT NULL UNIQUE,
  account_id BIGINT NOT NULL REFERENCES accounts (id),
  customer_id BIGINT NOT NULL REFERENCES customers (id),
  amount BIGINT NOT NULL CHECK (amount > 0),
  fee_amount BIGINT NOT NULL DEFAULT 0 CHECK (fee_amount >= 0),
  levy_amount BIGINT NOT NULL DEFAULT 0 CHECK (levy_amount >= 0),
  currency TEXT NOT NULL CHECK (currency IN ('USD', 'ZWG')),
  method TEXT NOT NULL CHECK (method IN ('CASH_OFFICE', 'BANK_TRANSFER', 'MOBILE_MONEY')),
  destination JSONB NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'PENDING_APPROVAL'
    CHECK (status IN ('PENDING_APPROVAL', 'APPROVED', 'PAID', 'REJECTED', 'CANCELLED', 'FAILED')),
  hold_id BIGINT REFERENCES balance_holds (id),
  authorised_with TEXT NOT NULL DEFAULT 'PIN',
  initiated_by BIGINT NOT NULL REFERENCES users (id),
  approved_by BIGINT REFERENCES users (id),
  approved_at TIMESTAMPTZ,
  processed_by BIGINT REFERENCES users (id),
  processed_at TIMESTAMPTZ,
  rejection_reason TEXT,
  customer_ack JSONB,
  officer_ack JSONB,
  channel_reference TEXT,
  journal_entry_id BIGINT REFERENCES journal_entries (id),
  is_simulated BOOLEAN NOT NULL DEFAULT TRUE,
  business_date DATE NOT NULL DEFAULT current_date,
  requested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  paid_at TIMESTAMPTZ,
  CHECK (approved_by IS NULL OR approved_by <> initiated_by),
  CHECK (processed_by IS NULL OR processed_by <> initiated_by)
);
CREATE INDEX withdrawals_status_idx ON withdrawals (status, requested_at);
CREATE INDEX withdrawals_account_idx ON withdrawals (account_id);

CREATE TABLE transfers (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  reference TEXT NOT NULL UNIQUE,
  from_account_id BIGINT NOT NULL REFERENCES accounts (id),
  to_account_id BIGINT NOT NULL REFERENCES accounts (id),
  amount BIGINT NOT NULL CHECK (amount > 0),
  fee_amount BIGINT NOT NULL DEFAULT 0 CHECK (fee_amount >= 0),
  levy_amount BIGINT NOT NULL DEFAULT 0 CHECK (levy_amount >= 0),
  currency TEXT NOT NULL CHECK (currency IN ('USD', 'ZWG')),
  narrative TEXT,
  status TEXT NOT NULL DEFAULT 'POSTED' CHECK (status IN ('POSTED', 'FAILED', 'REVERSED')),
  journal_entry_id BIGINT REFERENCES journal_entries (id),
  initiated_by BIGINT NOT NULL REFERENCES users (id),
  authorised_with TEXT NOT NULL DEFAULT 'PIN',
  is_simulated BOOLEAN NOT NULL DEFAULT TRUE,
  business_date DATE NOT NULL DEFAULT current_date,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (from_account_id <> to_account_id)
);
CREATE INDEX transfers_from_idx ON transfers (from_account_id, created_at DESC);
CREATE INDEX transfers_to_idx ON transfers (to_account_id, created_at DESC);

-- ---------------------------------------------------------------- charges, levies, limits

CREATE TABLE fee_schedule (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  applies_to TEXT NOT NULL CHECK (applies_to IN (
    'TRANSFER', 'WITHDRAWAL', 'DEPOSIT', 'BALANCE_ENQUIRY', 'CARD_ISSUE', 'CARD_REPLACE',
    'ACCOUNT_MONTHLY', 'STATEMENT', 'LOAN_PROCESSING', 'LOAN_LATE', 'EARLY_CLOSURE'
  )),
  currency TEXT NOT NULL CHECK (currency IN ('USD', 'ZWG')),
  calc TEXT NOT NULL CHECK (calc IN ('FLAT', 'PERCENT')),
  flat_amount BIGINT NOT NULL DEFAULT 0 CHECK (flat_amount >= 0),
  percent_bps INT NOT NULL DEFAULT 0 CHECK (percent_bps >= 0),
  min_amount BIGINT NOT NULL DEFAULT 0,
  max_amount BIGINT,
  free_per_month INT NOT NULL DEFAULT 0,
  exempt_amount_up_to BIGINT NOT NULL DEFAULT 0,
  exempt_balance_up_to BIGINT NOT NULL DEFAULT 0,
  income_ledger_code TEXT NOT NULL DEFAULT '4200',
  active BOOLEAN NOT NULL DEFAULT TRUE,
  basis_note TEXT,
  updated_by BIGINT REFERENCES users (id),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (code, currency)
);

CREATE TABLE levies (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  applies_to TEXT[] NOT NULL,
  currency TEXT NOT NULL CHECK (currency IN ('USD', 'ZWG')),
  percent_bps INT NOT NULL DEFAULT 0 CHECK (percent_bps >= 0),
  cap_amount BIGINT,
  exempt_amount_up_to BIGINT NOT NULL DEFAULT 0,
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  payable_ledger_code TEXT NOT NULL DEFAULT '2300',
  basis_note TEXT,
  updated_by BIGINT REFERENCES users (id),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (code, currency)
);

CREATE TABLE limit_policies (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tier TEXT NOT NULL CHECK (tier IN ('TIER1', 'TIER2', 'TIER3', 'BUSINESS')),
  currency TEXT NOT NULL CHECK (currency IN ('USD', 'ZWG')),
  max_balance BIGINT NOT NULL,
  per_txn_limit BIGINT NOT NULL,
  daily_withdrawal BIGINT NOT NULL,
  monthly_withdrawal BIGINT NOT NULL,
  daily_transfer BIGINT NOT NULL,
  monthly_transfer BIGINT NOT NULL,
  otp_threshold BIGINT NOT NULL,
  approval_threshold BIGINT NOT NULL,
  updated_by BIGINT REFERENCES users (id),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tier, currency)
);

-- ---------------------------------------------------------------- maker-checker approvals

CREATE TABLE approval_requests (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  reference TEXT NOT NULL UNIQUE,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  payload JSONB NOT NULL,
  amount BIGINT,
  currency TEXT,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED', 'FAILED')),
  requested_by BIGINT NOT NULL REFERENCES users (id),
  decided_by BIGINT REFERENCES users (id),
  decision_note TEXT,
  result JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_at TIMESTAMPTZ,
  CHECK (decided_by IS NULL OR decided_by <> requested_by)
);
CREATE INDEX approval_requests_status_idx ON approval_requests (status, created_at);
