-- Savings products can calculate interest in more than one way. The existing column held only DAILY_BALANCE or NONE; it now also
-- supports MINIMUM_BALANCE (interest on the lowest closing balance held in the calendar month), and the day-count basis is limited
-- to the two conventions in real use. Snapshots of each day's closing balance are kept for the minimum-balance method, in their own
-- table so they never appear as zero-value accruals in interest runs.
ALTER TABLE savings_products DROP CONSTRAINT IF EXISTS savings_products_interest_method_check;
ALTER TABLE savings_products ADD CONSTRAINT savings_products_interest_method_check CHECK (interest_method IN ('DAILY_BALANCE', 'MINIMUM_BALANCE', 'NONE'));
ALTER TABLE savings_products ADD CONSTRAINT savings_products_day_count_check CHECK (day_count IN (360, 365));

CREATE TABLE interest_balance_snapshots (
  account_id BIGINT NOT NULL REFERENCES accounts (id),
  snapshot_date DATE NOT NULL,
  balance BIGINT NOT NULL CHECK (balance >= 0),
  PRIMARY KEY (account_id, snapshot_date)
);
