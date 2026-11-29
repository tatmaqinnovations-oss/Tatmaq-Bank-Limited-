import { Db, Tx, one, pool, query, withTx } from '../db/pool';
import { Currency } from '../lib/money';
import { conflict, forbidden, unprocessable } from '../lib/errors';
import { addDays } from '../lib/dates';
import { Actor, RequestCtx } from '../types';
import { audit } from './audit';
import { sys } from './chart';
import { openAccount, assertUsable, assertOwnsAccount } from './accounts';
import { credit, debit, lockAccounts, postEntry, accountSnapshot } from './ledger';
import { assertBalanceCap, getLimitPolicy, limitTierFor } from './limits';
import { authoriseTransaction } from './authorise';
import { getProduct } from './products';
import { notify } from './notifications';
import { assertMoneyOpen, getBusinessDate } from './settings';

/**
 * A customer opens a savings or fixed-term account and, optionally, funds it from one of their own accounts.
 * Moving money needs the transaction PIN (and a code for larger amounts) exactly like a transfer.
 */
export async function openSavingsAccount(
  input: { productId: number; fromAccountId?: number; amount?: number; nickname?: string; pin?: string; otp?: string },
  actor: Actor,
  ctx: RequestCtx,
) {
  if (!actor.customerId) throw forbidden('Only customers can open savings accounts');
  const product = await getProduct(pool, input.productId);
  if (!product.active) throw conflict('That product is not currently available', 'PRODUCT_INACTIVE');
  if (product.category !== 'SAVINGS' && product.category !== 'FIXED_TERM') throw unprocessable('That product is not a savings product', 'BAD_PRODUCT');
  const customer = await one<any>(pool, 'SELECT * FROM customers WHERE id = $1', [actor.customerId]);
  if (customer.status !== 'ACTIVE') throw forbidden('Your account must be active to open savings', 'ACCOUNT_NOT_USABLE');
  const amount = input.amount ?? 0;
  if (amount > 0 || product.category === 'FIXED_TERM') await assertMoneyOpen(pool);
  if (product.category === 'FIXED_TERM' && amount < product.minOpeningDeposit) {
    throw unprocessable(`A fixed deposit needs at least ${product.minOpeningDeposit / 100} ${product.currency} to open`, 'BELOW_MINIMUM');
  }
  if (amount > 0) {
    if (amount < product.minOpeningDeposit) throw unprocessable(`The minimum opening deposit is ${product.minOpeningDeposit / 100} ${product.currency}`, 'BELOW_MINIMUM');
    if (!input.fromAccountId) throw unprocessable('Choose which account to fund it from', 'NO_SOURCE');
    await assertOwnsAccount(pool, actor.customerId, input.fromAccountId);
    const src = await accountSnapshot(pool, input.fromAccountId);
    assertUsable(src, 'DEBIT');
    if (src.currency !== product.currency) throw unprocessable(`Fund a ${product.currency} product from a ${product.currency} account`, 'CURRENCY_MISMATCH');
    if (src.available < amount) throw conflict(`Insufficient funds. Available ${src.available / 100} ${src.currency}.`, 'INSUFFICIENT_FUNDS');
    if (!input.pin) throw unprocessable('Enter your transaction PIN to move money', 'PIN_REQUIRED');
    const policy = await getLimitPolicy(pool, limitTierFor(customer), product.currency);
    await authoriseTransaction({
      userId: actor.userId, pin: input.pin, otp: input.otp, requireOtp: amount >= policy.otpThreshold,
      context: { type: 'OPEN_SAVINGS', productId: product.id, from: input.fromAccountId, amount },
    });
  }

  return withTx(async (tx) => {
    const today = await getBusinessDate(tx);
    const acct = await openAccount(tx, {
      customerId: actor.customerId!, category: product.category as 'SAVINGS' | 'FIXED_TERM', currency: product.currency, productId: product.id,
      nickname: input.nickname ?? product.name, termDays: product.termDays, maturityDate: product.termDays ? addDays(today, product.termDays) : null,
    });
    if (amount > 0) {
      const ids = (await query<{ id: number }>(tx, 'SELECT id FROM accounts WHERE account_number = $1', [acct.accountNumber]))[0].id;
      const locked = await lockAccounts(tx, [input.fromAccountId!, ids]);
      const from = locked.get(input.fromAccountId!)!;
      const to = locked.get(ids)!;
      if (from.available < amount) throw conflict('Insufficient funds', 'INSUFFICIENT_FUNDS');
      assertBalanceCap(await getLimitPolicy(tx, limitTierFor(customer), product.currency), 0, amount);
      await postEntry(tx, {
        entryType: 'SAVINGS_FUNDING', description: `Funding ${product.name} ${acct.accountNumber}`, currency: product.currency, refPrefix: 'TXN', createdBy: actor.userId,
        lines: [debit(from.ledgerAccountId, amount), credit(to.ledgerAccountId, amount)],
        metadata: { from: from.accountNumber, to: to.accountNumber, product: product.code },
      });
      if (product.category === 'FIXED_TERM') await query(tx, 'UPDATE accounts SET principal_locked = $2 WHERE id = $1', [ids, amount]);
    }
    await audit(tx, { actor, ctx, action: 'SAVINGS_OPENED', entityType: 'account', entityId: acct.id, summary: `Opened ${product.name} ${acct.accountNumber}${amount ? ` with ${amount / 100} ${product.currency}` : ''}` });
    await notify(tx, {
      userId: actor.userId, category: 'ACCOUNT', title: `${product.name} opened`,
      body: `Account ${acct.accountNumber} earns ${product.annualRateBps / 100}% a year${product.termDays ? ` for ${product.termDays} days` : ''}.`, sms: true,
    });
    return { id: acct.id, accountNumber: acct.accountNumber, productName: product.name };
  });
}

/** Pays an account's accrued interest straight into it (maturity and early closure). Whole cents only; sub-cent remainders are carried. */
async function settleAccruedInterest(tx: Tx, account: { id: number; ledgerAccountId: number; currency: Currency }, forfeitBps: number, createdBy: number | null) {
  const row = await one<{ micro: string }>(tx, `SELECT COALESCE(SUM(accrued_micro), 0)::bigint AS micro FROM interest_accruals WHERE account_id = $1 AND status IN ('ACCRUED','APPROVED')`, [account.id]);
  const carry = (await one<{ carry_micro: number }>(tx, 'SELECT carry_micro FROM interest_carry WHERE account_id = $1', [account.id]))?.carry_micro ?? 0;
  const total = Number(row!.micro) + carry;
  const gross = Math.floor(total / 1_000_000);
  const forfeit = Math.floor((gross * forfeitBps) / 10_000);
  const pay = gross - forfeit;
  if (gross > 0) {
    const payable = await sys(tx, '2200', account.currency);
    const lines = [debit(payable, gross)];
    if (pay > 0) lines.push(credit(account.ledgerAccountId, pay));
    if (forfeit > 0) lines.push(credit(await sys(tx, '5100', account.currency), forfeit, 'Interest forfeited on early closure'));
    await postEntry(tx, {
      entryType: pay > 0 ? 'INTEREST_PAYMENT' : 'INTEREST_FORFEIT', description: forfeit ? 'Interest settled on early closure (part forfeited under the product terms)' : 'Interest paid at maturity',
      currency: account.currency, refPrefix: 'INT', createdBy, lines, metadata: { gross, forfeited: forfeit },
    });
  }
  await query(tx, `UPDATE interest_accruals SET status = $2 WHERE account_id = $1 AND status IN ('ACCRUED','APPROVED')`, [account.id, forfeit > 0 && pay === 0 ? 'FORFEITED' : 'PAID']);
  await query(tx, `INSERT INTO interest_carry (account_id, carry_micro) VALUES ($1,$2) ON CONFLICT (account_id) DO UPDATE SET carry_micro = EXCLUDED.carry_micro`, [account.id, total % 1_000_000]);
  return { gross, pay, forfeit };
}

/** Closes a fixed deposit before maturity: part of the accrued interest is forfeited as disclosed in the product terms. */
export async function earlyCloseFixedDeposit(input: { accountId: number; toAccountId: number; pin: string; otp?: string }, actor: Actor, ctx: RequestCtx) {
  if (!actor.customerId) throw forbidden('Only customers can close their deposits');
  await assertOwnsAccount(pool, actor.customerId, input.accountId);
  await assertOwnsAccount(pool, actor.customerId, input.toAccountId);
  const fixed = await accountSnapshot(pool, input.accountId);
  if (fixed.category !== 'FIXED_TERM' || !fixed.locked) throw conflict('Only a fixed deposit that has not yet matured can be closed early', 'BAD_STATE');
  const dest = await accountSnapshot(pool, input.toAccountId);
  if (dest.currency !== fixed.currency) throw unprocessable('Choose a destination account in the same currency', 'CURRENCY_MISMATCH');
  assertUsable(dest, 'CREDIT');
  const customer = await one<any>(pool, 'SELECT * FROM customers WHERE id = $1', [actor.customerId]);
  const policy = await getLimitPolicy(pool, limitTierFor(customer), fixed.currency);
  await authoriseTransaction({ userId: actor.userId, pin: input.pin, otp: input.otp, requireOtp: fixed.ledger >= policy.otpThreshold, context: { type: 'EARLY_CLOSE', account: input.accountId, to: input.toAccountId } });
  return withTx(async (tx) => {
    const locked = await lockAccounts(tx, [input.accountId, input.toAccountId]);
    const f = locked.get(input.accountId)!;
    const d = locked.get(input.toAccountId)!;
    const meta = await one<any>(tx, 'SELECT p.early_withdrawal_penalty_bps FROM accounts a JOIN savings_products p ON p.id = a.product_id WHERE a.id = $1', [input.accountId]);
    const interest = await settleAccruedInterest(tx, { id: f.id, ledgerAccountId: f.ledgerAccountId, currency: f.currency }, meta.early_withdrawal_penalty_bps, actor.userId);
    const refreshed = (await lockAccounts(tx, [input.accountId])).get(input.accountId)!;
    const principal = refreshed.ledger;
    if (principal > 0) {
      assertBalanceCap(await getLimitPolicy(tx, limitTierFor(customer), d.currency), d.ledger, principal);
      await postEntry(tx, {
        entryType: 'EARLY_CLOSURE', description: `Early closure of fixed deposit ${f.accountNumber}`, currency: f.currency, refPrefix: 'TXN', createdBy: actor.userId,
        lines: [debit(f.ledgerAccountId, principal), credit(d.ledgerAccountId, principal)], metadata: { from: f.accountNumber, to: d.accountNumber, interest },
      });
    }
    await query(tx, `UPDATE accounts SET status = 'CLOSED', closed_at = now(), matured_at = now() WHERE id = $1`, [f.id]);
    await audit(tx, { actor, ctx, action: 'FIXED_DEPOSIT_EARLY_CLOSED', entityType: 'account', entityId: f.id, summary: `Fixed deposit ${f.accountNumber} closed early; interest paid ${interest.pay / 100}, forfeited ${interest.forfeit / 100}` });
    await notify(tx, { userId: actor.userId, category: 'ACCOUNT', title: 'Fixed deposit closed', body: `${principal / 100} ${f.currency} returned to ${d.accountNumber}. Interest paid ${interest.pay / 100}, forfeited ${interest.forfeit / 100}.`, sms: true });
    return { returned: principal, interestPaid: interest.pay, interestForfeited: interest.forfeit };
  });
}

/** End-of-day: release fixed deposits that reached their maturity date and pay their interest in full. */
export async function processMaturities(tx: Tx, date: string): Promise<number> {
  const due = await query<any>(
    tx,
    `SELECT a.id, a.ledger_account_id, a.currency, a.account_number, c.user_id FROM accounts a JOIN customers c ON c.id = a.customer_id
      WHERE a.category = 'FIXED_TERM' AND a.status IN ('ACTIVE','RESTRICTED') AND a.matured_at IS NULL AND a.maturity_date <= $1`,
    [date],
  );
  for (const a of due) {
    const interest = await settleAccruedInterest(tx, { id: a.id, ledgerAccountId: a.ledger_account_id, currency: a.currency }, 0, null);
    await query(tx, 'UPDATE accounts SET matured_at = now() WHERE id = $1', [a.id]);
    await audit(tx, { action: 'FIXED_DEPOSIT_MATURED', entityType: 'account', entityId: a.id, summary: `Fixed deposit ${a.account_number} matured; interest paid ${interest.pay / 100}` });
    await notify(tx, { userId: a.user_id, category: 'INTEREST', title: 'Fixed deposit matured', body: `Your fixed deposit ${a.account_number} has matured and ${interest.pay / 100} ${a.currency} interest was added. The funds are now available.`, sms: true });
  }
  return due.length;
}

export async function savingsOverview(db: Db, customerId: number) {
  const rows = await query<any>(
    db,
    `SELECT a.id FROM accounts a WHERE a.customer_id = $1 AND a.category IN ('SAVINGS','FIXED_TERM') AND a.status <> 'CLOSED' ORDER BY a.id`,
    [customerId],
  );
  const { accountView } = await import('./accounts');
  const { interestSummary } = await import('./interest');
  const out = [];
  for (const r of rows) out.push({ ...(await accountView(db, r.id)), interest: await interestSummary(db, r.id) });
  return out;
}
