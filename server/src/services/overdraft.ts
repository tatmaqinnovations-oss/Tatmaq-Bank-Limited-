import { Db, Tx, one, query } from '../db/pool';
import { Currency, formatMinor } from '../lib/money';
import { conflict, forbidden, notFound, unprocessable } from '../lib/errors';
import { Actor, RequestCtx } from '../types';
import { audit } from './audit';
import { lockAccounts } from './ledger';
import { lendingCapacity } from './fund';
import { createApprovalRequest } from './approvals';
import { canLend } from './gate';
import { notify } from './notifications';

/**
 * An authorised overdraft facility is a small loan from the institution's own money, so it is treated as one: only for verified customers
 * in good standing, capped, counted against own-funds lending capacity, and granted only through a second person's approval. Without a
 * facility no account can ever go below zero (the database refuses it). Using a facility does not touch customer deposits: the
 * safeguarding sweep counts only positive balances, so own cash tops the safeguarded account up for whatever an overdraft draws out.
 *
 * No price is configured for overdrafts. Decide the charge, if any, with counsel before real operation.
 */
export const OVERDRAFT_MAX_DEFAULT: Record<Currency, number> = { USD: 20_000, ZWG: 534_000 };

export async function overdraftMaxLimit(db: Db, currency: Currency): Promise<number> {
  const row = await one<{ value: Record<string, number> }>(db, `SELECT value FROM system_settings WHERE key = 'overdraft.max_limit'`);
  return row?.value?.[currency] ?? OVERDRAFT_MAX_DEFAULT[currency];
}

/** Everything that must be true before a facility may be proposed or granted. `locked` snapshots are used at the moment of granting. */
async function assertFacilityAllowed(db: Db, accountId: number, newLimit: number, balance: number, currentLimit: number) {
  if (!Number.isSafeInteger(newLimit) || newLimit < 0) throw unprocessable('Enter an overdraft limit of zero or more', 'BAD_LIMIT');
  const acc = await one<any>(
    db,
    `SELECT a.id, a.category, a.status, a.currency, a.account_number, c.id AS customer_id, c.full_name, c.status AS customer_status, c.kyc_tier, c.risk_rating, c.user_id
       FROM accounts a JOIN customers c ON c.id = a.customer_id WHERE a.id = $1`,
    [accountId],
  );
  if (!acc) throw notFound('Account not found');
  if (!['CURRENT', 'BUSINESS'].includes(acc.category)) throw unprocessable('Only current and business accounts can have an overdraft', 'BAD_ACCOUNT');
  const used = Math.max(0, -balance);
  if (newLimit < used) throw conflict(`This account is overdrawn by ${formatMinor(used, acc.currency)}. The limit cannot be set below what is in use. The customer must pay it back first.`, 'OVERDRAFT_IN_USE');
  if (newLimit > 0) {
    if (acc.status !== 'ACTIVE' || acc.customer_status !== 'ACTIVE') throw forbidden('The account and the customer must both be active', 'ACCOUNT_NOT_USABLE');
    if (!['TIER2', 'TIER3', 'BUSINESS'].includes(acc.kyc_tier)) throw forbidden('An overdraft needs a verified customer (Tier 2 or higher)', 'KYC_TIER_TOO_LOW');
    if (acc.risk_rating === 'HIGH') throw forbidden('An overdraft cannot be offered to a customer rated high risk', 'RISK_TOO_HIGH');
    const arrears = await one(db, `SELECT 1 FROM loans WHERE customer_id = $1 AND status = 'ACTIVE' AND days_past_due > 0`, [acc.customer_id]);
    if (arrears) throw forbidden('The customer has a loan in arrears', 'IN_ARREARS');
    const max = await overdraftMaxLimit(db, acc.currency);
    if (newLimit > max) throw unprocessable(`The most we offer is ${formatMinor(max, acc.currency)}`, 'ABOVE_MAXIMUM');
    const extra = newLimit - currentLimit;
    if (extra > 0) {
      const cap = await lendingCapacity(db, acc.currency);
      if (!cap.depositFunded && extra > cap.available) throw conflict(`Our own lending capacity (${formatMinor(cap.available, acc.currency)} free) cannot cover another ${formatMinor(extra, acc.currency)}. Overdrafts are funded from our own money only.`, 'LENDING_CAPACITY');
    }
  }
  return acc as { id: number; currency: Currency; account_number: string; full_name: string; user_id: number };
}

/** Raises the request. Nothing changes until a different person with the right authority approves it. */
export async function requestOverdraftChange(tx: Tx, input: { accountId: number; limit: number; reason: string }, actor: Actor, ctx: RequestCtx) {
  if (input.limit > 0 && !(await canLend(tx))) throw forbidden('Tatmaq does not offer credit under its current authorisation.', 'LENDING_NOT_AUTHORISED');
  const snap = await one<any>(tx, `SELECT a.overdraft_limit, (-lb.net_debit) AS balance FROM accounts a JOIN ledger_balances lb ON lb.ledger_account_id = a.ledger_account_id WHERE a.id = $1`, [input.accountId]);
  if (!snap) throw notFound('Account not found');
  const acc = await assertFacilityAllowed(tx, input.accountId, input.limit, Number(snap.balance), Number(snap.overdraft_limit));
  if (input.limit === Number(snap.overdraft_limit)) throw conflict('That is already the limit on this account', 'NO_CHANGE');
  const verb = input.limit === 0 ? 'Withdraw the overdraft on' : Number(snap.overdraft_limit) === 0 ? `Authorise a ${formatMinor(input.limit, acc.currency)} overdraft for` : `Change the overdraft to ${formatMinor(input.limit, acc.currency)} for`;
  return createApprovalRequest(
    tx,
    {
      type: 'OVERDRAFT_FACILITY', title: `${verb} ${acc.full_name} (${acc.account_number})`, amount: input.limit, currency: acc.currency,
      payload: { accountId: input.accountId, accountNumber: acc.account_number, customerName: acc.full_name, limit: input.limit, previousLimit: Number(snap.overdraft_limit), reason: input.reason },
    },
    actor, ctx,
  );
}

/** Carried out on approval. Everything is checked again against locked balances, because time has passed since the request was made. */
export async function applyOverdraftLimit(tx: Tx, accountId: number, limit: number, reason: string, approver: Actor, ctx: RequestCtx) {
  const snap = (await lockAccounts(tx, [accountId])).get(accountId)!;
  const acc = await assertFacilityAllowed(tx, accountId, limit, snap.ledger, snap.overdraftLimit);
  await query(tx, 'UPDATE accounts SET overdraft_limit = $2 WHERE id = $1', [accountId, limit]);
  // This is the line the database itself enforces: the account may not go further into debit than this.
  await query(tx, 'UPDATE ledger_balances SET max_net_debit = $2 WHERE ledger_account_id = $1', [snap.ledgerAccountId, limit]);
  await audit(tx, {
    actor: approver, ctx, action: 'OVERDRAFT_SET', entityType: 'account', entityId: accountId,
    summary: `Overdraft on ${acc.account_number} changed from ${formatMinor(snap.overdraftLimit, acc.currency)} to ${formatMinor(limit, acc.currency)}: ${reason}`,
    before: { overdraftLimit: snap.overdraftLimit }, after: { overdraftLimit: limit },
  });
  await notify(tx, {
    userId: acc.user_id, category: 'ACCOUNT', sms: true,
    title: limit === 0 ? 'Overdraft withdrawn' : 'Overdraft facility updated',
    body: limit === 0 ? `The overdraft on account ${acc.account_number} has been withdrawn.` : `You can now spend up to ${formatMinor(limit, acc.currency)} beyond your balance on account ${acc.account_number}. Money you use this way is borrowed from Tatmaq's own funds and should be paid back by your next deposit.`,
  });
}

/** End of day: a customer who is overdrawn is reminded, at most once a week, to pay the money back. */
export async function overdraftReminders(tx: Tx): Promise<number> {
  const rows = await query<any>(
    tx,
    `SELECT a.account_number, a.currency, c.user_id, lb.net_debit FROM accounts a JOIN customers c ON c.id = a.customer_id JOIN ledger_balances lb ON lb.ledger_account_id = a.ledger_account_id
      WHERE lb.net_debit > 0 AND a.status <> 'CLOSED'
        AND NOT EXISTS (SELECT 1 FROM notifications n WHERE n.user_id = c.user_id AND n.category = 'OVERDRAFT' AND n.data->>'accountNumber' = a.account_number AND n.created_at > now() - interval '7 days')`,
  );
  for (const r of rows) {
    await notify(tx, {
      userId: r.user_id, category: 'OVERDRAFT', sms: true, title: 'Your account is overdrawn',
      body: `Account ${r.account_number} is overdrawn by ${formatMinor(Number(r.net_debit), r.currency)}. Please deposit to pay it back. This is money lent from Tatmaq's own funds.`, data: { accountNumber: r.account_number },
    });
  }
  return rows.length;
}
