import { Db, one, query } from '../db/pool';
import { Currency } from '../lib/money';
import { badRequest } from '../lib/errors';
import { addDays, monthEnd, monthStart } from '../lib/dates';
import { fundSummary } from './fund';
import { getBusinessDate } from './settings';
import { complaintsSummary } from './complaints';

export interface Col {
  key: string;
  label: string;
  type?: 'text' | 'money' | 'int' | 'pct' | 'date' | 'datetime';
}
export type Row = Record<string, string | number | boolean | null> & { _style?: 'header' | 'subtotal' | 'total' | 'muted' };
export interface Report {
  name: string;
  title: string;
  subtitle: string;
  currency?: Currency;
  columns: Col[];
  rows: Row[];
  notes?: string[];
  meta?: Record<string, unknown>;
}

export const REPORT_LIST: Array<{ name: string; title: string; description: string; params: Array<'currency' | 'asOf' | 'from' | 'to' | 'date' | 'month' | 'account'> }> = [
  { name: 'financial-position', title: 'Statement of financial position', description: 'Assets, liabilities and equity at a date', params: ['currency', 'asOf'] },
  { name: 'income-statement', title: 'Income statement', description: 'Income and expenses over a period', params: ['currency', 'from', 'to'] },
  { name: 'cash-flow', title: 'Cash flow statement', description: 'Movements of customer funds and the institution\'s own cash', params: ['currency', 'from', 'to'] },
  { name: 'trial-balance', title: 'Trial balance', description: 'Every ledger account at a date; debits must equal credits', params: ['currency', 'asOf'] },
  { name: 'general-ledger', title: 'General ledger', description: 'Every posting for one ledger account', params: ['currency', 'account', 'from', 'to'] },
  { name: 'customer-deposits', title: 'Customer deposit liabilities', description: 'What the institution owes customers, account by account', params: ['currency'] },
  { name: 'loan-portfolio', title: 'Loan portfolio', description: 'Loans by status and arrears bucket, with provisions', params: ['currency'] },
  { name: 'outstanding-loans', title: 'Outstanding loans', description: 'Every active loan with the next instalment', params: ['currency'] },
  { name: 'interest-income', title: 'Interest income', description: 'Loan interest earned by month', params: ['currency', 'from', 'to'] },
  { name: 'interest-payable', title: 'Interest payable', description: 'Interest owed to depositors: ledger versus sub-ledger', params: ['currency'] },
  { name: 'charges', title: 'Banking charges', description: 'Fees collected and levies held for the tax authority', params: ['currency', 'from', 'to'] },
  { name: 'daily-transactions', title: 'Daily transaction report', description: 'Every transaction posted on a day', params: ['currency', 'date'] },
  { name: 'monthly-financial', title: 'Monthly financial report', description: 'Management summary for a month', params: ['currency', 'month'] },
  { name: 'complaints', title: 'Complaints return', description: 'Complaints by type and outcome, the figures the Reserve Bank asks for each quarter', params: ['from', 'to'] },
  { name: 'bank-reconciliation', title: 'Bank reconciliation', description: 'Ledger against the partner bank statement', params: ['currency', 'from', 'to'] },
];

const sumLines = (db: Db, currency: Currency, asOf: string, from?: string) =>
  query<any>(
    db,
    `SELECT la.id, la.code, la.name, la.class, la.kind, la.normal_side, COALESCE(SUM(l.debit),0)::bigint AS d, COALESCE(SUM(l.credit),0)::bigint AS c
       FROM ledger_accounts la
       LEFT JOIN ledger_lines l ON l.ledger_account_id = la.id
       LEFT JOIN journal_entries je ON je.id = l.entry_id AND je.business_date <= $2 AND ($3::date IS NULL OR je.business_date >= $3)
      WHERE la.currency = $1 AND (l.id IS NULL OR je.id IS NOT NULL)
      GROUP BY la.id ORDER BY la.code`,
    [currency, asOf, from ?? null],
  );

const stripCurrency = (code: string) => code.replace(/-(USD|ZWG)$/, '');

export async function trialBalance(db: Db, currency: Currency, asOf: string): Promise<Report> {
  const rows = await sumLines(db, currency, asOf);
  const out: Row[] = [];
  // Customer accounts are shown gross: what is owed to customers on one line, and what overdrawn accounts owe the institution on another.
  let depC = 0, depN = 0, odD = 0, odN = 0;
  let totalD = 0, totalC = 0;
  for (const r of rows) {
    const net = Number(r.d) - Number(r.c);
    if (r.kind === 'CUSTOMER') {
      if (net > 0) { odD += net; odN++; } else { depC += -net; depN++; }
      continue;
    }
    if (net === 0 && Number(r.d) === 0) continue;
    const debit = net > 0 ? net : 0;
    const credit = net < 0 ? -net : 0;
    totalD += debit; totalC += credit;
    out.push({ code: stripCurrency(r.code), name: r.name, debit, credit });
  }
  if (depN) { out.push({ code: '2100', name: `Customer deposit accounts (${depN})`, debit: 0, credit: depC }); totalC += depC; }
  if (odN) { out.push({ code: '1200', name: `Overdrawn customer accounts (${odN})`, debit: odD, credit: 0 }); totalD += odD; }
  out.sort((a, b) => String(a.code).localeCompare(String(b.code)));
  out.push({ code: '', name: 'Totals', debit: totalD, credit: totalC, _style: 'total' });
  return {
    name: 'trial-balance', title: 'Trial balance', subtitle: `${currency} as at ${asOf}`, currency,
    columns: [{ key: 'code', label: 'Code' }, { key: 'name', label: 'Account' }, { key: 'debit', label: 'Debit', type: 'money' }, { key: 'credit', label: 'Credit', type: 'money' }],
    rows: out, meta: { balanced: totalD === totalC, difference: totalD - totalC }, notes: totalD === totalC ? ['Debits equal credits.'] : ['WARNING: the trial balance does not balance.'],
  };
}

export async function financialPosition(db: Db, currency: Currency, asOf: string): Promise<Report> {
  const rows = await sumLines(db, currency, asOf);
  const bal = (r: any) => (r.normal_side === 'DEBIT' ? Number(r.d) - Number(r.c) : Number(r.c) - Number(r.d));
  const pick = (cls: string) => rows.filter((r) => r.class === cls);
  const out: Row[] = [];
  const section = (title: string, items: Row[]) => {
    out.push({ item: title, amount: null, _style: 'header' });
    items.forEach((i) => out.push(i));
  };
  const assets = pick('ASSET').filter((r) => bal(r) !== 0 || r.code.startsWith('1010') || r.code.startsWith('1020'));
  const assetRows: Row[] = assets.map((r) => ({ item: `${stripCurrency(r.code)}  ${r.name}`, amount: r.is_contra || r.code.startsWith('1190') ? -bal(r) : bal(r) }));
  const customerBalances = pick('LIABILITY').filter((r) => r.kind === 'CUSTOMER').map(bal);
  const overdrawn = customerBalances.reduce((s, b) => s + (b < 0 ? -b : 0), 0);
  if (overdrawn > 0) assetRows.push({ item: '1200  Overdrawn customer accounts (lent from own funds)', amount: overdrawn });
  const totalAssets = assetRows.reduce((s, r) => s + Number(r.amount), 0);
  section('Assets', [...assetRows, { item: 'Total assets', amount: totalAssets, _style: 'total' }]);
  const customerLiab = customerBalances.reduce((s, b) => s + (b > 0 ? b : 0), 0);
  const liabRows: Row[] = [{ item: '2100  Customer deposits', amount: customerLiab }, ...pick('LIABILITY').filter((r) => r.kind !== 'CUSTOMER' && bal(r) !== 0).map((r) => ({ item: `${stripCurrency(r.code)}  ${r.name}`, amount: bal(r) }))];
  const totalLiab = liabRows.reduce((s, r) => s + Number(r.amount), 0);
  section('Liabilities', [...liabRows, { item: 'Total liabilities', amount: totalLiab, _style: 'total' }]);
  const income = pick('INCOME').reduce((s, r) => s + bal(r), 0);
  const expense = pick('EXPENSE').reduce((s, r) => s + bal(r), 0);
  const equityRows: Row[] = [...pick('EQUITY').filter((r) => bal(r) !== 0).map((r) => ({ item: `${stripCurrency(r.code)}  ${r.name}`, amount: bal(r) })), { item: 'Profit or loss to date', amount: income - expense }];
  const totalEquity = equityRows.reduce((s, r) => s + Number(r.amount), 0);
  section('Equity', [...equityRows, { item: 'Total equity', amount: totalEquity, _style: 'total' }]);
  out.push({ item: 'Total liabilities and equity', amount: totalLiab + totalEquity, _style: 'total' });
  return {
    name: 'financial-position', title: 'Statement of financial position', subtitle: `${currency} as at ${asOf}`, currency,
    columns: [{ key: 'item', label: 'Item' }, { key: 'amount', label: 'Amount', type: 'money' }], rows: out,
    meta: { balanced: totalAssets === totalLiab + totalEquity, assets: totalAssets, liabilities: totalLiab, equity: totalEquity },
    notes: ['Customer deposits are a liability owed to customers. They are never counted as the institution\'s own capital.'],
  };
}

export async function incomeStatement(db: Db, currency: Currency, from: string, to: string): Promise<Report> {
  const rows = await sumLines(db, currency, to, from);
  const out: Row[] = [{ item: 'Income', amount: null, _style: 'header' }];
  const inc = rows.filter((r) => r.class === 'INCOME' && (Number(r.c) - Number(r.d)) !== 0);
  inc.forEach((r) => out.push({ item: `${stripCurrency(r.code)}  ${r.name}`, amount: Number(r.c) - Number(r.d) }));
  const totalIncome = inc.reduce((s, r) => s + Number(r.c) - Number(r.d), 0);
  out.push({ item: 'Total income', amount: totalIncome, _style: 'total' });
  out.push({ item: 'Expenses', amount: null, _style: 'header' });
  const exp = rows.filter((r) => r.class === 'EXPENSE' && (Number(r.d) - Number(r.c)) !== 0);
  exp.forEach((r) => out.push({ item: `${stripCurrency(r.code)}  ${r.name}`, amount: Number(r.d) - Number(r.c) }));
  const totalExp = exp.reduce((s, r) => s + Number(r.d) - Number(r.c), 0);
  out.push({ item: 'Total expenses', amount: totalExp, _style: 'total' });
  out.push({ item: 'Net profit or loss', amount: totalIncome - totalExp, _style: 'total' });
  return { name: 'income-statement', title: 'Income statement', subtitle: `${currency}, ${from} to ${to}`, currency, columns: [{ key: 'item', label: 'Item' }, { key: 'amount', label: 'Amount', type: 'money' }], rows: out, meta: { income: totalIncome, expenses: totalExp, net: totalIncome - totalExp } };
}

export async function cashFlow(db: Db, currency: Currency, from: string, to: string): Promise<Report> {
  const groups: Array<{ code: string; title: string }> = [
    { code: '1010', title: 'Customer funds in the safeguarded account (1010)' },
    { code: '1020', title: 'Institutional operating cash (1020)' },
  ];
  const out: Row[] = [];
  const labels: Record<string, string> = {
    DEPOSIT: 'Customer deposits received', WITHDRAWAL: 'Customer withdrawals paid', CARD_PURCHASE: 'Card payments and ATM withdrawals', FUND_CONTRIBUTION: 'Capital and funding received',
    EXPENSE: 'Operating expenses paid', SAFEGUARD_TOPUP: 'Own funds placed in the safeguarded account', SAFEGUARD_RELEASE: 'Own funds released from the safeguarded account',
    ADJUSTMENT: 'Approved adjustments', REVERSAL: 'Reversals',
  };
  for (const g of groups) {
    const acct = await one<{ id: number }>(db, 'SELECT id FROM ledger_accounts WHERE code = $1', [`${g.code}-${currency}`]);
    const open = await one<{ n: string }>(db, `SELECT COALESCE(SUM(l.debit - l.credit),0) AS n FROM ledger_lines l JOIN journal_entries je ON je.id = l.entry_id WHERE l.ledger_account_id = $1 AND je.business_date < $2`, [acct!.id, from]);
    const mv = await query<any>(db, `SELECT je.entry_type, COALESCE(SUM(l.debit),0)::bigint AS inflow, COALESCE(SUM(l.credit),0)::bigint AS outflow FROM ledger_lines l JOIN journal_entries je ON je.id = l.entry_id WHERE l.ledger_account_id = $1 AND je.business_date BETWEEN $2 AND $3 GROUP BY je.entry_type ORDER BY je.entry_type`, [acct!.id, from, to]);
    out.push({ item: g.title, amount: null, _style: 'header' });
    out.push({ item: 'Opening balance', amount: Number(open!.n), _style: 'muted' });
    let net = 0;
    for (const m of mv) {
      const n = Number(m.inflow) - Number(m.outflow);
      net += n;
      out.push({ item: labels[m.entry_type] ?? m.entry_type.replace(/_/g, ' ').toLowerCase(), amount: n });
    }
    out.push({ item: 'Net movement', amount: net, _style: 'subtotal' });
    out.push({ item: 'Closing balance', amount: Number(open!.n) + net, _style: 'total' });
  }
  return { name: 'cash-flow', title: 'Cash flow statement', subtitle: `${currency}, ${from} to ${to}`, currency, columns: [{ key: 'item', label: 'Item' }, { key: 'amount', label: 'Amount', type: 'money' }], rows: out, notes: ['Direct method. Customer money and the institution\'s own money are shown separately so one is never mistaken for the other.'] };
}

export async function generalLedger(db: Db, currency: Currency, account: string, from: string, to: string): Promise<Report> {
  const la = await one<any>(db, `SELECT * FROM ledger_accounts WHERE currency = $1 AND (code = $2 OR code = $3)`, [currency, `${account}-${currency}`, `CA-${account}`]);
  if (!la) throw badRequest(`No ledger account ${account} in ${currency}`, 'BAD_ACCOUNT');
  const open = await one<{ n: string }>(db, `SELECT COALESCE(SUM(l.debit - l.credit),0) AS n FROM ledger_lines l JOIN journal_entries je ON je.id = l.entry_id WHERE l.ledger_account_id = $1 AND je.business_date < $2`, [la.id, from]);
  const lines = await query<any>(db, `SELECT l.id, l.debit, l.credit, l.memo, je.reference, je.entry_type, je.description, je.business_date, je.is_simulated FROM ledger_lines l JOIN journal_entries je ON je.id = l.entry_id WHERE l.ledger_account_id = $1 AND je.business_date BETWEEN $2 AND $3 ORDER BY l.id`, [la.id, from, to]);
  let run = Number(open!.n);
  const sign = la.normal_side === 'DEBIT' ? 1 : -1;
  const out: Row[] = [{ date: from, reference: '', description: 'Opening balance', debit: null, credit: null, balance: sign * run, _style: 'muted' }];
  for (const l of lines) {
    run += l.debit - l.credit;
    out.push({ date: l.business_date, reference: l.reference, description: l.description, debit: l.debit || null, credit: l.credit || null, balance: sign * run });
  }
  out.push({ date: to, reference: '', description: 'Closing balance', debit: null, credit: null, balance: sign * run, _style: 'total' });
  return {
    name: 'general-ledger', title: `General ledger: ${la.name}`, subtitle: `${la.code}, ${from} to ${to}`, currency,
    columns: [{ key: 'date', label: 'Date', type: 'date' }, { key: 'reference', label: 'Reference' }, { key: 'description', label: 'Description' }, { key: 'debit', label: 'Debit', type: 'money' }, { key: 'credit', label: 'Credit', type: 'money' }, { key: 'balance', label: 'Balance', type: 'money' }],
    rows: out,
  };
}

export async function customerDeposits(db: Db, currency: Currency): Promise<Report> {
  const rows = await query<any>(
    db,
    `SELECT a.account_number, a.category, a.status, c.full_name, c.customer_number, (-lb.net_debit) AS balance,
            COALESCE((SELECT SUM(h.amount) FROM balance_holds h WHERE h.account_id = a.id AND h.status = 'ACTIVE'),0)::bigint AS holds
       FROM accounts a JOIN customers c ON c.id = a.customer_id JOIN ledger_balances lb ON lb.ledger_account_id = a.ledger_account_id
      WHERE a.currency = $1 AND a.status <> 'CLOSED' ORDER BY balance DESC, a.account_number`,
    [currency],
  );
  const total = rows.reduce((s, r) => s + Math.max(r.balance, 0), 0);
  const overdrawnTotal = rows.reduce((s, r) => s + Math.max(-r.balance, 0), 0);
  const cash = await one<{ n: number }>(db, 'SELECT net_debit AS n FROM ledger_balances WHERE ledger_account_id = (SELECT id FROM ledger_accounts WHERE code = $1)', [`1010-${currency}`]);
  const out: Row[] = rows.map((r) => ({ account: r.account_number, customer: r.full_name, customerNo: r.customer_number, category: r.category, status: r.status, balance: r.balance, holds: r.holds }));
  out.push({ account: '', customer: 'Total owed to customers', customerNo: '', category: '', status: '', balance: total, holds: rows.reduce((s, r) => s + r.holds, 0), _style: 'total' });
  if (overdrawnTotal > 0) out.push({ account: '', customer: 'Overdrawn accounts: owed by customers, lent from own funds', customerNo: '', category: '', status: '', balance: -overdrawnTotal, holds: 0, _style: 'muted' });
  return {
    name: 'customer-deposits', title: 'Customer deposit liabilities', subtitle: `${currency} at ${await getBusinessDate(db)}`, currency,
    columns: [{ key: 'account', label: 'Account' }, { key: 'customer', label: 'Customer' }, { key: 'customerNo', label: 'Customer ID' }, { key: 'category', label: 'Type' }, { key: 'status', label: 'Status' }, { key: 'balance', label: 'Balance', type: 'money' }, { key: 'holds', label: 'Reserved', type: 'money' }],
    rows: out, meta: { total, safeguardedCash: cash!.n, surplus: cash!.n - total },
    notes: [`Safeguarded customer funds held: ${(cash!.n / 100).toFixed(2)} ${currency}. Surplus or shortfall against deposits: ${((cash!.n - total) / 100).toFixed(2)} ${currency}.`],
  };
}

export async function loanPortfolio(db: Db, currency: Currency): Promise<Report> {
  const rows = await query<any>(db, `SELECT arrears_bucket AS bucket, count(*) AS n, COALESCE(SUM(principal_outstanding),0)::bigint AS principal, COALESCE(SUM(provision_amount),0)::bigint AS provision FROM loans WHERE currency = $1 AND status = 'ACTIVE' GROUP BY arrears_bucket`, [currency]);
  const order = ['CURRENT', 'WATCH', 'SUBSTANDARD', 'DOUBTFUL', 'LOSS'];
  const total = rows.reduce((s, r) => s + Number(r.principal), 0);
  const out: Row[] = order.map((b) => {
    const r = rows.find((x) => x.bucket === b);
    return { bucket: { CURRENT: 'Current', WATCH: '1-30 days overdue', SUBSTANDARD: '31-60 days overdue', DOUBTFUL: '61-90 days overdue', LOSS: 'Over 90 days overdue' }[b] as string, loans: Number(r?.n ?? 0), principal: Number(r?.principal ?? 0), share: total ? Math.round((Number(r?.principal ?? 0) * 10_000) / total) : 0, provision: Number(r?.provision ?? 0) };
  });
  const prov = rows.reduce((s, r) => s + Number(r.provision), 0);
  out.push({ bucket: 'Total active portfolio', loans: rows.reduce((s, r) => s + Number(r.n), 0), principal: total, share: 10_000, provision: prov, _style: 'total' });
  const status = await query<any>(db, `SELECT status, count(*) AS n, COALESCE(SUM(principal),0)::bigint AS p FROM loans WHERE currency = $1 GROUP BY status`, [currency]);
  const par = (min: number) => rows.filter((r) => order.indexOf(r.bucket) >= min).reduce((s, r) => s + Number(r.principal), 0);
  return {
    name: 'loan-portfolio', title: 'Loan portfolio', subtitle: `${currency} at ${await getBusinessDate(db)}`, currency,
    columns: [{ key: 'bucket', label: 'Arrears bucket' }, { key: 'loans', label: 'Loans', type: 'int' }, { key: 'principal', label: 'Principal outstanding', type: 'money' }, { key: 'share', label: 'Share', type: 'pct' }, { key: 'provision', label: 'Loan-loss provision', type: 'money' }],
    rows: out,
    meta: { par1: total ? par(1) / total : 0, par30: total ? par(2) / total : 0, par90: total ? par(4) / total : 0, byStatus: status.map((s) => ({ status: s.status, loans: Number(s.n), principal: Number(s.p) })) },
    notes: ['Provisions: current 1%, 1-30 days 5%, 31-60 days 20%, 61-90 days 50%, over 90 days 100% of principal outstanding.'],
  };
}

export async function outstandingLoans(db: Db, currency: Currency): Promise<Report> {
  const rows = await query<any>(
    db,
    `SELECT l.reference, c.full_name, l.principal, l.principal_outstanding, l.instalment, l.days_past_due, l.arrears_bucket, l.maturity_date,
            (SELECT MIN(s.due_date) FROM loan_schedule s WHERE s.loan_id = l.id AND s.status NOT IN ('PAID','CANCELLED')) AS next_due
       FROM loans l JOIN customers c ON c.id = l.customer_id WHERE l.currency = $1 AND l.status = 'ACTIVE' ORDER BY l.days_past_due DESC, l.id`,
    [currency],
  );
  const out: Row[] = rows.map((r) => ({ loan: r.reference, borrower: r.full_name, principal: r.principal, outstanding: r.principal_outstanding, instalment: r.instalment, nextDue: r.next_due, daysOverdue: r.days_past_due, maturity: r.maturity_date }));
  out.push({ loan: '', borrower: 'Total', principal: rows.reduce((s, r) => s + r.principal, 0), outstanding: rows.reduce((s, r) => s + r.principal_outstanding, 0), instalment: null, nextDue: null, daysOverdue: null, maturity: null, _style: 'total' });
  return {
    name: 'outstanding-loans', title: 'Outstanding loans', subtitle: `${currency} at ${await getBusinessDate(db)}`, currency,
    columns: [{ key: 'loan', label: 'Loan' }, { key: 'borrower', label: 'Borrower' }, { key: 'principal', label: 'Lent', type: 'money' }, { key: 'outstanding', label: 'Outstanding', type: 'money' }, { key: 'instalment', label: 'Instalment', type: 'money' }, { key: 'nextDue', label: 'Next due', type: 'date' }, { key: 'daysOverdue', label: 'Days overdue', type: 'int' }, { key: 'maturity', label: 'Final due', type: 'date' }],
    rows: out,
  };
}

export async function interestIncome(db: Db, currency: Currency, from: string, to: string): Promise<Report> {
  const rows = await query<any>(
    db,
    `SELECT to_char(je.business_date, 'YYYY-MM') AS month,
            COALESCE(SUM(l.credit - l.debit) FILTER (WHERE la.code = $2), 0)::bigint AS interest,
            COALESCE(SUM(l.credit - l.debit) FILTER (WHERE la.code = $3), 0)::bigint AS fees
       FROM ledger_lines l JOIN journal_entries je ON je.id = l.entry_id JOIN ledger_accounts la ON la.id = l.ledger_account_id
      WHERE la.currency = $1 AND la.code IN ($2, $3) AND je.business_date BETWEEN $4 AND $5 GROUP BY 1 ORDER BY 1`,
    [currency, `4100-${currency}`, `4230-${currency}`, from, to],
  );
  const out: Row[] = rows.map((r) => ({ month: r.month, interest: Number(r.interest), fees: Number(r.fees), total: Number(r.interest) + Number(r.fees) }));
  out.push({ month: 'Total', interest: rows.reduce((s, r) => s + Number(r.interest), 0), fees: rows.reduce((s, r) => s + Number(r.fees), 0), total: rows.reduce((s, r) => s + Number(r.interest) + Number(r.fees), 0), _style: 'total' });
  return { name: 'interest-income', title: 'Interest income', subtitle: `${currency}, ${from} to ${to}`, currency, columns: [{ key: 'month', label: 'Month' }, { key: 'interest', label: 'Loan interest', type: 'money' }, { key: 'fees', label: 'Loan fees', type: 'money' }, { key: 'total', label: 'Total', type: 'money' }], rows: out };
}

export async function interestPayable(db: Db, currency: Currency): Promise<Report> {
  const gl = await one<{ n: number }>(db, `SELECT (-net_debit) AS n FROM ledger_balances WHERE ledger_account_id = (SELECT id FROM ledger_accounts WHERE code = $1)`, [`2200-${currency}`]);
  const rows = await query<any>(
    db,
    `SELECT a.account_number, c.full_name, p.name AS product, p.annual_rate_bps,
            COALESCE(SUM(ia.accrued_micro) FILTER (WHERE ia.status = 'ACCRUED'),0)::bigint AS accrued,
            COALESCE(SUM(ia.accrued_micro) FILTER (WHERE ia.status = 'APPROVED'),0)::bigint AS approved,
            COALESCE(SUM(ia.accrued_micro) FILTER (WHERE ia.status = 'PAID'),0)::bigint AS paid
       FROM interest_accruals ia JOIN accounts a ON a.id = ia.account_id JOIN customers c ON c.id = a.customer_id JOIN savings_products p ON p.id = a.product_id
      WHERE a.currency = $1 GROUP BY a.id, c.full_name, p.name, p.annual_rate_bps ORDER BY a.account_number`,
    [currency],
  );
  const cents = (m: unknown) => Math.floor(Number(m) / 1_000_000);
  const out: Row[] = rows.map((r) => ({ account: r.account_number, customer: r.full_name, product: r.product, rate: r.annual_rate_bps, accrued: cents(r.accrued), approved: cents(r.approved), paid: cents(r.paid) }));
  const owed = rows.reduce((s, r) => s + cents(r.accrued) + cents(r.approved), 0);
  out.push({ account: '', customer: 'Total', product: '', rate: null, accrued: rows.reduce((s, r) => s + cents(r.accrued), 0), approved: rows.reduce((s, r) => s + cents(r.approved), 0), paid: rows.reduce((s, r) => s + cents(r.paid), 0), _style: 'total' });
  return {
    name: 'interest-payable', title: 'Interest payable', subtitle: `${currency} at ${await getBusinessDate(db)}`, currency,
    columns: [{ key: 'account', label: 'Account' }, { key: 'customer', label: 'Customer' }, { key: 'product', label: 'Product' }, { key: 'rate', label: 'Rate (bps)', type: 'int' }, { key: 'accrued', label: 'Accrued, not approved', type: 'money' }, { key: 'approved', label: 'Approved, not paid', type: 'money' }, { key: 'paid', label: 'Paid to date', type: 'money' }],
    rows: out, meta: { ledgerBalance: gl!.n, subLedgerOwed: owed, difference: gl!.n - owed },
    notes: [`Ledger balance of interest payable (2200): ${((gl!.n) / 100).toFixed(2)} ${currency}. Sub-ledger owed to accounts: ${(owed / 100).toFixed(2)}. The difference is sub-cent rounding carried between accounts.`],
  };
}

export async function chargesReport(db: Db, currency: Currency, from: string, to: string): Promise<Report> {
  const rows = await query<any>(
    db,
    `SELECT la.code, la.name, COALESCE(SUM(l.credit - l.debit),0)::bigint AS amount
       FROM ledger_accounts la LEFT JOIN ledger_lines l ON l.ledger_account_id = la.id
       LEFT JOIN journal_entries je ON je.id = l.entry_id AND je.business_date BETWEEN $2 AND $3
      WHERE la.currency = $1 AND la.code IN ($4,$5,$6,$7,$8) AND (l.id IS NULL OR je.id IS NOT NULL) GROUP BY la.code, la.name ORDER BY la.code`,
    [currency, from, to, `4200-${currency}`, `4210-${currency}`, `4220-${currency}`, `4230-${currency}`, `2300-${currency}`],
  );
  const out: Row[] = rows.map((r) => ({ account: stripCurrency(r.code), name: r.code.startsWith('2300') ? `${r.name} (held for the tax authority, not income)` : r.name, amount: Number(r.amount) }));
  const feeTotal = rows.filter((r) => !r.code.startsWith('2300')).reduce((s, r) => s + Number(r.amount), 0);
  out.splice(out.findIndex((r) => String(r.account) === '2300') < 0 ? out.length : out.findIndex((r) => String(r.account) === '2300'), 0, { account: '', name: 'Total fee income', amount: feeTotal, _style: 'total' });
  return { name: 'charges', title: 'Banking charges', subtitle: `${currency}, ${from} to ${to}`, currency, columns: [{ key: 'account', label: 'Code' }, { key: 'name', label: 'Charge type' }, { key: 'amount', label: 'Collected', type: 'money' }], rows: out, notes: ['Charges are recorded as institutional revenue and are never mixed with customer deposits.'] };
}

const CATEGORY_WORDS: Record<string, string> = { ACCOUNT: 'Account', DEPOSIT: 'Deposit', WITHDRAWAL: 'Withdrawal', TRANSFER: 'Transfer', LOAN: 'Loan', CARD: 'Card', CHARGES: 'Charges', STAFF_CONDUCT: 'Staff conduct', SECURITY: 'Security', OTHER: 'Other' };

/** The quarterly complaints return: what the complaints were about, how many were answered, and how many within the ten working days. */
export async function complaintsReport(db: Db, from: string, to: string): Promise<Report> {
  const s = await complaintsSummary(db, from, to);
  const rows: Row[] = s.byCategory.map((c) => ({ category: CATEGORY_WORDS[c.category] ?? c.category, received: c.received, resolved: c.resolved, withinTime: c.withinTime, upheld: c.upheld, open: c.open }));
  rows.push({ category: 'All complaints', received: s.totals.received, resolved: s.totals.resolved, withinTime: s.totals.withinTime, upheld: rows.reduce((n, r) => n + Number(r.upheld), 0), open: s.totals.open, _style: 'total' });
  return {
    name: 'complaints', title: 'Complaints return', subtitle: `${from} to ${to}`,
    columns: [{ key: 'category', label: 'About' }, { key: 'received', label: 'Received', type: 'int' }, { key: 'resolved', label: 'Answered', type: 'int' }, { key: 'withinTime', label: 'Answered within 10 working days', type: 'int' }, { key: 'upheld', label: 'Upheld or partly upheld', type: 'int' }, { key: 'open', label: 'Still open', type: 'int' }],
    rows, notes: [`Average days to answer: ${s.totals.averageDaysToResolve ?? 'none answered yet'}. Escalated to the Reserve Bank: ${s.totals.escalatedToRbz}.`, 'Due to the Reserve Bank within 14 days after the end of each quarter.'], meta: s.totals,
  };
}

export async function dailyTransactions(db: Db, currency: Currency, date: string): Promise<Report> {
  const rows = await query<any>(
    db,
    `SELECT je.id, je.reference, je.entry_type, je.description, je.posted_at, je.is_simulated, (SELECT COALESCE(SUM(l.credit),0) FROM ledger_lines l WHERE l.entry_id = je.id)::bigint AS amount
       FROM journal_entries je WHERE je.currency = $1 AND je.business_date = $2 ORDER BY je.id`,
    [currency, date],
  );
  const byType = new Map<string, { n: number; v: number }>();
  rows.forEach((r) => { const t = byType.get(r.entry_type) ?? { n: 0, v: 0 }; t.n++; t.v += Number(r.amount); byType.set(r.entry_type, t); });
  const out: Row[] = rows.map((r) => ({ time: r.posted_at, reference: r.reference, type: r.entry_type, description: r.description, amount: Number(r.amount), simulated: r.is_simulated }));
  return {
    name: 'daily-transactions', title: 'Daily transaction report', subtitle: `${currency} on ${date}`, currency,
    columns: [{ key: 'time', label: 'Time', type: 'datetime' }, { key: 'reference', label: 'Reference' }, { key: 'type', label: 'Type' }, { key: 'description', label: 'Description' }, { key: 'amount', label: 'Value', type: 'money' }],
    rows: out, meta: { count: rows.length, byType: [...byType.entries()].map(([type, t]) => ({ type, count: t.n, value: t.v })) },
  };
}

export async function monthlyFinancial(db: Db, currency: Currency, month: string): Promise<Report> {
  const from = monthStart(`${month}-01`);
  const to = monthEnd(`${month}-01`);
  const flow = async (types: string[], side: 'credit' | 'debit', code?: string) => {
    const r = await one<{ n: string }>(
      db,
      `SELECT COALESCE(SUM(l.${side}),0) AS n FROM ledger_lines l JOIN journal_entries je ON je.id = l.entry_id JOIN ledger_accounts la ON la.id = l.ledger_account_id
        WHERE je.currency = $1 AND je.entry_type = ANY($2::text[]) AND je.business_date BETWEEN $3 AND $4 AND ($5::text IS NULL OR la.code = $5)`,
      [currency, types, from, to, code ? `${code}-${currency}` : null],
    );
    return Number(r!.n);
  };
  const count = async (types: string[]) => (await one<{ n: number }>(db, `SELECT count(*) AS n FROM journal_entries WHERE currency = $1 AND entry_type = ANY($2::text[]) AND business_date BETWEEN $3 AND $4`, [currency, types, from, to]))!.n;
  const inc = await incomeStatement(db, currency, from, to);
  const fund = await fundSummary(db, currency);
  const newCust = (await one<{ n: number }>(db, `SELECT count(*) AS n FROM customers WHERE approved_at::date BETWEEN $1 AND $2`, [from, to]))!.n;
  const rows: Row[] = [
    { measure: 'Customers', value: null, _style: 'header' },
    { measure: 'New customers approved', value: newCust, kind: 'int' },
    { measure: 'Money movements', value: null, _style: 'header' },
    { measure: 'Deposits received', value: await flow(['DEPOSIT'], 'credit', '1010'), kind: 'money' }, { measure: 'Number of deposits', value: await count(['DEPOSIT']), kind: 'int' },
    { measure: 'Withdrawals paid', value: await flow(['WITHDRAWAL'], 'credit', '1010'), kind: 'money' }, { measure: 'Number of withdrawals', value: await count(['WITHDRAWAL']), kind: 'int' },
    { measure: 'Transfers between members', value: await flow(['TRANSFER'], 'credit'), kind: 'money' }, { measure: 'Number of transfers', value: await count(['TRANSFER']), kind: 'int' },
    { measure: 'Lending', value: null, _style: 'header' },
    { measure: 'Loans disbursed', value: await flow(['LOAN_DISBURSEMENT'], 'debit'), kind: 'money' }, { measure: 'Number of loans disbursed', value: await count(['LOAN_DISBURSEMENT']), kind: 'int' },
    { measure: 'Loan repayments received', value: fund.loanRepaymentsThisMonth, kind: 'money' },
    { measure: 'Savings', value: null, _style: 'header' },
    { measure: 'Interest paid to customers', value: await flow(['INTEREST_PAYMENT'], 'credit', '2200'), kind: 'money' },
    { measure: 'Result', value: null, _style: 'header' },
    { measure: 'Total income', value: Number(inc.meta!.income), kind: 'money' }, { measure: 'Total expenses', value: Number(inc.meta!.expenses), kind: 'money' }, { measure: 'Net profit or loss', value: Number(inc.meta!.net), kind: 'money', _style: 'total' },
    { measure: 'Position at month end (today)', value: null, _style: 'header' },
    { measure: 'Customer deposits', value: fund.customerDeposits, kind: 'money' }, { measure: 'Loans outstanding', value: fund.outstandingLoans, kind: 'money' }, { measure: 'Own funds (equity)', value: fund.totalFundBalance, kind: 'money' },
    { measure: 'Portfolio at risk over 30 days', value: fund.outstandingLoans ? Math.round((fund.portfolioAtRisk30 * 10_000) / fund.outstandingLoans) : 0, kind: 'pct' },
  ];
  return { name: 'monthly-financial', title: 'Monthly financial report', subtitle: `${currency}, ${month}`, currency, columns: [{ key: 'measure', label: 'Measure' }, { key: 'value', label: 'Value', type: 'text' }], rows, meta: { month } };
}

export async function bankReconciliation(db: Db, currency: Currency, from: string, to: string): Promise<Report> {
  const acct = await one<{ id: number }>(db, 'SELECT id FROM ledger_accounts WHERE code = $1', [`1010-${currency}`]);
  const ledger = await one<{ n: string }>(db, `SELECT COALESCE(SUM(l.debit - l.credit),0) AS n FROM ledger_lines l JOIN journal_entries je ON je.id = l.entry_id WHERE l.ledger_account_id = $1 AND je.business_date <= $2`, [acct!.id, to]);
  const stmt = await one<{ n: string }>(db, `SELECT COALESCE(SUM(CASE WHEN direction = 'CREDIT' THEN amount ELSE -amount END),0) AS n FROM channel_statement_lines WHERE currency = $1 AND value_date <= $2`, [currency, to]);
  const lines = await query<any>(db, `SELECT * FROM channel_statement_lines WHERE currency = $1 AND value_date BETWEEN $2 AND $3 ORDER BY id`, [currency, from, to]);
  const unmatched = lines.filter((l) => l.status !== 'MATCHED');
  const out: Row[] = [
    { item: 'Safeguarded account balance per ledger (1010)', amount: Number(ledger!.n), _style: 'header' },
    { item: 'Partner bank statement balance (cumulative statement lines)', amount: Number(stmt!.n), _style: 'header' },
    { item: 'Difference to explain', amount: Number(ledger!.n) - Number(stmt!.n), _style: 'total' },
    { item: `Statement lines in period: ${lines.length}, matched: ${lines.length - unmatched.length}, unmatched: ${unmatched.length}`, amount: null, _style: 'muted' },
    ...unmatched.map((l) => ({ item: `${l.value_date}  ${l.direction === 'CREDIT' ? '+' : '-'}  ${l.reference}  ${l.description ?? ''}  [${l.status}]`, amount: l.direction === 'CREDIT' ? l.amount : -l.amount })),
  ];
  return { name: 'bank-reconciliation', title: 'Bank reconciliation', subtitle: `${currency}, ${from} to ${to}`, currency, columns: [{ key: 'item', label: 'Item' }, { key: 'amount', label: 'Amount', type: 'money' }], rows: out, meta: { difference: Number(ledger!.n) - Number(stmt!.n), unmatched: unmatched.length } };
}

export async function runReport(db: Db, name: string, p: Record<string, string | undefined>): Promise<Report> {
  const today = await getBusinessDate(db);
  const currency = (p.currency === 'ZWG' ? 'ZWG' : 'USD') as Currency;
  const to = p.to ?? today;
  const from = p.from ?? monthStart(to);
  const asOf = p.asOf ?? today;
  switch (name) {
    case 'trial-balance': return trialBalance(db, currency, asOf);
    case 'financial-position': return financialPosition(db, currency, asOf);
    case 'income-statement': return incomeStatement(db, currency, from, to);
    case 'cash-flow': return cashFlow(db, currency, from, to);
    case 'general-ledger': return generalLedger(db, currency, p.account ?? '1010', from, to);
    case 'customer-deposits': return customerDeposits(db, currency);
    case 'loan-portfolio': return loanPortfolio(db, currency);
    case 'outstanding-loans': return outstandingLoans(db, currency);
    case 'interest-income': return interestIncome(db, currency, p.from ?? addDays(today, -180), to);
    case 'interest-payable': return interestPayable(db, currency);
    case 'charges': return chargesReport(db, currency, from, to);
    case 'daily-transactions': return dailyTransactions(db, currency, p.date ?? today);
    case 'monthly-financial': return monthlyFinancial(db, currency, p.month ?? today.slice(0, 7));
    case 'complaints': return complaintsReport(db, from, to);
    case 'bank-reconciliation': return bankReconciliation(db, currency, from, to);
    default: throw badRequest(`Unknown report ${name}`, 'BAD_REPORT');
  }
}

export function reportToCsv(r: Report): string {
  const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const fmt = (c: Col, v: unknown) => (v === null || v === undefined ? '' : c.type === 'money' ? (Number(v) / 100).toFixed(2) : c.type === 'pct' ? (Number(v) / 100).toFixed(2) : v);
  return [r.columns.map((c) => esc(c.label)).join(','), ...r.rows.map((row) => r.columns.map((c) => esc(fmt(c, row[c.key]))).join(','))].join('\n');
}
