import { Db, one, pool, query, withTx } from '../db/pool';
import { Currency } from '../lib/money';
import { conflict, forbidden, notFound, unprocessable } from '../lib/errors';
import { nextRef } from '../lib/ids';
import { Actor, RequestCtx } from '../types';
import { audit } from './audit';
import { sys } from './chart';
import { computeCharges } from './fees';
import { credit, debit, lockAccounts, postEntry, PostingLine, accountSnapshot } from './ledger';
import { assertUsable, assertOwnsAccount, lookupRecipient } from './accounts';
import { assertBalanceCap, assertWithinLimits, getLimitPolicy, limitTierFor } from './limits';
import { authoriseTransaction } from './authorise';
import { notify } from './notifications';
import { screenTransaction } from './compliance';
import { assertMoneyOpen, getBusinessDate, isSimulation } from './settings';

const view = (t: any) => ({
  id: t.id, reference: t.reference, amount: t.amount, feeAmount: t.fee_amount, levyAmount: t.levy_amount, currency: t.currency as Currency, narrative: t.narrative,
  status: t.status as string, fromAccountNumber: t.from_number, fromName: t.from_name, toAccountNumber: t.to_number, toName: t.to_name,
  createdAt: t.created_at, businessDate: t.business_date, simulated: t.is_simulated, journalReference: t.journal_reference ?? null,
});

const SELECT = `SELECT t.*, fa.account_number AS from_number, fc.full_name AS from_name, ta.account_number AS to_number, tc.full_name AS to_name, je.reference AS journal_reference
                  FROM transfers t
                  JOIN accounts fa ON fa.id = t.from_account_id JOIN customers fc ON fc.id = fa.customer_id
                  JOIN accounts ta ON ta.id = t.to_account_id JOIN customers tc ON tc.id = ta.customer_id
                  LEFT JOIN journal_entries je ON je.id = t.journal_entry_id`;

export async function getTransfer(db: Db, id: number) {
  const r = await one<any>(db, `${SELECT} WHERE t.id = $1`, [id]);
  if (!r) throw notFound('Transfer not found');
  return view(r);
}

export async function listTransfers(db: Db, f: { customerId?: number; limit?: number; offset?: number }) {
  const params: unknown[] = [];
  let where = '';
  if (f.customerId) { params.push(f.customerId); where = `WHERE fa.customer_id = $1 OR ta.customer_id = $1`; }
  params.push(Math.min(f.limit ?? 100, 500), f.offset ?? 0);
  const rows = await query<any>(db, `${SELECT} ${where} ORDER BY t.id DESC LIMIT $${params.length - 1} OFFSET $${params.length}`, params);
  return rows.map(view);
}

async function isNewBeneficiary(db: Db, customerId: number, toAccountId: number): Promise<boolean> {
  const seen = await one(
    db,
    `SELECT 1 FROM transfers t JOIN accounts fa ON fa.id = t.from_account_id WHERE fa.customer_id = $1 AND t.to_account_id = $2 AND t.status = 'POSTED' LIMIT 1`,
    [customerId, toAccountId],
  );
  return !seen;
}

async function prepare(db: Db, actor: Actor, input: { fromAccountId: number; toAccountNumber: string; amount: number }) {
  if (!actor.customerId) throw forbidden('Only customers can send money');
  if (!Number.isSafeInteger(input.amount) || input.amount <= 0) throw unprocessable('Enter an amount greater than zero', 'BAD_AMOUNT');
  await assertOwnsAccount(db, actor.customerId, input.fromAccountId);
  const from = await accountSnapshot(db, input.fromAccountId);
  assertUsable(from, 'DEBIT');
  if (from.category === 'FIXED_TERM') throw conflict('Fixed-term deposits cannot send money before maturity', 'FIXED_TERM_LOCKED');
  const recipient = await lookupRecipient(db, input.toAccountNumber, from.currency);
  if (recipient.accountId === from.id) throw unprocessable('Choose a different account to send to', 'SAME_ACCOUNT');
  const toSnap = await accountSnapshot(db, recipient.accountId);
  assertUsable(toSnap, 'CREDIT');
  if (toSnap.category === 'FIXED_TERM') throw conflict('That account cannot receive transfers', 'RECIPIENT_NOT_ELIGIBLE');
  const customer = await one<any>(db, 'SELECT * FROM customers WHERE id = $1', [actor.customerId]);
  const limits = await assertWithinLimits(db, { customerId: customer.id, tier: limitTierFor(customer), currency: from.currency, kind: 'TRANSFER', amount: input.amount });
  const charges = await computeCharges(db, { kind: 'TRANSFER', currency: from.currency, amount: input.amount, accountId: from.id, balance: from.ledger, ownAccounts: toSnap.customerId === customer.id });
  const newBeneficiary = await isNewBeneficiary(db, customer.id, recipient.accountId);
  const requiresOtp = input.amount >= limits.policy.otpThreshold || customer.risk_rating === 'HIGH' || (newBeneficiary && input.amount >= Math.round(limits.policy.otpThreshold / 2));
  return { customer, from, recipient, charges, limits, requiresOtp, newBeneficiary };
}

/** Everything the customer must see before authorising: who gets the money, what it costs, and whether a code will be needed. */
export async function previewTransfer(input: { fromAccountId: number; toAccountNumber: string; amount: number }, actor: Actor) {
  await assertMoneyOpen(pool);
  const p = await prepare(pool, actor, input);
  const total = input.amount + p.charges.total;
  return {
    recipient: { accountName: p.recipient.accountName, accountNumber: p.recipient.accountNumber, currency: p.recipient.currency },
    currency: p.from.currency, amount: input.amount, charges: p.charges, total, available: p.from.available, enough: p.from.available >= total,
    requiresOtp: p.requiresOtp, newBeneficiary: p.newBeneficiary, dailyLeft: p.limits.dailyLeft, monthlyLeft: p.limits.monthlyLeft,
  };
}

export async function createTransfer(
  input: { fromAccountId: number; toAccountNumber: string; amount: number; narrative?: string; pin: string; otp?: string },
  actor: Actor,
  ctx: RequestCtx,
) {
  await assertMoneyOpen(pool);
  const p = await prepare(pool, actor, input);
  // Fail early (before a PIN attempt is used or a code is texted) when the payment cannot succeed anyway.
  if (p.from.available < input.amount + p.charges.total) {
    throw conflict(`Insufficient funds. You need ${(input.amount + p.charges.total) / 100} ${p.from.currency} including charges but only ${p.from.available / 100} is available.`, 'INSUFFICIENT_FUNDS');
  }
  const authorisedWith = await authoriseTransaction({
    userId: actor.userId, pin: input.pin, otp: input.otp, requireOtp: p.requiresOtp,
    context: { type: 'TRANSFER', from: input.fromAccountId, to: input.toAccountNumber, amount: input.amount },
  });
  return withTx(async (tx) => {
    const locked = await lockAccounts(tx, [p.from.id, p.recipient.accountId]);
    const from = locked.get(p.from.id)!;
    const to = locked.get(p.recipient.accountId)!;
    assertUsable(from, 'DEBIT');
    assertUsable(to, 'CREDIT');
    const total = input.amount + p.charges.total;
    if (from.available < total) throw conflict(`Insufficient funds. You need ${total / 100} ${from.currency} including charges but only ${from.available / 100} is available.`, 'INSUFFICIENT_FUNDS');
    const recipientCustomer = await one<any>(tx, 'SELECT * FROM customers WHERE id = $1', [to.customerId]);
    assertBalanceCap(await getLimitPolicy(tx, limitTierFor(recipientCustomer), to.currency), to.ledger, input.amount, 'recipient');

    const reference = await nextRef(tx, 'TRF');
    const lines: PostingLine[] = [debit(from.ledgerAccountId, total, `Transfer ${reference}`), credit(to.ledgerAccountId, input.amount, `Transfer ${reference}`)];
    for (const c of p.charges.lines) lines.push(credit(await sys(tx, c.ledgerCode, from.currency), c.amount, c.name));
    const posted = await postEntry(tx, {
      entryType: 'TRANSFER', description: `Transfer ${reference}: ${p.customer.full_name} to ${p.recipient.accountName}`, currency: from.currency, refPrefix: 'TXN',
      createdBy: actor.userId, sourceType: 'TRANSFER', lines,
      metadata: {
        transferReference: reference, narrative: input.narrative ?? null, fee: p.charges.fees, levy: p.charges.levies,
        transfer: { from: { name: p.customer.full_name, accountNumber: from.accountNumber }, to: { name: p.recipient.accountName, accountNumber: to.accountNumber } },
      },
    });
    const row = await one<any>(
      tx,
      `INSERT INTO transfers (reference, from_account_id, to_account_id, amount, fee_amount, levy_amount, currency, narrative, journal_entry_id, initiated_by, authorised_with, is_simulated, business_date)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
      [reference, from.id, to.id, input.amount, p.charges.fees, p.charges.levies, from.currency, input.narrative ?? null, posted.id, actor.userId, authorisedWith, await isSimulation(tx), await getBusinessDate(tx)],
    );
    await audit(tx, { actor, ctx, action: 'TRANSFER_POSTED', entityType: 'transfer', entityId: row.id, summary: `Transfer ${reference}: ${input.amount} ${from.currency} ${from.accountNumber} -> ${to.accountNumber}` });
    const recipientUser = recipientCustomer.user_id as number;
    await notify(tx, { userId: actor.userId, category: 'TRANSFER_OUT', title: 'Money sent', body: `You sent ${input.amount / 100} ${from.currency} to ${p.recipient.accountName}. Reference ${reference}.`, data: { transferId: row.id } });
    await notify(tx, { userId: recipientUser, category: 'TRANSFER_IN', title: 'Money received', body: `You received ${input.amount / 100} ${to.currency} from ${p.customer.full_name}. Reference ${reference}.`, sms: true, data: { transferId: row.id } });
    await screenTransaction(tx, { kind: 'TRANSFER', customerId: p.customer.id, accountId: from.id, amount: input.amount, currency: from.currency, journalEntryId: posted.id });
    return { id: row.id as number, reference, journalReference: posted.reference, amount: input.amount, fee: p.charges.fees, levy: p.charges.levies, currency: from.currency as Currency, recipientName: p.recipient.accountName };
  });
}
