import { Db, one, query } from '../db/pool';
import { Currency, applyBps } from '../lib/money';
import { badRequest } from '../lib/errors';
import { monthStart } from '../lib/dates';
import { getBusinessDate, getSetting } from './settings';

export type FeeKind =
  | 'TRANSFER' | 'WITHDRAWAL' | 'DEPOSIT' | 'BALANCE_ENQUIRY' | 'CARD_ISSUE' | 'CARD_REPLACE' | 'QR_PAYMENT'
  | 'ACCOUNT_MONTHLY' | 'STATEMENT' | 'LOAN_PROCESSING' | 'LOAN_LATE' | 'EARLY_CLOSURE';

export interface ChargeLine {
  code: string;
  name: string;
  amount: number;
  kind: 'FEE' | 'LEVY';
  ledgerCode: string;
}

export interface ChargePreview {
  lines: ChargeLine[];
  fees: number;
  levies: number;
  total: number;
}

/**
 * Hard guardrails taken from the Reserve Bank of Zimbabwe's 2026 Monetary Policy Statement (effective 31 March 2026),
 * which binds banks and deposit-taking microfinance institutions. They are enforced when a charge is configured and
 * again whenever a charge is calculated, so a mis-set tariff can never over-charge a customer.
 */
export const RBZ_RULES = {
  withdrawalFeeMaxBps: 200, // cash withdrawal fees: 2% of the amount withdrawn at most
  zeroFeeKinds: ['DEPOSIT', 'BALANCE_ENQUIRY'] as FeeKind[], // cash deposits and balance enquiries must be free
  freeTransactionUpToUsd: 500, // transactions of US$5 or less carry no charge
  monthlyFeeExemptBalanceUsd: 10_000, // no monthly fee on accounts holding US$100 or less
  cardFeeAtCostOnly: true, // card issue and replacement fees may not exceed the cost of providing the service
  retailPaymentFeeMaxBps: 150, // card payments at a merchant (point of sale): 1.5% of the payment at most...
  retailPaymentFeeMaxUsd: 2000, // ...and never more than US$20, with no minimum fee
};

async function referenceRate(db: Db): Promise<number> {
  return getSetting(db, 'system.reference_rate_zwg_per_usd');
}

const toCurrency = (usdMinor: number, currency: Currency, rate: number) => (currency === 'USD' ? usdMinor : Math.round((usdMinor * rate) / 100) * 100);

export interface FeeRow {
  code: string;
  name: string;
  applies_to: FeeKind;
  currency: Currency;
  calc: 'FLAT' | 'PERCENT';
  flat_amount: number;
  percent_bps: number;
  min_amount: number;
  max_amount: number | null;
  free_per_month: number;
  exempt_amount_up_to: number;
  exempt_balance_up_to: number;
  active: boolean;
  basis_note?: string | null;
}

/** Throws a clear message when a tariff would break an RBZ rule. */
export async function validateFeeConfig(db: Db, row: FeeRow): Promise<void> {
  const rate = await referenceRate(db);
  if (RBZ_RULES.zeroFeeKinds.includes(row.applies_to) && row.active && (row.flat_amount > 0 || row.percent_bps > 0)) {
    throw badRequest(`${row.applies_to === 'DEPOSIT' ? 'Cash deposits' : 'Balance enquiries'} must be free under the RBZ 2026 directive`, 'RBZ_RULE');
  }
  if (row.applies_to === 'WITHDRAWAL') {
    if (row.calc === 'PERCENT' && row.percent_bps > RBZ_RULES.withdrawalFeeMaxBps) throw badRequest('Cash withdrawal fees may not exceed 2% of the amount withdrawn (RBZ 2026 directive)', 'RBZ_RULE');
  }
  if (row.applies_to === 'QR_PAYMENT' && row.active) {
    if (row.calc !== 'PERCENT') throw badRequest('A charge on card payments is a percentage of the payment, with no flat or minimum amount (RBZ 2026 directive)', 'RBZ_RULE');
    if (row.percent_bps > RBZ_RULES.retailPaymentFeeMaxBps) throw badRequest('Card payment charges may not exceed 1.5% of the payment (RBZ 2026 directive)', 'RBZ_RULE');
    if (row.min_amount > 0) throw badRequest('Card payments may not carry a minimum charge (RBZ 2026 directive)', 'RBZ_RULE');
    if (row.max_amount === null || row.max_amount === undefined || row.max_amount > toCurrency(RBZ_RULES.retailPaymentFeeMaxUsd, row.currency, rate)) {
      throw badRequest('A card payment charge may never exceed US$20 (or the ZiG equivalent), so set that as its largest charge (RBZ 2026 directive)', 'RBZ_RULE');
    }
  }
  if ((row.applies_to === 'WITHDRAWAL' || row.applies_to === 'TRANSFER' || row.applies_to === 'QR_PAYMENT') && row.exempt_amount_up_to < toCurrency(RBZ_RULES.freeTransactionUpToUsd, row.currency, rate)) {
    throw badRequest('Transactions of US$5 or less (or the ZiG equivalent) must carry no charge', 'RBZ_RULE');
  }
  if (row.applies_to === 'ACCOUNT_MONTHLY' && row.exempt_balance_up_to < toCurrency(RBZ_RULES.monthlyFeeExemptBalanceUsd, row.currency, rate)) {
    throw badRequest('Accounts holding US$100 or less (or the ZiG equivalent) must not pay a monthly fee', 'RBZ_RULE');
  }
  if (row.percent_bps > 10_000) throw badRequest('A percentage fee cannot exceed 100%', 'BAD_FEE');
}

async function usedThisMonth(db: Db, kind: FeeKind, accountId: number): Promise<number> {
  const from = monthStart(await getBusinessDate(db));
  if (kind === 'WITHDRAWAL') {
    const r = await one<{ n: number }>(db, `SELECT count(*) AS n FROM withdrawals WHERE account_id = $1 AND status = 'PAID' AND business_date >= $2`, [accountId, from]);
    return r?.n ?? 0;
  }
  if (kind === 'TRANSFER') {
    const r = await one<{ n: number }>(db, `SELECT count(*) AS n FROM transfers WHERE from_account_id = $1 AND status = 'POSTED' AND business_date >= $2`, [accountId, from]);
    return r?.n ?? 0;
  }
  return 0;
}

export async function computeCharges(
  db: Db,
  q: { kind: FeeKind; currency: Currency; amount?: number; accountId?: number; balance?: number; code?: string; ownAccounts?: boolean },
): Promise<ChargePreview> {
  // Moving your own money between your own accounts is not a payment to anyone: no charge, and no transfer tax.
  if (q.ownAccounts) return { lines: [], fees: 0, levies: 0, total: 0 };
  const amount = q.amount ?? 0;
  const rate = await referenceRate(db);
  const rows = await query<FeeRow & { income_ledger_code: string }>(
    db,
    `SELECT * FROM fee_schedule WHERE applies_to = $1 AND currency = $2 AND active ${q.code ? 'AND code = $3' : ''} ORDER BY code`,
    q.code ? [q.kind, q.currency, q.code] : [q.kind, q.currency],
  );
  const lines: ChargeLine[] = [];
  for (const f of rows) {
    if (RBZ_RULES.zeroFeeKinds.includes(f.applies_to)) continue;
    const freeUpTo = Math.max(f.exempt_amount_up_to, f.applies_to === 'WITHDRAWAL' || f.applies_to === 'TRANSFER' || f.applies_to === 'QR_PAYMENT' ? toCurrency(RBZ_RULES.freeTransactionUpToUsd, q.currency, rate) : 0);
    if (amount > 0 && amount <= freeUpTo) continue;
    const exemptBalance = f.applies_to === 'ACCOUNT_MONTHLY' ? Math.max(f.exempt_balance_up_to, toCurrency(RBZ_RULES.monthlyFeeExemptBalanceUsd, q.currency, rate)) : f.exempt_balance_up_to;
    if (q.balance !== undefined && q.balance <= exemptBalance && exemptBalance > 0) continue;
    if (f.free_per_month > 0 && q.accountId && (await usedThisMonth(db, f.applies_to, q.accountId)) < f.free_per_month) continue;
    let fee = f.calc === 'FLAT' ? f.flat_amount : applyBps(amount, f.percent_bps);
    fee = Math.max(fee, f.min_amount);
    if (f.max_amount !== null && f.max_amount !== undefined) fee = Math.min(fee, f.max_amount);
    if (f.applies_to === 'WITHDRAWAL') fee = Math.min(fee, applyBps(amount, RBZ_RULES.withdrawalFeeMaxBps));
    if (f.applies_to === 'QR_PAYMENT') fee = Math.min(applyBps(amount, f.percent_bps), applyBps(amount, RBZ_RULES.retailPaymentFeeMaxBps), toCurrency(RBZ_RULES.retailPaymentFeeMaxUsd, q.currency, rate));
    if (fee > 0) lines.push({ code: f.code, name: f.name, amount: fee, kind: 'FEE', ledgerCode: f.income_ledger_code });
  }
  const levyRows = await query<any>(
    db,
    `SELECT * FROM levies WHERE enabled AND currency = $1 AND $2 = ANY(applies_to)`,
    [q.currency, q.kind],
  );
  for (const l of levyRows) {
    if (amount <= l.exempt_amount_up_to) continue;
    let levy = applyBps(amount, l.percent_bps);
    if (l.cap_amount !== null) levy = Math.min(levy, l.cap_amount);
    if (levy > 0) lines.push({ code: l.code, name: l.name, amount: levy, kind: 'LEVY', ledgerCode: l.payable_ledger_code });
  }
  const fees = lines.filter((l) => l.kind === 'FEE').reduce((s, l) => s + l.amount, 0);
  const levies = lines.filter((l) => l.kind === 'LEVY').reduce((s, l) => s + l.amount, 0);
  return { lines, fees, levies, total: fees + levies };
}

/** What the levy's note says. The rates, the US$5 exemption and the US$10,150 ceiling are the 2026 position; the open point is who must collect it. */
export const IMTT_NOTE = 'A tax collected from the sender for ZIMRA, not a charge by Tatmaq: 2% on US dollar transfers and 1.5% on ZiG (2026 Budget), nothing on transfers of US$5 or less, and at most US$10,150 on any one transfer. Paid over to ZIMRA by the 10th of the next month. Switched off until your accountant confirms how it applies to payments between customers and to card payments.';

/** The default tariff. Deposits are free by law; everything the law lets us charge for is priced, so each paid transaction earns a profit. */
export async function seedChargesAndLimits(db: Db): Promise<void> {
  const rate = await referenceRate(db);
  for (const currency of ['USD', 'ZWG'] as Currency[]) {
    const m = (usd: number) => toCurrency(usd, currency, rate);
    const fees: Array<Partial<FeeRow> & { code: string; name: string; applies_to: FeeKind; income: string }> = [
      { code: 'WD_CASH', name: 'Withdrawal fee', applies_to: 'WITHDRAWAL', calc: 'PERCENT', percent_bps: 200, free_per_month: 0, exempt_amount_up_to: m(500), income: '4210', basis_note: 'Priced at the RBZ ceiling (2% of the amount withdrawn) from the first withdrawal over US$5. A withdrawal costs about US$0.65 to pay out, so every withdrawal above about US$33 earns a profit.' },
      { code: 'TRF_INTERNAL', name: 'Transfer to another Tatmaq customer', applies_to: 'TRANSFER', calc: 'PERCENT', percent_bps: 100, max_amount: m(1000), exempt_amount_up_to: m(500), income: '4210', basis_note: '1% of the amount, never more than US$10. Transfers of US$5 or less are free (RBZ), and so are transfers between your own accounts.' },
      { code: 'QR_MERCHANT', name: 'Merchant charge on card payments', applies_to: 'QR_PAYMENT', calc: 'PERCENT', percent_bps: 150, max_amount: m(2000), exempt_amount_up_to: m(500), income: '4210', basis_note: 'Paid by the merchant, out of each card payment: 1.5% at most, never more than US$20 and with no minimum charge, and none on payments of US$5 or less (RBZ 2026 directive).' },
      { code: 'ACCT_MONTHLY', name: 'Monthly account fee', applies_to: 'ACCOUNT_MONTHLY', calc: 'FLAT', flat_amount: 0, exempt_balance_up_to: m(10_000), income: '4200', basis_note: 'Policy model: no monthly account fee. RBZ already bans it on balances up to US$100.' },
      { code: 'CARD_ISSUE_PHYSICAL', name: 'Physical card issue fee', applies_to: 'CARD_ISSUE', calc: 'FLAT', flat_amount: m(300), income: '4220', basis_note: 'At cost only (RBZ 2026 directive). Confirm the unit cost of producing a card.' },
      { code: 'CARD_ISSUE_VIRTUAL', name: 'Virtual card issue fee', applies_to: 'CARD_ISSUE', calc: 'FLAT', flat_amount: 0, income: '4220', basis_note: 'Virtual cards are free by default.' },
      { code: 'CARD_REPLACE', name: 'Card replacement fee', applies_to: 'CARD_REPLACE', calc: 'FLAT', flat_amount: m(300), income: '4220', basis_note: 'At cost only (RBZ 2026 directive).' },
      { code: 'STATEMENT_PAPER', name: 'Paper statement', applies_to: 'STATEMENT', calc: 'FLAT', flat_amount: m(100), income: '4200', active: false, basis_note: 'Digital statements are always free.' },
      { code: 'LOAN_LATE', name: 'Late payment fee', applies_to: 'LOAN_LATE', calc: 'FLAT', flat_amount: 0, income: '4230', basis_note: 'Policy model: no penalty charges. The in duplum rule also applies.' },
      { code: 'EARLY_CLOSURE', name: 'Fixed deposit early closure fee', applies_to: 'EARLY_CLOSURE', calc: 'FLAT', flat_amount: 0, income: '4200', basis_note: 'Early closure forfeits part of the interest instead (see product terms).' },
    ];
    for (const f of fees) {
      await query(
        db,
        `INSERT INTO fee_schedule (code, name, applies_to, currency, calc, flat_amount, percent_bps, max_amount, free_per_month, exempt_amount_up_to, exempt_balance_up_to, income_ledger_code, active, basis_note)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) ON CONFLICT (code, currency) DO NOTHING`,
        [f.code, f.name, f.applies_to, currency, f.calc ?? 'FLAT', f.flat_amount ?? 0, f.percent_bps ?? 0, f.max_amount ?? null, f.free_per_month ?? 0, f.exempt_amount_up_to ?? 0, f.exempt_balance_up_to ?? 0, f.income, f.active ?? true, f.basis_note ?? null],
      );
    }
    await query(
      db,
      `INSERT INTO levies (code, name, applies_to, currency, percent_bps, cap_amount, exempt_amount_up_to, enabled, basis_note)
       VALUES ('IMTT', 'Intermediated Money Transfer Tax (IMTT)', ARRAY['TRANSFER','QR_PAYMENT'], $1, $2, $3, $4, FALSE, $5) ON CONFLICT (code, currency) DO NOTHING`,
      [currency, currency === 'USD' ? 200 : 150, m(1_015_000), m(500), IMTT_NOTE],
    );
    const tiers: Array<[string, number[]]> = [
      // max_balance, per_txn, daily_wd, monthly_wd, daily_trf, monthly_trf, otp_threshold, approval_threshold, min_withdrawal   (US$ in minor units)
      // The smallest withdrawal is US$35: the first round figure at which the 2% charge the Reserve Bank allows covers the cost of paying one out.
      ['TIER1', [50_000, 10_000, 10_000, 50_000, 10_000, 50_000, 5_000, 10_000, 3_500]],
      ['TIER2', [500_000, 50_000, 50_000, 500_000, 50_000, 500_000, 10_000, 50_000, 3_500]],
      ['TIER3', [5_000_000, 200_000, 200_000, 2_000_000, 200_000, 2_000_000, 20_000, 100_000, 3_500]],
      ['BUSINESS', [5_000_000, 300_000, 300_000, 3_000_000, 300_000, 3_000_000, 20_000, 100_000, 3_500]],
    ];
    for (const [tier, v] of tiers) {
      const x = v.map((n) => toCurrency(n, currency, rate));
      await query(
        db,
        `INSERT INTO limit_policies (tier, currency, max_balance, per_txn_limit, daily_withdrawal, monthly_withdrawal, daily_transfer, monthly_transfer, otp_threshold, approval_threshold, min_withdrawal)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT (tier, currency) DO NOTHING`,
        [tier, currency, ...x],
      );
    }
  }
}
