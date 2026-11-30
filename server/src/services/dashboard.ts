import { Db, one, query } from '../db/pool';
import { Currency } from '../lib/money';
import { addDays, monthStart } from '../lib/dates';
import { fundSummary } from './fund';
import { getBusinessDate } from './settings';

/** One query per measure, all straight from the ledger and workflow tables so the dashboard can never disagree with the books. */
export async function adminDashboard(db: Db, currency: Currency) {
  const today = await getBusinessDate(db);
  const monthFrom = monthStart(today);
  const fund = await fundSummary(db, currency);

  const members = await one<any>(db, `SELECT count(*) FILTER (WHERE status IN ('ACTIVE','SUSPENDED','RESTRICTED')) AS members, count(*) FILTER (WHERE status = 'PENDING_APPROVAL') AS pending FROM customers`);
  const accounts = await one<{ n: number }>(db, `SELECT count(*) AS n FROM accounts WHERE status = 'ACTIVE' AND currency = $1`, [currency]);
  const flows = await one<any>(
    db,
    `SELECT COALESCE(SUM(l.credit) FILTER (WHERE je.entry_type = 'WITHDRAWAL' AND la.code = $2), 0)::bigint AS wd_total,
            COALESCE(SUM(l.credit) FILTER (WHERE je.entry_type = 'WITHDRAWAL' AND la.code = $2 AND je.business_date >= $3), 0)::bigint AS wd_month,
            COALESCE(SUM(l.credit) FILTER (WHERE je.entry_type = 'TRANSFER' AND l.credit > 0 AND la.kind = 'CUSTOMER'), 0)::bigint AS tr_total,
            COALESCE(SUM(l.credit) FILTER (WHERE je.entry_type = 'TRANSFER' AND l.credit > 0 AND la.kind = 'CUSTOMER' AND je.business_date >= $3), 0)::bigint AS tr_month,
            COALESCE(SUM(l.debit) FILTER (WHERE je.entry_type = 'DEPOSIT' AND la.code = $2), 0)::bigint AS dep_total,
            COALESCE(SUM(l.debit) FILTER (WHERE je.entry_type = 'DEPOSIT' AND la.code = $2 AND je.business_date >= $3), 0)::bigint AS dep_month
       FROM ledger_lines l JOIN journal_entries je ON je.id = l.entry_id JOIN ledger_accounts la ON la.id = l.ledger_account_id WHERE je.currency = $1`,
    [currency, `1010-${currency}`, monthFrom],
  );
  const revenue = await one<any>(
    db,
    `SELECT COALESCE(SUM(l.credit - l.debit) FILTER (WHERE la.code = ANY($2::text[]) AND je.business_date >= $3), 0)::bigint AS fees_month,
            COALESCE(SUM(l.credit - l.debit) FILTER (WHERE la.code = ANY($2::text[])), 0)::bigint AS fees_total,
            COALESCE(SUM(l.credit - l.debit) FILTER (WHERE la.code = $4 AND je.business_date >= $3), 0)::bigint AS interest_month
       FROM ledger_lines l JOIN journal_entries je ON je.id = l.entry_id JOIN ledger_accounts la ON la.id = l.ledger_account_id WHERE je.currency = $1`,
    [currency, ['4200', '4210', '4220', '4230'].map((c) => `${c}-${currency}`), monthFrom, `4100-${currency}`],
  );
  const pending = await one<any>(
    db,
    `SELECT (SELECT count(*) FROM deposits WHERE status IN ('PENDING_VERIFICATION','VERIFIED')) AS deposits,
            (SELECT count(*) FROM withdrawals WHERE status IN ('PENDING_APPROVAL','APPROVED')) AS withdrawals,
            (SELECT count(*) FROM loan_applications WHERE status IN ('SUBMITTED','UNDER_REVIEW','APPROVED','AGREEMENT_ISSUED','ACCEPTED')) AS loans,
            (SELECT count(*) FROM approval_requests WHERE status = 'PENDING') AS approvals,
            (SELECT count(*) FROM cards WHERE status = 'REQUESTED') AS cards,
            (SELECT count(*) FROM suspicious_alerts WHERE status IN ('OPEN','UNDER_REVIEW')) AS alerts,
            (SELECT count(*) FROM interest_runs WHERE status IN ('DRAFT','APPROVED')) AS interest_runs,
            (SELECT count(*) FROM channel_statement_lines WHERE status <> 'MATCHED' AND currency = $1) AS recon,
            (SELECT count(*) FROM complaints WHERE status <> 'RESOLVED') AS complaints`,
    [currency],
  );

  // Six month series for the charts.
  const months: string[] = [];
  for (let i = 5; i >= 0; i--) {
    const d = addDays(monthFrom, -i * 28);
    const m = d.slice(0, 7);
    if (!months.includes(m)) months.push(m);
  }
  if (!months.includes(today.slice(0, 7))) months.push(today.slice(0, 7));
  const series = await query<any>(
    db,
    `SELECT to_char(je.business_date, 'YYYY-MM') AS month,
            COALESCE(SUM(l.debit) FILTER (WHERE je.entry_type = 'DEPOSIT' AND la.code = $2), 0)::bigint AS deposits,
            COALESCE(SUM(l.credit) FILTER (WHERE je.entry_type IN ('WITHDRAWAL','CARD_PURCHASE') AND la.code = $2), 0)::bigint AS withdrawals,
            COALESCE(SUM(l.credit) FILTER (WHERE je.entry_type = 'TRANSFER' AND l.credit > 0 AND la.kind = 'CUSTOMER'), 0)::bigint AS transfers,
            COALESCE(SUM(l.debit) FILTER (WHERE je.entry_type = 'LOAN_DISBURSEMENT' AND la.code = $3), 0)::bigint AS disbursed,
            COALESCE(SUM(l.credit) FILTER (WHERE je.entry_type IN ('LOAN_REPAYMENT') AND la.code = $3), 0)::bigint AS repaid_principal,
            COALESCE(SUM(l.credit - l.debit) FILTER (WHERE la.class = 'INCOME'), 0)::bigint AS income,
            COALESCE(SUM(l.debit - l.credit) FILTER (WHERE la.class = 'EXPENSE'), 0)::bigint AS expenses
       FROM ledger_lines l JOIN journal_entries je ON je.id = l.entry_id JOIN ledger_accounts la ON la.id = l.ledger_account_id
      WHERE je.currency = $1 AND to_char(je.business_date, 'YYYY-MM') = ANY($4::text[]) GROUP BY 1 ORDER BY 1`,
    [currency, `1010-${currency}`, `1100-${currency}`, months],
  );
  const byMonth = new Map(series.map((r) => [r.month, r]));
  const monthly = months.sort().map((m) => {
    const r = byMonth.get(m);
    return { month: m, deposits: Number(r?.deposits ?? 0), withdrawals: Number(r?.withdrawals ?? 0), transfers: Number(r?.transfers ?? 0), disbursed: Number(r?.disbursed ?? 0), repaid: Number(r?.repaid_principal ?? 0), income: Number(r?.income ?? 0), expenses: Number(r?.expenses ?? 0) };
  });
  const buckets = await query<any>(db, `SELECT arrears_bucket AS bucket, count(*) AS n, COALESCE(SUM(principal_outstanding),0)::bigint AS principal FROM loans WHERE currency = $1 AND status = 'ACTIVE' GROUP BY arrears_bucket`, [currency]);
  const dailyDeposits = await query<any>(
    db,
    `SELECT je.business_date AS day, COALESCE(SUM(l.debit),0)::bigint AS deposits FROM ledger_lines l JOIN journal_entries je ON je.id = l.entry_id JOIN ledger_accounts la ON la.id = l.ledger_account_id
      WHERE je.entry_type = 'DEPOSIT' AND la.code = $1 AND je.business_date > $2 GROUP BY 1 ORDER BY 1`,
    [`1010-${currency}`, addDays(today, -30)],
  );

  return {
    currency, businessDate: today,
    kpis: {
      members: Number(members.members), pendingApplications: Number(members.pending), activeAccounts: accounts!.n,
      customerDeposits: fund.customerDeposits, institutionalCapital: fund.totalFundBalance, outstandingLoans: fund.outstandingLoans, loanRepayments: fund.loanRepaymentsTotal,
      totalWithdrawals: Number(flows.wd_total), withdrawalsThisMonth: Number(flows.wd_month), totalTransfers: Number(flows.tr_total), transfersThisMonth: Number(flows.tr_month),
      totalDeposits: Number(flows.dep_total), depositsThisMonth: Number(flows.dep_month),
      chargeRevenueThisMonth: Number(revenue.fees_month), chargeRevenueTotal: Number(revenue.fees_total), interestIncomeThisMonth: Number(revenue.interest_month),
      operatingExpensesThisMonth: fund.fundExpenditureThisMonth, availableLiquidity: fund.availableLiquidity, liquidityRatioBps: fund.liquidityRatioBps,
      safeguardingSurplus: fund.safeguardingSurplus, portfolioAtRisk30: fund.portfolioAtRisk30, lendingCapacity: fund.availableInstitutionalCapital,
    },
    pending: {
      deposits: Number(pending.deposits), withdrawals: Number(pending.withdrawals), loanApplications: Number(pending.loans), approvals: Number(pending.approvals), cards: Number(pending.cards),
      suspiciousAlerts: Number(pending.alerts), interestRuns: Number(pending.interest_runs), reconciliationItems: Number(pending.recon), customerApplications: Number(members.pending), complaints: Number(pending.complaints),
    },
    monthly,
    loanBuckets: buckets.map((b) => ({ bucket: b.bucket as string, loans: Number(b.n), principal: Number(b.principal) })),
    dailyDeposits: dailyDeposits.map((d) => ({ day: d.day as string, deposits: Number(d.deposits) })),
  };
}
