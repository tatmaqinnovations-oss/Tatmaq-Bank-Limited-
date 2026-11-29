import { Db, one, query } from '../db/pool';
import { Currency, CURRENCIES } from '../lib/money';
import { notFound } from '../lib/errors';

interface SystemAccount {
  code: string;
  name: string;
  class: 'ASSET' | 'LIABILITY' | 'EQUITY' | 'INCOME' | 'EXPENSE';
  contra?: boolean;
  /** Cash-like accounts may never go negative: the institution cannot pay out money it does not hold. */
  nonNegative?: boolean;
}

/**
 * Chart of accounts. Customer money (1010 and the per-customer liability accounts) is kept apart from the
 * institution's own funds (1020, equity, income and expenses). Codes are suffixed with the currency, e.g. 1010-USD.
 */
export const SYSTEM_ACCOUNTS: SystemAccount[] = [
  { code: '1010', name: 'Customer funds held with partner bank (safeguarded)', class: 'ASSET', nonNegative: true },
  { code: '1020', name: 'Institutional operating cash', class: 'ASSET', nonNegative: true },
  { code: '1100', name: 'Loans receivable - principal', class: 'ASSET' },
  { code: '1110', name: 'Interest receivable - loans', class: 'ASSET' },
  { code: '1190', name: 'Allowance for loan losses', class: 'ASSET', contra: true },
  { code: '2200', name: 'Interest payable - customer deposits', class: 'LIABILITY' },
  { code: '2300', name: 'Levies and taxes payable', class: 'LIABILITY' },
  { code: '2400', name: 'Unallocated receipts (suspense)', class: 'LIABILITY' },
  { code: '2500', name: 'Borrowings and other authorised funding', class: 'LIABILITY' },
  { code: '3000', name: 'Institutional capital', class: 'EQUITY' },
  { code: '3100', name: 'Member contributions (equity-structured)', class: 'EQUITY' },
  { code: '3900', name: 'Retained earnings (prior periods)', class: 'EQUITY' },
  { code: '4100', name: 'Interest income - loans', class: 'INCOME' },
  { code: '4200', name: 'Account and service fees', class: 'INCOME' },
  { code: '4210', name: 'Transaction fees', class: 'INCOME' },
  { code: '4220', name: 'Card fees', class: 'INCOME' },
  { code: '4230', name: 'Loan processing and late fees', class: 'INCOME' },
  { code: '4900', name: 'Other income', class: 'INCOME' },
  { code: '5100', name: 'Interest expense - customer deposits', class: 'EXPENSE' },
  { code: '5200', name: 'Loan loss provision expense', class: 'EXPENSE' },
  { code: '5310', name: 'Salaries and benefits', class: 'EXPENSE' },
  { code: '5320', name: 'Premises and utilities', class: 'EXPENSE' },
  { code: '5330', name: 'Technology and hosting', class: 'EXPENSE' },
  { code: '5340', name: 'Compliance, legal and licensing', class: 'EXPENSE' },
  { code: '5350', name: 'Marketing and member communications', class: 'EXPENSE' },
  { code: '5360', name: 'Bank and channel charges', class: 'EXPENSE' },
  { code: '5390', name: 'Other operating expenses', class: 'EXPENSE' },
];

export const EXPENSE_CATEGORIES = SYSTEM_ACCOUNTS.filter((a) => a.code.startsWith('53')).map((a) => ({ code: a.code, name: a.name }));

const cache = new Map<string, number>();

export const ledgerCode = (code: string, currency: Currency) => `${code}-${currency}`;

export async function ensureChart(db: Db): Promise<void> {
  cache.clear();
  for (const currency of CURRENCIES) {
    for (const a of SYSTEM_ACCOUNTS) {
      const normal = a.contra ? 'CREDIT' : a.class === 'ASSET' || a.class === 'EXPENSE' ? 'DEBIT' : 'CREDIT';
      const row = await one<{ id: number }>(
        db,
        `INSERT INTO ledger_accounts (code, name, class, normal_side, is_contra, currency, kind)
         VALUES ($1, $2, $3, $4, $5, $6, 'SYSTEM')
         ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name RETURNING id`,
        [ledgerCode(a.code, currency), a.name, a.class, normal, !!a.contra, currency],
      );
      await query(
        db,
        `INSERT INTO ledger_balances (ledger_account_id, min_net_debit) VALUES ($1, $2)
         ON CONFLICT (ledger_account_id) DO NOTHING`,
        [row!.id, a.nonNegative ? 0 : null],
      );
    }
  }
}

/** Resolves a system ledger account id, e.g. sys(db, '1010', 'USD'). */
export async function sys(db: Db, code: string, currency: Currency): Promise<number> {
  const key = `${code}:${currency}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const row = await one<{ id: number }>(db, 'SELECT id FROM ledger_accounts WHERE code = $1', [ledgerCode(code, currency)]);
  if (!row) throw notFound(`Ledger account ${ledgerCode(code, currency)} does not exist`);
  cache.set(key, row.id);
  return row.id;
}

export const clearChartCache = () => cache.clear();
