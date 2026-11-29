import { Db, Tx, one, query } from '../db/pool';
import { Currency } from '../lib/money';
import { AppError, badRequest, conflict, notFound } from '../lib/errors';
import { nextRef } from '../lib/ids';
import { noonOf, todayCAT } from '../lib/dates';
import { getBusinessDate, isSimulation } from './settings';

export interface PostingLine {
  ledgerAccountId: number;
  side: 'DEBIT' | 'CREDIT';
  amount: number;
  memo?: string;
}

export interface PostEntryInput {
  entryType: string;
  description: string;
  currency: Currency;
  lines: PostingLine[];
  refPrefix?: string;
  createdBy?: number | null;
  approvedBy?: number | null;
  idempotencyKey?: string;
  sourceType?: string;
  sourceId?: number;
  metadata?: Record<string, unknown>;
  reversesEntryId?: number;
  businessDate?: string;
}

export interface PostedEntry {
  id: number;
  reference: string;
  businessDate: string;
  replayed: boolean;
}

export const debit = (ledgerAccountId: number, amount: number, memo?: string): PostingLine => ({ ledgerAccountId, side: 'DEBIT', amount, memo });
export const credit = (ledgerAccountId: number, amount: number, memo?: string): PostingLine => ({ ledgerAccountId, side: 'CREDIT', amount, memo });

/**
 * Posts one balanced journal entry. This is the only way money moves in the system. Posted entries are
 * immutable (database triggers), unbalanced entries cannot commit, and balances are updated by the database.
 */
export async function postEntry(tx: Tx, input: PostEntryInput): Promise<PostedEntry> {
  const { lines } = input;
  if (!input.description.trim()) throw badRequest('A journal entry needs a description');
  if (lines.length < 2) throw badRequest('A journal entry needs at least two lines');
  let debits = 0;
  let credits = 0;
  for (const l of lines) {
    if (!Number.isSafeInteger(l.amount) || l.amount <= 0) throw badRequest('Posting amounts must be positive whole minor units');
    if (l.side === 'DEBIT') debits += l.amount;
    else credits += l.amount;
  }
  if (debits !== credits) throw badRequest(`Journal entry is unbalanced (debits ${debits}, credits ${credits})`, 'UNBALANCED_ENTRY');

  if (input.idempotencyKey) {
    const existing = await one<{ id: number; reference: string; business_date: string }>(
      tx,
      'SELECT id, reference, business_date FROM journal_entries WHERE idempotency_key = $1',
      [input.idempotencyKey],
    );
    if (existing) return { id: existing.id, reference: existing.reference, businessDate: existing.business_date, replayed: true };
  }

  const businessDate = input.businessDate ?? (await getBusinessDate(tx));
  const simulated = await isSimulation(tx);
  const reference = await nextRef(tx, input.refPrefix ?? 'JNL');
  // When the simulated business date differs from the real date, timestamp the entry on that value date.
  const postedAt = businessDate === todayCAT() ? new Date() : new Date(noonOf(businessDate).getTime() + (Date.now() % 3_600_000));

  const entry = await one<{ id: number }>(
    tx,
    `INSERT INTO journal_entries (reference, entry_type, description, currency, business_date, posted_at, created_by, approved_by,
                                  idempotency_key, reverses_entry_id, source_type, source_id, is_simulated, metadata)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb) RETURNING id`,
    [
      reference, input.entryType, input.description, input.currency, businessDate, postedAt,
      input.createdBy && input.createdBy > 0 ? input.createdBy : null,
      input.approvedBy && input.approvedBy > 0 ? input.approvedBy : null,
      input.idempotencyKey ?? null, input.reversesEntryId ?? null, input.sourceType ?? null, input.sourceId ?? null,
      simulated, JSON.stringify(input.metadata ?? {}),
    ],
  );

  // Lock ordering: always touch ledger accounts in ascending id order so concurrent postings cannot deadlock.
  const ordered = [...lines].sort((a, b) => a.ledgerAccountId - b.ledgerAccountId || (a.side === 'DEBIT' ? -1 : 1));
  try {
    let n = 1;
    for (const l of ordered) {
      await tx.query(
        `INSERT INTO ledger_lines (entry_id, line_no, ledger_account_id, currency, debit, credit, memo)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [entry!.id, n++, l.ledgerAccountId, input.currency, l.side === 'DEBIT' ? l.amount : 0, l.side === 'CREDIT' ? l.amount : 0, l.memo ?? null],
      );
    }
  } catch (err: any) {
    // The database refuses customer-money postings in SETUP mode; services normally stop earlier, with the same message.
    if (String(err?.message).startsWith('MONEY_LOCKED')) throw new AppError(423, 'MONEY_LOCKED', 'Customer money cannot move until Tatmaq goes live.');
    if (err?.code === '23514' && err.constraint === 'ledger_balance_max_ck') throw conflict('Insufficient funds', 'INSUFFICIENT_FUNDS');
    if (err?.code === '23514' && err.constraint === 'ledger_balance_min_ck') {
      throw conflict('Insufficient liquidity in the settlement or operating account', 'INSUFFICIENT_LIQUIDITY');
    }
    if (err?.code === '23503') throw badRequest('A posting line uses a ledger account with a different currency or that does not exist', 'BAD_LEDGER_ACCOUNT');
    throw err;
  }
  return { id: entry!.id, reference, businessDate, replayed: false };
}

/**
 * Corrections are made by posting an equal and opposite entry that points at the original. The original is never
 * touched. An entry can be reversed once, and a reversal cannot itself be reversed.
 */
export async function reverseEntry(
  tx: Tx,
  entryId: number,
  opts: { reason: string; createdBy: number; approvedBy: number },
): Promise<PostedEntry> {
  const original = await one<any>(tx, 'SELECT * FROM journal_entries WHERE id = $1', [entryId]);
  if (!original) throw notFound('Journal entry not found');
  if (original.reverses_entry_id) throw conflict('A reversal entry cannot be reversed', 'ALREADY_A_REVERSAL');
  const already = await one(tx, 'SELECT id FROM journal_entries WHERE reverses_entry_id = $1', [entryId]);
  if (already) throw conflict('This entry has already been reversed', 'ALREADY_REVERSED');
  const lines = await query<any>(tx, 'SELECT * FROM ledger_lines WHERE entry_id = $1 ORDER BY line_no', [entryId]);
  return postEntry(tx, {
    entryType: 'REVERSAL',
    description: `Reversal of ${original.reference}: ${opts.reason}`,
    currency: original.currency,
    refPrefix: 'REV',
    createdBy: opts.createdBy,
    approvedBy: opts.approvedBy,
    reversesEntryId: entryId,
    sourceType: 'JOURNAL',
    sourceId: entryId,
    metadata: { reason: opts.reason, originalReference: original.reference },
    lines: lines.map((l) => ({
      ledgerAccountId: l.ledger_account_id,
      side: l.debit > 0 ? 'CREDIT' : 'DEBIT',
      amount: l.debit > 0 ? l.debit : l.credit,
      memo: `Reversal: ${l.memo ?? ''}`.trim(),
    })),
  });
}

export interface AccountSnapshot {
  id: number;
  customerId: number;
  accountNumber: string;
  category: string;
  currency: Currency;
  status: string;
  ledgerAccountId: number;
  overdraftLimit: number;
  minBalance: number;
  ledger: number;
  holds: number;
  available: number;
  locked: boolean;
  maturityDate: string | null;
}

const SNAPSHOT_SQL = `
  SELECT a.id, a.customer_id, a.account_number, a.category, a.currency, a.status, a.ledger_account_id, a.overdraft_limit,
         a.maturity_date, a.matured_at, COALESCE(p.min_balance, 0) AS min_balance, (-lb.net_debit) AS ledger_balance,
         COALESCE((SELECT SUM(h.amount) FROM balance_holds h WHERE h.account_id = a.id AND h.status = 'ACTIVE'), 0)::bigint AS holds
    FROM accounts a
    JOIN ledger_balances lb ON lb.ledger_account_id = a.ledger_account_id
    LEFT JOIN savings_products p ON p.id = a.product_id`;

function toSnapshot(r: any): AccountSnapshot {
  const locked = r.category === 'FIXED_TERM' && !r.matured_at && r.status !== 'CLOSED';
  const raw = r.ledger_balance - r.holds - r.min_balance + r.overdraft_limit;
  return {
    id: r.id,
    customerId: r.customer_id,
    accountNumber: r.account_number,
    category: r.category,
    currency: r.currency,
    status: r.status,
    ledgerAccountId: r.ledger_account_id,
    overdraftLimit: r.overdraft_limit,
    minBalance: r.min_balance,
    ledger: r.ledger_balance,
    holds: r.holds,
    available: locked ? 0 : Math.max(0, raw),
    locked,
    maturityDate: r.maturity_date,
  };
}

export async function accountSnapshot(db: Db, accountId: number): Promise<AccountSnapshot> {
  const row = await one(db, `${SNAPSHOT_SQL} WHERE a.id = $1`, [accountId]);
  if (!row) throw notFound('Account not found');
  return toSnapshot(row);
}

/**
 * Takes row locks on the balance rows of the given accounts (ascending order) and returns fresh snapshots.
 * Anything that debits an account must do its availability check against these locked snapshots.
 */
export async function lockAccounts(tx: Tx, accountIds: number[]): Promise<Map<number, AccountSnapshot>> {
  const ids = [...new Set(accountIds)].sort((a, b) => a - b);
  const rows = await query(tx, `${SNAPSHOT_SQL} WHERE a.id = ANY($1::bigint[]) ORDER BY a.id FOR UPDATE OF lb`, [ids]);
  if (rows.length !== ids.length) throw notFound('Account not found');
  return new Map(rows.map((r: any) => [r.id, toSnapshot(r)]));
}

export async function systemBalance(db: Db, ledgerAccountId: number): Promise<number> {
  const row = await one<{ net_debit: number }>(db, 'SELECT net_debit FROM ledger_balances WHERE ledger_account_id = $1', [ledgerAccountId]);
  return row?.net_debit ?? 0;
}

/** Natural-side balance: positive for a normal balance on that account's side. */
export async function naturalBalance(db: Db, code: string): Promise<number> {
  const row = await one<{ net_debit: number; normal_side: string }>(
    db,
    `SELECT lb.net_debit, la.normal_side FROM ledger_balances lb JOIN ledger_accounts la ON la.id = lb.ledger_account_id WHERE la.code = $1`,
    [code],
  );
  if (!row) throw notFound(`Ledger account ${code} not found`);
  return row.normal_side === 'DEBIT' ? row.net_debit : -row.net_debit;
}

/** Balance of one ledger account expressed on its natural side (positive when it holds a normal balance). */
export async function naturalBalanceById(db: Db, ledgerAccountId: number, normalSide: 'DEBIT' | 'CREDIT'): Promise<number> {
  const row = await one<{ net_debit: number }>(db, 'SELECT net_debit FROM ledger_balances WHERE ledger_account_id = $1', [ledgerAccountId]);
  const net = row?.net_debit ?? 0;
  return normalSide === 'DEBIT' ? net : -net;
}
