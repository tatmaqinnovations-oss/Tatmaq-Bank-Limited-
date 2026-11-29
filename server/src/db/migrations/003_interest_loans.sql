-- 003_interest_loans.sql
-- Savings interest sub-ledger (accrued -> approved -> paid) and the lending module.

CREATE TABLE interest_runs (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  reference TEXT NOT NULL UNIQUE,
  period_start DATE NOT NULL,
  period_end DATE NOT NULL,
  currency TEXT NOT NULL CHECK (currency IN ('USD', 'ZWG')),
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'APPROVED', 'PAID', 'CANCELLED')),
  total_payable BIGINT NOT NULL DEFAULT 0,
  accounts_count INT NOT NULL DEFAULT 0,
  created_by BIGINT REFERENCES users (id),
  approved_by BIGINT REFERENCES users (id),
  paid_by BIGINT REFERENCES users (id),
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  approved_at TIMESTAMPTZ,
  paid_at TIMESTAMPTZ,
  CHECK (approved_by IS NULL OR created_by IS NULL OR approved_by <> created_by)
);

CREATE TABLE interest_accruals (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id BIGINT NOT NULL REFERENCES accounts (id),
  accrual_date DATE NOT NULL,
  balance_basis BIGINT NOT NULL,
  rate_bps INT NOT NULL,
  accrued_micro BIGINT NOT NULL CHECK (accrued_micro >= 0),
  status TEXT NOT NULL DEFAULT 'ACCRUED' CHECK (status IN ('ACCRUED', 'APPROVED', 'PAID', 'FORFEITED')),
  run_id BIGINT REFERENCES interest_runs (id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (account_id, accrual_date)
);
CREATE INDEX interest_accruals_status_idx ON interest_accruals (status, accrual_date);

-- Fractions of a cent that could not yet be paid out are carried forward per account so nothing is ever lost or rounded in the institution's favour.
CREATE TABLE interest_carry (
  account_id BIGINT PRIMARY KEY REFERENCES accounts (id),
  carry_micro BIGINT NOT NULL DEFAULT 0 CHECK (carry_micro >= 0)
);

CREATE TABLE interest_run_items (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  run_id BIGINT NOT NULL REFERENCES interest_runs (id),
  account_id BIGINT NOT NULL REFERENCES accounts (id),
  accrued_micro BIGINT NOT NULL,
  payable BIGINT NOT NULL,
  carry_micro BIGINT NOT NULL,
  journal_entry_id BIGINT REFERENCES journal_entries (id),
  UNIQUE (run_id, account_id)
);

-- ---------------------------------------------------------------- lending

CREATE TABLE loan_products (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  segment TEXT NOT NULL CHECK (segment IN ('PRIVATE', 'CIVIL')),
  currency TEXT NOT NULL CHECK (currency IN ('USD', 'ZWG')),
  monthly_rate_bps INT NOT NULL CHECK (monthly_rate_bps BETWEEN 1 AND 2000),
  admin_fee_bps INT NOT NULL DEFAULT 0,
  min_amount BIGINT NOT NULL,
  max_first_amount BIGINT NOT NULL,
  first_multiple_x100 INT NOT NULL DEFAULT 100,
  repeat_multiple_x100 INT NOT NULL DEFAULT 200,
  min_term_months INT NOT NULL DEFAULT 1,
  max_term_months INT NOT NULL DEFAULT 12,
  max_dti_bps INT NOT NULL DEFAULT 4000,
  legal_dti_cap_bps INT NOT NULL DEFAULT 5000,
  min_repaid_bps_before_new INT NOT NULL DEFAULT 5000,
  min_ontime_before_new INT NOT NULL DEFAULT 3,
  max_active_loans INT NOT NULL DEFAULT 1,
  late_fee_flat BIGINT NOT NULL DEFAULT 0,
  required_kyc_tier TEXT NOT NULL DEFAULT 'TIER2',
  active BOOLEAN NOT NULL DEFAULT TRUE,
  description TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE loan_applications (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  reference TEXT NOT NULL UNIQUE,
  customer_id BIGINT NOT NULL REFERENCES customers (id),
  account_id BIGINT NOT NULL REFERENCES accounts (id),
  product_id BIGINT NOT NULL REFERENCES loan_products (id),
  amount BIGINT NOT NULL CHECK (amount > 0),
  currency TEXT NOT NULL CHECK (currency IN ('USD', 'ZWG')),
  term_months INT NOT NULL CHECK (term_months BETWEEN 1 AND 60),
  repayment_day INT NOT NULL DEFAULT 28 CHECK (repayment_day BETWEEN 1 AND 28),
  purpose TEXT NOT NULL,
  employer TEXT,
  employment_type TEXT,
  months_employed INT,
  net_monthly_income BIGINT NOT NULL,
  existing_obligations BIGINT NOT NULL DEFAULT 0,
  guarantor JSONB,
  document_ids BIGINT[] NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'SUBMITTED' CHECK (status IN (
    'SUBMITTED', 'UNDER_REVIEW', 'APPROVED', 'REJECTED', 'AGREEMENT_ISSUED', 'ACCEPTED', 'DISBURSED', 'CANCELLED', 'EXPIRED'
  )),
  assessment JSONB,
  quote JSONB,
  reviewer_id BIGINT REFERENCES users (id),
  reviewed_at TIMESTAMPTZ,
  review_notes TEXT,
  decided_by BIGINT REFERENCES users (id),
  decided_at TIMESTAMPTZ,
  decision_notes TEXT,
  approved_amount BIGINT,
  agreement_document_id BIGINT,
  accepted_at TIMESTAMPTZ,
  is_simulated BOOLEAN NOT NULL DEFAULT TRUE,
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX loan_applications_status_idx ON loan_applications (status, submitted_at);

CREATE TABLE loans (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  reference TEXT NOT NULL UNIQUE,
  application_id BIGINT NOT NULL UNIQUE REFERENCES loan_applications (id),
  customer_id BIGINT NOT NULL REFERENCES customers (id),
  account_id BIGINT NOT NULL REFERENCES accounts (id),
  product_id BIGINT NOT NULL REFERENCES loan_products (id),
  currency TEXT NOT NULL CHECK (currency IN ('USD', 'ZWG')),
  principal BIGINT NOT NULL CHECK (principal > 0),
  monthly_rate_bps INT NOT NULL,
  term_months INT NOT NULL,
  admin_fee BIGINT NOT NULL DEFAULT 0,
  instalment BIGINT NOT NULL,
  repayment_day INT NOT NULL,
  total_interest BIGINT NOT NULL,
  apr_bps INT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'CLOSED', 'WRITTEN_OFF')),
  disbursed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  disbursed_on DATE NOT NULL DEFAULT current_date,
  disbursement_entry_id BIGINT REFERENCES journal_entries (id),
  first_due_date DATE NOT NULL,
  maturity_date DATE NOT NULL,
  closed_at TIMESTAMPTZ,
  principal_outstanding BIGINT NOT NULL,
  days_past_due INT NOT NULL DEFAULT 0,
  arrears_bucket TEXT NOT NULL DEFAULT 'CURRENT',
  provision_amount BIGINT NOT NULL DEFAULT 0,
  is_simulated BOOLEAN NOT NULL DEFAULT TRUE
);
CREATE INDEX loans_status_idx ON loans (status);
CREATE INDEX loans_customer_idx ON loans (customer_id);

CREATE TABLE loan_schedule (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  loan_id BIGINT NOT NULL REFERENCES loans (id),
  no INT NOT NULL,
  due_date DATE NOT NULL,
  principal_due BIGINT NOT NULL,
  interest_due BIGINT NOT NULL,
  fees_due BIGINT NOT NULL DEFAULT 0,
  principal_paid BIGINT NOT NULL DEFAULT 0,
  interest_paid BIGINT NOT NULL DEFAULT 0,
  fees_paid BIGINT NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'SCHEDULED' CHECK (status IN ('SCHEDULED', 'DUE', 'PARTIAL', 'PAID', 'OVERDUE', 'CANCELLED')),
  interest_accrued BOOLEAN NOT NULL DEFAULT FALSE,
  paid_at TIMESTAMPTZ,
  paid_on DATE,
  UNIQUE (loan_id, no)
);
CREATE INDEX loan_schedule_due_idx ON loan_schedule (due_date, status);

CREATE TABLE loan_repayments (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  reference TEXT NOT NULL UNIQUE,
  loan_id BIGINT NOT NULL REFERENCES loans (id),
  amount BIGINT NOT NULL CHECK (amount > 0),
  principal_part BIGINT NOT NULL,
  interest_part BIGINT NOT NULL,
  fees_part BIGINT NOT NULL DEFAULT 0,
  type TEXT NOT NULL CHECK (type IN ('SCHEDULED', 'PARTIAL', 'EARLY_SETTLEMENT')),
  source_account_id BIGINT REFERENCES accounts (id),
  journal_entry_id BIGINT REFERENCES journal_entries (id),
  created_by BIGINT REFERENCES users (id),
  paid_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE loan_provision_log (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  as_of DATE NOT NULL,
  currency TEXT NOT NULL,
  total_exposure BIGINT NOT NULL,
  required_provision BIGINT NOT NULL,
  adjustment BIGINT NOT NULL,
  journal_entry_id BIGINT REFERENCES journal_entries (id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
