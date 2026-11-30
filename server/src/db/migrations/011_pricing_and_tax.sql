-- Pricing that earns, and the tax facts, brought up to date.
--
-- Every change below applies only to a row that is still exactly as the earlier release created it, so anything an administrator has already
-- adjusted is left alone. A fresh installation has none of these rows yet when this runs; its defaults are written by the seed (fees.ts and
-- products.ts), which holds the same numbers.

-- Card payments at a merchant carry a charge, so the fee schedule can now name them.
ALTER TABLE fee_schedule DROP CONSTRAINT IF EXISTS fee_schedule_applies_to_check;
ALTER TABLE fee_schedule ADD CONSTRAINT fee_schedule_applies_to_check CHECK (applies_to IN (
  'TRANSFER', 'WITHDRAWAL', 'DEPOSIT', 'BALANCE_ENQUIRY', 'CARD_ISSUE', 'CARD_REPLACE', 'QR_PAYMENT',
  'ACCOUNT_MONTHLY', 'STATEMENT', 'LOAN_PROCESSING', 'LOAN_LATE', 'EARLY_CLOSURE'
));

-- Salary loans: 7.50% a month for the private sector and 7.75% for the civil service (was 4% and 5%), a US$100 smallest loan (was US$20) and a
-- three-month shortest term (was one). With the 3% admin fee that is 9.2% and 9.45% a month all-in at the shortest term, under the Reserve
-- Bank's ceiling of 10%, and every loan the products allow now earns a profit (the old prices lost money on small loans).
UPDATE loan_products SET monthly_rate_bps = 750, min_amount = 10000, min_term_months = 3, updated_at = now()
 WHERE code = 'PAYROLL-PRIVATE-USD' AND monthly_rate_bps = 400 AND min_amount = 2000 AND min_term_months = 1;
UPDATE loan_products SET monthly_rate_bps = 775, min_amount = 10000, min_term_months = 3, updated_at = now()
 WHERE code = 'PAYROLL-CIVIL-USD' AND monthly_rate_bps = 500 AND min_amount = 2000 AND min_term_months = 1;

-- Withdrawals: the Reserve Bank's ceiling of 2% from the first withdrawal over US$5 (was two free a month, then 1%).
UPDATE fee_schedule SET percent_bps = 200, free_per_month = 0, updated_at = now(),
       basis_note = 'Priced at the RBZ ceiling (2% of the amount withdrawn) from the first withdrawal over US$5. A withdrawal costs about US$0.65 to pay out, so every withdrawal above about US$33 earns a profit.'
 WHERE code = 'WD_CASH' AND calc = 'PERCENT' AND percent_bps = 100 AND free_per_month = 2;

-- Transfers to another customer: 1%, never more than US$10 (was free). Transfers of US$5 or less, and between a customer's own accounts, stay free.
UPDATE fee_schedule SET calc = 'PERCENT', percent_bps = 100, flat_amount = 0, updated_at = now(),
       max_amount = CASE WHEN currency = 'USD' THEN 1000 ELSE 26700 END,
       basis_note = '1% of the amount, never more than US$10. Transfers of US$5 or less are free (RBZ), and so are transfers between your own accounts.'
 WHERE code = 'TRF_INTERNAL' AND calc = 'FLAT' AND flat_amount = 0 AND percent_bps = 0;

-- The merchant's charge on a card payment: 1.5% at most, never more than US$20, no minimum, and none on payments of US$5 or less.
INSERT INTO fee_schedule (code, name, applies_to, currency, calc, flat_amount, percent_bps, max_amount, exempt_amount_up_to, income_ledger_code, active, basis_note)
SELECT 'QR_MERCHANT', 'Merchant charge on card payments', 'QR_PAYMENT', c, 'PERCENT', 0, 150,
       CASE WHEN c = 'USD' THEN 2000 ELSE 53400 END, CASE WHEN c = 'USD' THEN 500 ELSE 13400 END, '4210', TRUE,
       'Paid by the merchant, out of each card payment: 1.5% at most, never more than US$20 and with no minimum charge, and none on payments of US$5 or less (RBZ 2026 directive).'
  FROM (VALUES ('USD'), ('ZWG')) AS v(c)
ON CONFLICT (code, currency) DO NOTHING;

-- The transfer tax (IMTT): the 2026 position. US$5 exempt, at most US$10,150 on one transfer, and card payments covered as well as transfers.
-- It stays switched off, as before, until an accountant confirms it applies; it is only brought up to date here.
UPDATE levies SET applies_to = ARRAY['TRANSFER', 'QR_PAYMENT'], updated_at = now(),
       exempt_amount_up_to = CASE WHEN currency = 'USD' THEN 500 ELSE 13400 END,
       cap_amount = CASE WHEN currency = 'USD' THEN 1015000 ELSE 27100500 END,
       basis_note = 'A tax collected from the sender for ZIMRA, not a charge by Tatmaq: 2% on US dollar transfers and 1.5% on ZiG (2026 Budget), nothing on transfers of US$5 or less, and at most US$10,150 on any one transfer. Paid over to ZIMRA by the 10th of the next month. Switched off until your accountant confirms how it applies to payments between customers and to card payments.'
 WHERE code = 'IMTT' AND NOT enabled AND exempt_amount_up_to = 0;
