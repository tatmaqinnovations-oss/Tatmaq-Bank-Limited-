import { Db, one, query } from '../db/pool';
import { Currency } from '../lib/money';
import { getSetting } from './settings';
import { naturalBalance } from './ledger';
import { safeguardingPosition } from './safeguarding';
import { monthStart } from '../lib/dates';
import { getBusinessDate } from './settings';

const code = (c: string, currency: Currency) => `${c}-${currency}`;

/** Authorised facilities and what is in use, for the fund page and the dashboard. */
export async function overdraftSummary(db: Db, currency: Currency) {
  const r = await one<any>(
    db,
    `SELECT COALESCE(SUM(a.overdraft_limit), 0)::bigint AS authorised, count(*) FILTER (WHERE a.overdraft_limit > 0) AS facilities,
            COALESCE(SUM(GREATEST(lb.net_debit, 0)), 0)::bigint AS in_use, count(*) FILTER (WHERE lb.net_debit > 0) AS overdrawn
       FROM accounts a JOIN ledger_balances lb ON lb.ledger_account_id = a.ledger_account_id WHERE a.currency = $1 AND a.status <> 'CLOSED'`,
    [currency],
  );
  return { authorised: Number(r.authorised), facilities: Number(r.facilities), inUse: Number(r.in_use), overdrawnAccounts: Number(r.overdrawn) };
}


/** Total own funds: capital and member contributions, plus profit or loss to date. Customer deposits are never part of this. */
export async function equityPosition(db: Db, currency: Currency) {
  // Sequential on purpose: `db` may be a single transaction client, which cannot run queries concurrently.
  const capital = await naturalBalance(db, code('3000', currency));
  const members = await naturalBalance(db, code('3100', currency));
  const retained = await naturalBalance(db, code('3900', currency));
  const inc = await one<{ n: string }>(db, `SELECT COALESCE(SUM(-lb.net_debit),0) AS n FROM ledger_balances lb JOIN ledger_accounts la ON la.id = lb.ledger_account_id WHERE la.class = 'INCOME' AND la.currency = $1`, [currency]);
  const exp = await one<{ n: string }>(db, `SELECT COALESCE(SUM(lb.net_debit),0) AS n FROM ledger_balances lb JOIN ledger_accounts la ON la.id = lb.ledger_account_id WHERE la.class = 'EXPENSE' AND la.currency = $1`, [currency]);
  const currentResult = Number(inc!.n) - Number(exp!.n);
  return { institutionalCapital: capital, memberContributions: members, retainedPrior: retained, currentResult, totalEquity: capital + members + retained + currentResult };
}

/**
 * How much more the institution may lend. By default lending is limited to its own funds; customer deposits are not
 * lending capital unless a deposit-taking licence is recorded and deposit-funded lending is switched on deliberately.
 */
export async function lendingCapacity(db: Db, currency: Currency, excludeApplicationId?: number) {
  const eq = await equityPosition(db, currency);
  const ratio = await getSetting(db, 'fund.max_loans_to_own_funds_x100');
  const depositFunded = await getSetting(db, 'fund.allow_deposit_funded_lending');
  const loans = await naturalBalance(db, code('1100', currency));
  const commitments = await one<{ n: string }>(
    db,
    `SELECT COALESCE(SUM(COALESCE(approved_amount, amount)), 0) AS n FROM loan_applications
      WHERE currency = $1 AND status IN ('APPROVED','AGREEMENT_ISSUED','ACCEPTED') AND ($2::bigint IS NULL OR id <> $2)`,
    [currency, excludeApplicationId ?? null],
  );
  const ownCash = await naturalBalance(db, code('1020', currency));
  const limit = Math.floor((Math.max(0, eq.totalEquity) * ratio) / 100);
  // Every authorised overdraft is lending the institution has promised, whether or not it is being used today.
  const overdrafts = await overdraftSummary(db, currency);
  return {
    ownFunds: eq.totalEquity, limit, outstanding: loans, commitments: Number(commitments!.n), overdraftLimits: overdrafts.authorised, ownCash, depositFunded,
    available: depositFunded ? Number.MAX_SAFE_INTEGER : Math.max(0, limit - loans - Number(commitments!.n) - overdrafts.authorised),
  };
}

export async function fundSummary(db: Db, currency: Currency) {
  const today = await getBusinessDate(db);
  const from = monthStart(today);
  const eq = await equityPosition(db, currency);
  const cap = await lendingCapacity(db, currency);
  const sg = await safeguardingPosition(db, currency);
  const contributions = await one<{ n: string }>(
    db,
    `SELECT COALESCE(SUM(l.credit - l.debit), 0) AS n FROM ledger_lines l JOIN ledger_accounts la ON la.id = l.ledger_account_id
      WHERE la.currency = $1 AND la.code IN ($2, $3)`,
    [currency, code('3000', currency), code('3100', currency)],
  );
  const repayments = await one<{ total: string; month: string }>(
    db,
    `SELECT COALESCE(SUM(r.amount),0) AS total, COALESCE(SUM(r.amount) FILTER (WHERE r.paid_at::date >= $2), 0) AS month
       FROM loan_repayments r JOIN loans l ON l.id = r.loan_id WHERE l.currency = $1`,
    [currency, from],
  );
  const expenses = await one<{ total: string; month: string }>(
    db,
    `SELECT COALESCE(SUM(l.debit - l.credit),0) AS total,
            COALESCE(SUM(l.debit - l.credit) FILTER (WHERE je.business_date >= $2), 0) AS month
       FROM ledger_lines l JOIN ledger_accounts la ON la.id = l.ledger_account_id JOIN journal_entries je ON je.id = l.entry_id
      WHERE la.class = 'EXPENSE' AND la.currency = $1 AND la.code <> $3 AND la.code <> $4`,
    [currency, from, code('5100', currency), code('5200', currency)],
  );
  const arrears = await one<{ n: string }>(db, `SELECT COALESCE(SUM(principal_outstanding),0) AS n FROM loans WHERE currency = $1 AND status = 'ACTIVE' AND days_past_due > 0`, [currency]);
  const par30 = await one<{ n: string }>(db, `SELECT COALESCE(SUM(principal_outstanding),0) AS n FROM loans WHERE currency = $1 AND status = 'ACTIVE' AND days_past_due > 30`, [currency]);
  const liquidAssets = sg.safeguardedCash + sg.ownCash;
  const liquidityRatioBps = sg.customerLiabilities === 0 ? null : Math.round((liquidAssets * 10_000) / sg.customerLiabilities);
  return {
    currency,
    totalFundBalance: eq.totalEquity,
    equity: eq,
    totalContributions: Number(contributions!.n),
    availableInstitutionalCapital: cap.available === Number.MAX_SAFE_INTEGER ? null : cap.available,
    approvedCommitments: cap.commitments,
    outstandingLoans: cap.outstanding,
    loanRepaymentsTotal: Number(repayments!.total),
    loanRepaymentsThisMonth: Number(repayments!.month),
    fundExpenditureTotal: Number(expenses!.total),
    fundExpenditureThisMonth: Number(expenses!.month),
    availableLiquidity: sg.ownCash,
    customerDeposits: sg.customerLiabilities,
    safeguardedCash: sg.safeguardedCash,
    safeguardingSurplus: sg.surplus,
    liquidityRatioBps,
    lendingLimit: cap.limit,
    depositFundedLending: cap.depositFunded,
    portfolioAtRisk: Number(arrears!.n),
    portfolioAtRisk30: Number(par30!.n),
    overdrafts: await overdraftSummary(db, currency),
  };
}

export async function fundMovements(db: Db, currency: Currency, limit = 50) {
  return query<any>(
    db,
    `SELECT je.id, je.reference, je.entry_type, je.description, je.business_date, je.posted_at, je.metadata,
            (SELECT COALESCE(SUM(l.credit), 0) FROM ledger_lines l WHERE l.entry_id = je.id AND l.credit > 0) AS amount
       FROM journal_entries je
      WHERE je.currency = $1 AND je.entry_type IN ('FUND_CONTRIBUTION','EXPENSE','ADJUSTMENT','SAFEGUARD_TOPUP','SAFEGUARD_RELEASE')
      ORDER BY je.id DESC LIMIT $2`,
    [currency, limit],
  );
}
