import { Db, one, query, Tx } from '../db/pool';
import { Currency, formatMinor } from '../lib/money';
import { badRequest, notFound, unprocessable } from '../lib/errors';
import { Actor, RequestCtx } from '../types';
import { audit } from './audit';
import { canOfferDepositInterest } from './gate';

/**
 * Reserve Bank of Zimbabwe minimum deposit rates (basis points). The 2026 Monetary Policy Statement kept them at
 * ZiG 5% / 7.5% and US$ 2.5% / 4% for savings / time deposits. A product below its floor cannot be saved.
 */
export const RBZ_DEPOSIT_FLOORS: Record<Currency, { savings: number; time: number }> = {
  USD: { savings: 250, time: 400 },
  ZWG: { savings: 500, time: 750 },
};

export interface SavingsProductInput {
  code: string;
  name: string;
  category: 'CURRENT' | 'SAVINGS' | 'FIXED_TERM' | 'BUSINESS';
  currency: Currency;
  annualRateBps: number;
  payoutFrequency: 'MONTHLY' | 'QUARTERLY' | 'AT_MATURITY';
  minOpeningDeposit: number;
  minBalance: number;
  minBalanceForInterest: number;
  termDays: number | null;
  earlyWithdrawalPenaltyBps: number;
  withdrawalNoticeDays: number;
  freeWithdrawalsPerMonth: number | null;
  active: boolean;
  description?: string | null;
  /** DAILY_BALANCE: interest on each day's closing balance. MINIMUM_BALANCE: interest on the lowest closing balance in the month. */
  interestMethod?: 'DAILY_BALANCE' | 'MINIMUM_BALANCE' | 'NONE';
  /** 365 (actual days over 365) or 360 (actual days over 360). */
  dayCount?: 360 | 365;
}

export const INTEREST_METHODS = ['DAILY_BALANCE', 'MINIMUM_BALANCE', 'NONE'] as const;

const PAYOUT_WORDS: Record<string, string> = { MONTHLY: 'every month', QUARTERLY: 'every three months', AT_MATURITY: 'when the deposit matures' };

/** The calculation in plain words, shown to customers before they open a product and again on their savings page. */
export function interestExplanation(p: { annualRateBps: number; interestMethod?: string; dayCount?: number; payoutFrequency: string; minBalanceForInterest: number; currency: Currency; category: string }): string {
  if (p.annualRateBps <= 0 || p.interestMethod === 'NONE') return 'This account does not pay interest.';
  const rate = `${(p.annualRateBps / 100).toFixed(2)}% a year`;
  const days = p.dayCount === 360 ? 'the actual number of days over 360' : 'the actual number of days over 365';
  const floor = p.minBalanceForInterest > 0 ? ` Interest is earned only while your balance is at least ${formatMinor(p.minBalanceForInterest, p.currency)}.` : '';
  const paid = ` It is added up as "accrued", checked and approved by our team, and paid ${PAYOUT_WORDS[p.payoutFrequency] ?? 'on the schedule shown'}.`;
  if (p.interestMethod === 'MINIMUM_BALANCE') {
    return `Interest is worked out once a month on the lowest balance you held that month, at ${rate}, using ${days}.${floor}${paid} Keeping your balance up all month earns more.`;
  }
  return `Interest is worked out every day on your closing balance at ${rate}, using ${days}.${floor}${paid}`;
}

export function validateProduct(p: SavingsProductInput) {
  const floors = RBZ_DEPOSIT_FLOORS[p.currency];
  if (p.category === 'SAVINGS' && p.active && p.annualRateBps < floors.savings) {
    throw badRequest(`Savings accounts must pay at least the RBZ minimum of ${floors.savings / 100}% in ${p.currency}`, 'RBZ_RULE');
  }
  if (p.category === 'FIXED_TERM' && p.active && p.annualRateBps < floors.time) {
    throw badRequest(`Time deposits must pay at least the RBZ minimum of ${floors.time / 100}% in ${p.currency}`, 'RBZ_RULE');
  }
  if (p.category === 'FIXED_TERM' && (!p.termDays || p.termDays < 1)) throw badRequest('A fixed-term product needs a term in days', 'BAD_PRODUCT');
  if (p.category !== 'FIXED_TERM' && p.termDays) throw badRequest('Only fixed-term products have a term', 'BAD_PRODUCT');
  if (p.annualRateBps < 0 || p.annualRateBps > 10_000) throw badRequest('Interest rate must be between 0% and 100%', 'BAD_PRODUCT');
  if (p.category === 'CURRENT' || p.category === 'BUSINESS') {
    if (p.annualRateBps !== 0) throw badRequest('Current and business accounts do not pay interest in this configuration', 'BAD_PRODUCT');
  }
  const method = p.interestMethod ?? 'DAILY_BALANCE';
  if (!INTEREST_METHODS.includes(method)) throw badRequest('Choose a valid interest calculation method', 'BAD_PRODUCT');
  if (p.dayCount !== undefined && p.dayCount !== 360 && p.dayCount !== 365) throw badRequest('Days in a year must be 360 or 365', 'BAD_PRODUCT');
  if (method === 'NONE' && p.annualRateBps > 0) throw badRequest('A product that pays interest needs a calculation method', 'BAD_PRODUCT');
  if (method === 'MINIMUM_BALANCE' && (p.category !== 'SAVINGS' || p.payoutFrequency !== 'MONTHLY')) {
    throw badRequest('The lowest-balance method suits savings accounts that pay interest monthly', 'BAD_PRODUCT');
  }
}

export const productView = (r: any) => ({
  id: r.id, code: r.code, name: r.name, category: r.category, currency: r.currency as Currency, annualRateBps: r.annual_rate_bps,
  payoutFrequency: r.payout_frequency, minOpeningDeposit: r.min_opening_deposit, minBalance: r.min_balance, minBalanceForInterest: r.min_balance_for_interest,
  termDays: r.term_days, earlyWithdrawalPenaltyBps: r.early_withdrawal_penalty_bps, withdrawalNoticeDays: r.withdrawal_notice_days,
  freeWithdrawalsPerMonth: r.free_withdrawals_per_month, active: r.active, description: r.description,
  interestMethod: r.interest_method as 'DAILY_BALANCE' | 'MINIMUM_BALANCE' | 'NONE', dayCount: r.day_count as number,
  interestExplanation: interestExplanation({ annualRateBps: r.annual_rate_bps, interestMethod: r.interest_method, dayCount: r.day_count, payoutFrequency: r.payout_frequency, minBalanceForInterest: r.min_balance_for_interest, currency: r.currency, category: r.category }),
});

export async function listProducts(db: Db, opts: { activeOnly?: boolean; category?: string } = {}) {
  const rows = await query<any>(
    db,
    `SELECT * FROM savings_products WHERE ($1::boolean IS NOT TRUE OR active) AND ($2::text IS NULL OR category = $2) ORDER BY currency, category, annual_rate_bps`,
    [opts.activeOnly ?? false, opts.category ?? null],
  );
  return rows.map(productView);
}

export async function getProduct(db: Db, id: number) {
  const r = await one<any>(db, 'SELECT * FROM savings_products WHERE id = $1', [id]);
  if (!r) throw notFound('Product not found');
  return productView(r);
}

export async function saveProduct(tx: Tx, input: SavingsProductInput & { id?: number }, actor: Actor, ctx: RequestCtx) {
  validateProduct(input);
  if (input.active && input.annualRateBps > 0 && !(await canOfferDepositInterest(tx))) {
    throw unprocessable('Interest on deposits can only be offered under a deposit-taking licence. Set the rate to 0, or record the licence first.', 'INTEREST_NOT_AUTHORISED');
  }
  const before = input.id ? await one<any>(tx, 'SELECT * FROM savings_products WHERE id = $1', [input.id]) : null;
  const values = [
    input.code, input.name, input.category, input.currency, input.annualRateBps, input.payoutFrequency, input.minOpeningDeposit, input.minBalance,
    input.minBalanceForInterest, input.termDays, input.earlyWithdrawalPenaltyBps, input.withdrawalNoticeDays, input.freeWithdrawalsPerMonth, input.active, input.description ?? null,
    input.interestMethod ?? (input.annualRateBps > 0 ? 'DAILY_BALANCE' : 'NONE'), input.dayCount ?? 365,
  ];
  let id = input.id;
  if (id) {
    await query(
      tx,
      `UPDATE savings_products SET code=$1, name=$2, category=$3, currency=$4, annual_rate_bps=$5, payout_frequency=$6, min_opening_deposit=$7, min_balance=$8,
              min_balance_for_interest=$9, term_days=$10, early_withdrawal_penalty_bps=$11, withdrawal_notice_days=$12, free_withdrawals_per_month=$13, active=$14, description=$15, interest_method=$16, day_count=$17, updated_at = now()
        WHERE id = $18`,
      [...values, id],
    );
  } else {
    const row = await one<{ id: number }>(
      tx,
      `INSERT INTO savings_products (code, name, category, currency, annual_rate_bps, payout_frequency, min_opening_deposit, min_balance, min_balance_for_interest,
                                     term_days, early_withdrawal_penalty_bps, withdrawal_notice_days, free_withdrawals_per_month, active, description, interest_method, day_count)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) RETURNING id`,
      values,
    );
    id = row!.id;
  }
  await audit(tx, {
    actor, ctx, action: before ? 'PRODUCT_UPDATED' : 'PRODUCT_CREATED', entityType: 'savings_product', entityId: id,
    summary: `${before ? 'Updated' : 'Created'} product ${input.code} at ${input.annualRateBps / 100}%`,
    before: before ? { rateBps: before.annual_rate_bps, active: before.active } : null, after: { rateBps: input.annualRateBps, active: input.active },
  });
  return id!;
}

/** Interest rates follow the policy model: a little above inflation and always above the RBZ floor. */
export async function seedSavingsProducts(db: Db): Promise<void> {
  const defs: Array<[string, string, SavingsProductInput['category'], Currency, number, SavingsProductInput['payoutFrequency'], number, number | null, number, string]> = [
    ['CUR-USD', 'Tatmaq Current Account (USD)', 'CURRENT', 'USD', 0, 'MONTHLY', 0, null, 0, 'For everyday deposits, withdrawals and transfers.'],
    ['SAV-USD', 'Tatmaq Everyday Savings (USD)', 'SAVINGS', 'USD', 400, 'MONTHLY', 100, null, 0, 'Interest from the first dollar, paid monthly. Withdraw any time.'],
    ['FD90-USD', '90-day Fixed Deposit (USD)', 'FIXED_TERM', 'USD', 550, 'AT_MATURITY', 5_000, 90, 5000, 'Lock funds for 90 days for a higher rate.'],
    ['FD180-USD', '180-day Fixed Deposit (USD)', 'FIXED_TERM', 'USD', 650, 'AT_MATURITY', 5_000, 180, 5000, 'Lock funds for 180 days.'],
    ['FD365-USD', '12-month Fixed Deposit (USD)', 'FIXED_TERM', 'USD', 800, 'AT_MATURITY', 5_000, 365, 5000, 'Lock funds for a year for our best rate.'],
    ['BUS-USD', 'Tatmaq Business Account (USD)', 'BUSINESS', 'USD', 0, 'MONTHLY', 0, null, 0, 'Keep business money separate from personal money.'],
    ['CUR-ZWG', 'Tatmaq Current Account (ZiG)', 'CURRENT', 'ZWG', 0, 'MONTHLY', 0, null, 0, 'For everyday deposits, withdrawals and transfers.'],
    ['SAV-ZWG', 'Tatmaq Everyday Savings (ZiG)', 'SAVINGS', 'ZWG', 600, 'MONTHLY', 2_670, null, 0, 'Interest from the first ZiG, paid monthly.'],
    ['FD90-ZWG', '90-day Fixed Deposit (ZiG)', 'FIXED_TERM', 'ZWG', 900, 'AT_MATURITY', 133_500, 90, 5000, 'Lock funds for 90 days.'],
    ['FD180-ZWG', '180-day Fixed Deposit (ZiG)', 'FIXED_TERM', 'ZWG', 1000, 'AT_MATURITY', 133_500, 180, 5000, 'Lock funds for 180 days.'],
    ['BUS-ZWG', 'Tatmaq Business Account (ZiG)', 'BUSINESS', 'ZWG', 0, 'MONTHLY', 0, null, 0, 'Keep business money separate from personal money.'],
  ];
  for (const [code, name, category, currency, rate, payout, minOpen, term, penalty, description] of defs) {
    await query(
      db,
      `INSERT INTO savings_products (code, name, category, currency, annual_rate_bps, payout_frequency, min_opening_deposit, term_days, early_withdrawal_penalty_bps, description)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT (code) DO NOTHING`,
      [code, name, category, currency, rate, payout, minOpen, term, penalty, description],
    );
  }
}

export async function seedLoanProducts(db: Db): Promise<void> {
  const base = {
    // The US$100 smallest loan and three-month shortest term are what keep every loan above break-even and under the RBZ's 10% a month ceiling
    // (see pricing.ts): with the 3% admin fee, 7.50% and 7.75% a month come to 9.2% and 9.45% all-in at the shortest term.
    admin: 300, minAmount: 10_000, maxFirst: 100_000, first: 100, repeat: 200, minTerm: 3, maxTerm: 12, dti: 4000, cap: 5000, repaid: 5000, ontime: 3, active: 1,
  };
  const defs: Array<[string, string, 'PRIVATE' | 'CIVIL', number, string]> = [
    ['PAYROLL-PRIVATE-USD', 'Salary Loan - private sector (USD)', 'PRIVATE', 750, 'For permanent employees whose employer deducts repayments from payroll.'],
    ['PAYROLL-CIVIL-USD', 'Salary Loan - civil service (USD)', 'CIVIL', 775, 'For civil servants. Repayments are collected on payday.'],
  ];
  for (const [code, name, segment, rate, description] of defs) {
    await query(
      db,
      `INSERT INTO loan_products (code, name, segment, currency, monthly_rate_bps, admin_fee_bps, min_amount, max_first_amount, first_multiple_x100, repeat_multiple_x100,
                                  min_term_months, max_term_months, max_dti_bps, legal_dti_cap_bps, min_repaid_bps_before_new, min_ontime_before_new, max_active_loans, description)
       VALUES ($1,$2,$3,'USD',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) ON CONFLICT (code) DO NOTHING`,
      [code, name, segment, rate, base.admin, base.minAmount, base.maxFirst, base.first, base.repeat, base.minTerm, base.maxTerm, base.dti, base.cap, base.repaid, base.ontime, base.active, description],
    );
  }
}
