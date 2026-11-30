-- The smallest withdrawal.
--
-- The Reserve Bank caps the charge on a withdrawal at 2% and makes the first US$5 free, and paying one out costs about US$0.65, so a withdrawal
-- smaller than about US$33 can never cover its own cost. Each tier now has a smallest withdrawal (a customer can always take out everything in
-- an account, whatever its size), set to US$35, the first round figure at which the 2% charge covers the cost. It is a limit like the others:
-- changed under Charges and limits, with a second person's approval, and shown to customers on the Rates and charges page.
--
-- A fresh installation has no limit rows yet when this runs; its defaults are written by the seed (fees.ts), which holds the same numbers.
ALTER TABLE limit_policies ADD COLUMN min_withdrawal BIGINT NOT NULL DEFAULT 0 CHECK (min_withdrawal >= 0);

UPDATE limit_policies SET min_withdrawal = CASE
  WHEN currency = 'USD' THEN 3500
  ELSE round(3500 * COALESCE((SELECT (value #>> '{}')::numeric FROM system_settings WHERE key = 'system.reference_rate_zwg_per_usd'), 26.7) / 100)::bigint * 100
END
WHERE min_withdrawal = 0;
