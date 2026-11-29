import { Tx, one, pool, query, withTx } from '../db/pool';
import { CURRENCIES, Currency } from '../lib/money';
import { addDays, isMonthEnd, monthStart, todayCAT } from '../lib/dates';
import { forbidden } from '../lib/errors';
import { Actor, RequestCtx, SYSTEM_ACTOR } from '../types';
import { audit } from './audit';
import { sys } from './chart';
import { computeCharges } from './fees';
import { accrueInterest, createInterestRun } from './interest';
import { loansEndOfDay } from './loanOps';
import { credit, debit, lockAccounts, postEntry } from './ledger';
import { notifyStaffWith } from './notifications';
import { processMaturities } from './savings';
import { autoMatch } from './recon';
import { overdraftReminders } from './overdraft';
import { runSafeguardingSweep } from './safeguarding';
import { getBusinessDate, getSetting, isSimulation, setBusinessDate } from './settings';

/** Monthly account fees. The default tariff is zero (no monthly fee), but the engine honours any fee a manager configures. */
async function monthlyFees(tx: Tx, date: string): Promise<number> {
  const active = await one<{ n: number }>(tx, `SELECT count(*) AS n FROM fee_schedule WHERE applies_to = 'ACCOUNT_MONTHLY' AND active AND (flat_amount > 0 OR percent_bps > 0)`);
  if (!active || active.n === 0) return 0;
  const accounts = await query<any>(tx, `SELECT a.id, a.currency, a.ledger_account_id, (-lb.net_debit) AS balance FROM accounts a JOIN ledger_balances lb ON lb.ledger_account_id = a.ledger_account_id WHERE a.status = 'ACTIVE' AND a.category IN ('CURRENT','BUSINESS','SAVINGS')`);
  let charged = 0;
  for (const a of accounts) {
    const charges = await computeCharges(tx, { kind: 'ACCOUNT_MONTHLY', currency: a.currency as Currency, accountId: a.id, balance: a.balance, amount: 0 });
    const fee = Math.min(charges.fees, Math.max(0, a.balance));
    if (fee <= 0) continue;
    const locked = (await lockAccounts(tx, [a.id])).get(a.id)!;
    if (locked.available < fee) continue;
    await postEntry(tx, { entryType: 'ACCOUNT_FEE', description: `Monthly account fee ${date.slice(0, 7)}`, currency: a.currency, refPrefix: 'FEE', businessDate: date, lines: [debit(a.ledger_account_id, fee), credit(await sys(tx, '4200', a.currency), fee)] });
    charged++;
  }
  return charged;
}

/**
 * Closes one business day: accrues interest, matures fixed deposits, runs loan housekeeping, prepares month-end interest
 * runs, keeps customer money separate from the institution's money, then moves the business date forward.
 */
export async function runEndOfDay(actor: Actor | null, ctx: RequestCtx = {}): Promise<{ date: string; summary: Record<string, unknown> }> {
  return withTx(async (tx) => {
    // Only one end-of-day run at a time, and never the same date twice.
    await tx.query('SELECT pg_advisory_xact_lock(7002)');
    const date = await getBusinessDate(tx);
    const done = await one(tx, 'SELECT 1 FROM eod_runs WHERE business_date = $1', [date]);
    if (!done) {
      const summary: Record<string, unknown> = {};
      const interest = await accrueInterest(tx, date);
      summary.interestAccounts = interest.accounts;
      summary.maturities = await processMaturities(tx, date);
      const loans = await loansEndOfDay(tx, date);
      summary.loanAccruals = loans.accruals;
      summary.newlyOverdue = loans.overdue;
      summary.provisionAdjustments = loans.provisionAdjustments;
      if (isMonthEnd(date)) {
        summary.monthlyFees = await monthlyFees(tx, date);
        const runs: string[] = [];
        for (const currency of CURRENCIES) {
          const pending = await one<{ n: number }>(
            tx,
            `SELECT count(*) AS n FROM interest_accruals ia JOIN accounts a ON a.id = ia.account_id WHERE ia.status = 'ACCRUED' AND ia.run_id IS NULL AND ia.accrual_date <= $1 AND a.currency = $2`,
            [date, currency],
          );
          if (pending && pending.n > 0) {
            const run = await createInterestRun(tx, { periodStart: monthStart(date), periodEnd: date, currency, notes: 'Prepared automatically at month end for review' }, null, ctx);
            runs.push(`${run.reference} (${run.totalPayable / 100} ${currency})`);
          }
        }
        summary.interestRunsPrepared = runs;
        if (runs.length) await notifyStaffWith(tx, 'interest.approve_run', { category: 'INTEREST', title: 'Interest run ready to approve', body: `Month-end interest is prepared: ${runs.join(', ')}.` });
      }
      // Statement lines that carry a ledger reference are matched automatically, so only genuine exceptions wait for a person.
      const matched: Record<string, number> = {};
      for (const currency of CURRENCIES) matched[currency] = (await autoMatch(tx, currency, actor ?? SYSTEM_ACTOR, ctx)).matched;
      summary.statementLinesMatched = matched;
      summary.overdraftReminders = await overdraftReminders(tx);
      const sweeps: Record<string, unknown> = {};
      for (const currency of CURRENCIES) {
        const s = await runSafeguardingSweep(tx, currency);
        sweeps[currency] = s;
        if (s.shortfallRemaining > 0) {
          await notifyStaffWith(tx, 'fund.view', { category: 'LIQUIDITY', title: `Safeguarding shortfall in ${currency}`, body: `Customer deposits are under-backed by ${s.shortfallRemaining / 100} ${currency}. Add capital or funding.` });
        }
      }
      summary.safeguarding = sweeps;
      await query(tx, `INSERT INTO eod_runs (business_date, summary, finished_at) VALUES ($1,$2::jsonb, now())`, [date, JSON.stringify(summary)]);
      await audit(tx, { actor: actor ?? SYSTEM_ACTOR, ctx, action: 'EOD_COMPLETED', entityType: 'eod', entityId: date, summary: `End of day ${date} completed`, after: summary });
    }
    await setBusinessDate(tx, addDays(date, 1));
    return { date, summary: done ? { skipped: 'already run' } : {} };
  });
}

/** Rolls the business date forward to today, running each missed end of day in order. */
export async function catchUpToToday(max = 400): Promise<number> {
  if (!(await getSetting(pool, 'system.auto_advance'))) return 0;
  let n = 0;
  while (n < max) {
    const bd = await getBusinessDate(pool);
    if (bd >= todayCAT()) break;
    await runEndOfDay(null);
    n++;
  }
  return n;
}

/** Simulation: advance the business date by running end of day for each day. */
export async function advanceDays(days: number, actor: Actor, ctx: RequestCtx) {
  if (!(await isSimulation(pool))) throw forbidden('Time can only be advanced in simulation mode', 'NOT_SIMULATION');
  const out: string[] = [];
  for (let i = 0; i < Math.min(days, 400); i++) out.push((await runEndOfDay(actor, ctx)).date);
  return { ran: out, businessDate: await getBusinessDate(pool) };
}
