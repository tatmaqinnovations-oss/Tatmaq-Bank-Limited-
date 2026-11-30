import { Db, Tx, one, query } from '../db/pool';
import { Currency, CURRENCIES, formatMinor } from '../lib/money';
import { isMonthEnd, monthStart } from '../lib/dates';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors';
import { nextRef } from '../lib/ids';
import { Actor, RequestCtx } from '../types';
import { audit } from './audit';
import { sys } from './chart';
import { credit, debit, postEntry } from './ledger';
import { canOfferDepositInterest } from './gate';
import { notify } from './notifications';
import { getSetting } from './settings';

const MICRO = 1_000_000n;

/** Daily interest in micro-cents (1e-6 of a cent): balance x annual rate / day count, truncated (never over-credits). */
export function dailyInterestMicro(balanceCents: number, rateBps: number, dayCount: number): number {
  if (balanceCents <= 0 || rateBps <= 0) return 0;
  return Number((BigInt(balanceCents) * BigInt(rateBps) * MICRO) / (10_000n * BigInt(dayCount)));
}

/** Interest for a number of days at one balance, in micro-cents, truncated. The daily method is this with days = 1. */
export function interestMicro(balanceCents: number, rateBps: number, days: number, dayCount: number): number {
  if (balanceCents <= 0 || rateBps <= 0 || days <= 0) return 0;
  return Number((BigInt(balanceCents) * BigInt(rateBps) * BigInt(days) * MICRO) / (10_000n * BigInt(dayCount)));
}

async function getGlCarry(db: Db, currency: Currency): Promise<number> {
  const row = await one<{ value: number }>(db, `SELECT value FROM system_settings WHERE key = $1`, [`interest.gl_carry_micro.${currency}`]);
  return row ? Number(row.value) : 0;
}

async function setGlCarry(db: Db, currency: Currency, micro: number) {
  await query(
    db,
    `INSERT INTO system_settings (key, value) VALUES ($1, to_jsonb($2::bigint)) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [`interest.gl_carry_micro.${currency}`, micro],
  );
}

/**
 * End-of-day accrual for one business date. One row per account per day is written to the interest sub-ledger, and the
 * day's total is posted to the general ledger (expense and interest payable) so the books always show the liability.
 */
export async function accrueInterest(tx: Tx, date: string): Promise<{ accounts: number; byCurrency: Record<string, number> }> {
  // Paying interest on deposits is itself deposit-taking business. Without that licence nothing accrues, whatever a product says.
  if (!(await canOfferDepositInterest(tx))) return { accounts: 0, byCurrency: {} };
  const rows = await query<any>(
    tx,
    `SELECT a.id, a.currency, (-lb.net_debit) AS balance, p.annual_rate_bps, p.day_count, p.min_balance_for_interest, p.interest_method
       FROM accounts a
       JOIN savings_products p ON p.id = a.product_id
       JOIN ledger_balances lb ON lb.ledger_account_id = a.ledger_account_id
      WHERE p.annual_rate_bps > 0 AND p.interest_method IN ('DAILY_BALANCE', 'MINIMUM_BALANCE')
        AND a.category IN ('SAVINGS', 'FIXED_TERM') AND a.status IN ('ACTIVE', 'RESTRICTED', 'SUSPENDED')
        AND (a.category <> 'FIXED_TERM' OR a.matured_at IS NULL)
        AND a.opened_on <= $1::date`,
    [date],
  );
  const totals: Record<string, number> = {};
  let count = 0;
  for (const r of rows) {
    let micro = 0;
    let basis = r.balance as number;
    if (r.interest_method === 'MINIMUM_BALANCE') {
      // Interest on the lowest closing balance held in the calendar month. Each day's closing balance is recorded; the interest is
      // worked out once, on the last day of the month, for every day the account was open that month.
      await query(tx, `INSERT INTO interest_balance_snapshots (account_id, snapshot_date, balance) VALUES ($1,$2,$3) ON CONFLICT (account_id, snapshot_date) DO NOTHING`, [r.id, date, Math.max(r.balance, 0)]);
      if (!isMonthEnd(date)) continue;
      const m = await one<{ lowest: string; days: string }>(tx, `SELECT min(balance) AS lowest, count(*) AS days FROM interest_balance_snapshots WHERE account_id = $1 AND snapshot_date BETWEEN $2 AND $3`, [r.id, monthStart(date), date]);
      basis = Number(m!.lowest);
      if (basis < r.min_balance_for_interest) continue;
      micro = interestMicro(basis, r.annual_rate_bps, Number(m!.days), r.day_count);
    } else {
      if (r.balance < r.min_balance_for_interest) continue;
      micro = interestMicro(r.balance, r.annual_rate_bps, 1, r.day_count);
    }
    if (micro <= 0) continue;
    const ins = await query(
      tx,
      `INSERT INTO interest_accruals (account_id, accrual_date, balance_basis, rate_bps, accrued_micro) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (account_id, accrual_date) DO NOTHING RETURNING id`,
      [r.id, date, basis, r.annual_rate_bps, micro],
    );
    if (ins.length) {
      totals[r.currency] = (totals[r.currency] ?? 0) + micro;
      count++;
    }
  }
  for (const currency of CURRENCIES) {
    const today = totals[currency] ?? 0;
    if (today === 0) continue;
    const carry = await getGlCarry(tx, currency);
    const cents = Math.floor((carry + today) / 1_000_000);
    await setGlCarry(tx, currency, (carry + today) % 1_000_000);
    if (cents > 0) {
      await postEntry(tx, {
        entryType: 'INTEREST_ACCRUAL', description: `Interest accrued on savings and deposits for ${date}`, currency, refPrefix: 'ACR', businessDate: date,
        lines: [debit(await sys(tx, '5100', currency), cents), credit(await sys(tx, '2200', currency), cents)], metadata: { date, micro: today },
      });
    }
  }
  return { accounts: count, byCurrency: totals };
}

export interface InterestRun {
  id: number; reference: string; periodStart: string; periodEnd: string; currency: Currency; status: string; totalPayable: number; accountsCount: number;
  createdBy: number | null; approvedBy: number | null; createdAt: string; approvedAt: string | null; paidAt: string | null; notes: string | null;
}

const runView = (r: any): InterestRun => ({
  id: r.id, reference: r.reference, periodStart: r.period_start, periodEnd: r.period_end, currency: r.currency, status: r.status,
  totalPayable: r.total_payable, accountsCount: r.accounts_count, createdBy: r.created_by, approvedBy: r.approved_by, createdAt: r.created_at,
  approvedAt: r.approved_at, paidAt: r.paid_at, notes: r.notes,
});

export async function listInterestRuns(db: Db) {
  return (await query<any>(db, 'SELECT * FROM interest_runs ORDER BY id DESC LIMIT 100')).map(runView);
}

export async function getInterestRun(db: Db, id: number) {
  const r = await one<any>(db, 'SELECT * FROM interest_runs WHERE id = $1', [id]);
  if (!r) throw notFound('Interest run not found');
  const items = await query<any>(
    db,
    `SELECT i.*, a.account_number, c.full_name FROM interest_run_items i JOIN accounts a ON a.id = i.account_id JOIN customers c ON c.id = a.customer_id WHERE i.run_id = $1 ORDER BY a.account_number`,
    [id],
  );
  return { ...runView(r), items: items.map((i) => ({ accountId: i.account_id, accountNumber: i.account_number, customerName: i.full_name, accruedMicro: i.accrued_micro, payable: i.payable, carryMicro: i.carry_micro, paid: !!i.journal_entry_id })) };
}

/** Gathers every un-assigned accrual up to the period end into a DRAFT run for review. Nothing is paid yet. */
export async function createInterestRun(tx: Tx, input: { periodStart: string; periodEnd: string; currency: Currency; notes?: string }, actor: Actor | null, ctx: RequestCtx) {
  const dup = await one(tx, `SELECT 1 FROM interest_runs WHERE currency = $1 AND period_end = $2 AND status <> 'CANCELLED'`, [input.currency, input.periodEnd]);
  if (dup) throw conflict('An interest run already exists for that period and currency', 'DUPLICATE_RUN');
  const reference = await nextRef(tx, 'INT');
  const run = await one<{ id: number }>(
    tx,
    `INSERT INTO interest_runs (reference, period_start, period_end, currency, created_by, notes) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
    [reference, input.periodStart, input.periodEnd, input.currency, actor && actor.userId > 0 ? actor.userId : null, input.notes ?? null],
  );
  const agg = await query<any>(
    tx,
    `SELECT ia.account_id, SUM(ia.accrued_micro)::bigint AS micro
       FROM interest_accruals ia JOIN accounts a ON a.id = ia.account_id
      WHERE ia.status = 'ACCRUED' AND ia.run_id IS NULL AND ia.accrual_date <= $1 AND a.currency = $2 AND a.status <> 'CLOSED'
      GROUP BY ia.account_id`,
    [input.periodEnd, input.currency],
  );
  let total = 0;
  let accounts = 0;
  for (const r of agg) {
    const carry = (await one<{ carry_micro: number }>(tx, 'SELECT carry_micro FROM interest_carry WHERE account_id = $1', [r.account_id]))?.carry_micro ?? 0;
    const sum = Number(r.micro) + carry;
    const payable = Math.floor(sum / 1_000_000);
    await query(tx, `INSERT INTO interest_run_items (run_id, account_id, accrued_micro, payable, carry_micro) VALUES ($1,$2,$3,$4,$5)`, [run!.id, r.account_id, Number(r.micro), payable, sum % 1_000_000]);
    await query(tx, `UPDATE interest_accruals SET run_id = $1 WHERE account_id = $2 AND status = 'ACCRUED' AND run_id IS NULL AND accrual_date <= $3`, [run!.id, r.account_id, input.periodEnd]);
    total += payable;
    accounts++;
  }
  await query(tx, 'UPDATE interest_runs SET total_payable = $2, accounts_count = $3 WHERE id = $1', [run!.id, total, accounts]);
  await audit(tx, { actor, ctx, action: 'INTEREST_RUN_CREATED', entityType: 'interest_run', entityId: run!.id, summary: `Interest run ${reference}: ${accounts} accounts, ${total / 100} ${input.currency} payable` });
  return { id: run!.id, reference, totalPayable: total, accountsCount: accounts };
}

export async function approveInterestRun(tx: Tx, runId: number, actor: Actor, ctx: RequestCtx) {
  const run = await one<any>(tx, 'SELECT * FROM interest_runs WHERE id = $1 FOR UPDATE', [runId]);
  if (!run) throw notFound('Interest run not found');
  if (run.status !== 'DRAFT') throw conflict('Only draft runs can be approved', 'BAD_STATE');
  if (run.created_by === actor.userId) throw forbidden('A different person must approve an interest run you prepared', 'SELF_APPROVAL');
  await query(tx, `UPDATE interest_runs SET status = 'APPROVED', approved_by = $2, approved_at = now() WHERE id = $1`, [runId, actor.userId]);
  await query(tx, `UPDATE interest_accruals SET status = 'APPROVED' WHERE run_id = $1 AND status = 'ACCRUED'`, [runId]);
  await audit(tx, { actor, ctx, action: 'INTEREST_RUN_APPROVED', entityType: 'interest_run', entityId: runId, summary: `Approved ${run.reference} for payment` });
}

export async function cancelInterestRun(tx: Tx, runId: number, actor: Actor, ctx: RequestCtx) {
  const run = await one<any>(tx, 'SELECT * FROM interest_runs WHERE id = $1 FOR UPDATE', [runId]);
  if (!run) throw notFound('Interest run not found');
  if (!['DRAFT', 'APPROVED'].includes(run.status)) throw conflict('This run can no longer be cancelled', 'BAD_STATE');
  await query(tx, `UPDATE interest_accruals SET run_id = NULL, status = 'ACCRUED' WHERE run_id = $1 AND status IN ('ACCRUED','APPROVED')`, [runId]);
  await query(tx, `DELETE FROM interest_run_items WHERE run_id = $1`, [runId]);
  await query(tx, `UPDATE interest_runs SET status = 'CANCELLED' WHERE id = $1`, [runId]);
  await audit(tx, { actor, ctx, action: 'INTEREST_RUN_CANCELLED', entityType: 'interest_run', entityId: runId, summary: `Cancelled ${run.reference}` });
}

/** Credits the approved interest to customer accounts. Accrued -> approved -> paid are separate, recorded states. */
export async function payInterestRun(tx: Tx, runId: number, actor: Actor, ctx: RequestCtx) {
  const run = await one<any>(tx, 'SELECT * FROM interest_runs WHERE id = $1 FOR UPDATE', [runId]);
  if (!run) throw notFound('Interest run not found');
  if (run.status !== 'APPROVED') throw badRequest('Only approved runs can be paid', 'BAD_STATE');
  const payable = await sys(tx, '2200', run.currency);
  const items = await query<any>(
    tx,
    `SELECT i.*, a.ledger_account_id, a.account_number, c.user_id, c.type AS customer_type FROM interest_run_items i JOIN accounts a ON a.id = i.account_id JOIN customers c ON c.id = a.customer_id WHERE i.run_id = $1 ORDER BY i.account_id`,
    [runId],
  );
  // Where the law makes us hold tax back from interest, the customer is paid the interest less the tax, and the tax is kept for the tax authority.
  const wh = await getSetting(tx, 'tax.interest_withholding');
  const taxPayable = await sys(tx, '2300', run.currency);
  let paidTotal = 0;
  let taxTotal = 0;
  for (const it of items) {
    let entryId: number | null = null;
    if (it.payable > 0) {
      const tax = wh.enabled && wh.rateBps > 0 && (!wh.individualsOnly || it.customer_type === 'INDIVIDUAL') ? Math.round((it.payable * wh.rateBps) / 10_000) : 0;
      const posted = await postEntry(tx, {
        entryType: 'INTEREST_PAYMENT', description: tax > 0 ? `Interest ${run.period_start} to ${run.period_end} (${formatMinor(it.payable, run.currency)} less ${formatMinor(tax, run.currency)} tax withheld)` : `Interest ${run.period_start} to ${run.period_end}`,
        currency: run.currency, refPrefix: 'INT',
        createdBy: run.created_by, approvedBy: actor.userId, sourceType: 'INTEREST_RUN', sourceId: runId, idempotencyKey: `interest:${runId}:${it.account_id}`,
        lines: [debit(payable, it.payable), credit(it.ledger_account_id, it.payable - tax), ...(tax > 0 ? [credit(taxPayable, tax, 'Tax withheld from interest')] : [])],
        metadata: { run: run.reference, gross: it.payable, tax },
      });
      entryId = posted.id;
      paidTotal += it.payable;
      taxTotal += tax;
      await notify(tx, { userId: it.user_id, category: 'INTEREST', title: 'Interest credited', body: `${(it.payable - tax) / 100} ${run.currency} interest was paid into account ${it.account_number} for ${run.period_start} to ${run.period_end}${tax > 0 ? `, after ${tax / 100} ${run.currency} tax was withheld for the Zimbabwe Revenue Authority` : ''}.`, sms: true });
    }
    await query(tx, 'UPDATE interest_run_items SET journal_entry_id = $2 WHERE id = $1', [it.id, entryId]);
    await query(tx, `INSERT INTO interest_carry (account_id, carry_micro) VALUES ($1,$2) ON CONFLICT (account_id) DO UPDATE SET carry_micro = EXCLUDED.carry_micro`, [it.account_id, it.carry_micro]);
  }
  await query(tx, `UPDATE interest_accruals SET status = 'PAID' WHERE run_id = $1`, [runId]);
  await query(tx, `UPDATE interest_runs SET status = 'PAID', paid_by = $2, paid_at = now(), total_payable = $3 WHERE id = $1`, [runId, actor.userId, paidTotal]);
  await audit(tx, { actor, ctx, action: 'INTEREST_RUN_PAID', entityType: 'interest_run', entityId: runId, summary: `Paid ${run.reference}: ${paidTotal / 100} ${run.currency} to ${items.length} accounts${taxTotal > 0 ? `, of which ${taxTotal / 100} ${run.currency} was withheld as tax for ZIMRA` : ''}` });
  return { paidTotal, taxWithheld: taxTotal, accounts: items.length };
}

/** Per-account interest picture for statements and the savings screen. */
export async function interestSummary(db: Db, accountId: number) {
  const row = await one<any>(
    db,
    `SELECT COALESCE(SUM(accrued_micro) FILTER (WHERE status = 'ACCRUED'), 0)::bigint AS accrued,
            COALESCE(SUM(accrued_micro) FILTER (WHERE status = 'APPROVED'), 0)::bigint AS approved,
            COALESCE(SUM(accrued_micro) FILTER (WHERE status = 'PAID'), 0)::bigint AS paid,
            COALESCE(SUM(accrued_micro) FILTER (WHERE status = 'FORFEITED'), 0)::bigint AS forfeited
       FROM interest_accruals WHERE account_id = $1`,
    [accountId],
  );
  const carry = (await one<{ carry_micro: number }>(db, 'SELECT carry_micro FROM interest_carry WHERE account_id = $1', [accountId]))?.carry_micro ?? 0;
  return {
    accrued: Math.floor((Number(row.accrued) + carry) / 1_000_000),
    approvedForPayment: Math.floor(Number(row.approved) / 1_000_000),
    paid: Math.floor(Number(row.paid) / 1_000_000),
    forfeited: Math.floor(Number(row.forfeited) / 1_000_000),
  };
}

/**
 * Everything a customer needs to check their interest: how it is worked out, the recent accruals with the balance each one used,
 * what has been paid, and for the lowest-balance method how this month stands so far.
 */
export async function interestDetail(db: Db, accountId: number) {
  const acct = await one<any>(
    db,
    `SELECT a.id, a.currency, a.category, (-lb.net_debit) AS balance, p.name, p.annual_rate_bps, p.interest_method, p.day_count, p.payout_frequency, p.min_balance_for_interest
       FROM accounts a JOIN savings_products p ON p.id = a.product_id JOIN ledger_balances lb ON lb.ledger_account_id = a.ledger_account_id WHERE a.id = $1`,
    [accountId],
  );
  if (!acct) throw notFound('That account does not earn interest');
  const accruals = await query<any>(db, `SELECT accrual_date, balance_basis, rate_bps, accrued_micro, status FROM interest_accruals WHERE account_id = $1 ORDER BY accrual_date DESC LIMIT 62`, [accountId]);
  const payments = await query<any>(
    db,
    `SELECT je.reference, je.business_date, l.credit AS amount FROM ledger_lines l JOIN journal_entries je ON je.id = l.entry_id JOIN accounts a ON a.ledger_account_id = l.ledger_account_id
      WHERE a.id = $1 AND je.entry_type = 'INTEREST_PAYMENT' ORDER BY je.id DESC LIMIT 12`,
    [accountId],
  );
  let monthToDate: { from: string; lowestBalance: number; days: number; indicativeInterest: number } | null = null;
  if (acct.interest_method === 'MINIMUM_BALANCE') {
    const { getBusinessDate } = await import('./settings');
    const today = await getBusinessDate(db);
    const m = await one<{ lowest: string | null; days: string }>(db, `SELECT min(balance) AS lowest, count(*) AS days FROM interest_balance_snapshots WHERE account_id = $1 AND snapshot_date BETWEEN $2 AND $3`, [accountId, monthStart(today), today]);
    const lowest = m?.lowest === null || m?.lowest === undefined ? Math.max(acct.balance, 0) : Math.min(Number(m.lowest), Math.max(acct.balance, 0));
    const days = Number(m?.days ?? 0) + 1;
    monthToDate = { from: monthStart(today), lowestBalance: lowest, days, indicativeInterest: lowest >= acct.min_balance_for_interest ? Math.floor(interestMicro(lowest, acct.annual_rate_bps, days, acct.day_count) / 1_000_000) : 0 };
  }
  return {
    accountId, currency: acct.currency as Currency, productName: acct.name, annualRateBps: acct.annual_rate_bps as number, method: acct.interest_method as string, dayCount: acct.day_count as number,
    payoutFrequency: acct.payout_frequency as string, summary: await interestSummary(db, accountId), monthToDate,
    accruals: accruals.map((r) => ({ date: r.accrual_date as string, balance: Number(r.balance_basis), rateBps: r.rate_bps as number, micro: Number(r.accrued_micro), status: r.status as string })),
    payments: payments.map((r) => ({ reference: r.reference as string, date: r.business_date as string, amount: Number(r.amount) })),
  };
}
