import { Db, Tx, one, pool, query, withTx } from '../db/pool';
import { Currency, mulDivRound } from '../lib/money';
import { conflict, forbidden, notFound, unprocessable } from '../lib/errors';
import { nextRef } from '../lib/ids';
import { daysBetween } from '../lib/dates';
import { PROVISION_BPS, bucketFor } from '../lib/loanMath';
import { Actor, RequestCtx } from '../types';
import { audit } from './audit';
import { sys } from './chart';
import { assertUsable } from './accounts';
import { credit, debit, lockAccounts, naturalBalanceById, postEntry, PostingLine } from './ledger';
import { authoriseTransaction } from './authorise';
import { notify, notifyStaffWith } from './notifications';
import { getBusinessDate } from './settings';
import { registerApprovalType } from './approvals';

const usd = (n: number, c: Currency) => `${(n / 100).toFixed(2)} ${c}`;

const loanView = (l: any) => ({
  id: l.id, reference: l.reference, customerId: l.customer_id, customerName: l.full_name, customerNumber: l.customer_number, accountId: l.account_id, accountNumber: l.account_number,
  productName: l.product_name, currency: l.currency as Currency, principal: l.principal, monthlyRateBps: l.monthly_rate_bps, termMonths: l.term_months, adminFee: l.admin_fee,
  instalment: l.instalment, repaymentDay: l.repayment_day, totalInterest: l.total_interest, aprBps: l.apr_bps, status: l.status as string, disbursedOn: l.disbursed_on,
  firstDueDate: l.first_due_date, maturityDate: l.maturity_date, principalOutstanding: l.principal_outstanding, daysPastDue: l.days_past_due, arrearsBucket: l.arrears_bucket as string,
  provisionAmount: l.provision_amount, simulated: l.is_simulated, closedAt: l.closed_at,
});

const LOAN_SELECT = `SELECT l.*, c.full_name, c.customer_number, a.account_number, p.name AS product_name FROM loans l
                       JOIN customers c ON c.id = l.customer_id JOIN accounts a ON a.id = l.account_id JOIN loan_products p ON p.id = l.product_id`;

export async function listLoans(db: Db, f: { customerId?: number; status?: string; arrearsOnly?: boolean; limit?: number } = {}) {
  const params: unknown[] = [];
  const where: string[] = [];
  if (f.customerId) { params.push(f.customerId); where.push(`l.customer_id = $${params.length}`); }
  if (f.status) { params.push(f.status); where.push(`l.status = $${params.length}`); }
  if (f.arrearsOnly) where.push(`l.days_past_due > 0 AND l.status = 'ACTIVE'`);
  params.push(Math.min(f.limit ?? 200, 500));
  return (await query<any>(db, `${LOAN_SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY l.days_past_due DESC, l.id DESC LIMIT $${params.length}`, params)).map(loanView);
}

export async function getLoan(db: Db, id: number) {
  const l = await one<any>(db, `${LOAN_SELECT} WHERE l.id = $1`, [id]);
  if (!l) throw notFound('Loan not found');
  const schedule = await query<any>(db, 'SELECT * FROM loan_schedule WHERE loan_id = $1 ORDER BY no', [id]);
  const repayments = await query<any>(db, 'SELECT * FROM loan_repayments WHERE loan_id = $1 ORDER BY id DESC', [id]);
  return {
    ...loanView(l),
    schedule: schedule.map((s) => ({
      no: s.no, dueDate: s.due_date, principalDue: s.principal_due, interestDue: s.interest_due, principalPaid: s.principal_paid, interestPaid: s.interest_paid,
      status: s.status as string, paidOn: s.paid_on, outstanding: s.principal_due - s.principal_paid + s.interest_due - s.interest_paid,
    })),
    repayments: repayments.map((r) => ({ id: r.id, reference: r.reference, amount: r.amount, principalPart: r.principal_part, interestPart: r.interest_part, type: r.type, paidAt: r.paid_at })),
  };
}

export async function assertOwnsLoan(db: Db, customerId: number, loanId: number) {
  const r = await one(db, 'SELECT 1 FROM loans WHERE id = $1 AND customer_id = $2', [loanId, customerId]);
  if (!r) throw notFound('Loan not found');
}

interface Alloc {
  rowId: number;
  principal: number;
  interest: number;
  accrued: boolean;
}

/**
 * Applies money to the schedule oldest-first, interest before principal within each instalment. When settling a loan
 * early (settleOn), instalments that are not yet due contribute principal only: their scheduled interest is replaced by
 * the interest actually accrued to the settlement date.
 */
function allocate(rows: any[], amount: number, settleOn?: string): { allocs: Alloc[]; principal: number; interestAccrued: number; interestDirect: number; applied: number } {
  let left = amount;
  const allocs: Alloc[] = [];
  let principal = 0, interestAccrued = 0, interestDirect = 0;
  for (const r of rows) {
    if (left <= 0) break;
    if (['PAID', 'CANCELLED'].includes(r.status)) continue;
    const future = !!settleOn && r.due_date > settleOn;
    const iLeft = future ? 0 : r.interest_due - r.interest_paid;
    const pLeft = r.principal_due - r.principal_paid;
    const payI = Math.min(iLeft, left); left -= payI;
    const payP = Math.min(pLeft, left); left -= payP;
    if (payI + payP === 0) continue;
    allocs.push({ rowId: r.id, principal: payP, interest: payI, accrued: r.interest_accrued });
    principal += payP;
    if (r.interest_accrued) interestAccrued += payI; else interestDirect += payI;
  }
  return { allocs, principal, interestAccrued, interestDirect, applied: amount - left };
}

async function applyAllocations(tx: Tx, allocs: Alloc[], today: string) {
  for (const a of allocs) {
    const r = await one<any>(tx, 'SELECT * FROM loan_schedule WHERE id = $1 FOR UPDATE', [a.rowId]);
    const pPaid = r.principal_paid + a.principal;
    const iPaid = r.interest_paid + a.interest;
    const done = pPaid >= r.principal_due && iPaid >= r.interest_due;
    await query(tx, `UPDATE loan_schedule SET principal_paid = $2, interest_paid = $3, status = $4, paid_at = CASE WHEN $5 THEN now() ELSE paid_at END, paid_on = CASE WHEN $5 THEN $6::date ELSE paid_on END WHERE id = $1`,
      [a.rowId, pPaid, iPaid, done ? 'PAID' : r.due_date < today ? 'OVERDUE' : 'PARTIAL', done, today]);
  }
}

/** What it costs to clear the loan today: principal, interest already due, and interest accrued in the current month only. */
export async function settlementQuote(db: Db, loanId: number, onDate?: string) {
  const loan = await one<any>(db, 'SELECT * FROM loans WHERE id = $1', [loanId]);
  if (!loan) throw notFound('Loan not found');
  const today = onDate ?? (await getBusinessDate(db));
  const rows = await query<any>(db, `SELECT * FROM loan_schedule WHERE loan_id = $1 AND status NOT IN ('PAID','CANCELLED') ORDER BY no`, [loanId]);
  const principal = rows.reduce((s, r) => s + r.principal_due - r.principal_paid, 0);
  const dueInterest = rows.filter((r) => r.due_date <= today).reduce((s, r) => s + r.interest_due - r.interest_paid, 0);
  const upcoming = rows.find((r) => r.due_date > today);
  let currentInterest = 0;
  if (upcoming) {
    const prev = await one<any>(db, 'SELECT due_date FROM loan_schedule WHERE loan_id = $1 AND no = $2', [loanId, upcoming.no - 1]);
    const periodStart = prev?.due_date ?? loan.disbursed_on;
    const days = Math.max(0, Math.min(30, daysBetween(periodStart, today)));
    const prorata = mulDivRound(mulDivRound(principal, loan.monthly_rate_bps, 10_000), days, 30);
    currentInterest = Math.max(0, Math.min(prorata, upcoming.interest_due) - upcoming.interest_paid);
  }
  // In duplum: interest charged over the life of the loan can never exceed the amount borrowed.
  const paidInterest = (await one<{ n: string }>(db, 'SELECT COALESCE(SUM(interest_paid),0) AS n FROM loan_schedule WHERE loan_id = $1', [loanId]))!.n;
  const room = Math.max(0, loan.principal - Number(paidInterest));
  const interest = Math.min(dueInterest + currentInterest, room);
  return { loanId, currency: loan.currency as Currency, asOf: today, principal, interestDue: Math.min(dueInterest, room), interestAccrued: interest - Math.min(dueInterest, room), total: principal + interest };
}

/** Posts a repayment of `amount` from a customer account and updates the schedule and the loan. */
async function postRepayment(
  tx: Tx, loan: any, sourceAccountId: number, amount: number, type: 'SCHEDULED' | 'PARTIAL' | 'EARLY_SETTLEMENT', createdBy: number, rows: any[],
  opts: { extraDirectInterest?: number; settleOn?: string } = {}, memo?: string,
) {
  const today = await getBusinessDate(tx);
  const extra = opts.extraDirectInterest ?? 0;
  const a = allocate(rows, amount - extra, opts.settleOn);
  if (a.applied !== amount - extra) throw new Error(`repayment allocation mismatch on ${loan.reference}: applied ${a.applied} of ${amount - extra}`);
  const direct = a.interestDirect + extra;
  const acc = (await lockAccounts(tx, [sourceAccountId])).get(sourceAccountId)!;
  assertUsable(acc, 'DEBIT');
  if (acc.available < amount) throw conflict(`Insufficient funds. Available ${usd(acc.available, acc.currency)}.`, 'INSUFFICIENT_FUNDS');
  const lines: PostingLine[] = [debit(acc.ledgerAccountId, amount, memo ?? `Repayment ${loan.reference}`)];
  if (a.principal) lines.push(credit(await sys(tx, '1100', loan.currency), a.principal, 'Principal'));
  if (a.interestAccrued) lines.push(credit(await sys(tx, '1110', loan.currency), a.interestAccrued, 'Interest receivable'));
  if (direct) lines.push(credit(await sys(tx, '4100', loan.currency), direct, 'Interest income'));
  const reference = await nextRef(tx, 'RPY');
  const posted = await postEntry(tx, {
    entryType: 'LOAN_REPAYMENT', description: `${type === 'EARLY_SETTLEMENT' ? 'Early settlement' : 'Repayment'} of loan ${loan.reference}`, currency: loan.currency, refPrefix: 'TXN', createdBy,
    sourceType: 'LOAN', sourceId: loan.id, lines, metadata: { loanReference: loan.reference, repaymentReference: reference, principal: a.principal, interest: a.interestAccrued + direct },
  });
  await applyAllocations(tx, a.allocs, today);
  const outstanding = loan.principal_outstanding - a.principal;
  await query(tx, 'UPDATE loans SET principal_outstanding = $2 WHERE id = $1', [loan.id, outstanding]);
  await query(
    tx,
    `INSERT INTO loan_repayments (reference, loan_id, amount, principal_part, interest_part, type, source_account_id, journal_entry_id, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [reference, loan.id, amount, a.principal, a.interestAccrued + direct, type, sourceAccountId, posted.id, createdBy],
  );
  return { reference, principal: a.principal, interest: a.interestAccrued + direct, outstanding, journalId: posted.id };
}

async function closeIfDone(tx: Tx, loanId: number, customerUser: number, reference: string) {
  const left = await one<{ n: number }>(tx, `SELECT count(*) AS n FROM loan_schedule WHERE loan_id = $1 AND status NOT IN ('PAID','CANCELLED')`, [loanId]);
  if (left!.n === 0) {
    await query(tx, `UPDATE loans SET status = 'CLOSED', closed_at = now(), days_past_due = 0, arrears_bucket = 'CURRENT', provision_amount = 0 WHERE id = $1`, [loanId]);
    await notify(tx, { userId: customerUser, category: 'REPAYMENT', title: 'Loan fully repaid', body: `Congratulations - loan ${reference} is fully repaid. Thank you.`, sms: true, data: { loanId } });
    return true;
  }
  return false;
}

export async function repayLoan(input: { loanId: number; amount: number; pin: string }, actor: Actor, ctx: RequestCtx) {
  if (!actor.customerId) throw forbidden('Only the borrower can repay');
  if (!Number.isSafeInteger(input.amount) || input.amount <= 0) throw unprocessable('Enter an amount greater than zero', 'BAD_AMOUNT');
  await assertOwnsLoan(pool, actor.customerId, input.loanId);
  const quote = await settlementQuote(pool, input.loanId);
  if (input.amount > quote.total) throw unprocessable(`You only owe ${usd(quote.total, quote.currency)} to clear this loan today. Use settle in full.`, 'OVERPAYMENT');
  await authoriseTransaction({ userId: actor.userId, pin: input.pin, requireOtp: false, context: { type: 'LOAN_REPAY', loanId: input.loanId, amount: input.amount } });
  return withTx(async (tx) => {
    const loan = await one<any>(tx, `SELECT * FROM loans WHERE id = $1 FOR UPDATE`, [input.loanId]);
    if (loan.status !== 'ACTIVE') throw conflict('This loan is not active', 'BAD_STATE');
    if (input.amount === quote.total) {
      const done = await settleLoanInTx(tx, loan.id, loan.account_id, actor.userId, `Early settlement of ${loan.reference}`);
      await audit(tx, { actor, ctx, action: 'LOAN_SETTLED', entityType: 'loan', entityId: loan.id, summary: `Loan ${loan.reference} settled in full for ${usd(done.total, loan.currency)}` });
      return { reference: done.reference, principal: done.principal, interest: done.interest, outstanding: 0, journalId: done.journalId, closed: true };
    }
    const rows = await query<any>(tx, `SELECT * FROM loan_schedule WHERE loan_id = $1 ORDER BY no FOR UPDATE`, [loan.id]);
    const r = await postRepayment(tx, loan, loan.account_id, input.amount, 'SCHEDULED', actor.userId, rows);
    const closed = await closeIfDone(tx, loan.id, actor.userId, loan.reference);
    await audit(tx, { actor, ctx, action: 'LOAN_REPAYMENT', entityType: 'loan', entityId: loan.id, summary: `Repayment ${r.reference} of ${usd(input.amount, loan.currency)} on ${loan.reference}` });
    await notify(tx, { userId: actor.userId, category: 'REPAYMENT', title: 'Repayment received', body: `${usd(input.amount, loan.currency)} paid towards ${loan.reference}. Outstanding principal ${usd(r.outstanding, loan.currency)}.`, data: { loanId: loan.id } });
    return { ...r, closed };
  });
}

/** Clears the loan completely. Future instalments are cancelled and only the interest actually accrued is charged. */
export async function settleLoanInTx(tx: Tx, loanId: number, sourceAccountId: number, createdBy: number, memo: string) {
  const loan = await one<any>(tx, `SELECT * FROM loans WHERE id = $1 FOR UPDATE`, [loanId]);
  if (!loan || loan.status !== 'ACTIVE') throw conflict('This loan is not active', 'BAD_STATE');
  const today = await getBusinessDate(tx);
  const quote = await settlementQuote(tx, loanId, today);
  const rows = await query<any>(tx, `SELECT * FROM loan_schedule WHERE loan_id = $1 ORDER BY no FOR UPDATE`, [loanId]);
  // Principal plus the interest already due is applied to the schedule; interest for the current month (not yet on the
  // schedule) is recognised directly as income.
  const total = quote.principal + quote.interestDue + quote.interestAccrued;
  const res = await postRepayment(tx, loan, sourceAccountId, total, 'EARLY_SETTLEMENT', createdBy, rows, { extraDirectInterest: quote.interestAccrued, settleOn: today }, memo);
  await query(tx, `UPDATE loan_schedule SET status = 'CANCELLED' WHERE loan_id = $1 AND status NOT IN ('PAID','CANCELLED')`, [loanId]);
  await query(tx, `UPDATE loans SET status = 'CLOSED', closed_at = now(), principal_outstanding = 0, days_past_due = 0, arrears_bucket = 'CURRENT', provision_amount = 0 WHERE id = $1`, [loanId]);
  const customer = await one<any>(tx, 'SELECT user_id FROM customers WHERE id = $1', [loan.customer_id]);
  await notify(tx, { userId: customer.user_id, category: 'REPAYMENT', title: 'Loan settled', body: `Loan ${loan.reference} was settled in full for ${usd(total, loan.currency)}.`, sms: true, data: { loanId } });
  return { ...res, total };
}

export async function settleLoan(input: { loanId: number; pin: string }, actor: Actor, ctx: RequestCtx) {
  if (!actor.customerId) throw forbidden('Only the borrower can settle');
  await assertOwnsLoan(pool, actor.customerId, input.loanId);
  await authoriseTransaction({ userId: actor.userId, pin: input.pin, requireOtp: false, context: { type: 'LOAN_SETTLE', loanId: input.loanId } });
  return withTx(async (tx) => {
    const loan = await one<any>(tx, 'SELECT * FROM loans WHERE id = $1', [input.loanId]);
    const res = await settleLoanInTx(tx, input.loanId, loan.account_id, actor.userId, `Early settlement of ${loan.reference}`);
    await audit(tx, { actor, ctx, action: 'LOAN_SETTLED', entityType: 'loan', entityId: input.loanId, summary: `Loan ${loan.reference} settled early for ${usd(res.total, loan.currency)}` });
    return res;
  });
}

// ----------------------------------------------------------------------------- end of day

/**
 * Daily loan housekeeping: recognise interest as instalments fall due, mark overdue instalments, age the arrears,
 * adjust the loan-loss allowance and send reminders.
 */
export async function loansEndOfDay(tx: Tx, date: string): Promise<{ accruals: number; overdue: number; provisionAdjustments: Record<string, number> }> {
  // 1. Instalments falling due: recognise the unpaid interest as income (accrual-basis) and mark them due.
  const due = await query<any>(
    tx,
    `SELECT s.*, l.currency, l.reference AS loan_reference FROM loan_schedule s JOIN loans l ON l.id = s.loan_id
      WHERE l.status = 'ACTIVE' AND s.due_date <= $1 AND s.interest_accrued = FALSE AND s.status NOT IN ('PAID','CANCELLED') ORDER BY s.id`,
    [date],
  );
  let accruals = 0;
  for (const s of due) {
    const amt = s.interest_due - s.interest_paid;
    if (amt > 0) {
      await postEntry(tx, {
        entryType: 'LOAN_INTEREST_ACCRUAL', description: `Interest due on ${s.loan_reference} instalment ${s.no}`, currency: s.currency, refPrefix: 'LIA', businessDate: date,
        sourceType: 'LOAN', sourceId: s.loan_id, lines: [debit(await sys(tx, '1110', s.currency), amt), credit(await sys(tx, '4100', s.currency), amt)], metadata: { instalment: s.no },
      });
      accruals++;
    }
    await query(tx, `UPDATE loan_schedule SET interest_accrued = TRUE, status = CASE WHEN status = 'SCHEDULED' THEN 'DUE' ELSE status END WHERE id = $1`, [s.id]);
  }
  // 2. Overdue instalments.
  const overdueRows = await query<any>(
    tx,
    `UPDATE loan_schedule s SET status = 'OVERDUE' FROM loans l
      WHERE l.id = s.loan_id AND l.status = 'ACTIVE' AND s.due_date < $1 AND s.status IN ('DUE','PARTIAL','SCHEDULED') RETURNING s.id`,
    [date],
  );
  // 3. Arrears ageing per loan.
  const loans = await query<any>(tx, `SELECT l.id, l.currency, l.principal_outstanding, l.reference, l.days_past_due AS prev, c.user_id,
                                             (SELECT MIN(s.due_date) FROM loan_schedule s WHERE s.loan_id = l.id AND s.status = 'OVERDUE') AS oldest
                                        FROM loans l JOIN customers c ON c.id = l.customer_id WHERE l.status = 'ACTIVE'`);
  const requiredByCurrency: Record<string, number> = {};
  for (const l of loans) {
    const dpd = l.oldest ? Math.max(0, daysBetween(l.oldest, date)) : 0;
    const bucket = bucketFor(dpd);
    const provision = mulDivRound(l.principal_outstanding, PROVISION_BPS[bucket], 10_000);
    requiredByCurrency[l.currency] = (requiredByCurrency[l.currency] ?? 0) + provision;
    await query(tx, 'UPDATE loans SET days_past_due = $2, arrears_bucket = $3, provision_amount = $4 WHERE id = $1', [l.id, dpd, bucket, provision]);
    if (dpd > 0 && [1, 7, 14, 30, 60, 90].includes(dpd)) {
      await notify(tx, { userId: l.user_id, category: 'REPAYMENT', title: dpd === 1 ? 'Instalment overdue' : `Loan ${dpd} days overdue`, body: `Your loan ${l.reference} has an overdue instalment. Please pay or contact us so we can agree a plan.`, sms: true, data: { loanId: l.id } });
    }
    if (dpd === 30 || dpd === 60 || dpd === 90) await notifyStaffWith(tx, 'loans.view', { category: 'LOAN', title: `Loan ${l.reference} is ${dpd} days overdue`, body: `Principal outstanding ${usd(l.principal_outstanding, l.currency)}.`, data: { loanId: l.id } });
  }
  // 4. Allowance for loan losses follows the arrears buckets (current 1%, then 5%, 20%, 50%, 100%).
  const adjustments: Record<string, number> = {};
  for (const currency of ['USD', 'ZWG'] as Currency[]) {
    const required = requiredByCurrency[currency] ?? 0;
    const allowanceId = await sys(tx, '1190', currency);
    const current = await naturalBalanceById(tx, allowanceId, 'CREDIT');
    const adj = required - current;
    if (adj === 0) continue;
    const expense = await sys(tx, '5200', currency);
    const posted = await postEntry(tx, {
      entryType: 'LOAN_PROVISION', description: `Loan loss allowance adjusted to ${usd(required, currency)}`, currency, refPrefix: 'PRV', businessDate: date,
      lines: adj > 0 ? [debit(expense, adj), credit(allowanceId, adj)] : [debit(allowanceId, -adj), credit(expense, -adj)], metadata: { required, previous: current },
    });
    await query(tx, `INSERT INTO loan_provision_log (as_of, currency, total_exposure, required_provision, adjustment, journal_entry_id) VALUES ($1,$2,$3,$4,$5,$6)`,
      [date, currency, loans.filter((l) => l.currency === currency).reduce((s, l) => s + l.principal_outstanding, 0), required, adj, posted.id]);
    adjustments[currency] = adj;
  }
  // 5. Reminders three days before an instalment is due.
  const soon = await query<any>(
    tx,
    `SELECT s.id, s.no, s.due_date, s.principal_due - s.principal_paid + s.interest_due - s.interest_paid AS owed, l.reference, l.currency, l.id AS loan_id, c.user_id
       FROM loan_schedule s JOIN loans l ON l.id = s.loan_id JOIN customers c ON c.id = l.customer_id
      WHERE l.status = 'ACTIVE' AND s.status IN ('SCHEDULED','PARTIAL') AND s.due_date = $1::date + 3`,
    [date],
  );
  for (const s of soon) {
    await notify(tx, { userId: s.user_id, category: 'REPAYMENT_REMINDER', title: 'Repayment due soon', body: `${usd(s.owed, s.currency)} is due on ${s.due_date} for loan ${s.reference}. Make sure your account has the funds.`, sms: true, data: { loanId: s.loan_id, installmentId: s.id } });
  }
  return { accruals, overdue: overdueRows.length, provisionAdjustments: adjustments };
}

// ----------------------------------------------------------------------------- write-off (maker-checker)

registerApprovalType('LOAN_WRITE_OFF', {
  createPermission: 'loans.approve',
  decidePermission: 'fund.approve',
  async execute(tx, req, approver, ctx) {
    const p = req.payload as { loanId: number; reason: string };
    const loan = await one<any>(tx, 'SELECT * FROM loans WHERE id = $1 FOR UPDATE', [p.loanId]);
    if (!loan || loan.status !== 'ACTIVE') throw conflict('Only active loans can be written off', 'BAD_STATE');
    if (loan.days_past_due < 90) throw conflict('Only loans more than 90 days overdue can be written off', 'NOT_IN_LOSS');
    const interest = (await one<{ n: string }>(tx, `SELECT COALESCE(SUM(interest_due - interest_paid),0) AS n FROM loan_schedule WHERE loan_id = $1 AND interest_accrued AND status NOT IN ('PAID','CANCELLED')`, [loan.id]))!.n;
    const lines: PostingLine[] = [debit(await sys(tx, '1190', loan.currency), loan.principal_outstanding + Number(interest)), credit(await sys(tx, '1100', loan.currency), loan.principal_outstanding)];
    if (Number(interest) > 0) lines.push(credit(await sys(tx, '1110', loan.currency), Number(interest)));
    await postEntry(tx, { entryType: 'LOAN_WRITE_OFF', description: `Write-off of loan ${loan.reference}: ${p.reason}`, currency: loan.currency, refPrefix: 'WOF', createdBy: req.requested_by, approvedBy: approver.userId, sourceType: 'LOAN', sourceId: loan.id, lines });
    await query(tx, `UPDATE loan_schedule SET status = 'CANCELLED' WHERE loan_id = $1 AND status NOT IN ('PAID','CANCELLED')`, [loan.id]);
    await query(tx, `UPDATE loans SET status = 'WRITTEN_OFF', closed_at = now(), provision_amount = 0 WHERE id = $1`, [loan.id]);
    await audit(tx, { actor: approver, ctx, action: 'LOAN_WRITTEN_OFF', entityType: 'loan', entityId: loan.id, summary: `${loan.reference} written off: ${p.reason}` });
    return { loanId: loan.id };
  },
});

