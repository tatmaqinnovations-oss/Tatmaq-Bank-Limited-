import { Db, Tx, one, query } from '../db/pool';
import { Currency } from '../lib/money';
import { conflict, forbidden, notFound, unprocessable } from '../lib/errors';
import { isValidAccountNumber, nextAccountNumber } from '../lib/ids';
import { AccountSnapshot, accountSnapshot } from './ledger';
import { getBusinessDate } from './settings';
import { interestExplanation } from './products';

export interface OpenAccountInput {
  customerId: number;
  category: 'CURRENT' | 'SAVINGS' | 'FIXED_TERM' | 'BUSINESS';
  currency: Currency;
  productId?: number | null;
  nickname?: string | null;
  status?: 'ACTIVE' | 'PENDING_APPROVAL';
  termDays?: number | null;
  maturityDate?: string | null;
}

/** Creates the customer-facing account together with its liability ledger account and balance row. */
export async function openAccount(tx: Tx, input: OpenAccountInput): Promise<{ id: number; accountNumber: string }> {
  const accountNumber = await nextAccountNumber(tx);
  const acc = await one<{ id: number }>(
    tx,
    `INSERT INTO accounts (customer_id, account_number, category, currency, product_id, nickname, status, term_days, maturity_date, opened_on)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
    [input.customerId, accountNumber, input.category, input.currency, input.productId ?? null, input.nickname ?? null, input.status ?? 'ACTIVE', input.termDays ?? null, input.maturityDate ?? null, await getBusinessDate(tx)],
  );
  const customer = await one<{ full_name: string }>(tx, 'SELECT full_name FROM customers WHERE id = $1', [input.customerId]);
  const ledger = await one<{ id: number }>(
    tx,
    `INSERT INTO ledger_accounts (code, name, class, normal_side, currency, kind, customer_account_id)
     VALUES ($1,$2,'LIABILITY','CREDIT',$3,'CUSTOMER',$4) RETURNING id`,
    [`CA-${accountNumber}`, `${customer!.full_name} - ${input.category} ${accountNumber}`, input.currency, acc!.id],
  );
  await query(tx, 'UPDATE accounts SET ledger_account_id = $1 WHERE id = $2', [ledger!.id, acc!.id]);
  // max_net_debit = 0 means the database itself refuses to let this account go below zero (no overdraft by default).
  await query(tx, 'INSERT INTO ledger_balances (ledger_account_id, max_net_debit) VALUES ($1, 0)', [ledger!.id]);
  return { id: acc!.id, accountNumber };
}

export async function listAccounts(db: Db, customerId: number) {
  const rows = await query<any>(
    db,
    `SELECT a.id FROM accounts a WHERE a.customer_id = $1 AND a.status <> 'CLOSED' ORDER BY a.opened_at, a.id`,
    [customerId],
  );
  const out = [];
  for (const r of rows) out.push(await accountView(db, r.id));
  return out;
}

export async function accountView(db: Db, accountId: number) {
  const snap = await accountSnapshot(db, accountId);
  const meta = await one<any>(
    db,
    `SELECT a.nickname, a.opened_at, a.term_days, a.maturity_date, a.matured_at, p.name AS product_name, p.annual_rate_bps, p.id AS product_id,
            p.interest_method, p.day_count, p.min_balance_for_interest,
            p.withdrawal_notice_days, p.free_withdrawals_per_month, p.early_withdrawal_penalty_bps, p.payout_frequency, p.min_balance,
            (SELECT COALESCE(SUM(accrued_micro),0)::bigint FROM interest_accruals ia WHERE ia.account_id = a.id AND ia.status IN ('ACCRUED','APPROVED')) AS accrued_micro
       FROM accounts a LEFT JOIN savings_products p ON p.id = a.product_id WHERE a.id = $1`,
    [accountId],
  );
  return {
    ...snap,
    nickname: meta.nickname,
    openedAt: meta.opened_at,
    productId: meta.product_id,
    productName: meta.product_name,
    annualRateBps: meta.annual_rate_bps ?? 0,
    termDays: meta.term_days,
    maturityDate: meta.maturity_date,
    maturedAt: meta.matured_at,
    withdrawalNoticeDays: meta.withdrawal_notice_days ?? 0,
    freeWithdrawalsPerMonth: meta.free_withdrawals_per_month,
    earlyWithdrawalPenaltyBps: meta.early_withdrawal_penalty_bps ?? 0,
    accruedInterest: Math.floor((meta.accrued_micro ?? 0) / 1_000_000),
    interestMethod: (meta.interest_method ?? 'NONE') as string,
    dayCount: (meta.day_count ?? 365) as number,
    interestExplanation: meta.product_id
      ? interestExplanation({ annualRateBps: meta.annual_rate_bps ?? 0, interestMethod: meta.interest_method, dayCount: meta.day_count, payoutFrequency: meta.payout_frequency ?? 'MONTHLY', minBalanceForInterest: meta.min_balance_for_interest ?? 0, currency: snap.currency, category: snap.category })
      : null,
  };
}

/** Throws unless the account may be debited (money out) or credited (money in). */
export function assertUsable(snap: Pick<AccountSnapshot, 'status' | 'accountNumber'>, direction: 'DEBIT' | 'CREDIT') {
  if (snap.status === 'ACTIVE') return;
  if (snap.status === 'RESTRICTED' && direction === 'CREDIT') return;
  const what: Record<string, string> = {
    PENDING_APPROVAL: 'is still awaiting approval',
    SUSPENDED: 'is suspended',
    RESTRICTED: 'is restricted and can only receive money',
    CLOSED: 'is closed',
  };
  throw forbidden(`Account ${snap.accountNumber} ${what[snap.status] ?? 'is not active'}`, 'ACCOUNT_NOT_USABLE');
}

/** Verified recipient lookup for transfers. Only active customer accounts can receive money. */
export async function lookupRecipient(db: Db, accountNumber: string, currency?: Currency) {
  if (!isValidAccountNumber(accountNumber)) throw unprocessable('That is not a valid Tatmaq account number', 'BAD_ACCOUNT_NUMBER');
  const row = await one<any>(
    db,
    `SELECT a.id, a.account_number, a.currency, a.status, c.full_name, c.type
       FROM accounts a JOIN customers c ON c.id = a.customer_id WHERE a.account_number = $1`,
    [accountNumber],
  );
  if (!row || row.status === 'CLOSED' || row.status === 'PENDING_APPROVAL') throw notFound('No active account found with that number', 'RECIPIENT_NOT_FOUND');
  if (currency && row.currency !== currency) throw conflict(`That account holds ${row.currency}. You can only send ${currency} to a ${currency} account.`, 'CURRENCY_MISMATCH');
  return { accountId: row.id, accountNumber: row.account_number, accountName: row.full_name, currency: row.currency as Currency, status: row.status as string };
}

export async function accountByNumber(db: Db, accountNumber: string) {
  const row = await one<{ id: number }>(db, 'SELECT id FROM accounts WHERE account_number = $1', [accountNumber]);
  return row ? accountView(db, row.id) : null;
}

export async function assertOwnsAccount(db: Db, customerId: number, accountId: number) {
  const row = await one(db, 'SELECT 1 FROM accounts WHERE id = $1 AND customer_id = $2', [accountId, customerId]);
  if (!row) throw notFound('Account not found');
}

export interface TxnFilter {
  from?: string;
  to?: string;
  type?: string;
  q?: string;
  limit?: number;
  offset?: number;
}

/** Account history straight from the ledger, with a running balance computed over the account's full history. */
export async function accountTransactions(db: Db, accountId: number, f: TxnFilter = {}) {
  const snap = await accountSnapshot(db, accountId);
  const params: unknown[] = [snap.ledgerAccountId];
  const where: string[] = [];
  if (f.from) { params.push(f.from); where.push(`business_date >= $${params.length}`); }
  if (f.to) { params.push(f.to); where.push(`business_date <= $${params.length}`); }
  if (f.type) { params.push(f.type); where.push(`entry_type = $${params.length}`); }
  if (f.q) { params.push(`%${f.q}%`); where.push(`(description ILIKE $${params.length} OR reference ILIKE $${params.length})`); }
  params.push(Math.min(f.limit ?? 50, 500), f.offset ?? 0);
  const rows = await query<any>(
    db,
    `WITH h AS (
       SELECT l.id AS line_id, je.id AS entry_id, je.reference, je.entry_type, je.description, je.business_date, je.posted_at,
              je.is_simulated, je.metadata, l.credit, l.debit,
              SUM(l.credit - l.debit) OVER (ORDER BY l.id) AS balance_after
         FROM ledger_lines l JOIN journal_entries je ON je.id = l.entry_id
        WHERE l.ledger_account_id = $1)
     SELECT *, (credit - debit) AS amount FROM h ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
      ORDER BY line_id DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );
  return rows.map((r) => ({
    entryId: r.entry_id, reference: r.reference, type: r.entry_type, description: r.description, businessDate: r.business_date,
    postedAt: r.posted_at, amount: Number(r.amount), balanceAfter: Number(r.balance_after), simulated: r.is_simulated,
    counterparty: r.metadata?.transfer ? (Number(r.amount) > 0 ? r.metadata.transfer.from : r.metadata.transfer.to) : null,
    narrative: r.metadata?.narrative ?? null,
  }));
}

export async function setAccountStatus(tx: Tx, accountId: number, status: 'ACTIVE' | 'SUSPENDED' | 'RESTRICTED' | 'CLOSED') {
  await query(tx, `UPDATE accounts SET status = $1, closed_at = CASE WHEN $1 = 'CLOSED' THEN now() ELSE closed_at END WHERE id = $2`, [status, accountId]);
}
