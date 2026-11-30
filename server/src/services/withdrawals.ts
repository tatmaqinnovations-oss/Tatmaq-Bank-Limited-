import { Db, Tx, one, pool, query, withTx } from '../db/pool';
import { adapters } from '../adapters';
import { Currency, formatMinor } from '../lib/money';
import { badRequest, conflict, forbidden, notFound, unprocessable } from '../lib/errors';
import { nextRef } from '../lib/ids';
import { Actor, RequestCtx } from '../types';
import { audit } from './audit';
import { sys } from './chart';
import { computeCharges } from './fees';
import { credit, debit, lockAccounts, postEntry, PostingLine, accountSnapshot } from './ledger';
import { assertUsable, assertOwnsAccount } from './accounts';
import { assertWithinLimits, getLimitPolicy, limitTierFor, type LimitPolicy } from './limits';
import { authoriseTransaction } from './authorise';
import { ensureSettlementFunds } from './safeguarding';
import { notify, notifyStaffWith } from './notifications';
import { screenTransaction } from './compliance';
import { verifyTxnPin } from './auth';
import { assertMoneyOpen, getBusinessDate, isSimulation } from './settings';

export type WithdrawalMethod = 'CASH_OFFICE' | 'BANK_TRANSFER' | 'MOBILE_MONEY';

/** Cash is always paid by staff at the counter. Bank and mobile payouts are too while settlement is manual (no partner pays automatically). */
const paidByStaff = async (db: Db, method: WithdrawalMethod) => method === 'CASH_OFFICE' || (await adapters.payments.settlement(db)) === 'MANUAL';

const view = (w: any) => ({
  id: w.id, reference: w.reference, accountId: w.account_id, accountNumber: w.account_number, customerName: w.full_name, amount: w.amount, feeAmount: w.fee_amount,
  levyAmount: w.levy_amount, currency: w.currency as Currency, method: w.method as WithdrawalMethod, destination: w.destination, status: w.status as string,
  authorisedWith: w.authorised_with, requestedAt: w.requested_at, paidAt: w.paid_at, rejectionReason: w.rejection_reason, channelReference: w.channel_reference,
  customerAck: w.customer_ack, officerAck: w.officer_ack, simulated: w.is_simulated, journalReference: w.journal_reference ?? null,
});

const SELECT = `SELECT w.*, a.account_number, c.full_name, je.reference AS journal_reference
                  FROM withdrawals w JOIN accounts a ON a.id = w.account_id JOIN customers c ON c.id = w.customer_id
                  LEFT JOIN journal_entries je ON je.id = w.journal_entry_id`;

export async function getWithdrawal(db: Db, id: number) {
  const r = await one<any>(db, `${SELECT} WHERE w.id = $1`, [id]);
  if (!r) throw notFound('Withdrawal not found');
  return view(r);
}

export async function listWithdrawals(db: Db, f: { status?: string; customerId?: number; accountId?: number; limit?: number }) {
  const params: unknown[] = [];
  const where: string[] = [];
  if (f.status) { params.push(f.status); where.push(`w.status = $${params.length}`); }
  if (f.customerId) { params.push(f.customerId); where.push(`w.customer_id = $${params.length}`); }
  if (f.accountId) { params.push(f.accountId); where.push(`w.account_id = $${params.length}`); }
  params.push(Math.min(f.limit ?? 100, 500));
  const rows = await query<any>(db, `${SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY w.id DESC LIMIT $${params.length}`, params);
  return rows.map(view);
}

function checkDestination(method: WithdrawalMethod, destination: Record<string, unknown> | undefined) {
  if (method === 'BANK_TRANSFER') {
    for (const k of ['bankName', 'accountNumber', 'accountName']) if (!destination?.[k]) throw unprocessable(`Bank details are incomplete (${k})`, 'BAD_DESTINATION');
  }
  if (method === 'MOBILE_MONEY') {
    for (const k of ['provider', 'number']) if (!destination?.[k]) throw unprocessable(`Mobile wallet details are incomplete (${k})`, 'BAD_DESTINATION');
  }
}

/**
 * The most that can be taken out of an account in one withdrawal: the amount and the charge on it have to fit in what is available.
 * Found by search, because the charge grows with the amount.
 */
async function largestWithdrawal(db: Db, snap: { currency: Currency; available: number; ledger: number }, accountId: number): Promise<number> {
  let lo = 0;
  let hi = Math.max(0, snap.available);
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const c = await computeCharges(db, { kind: 'WITHDRAWAL', currency: snap.currency, amount: mid, accountId, balance: snap.ledger });
    if (mid + c.total <= snap.available) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/**
 * Below the smallest withdrawal, the 2% the Reserve Bank allows cannot cover what it costs to pay one out. A customer can always take out
 * everything in an account, whatever it holds, so their money is never out of reach.
 */
async function assertAboveSmallest(db: Db, policy: LimitPolicy, snap: { currency: Currency; available: number; ledger: number }, accountId: number, amount: number) {
  if (policy.minWithdrawal <= 0 || amount >= policy.minWithdrawal) return;
  const everything = await largestWithdrawal(db, snap, accountId);
  if (amount >= everything) return;
  const smallest = formatMinor(policy.minWithdrawal, snap.currency);
  throw unprocessable(
    everything < policy.minWithdrawal
      ? `The smallest withdrawal is ${smallest}, unless you take out everything in the account. To take out everything here, withdraw ${formatMinor(everything, snap.currency)}.`
      : `The smallest withdrawal is ${smallest}.`,
    'BELOW_MINIMUM',
  );
}

async function context(db: Db, actor: Actor, accountId: number, amount: number) {
  await assertOwnsAccount(db, actor.customerId!, accountId);
  const customer = await one<any>(db, 'SELECT * FROM customers WHERE id = $1', [actor.customerId]);
  const snap = await accountSnapshot(db, accountId);
  assertUsable(snap, 'DEBIT');
  if (snap.category === 'FIXED_TERM') throw conflict('Fixed-term deposits cannot be withdrawn before maturity. Use early closure instead.', 'FIXED_TERM_LOCKED');
  const limits = await assertWithinLimits(db, { customerId: customer.id, tier: limitTierFor(customer), currency: snap.currency, kind: 'WITHDRAWAL', amount });
  await assertAboveSmallest(db, limits.policy, snap, accountId, amount);
  const charges = await computeCharges(db, { kind: 'WITHDRAWAL', currency: snap.currency, amount, accountId, balance: snap.ledger });
  return { customer, snap, limits, charges };
}

export async function previewWithdrawal(input: { accountId: number; amount: number; method: WithdrawalMethod }, actor: Actor) {
  if (!actor.customerId) throw forbidden('Only customers can withdraw');
  await assertMoneyOpen(pool);
  if (!Number.isSafeInteger(input.amount) || input.amount <= 0) throw unprocessable('Enter an amount greater than zero', 'BAD_AMOUNT');
  const { snap, limits, charges, customer } = await context(pool, actor, input.accountId, input.amount);
  const total = input.amount + charges.total;
  return {
    currency: snap.currency, amount: input.amount, charges, total, available: snap.available, enough: snap.available >= total,
    requiresOtp: input.amount >= limits.policy.otpThreshold || customer.risk_rating === 'HIGH',
    requiresApproval: input.amount > limits.policy.approvalThreshold,
    dailyLeft: limits.dailyLeft, monthlyLeft: limits.monthlyLeft,
  };
}

export async function requestWithdrawal(
  input: { accountId: number; amount: number; method: WithdrawalMethod; destination?: Record<string, unknown>; pin: string; otp?: string },
  actor: Actor,
  ctx: RequestCtx,
) {
  if (!actor.customerId) throw forbidden('Only customers can withdraw');
  if (!Number.isSafeInteger(input.amount) || input.amount <= 0) throw unprocessable('Enter an amount greater than zero', 'BAD_AMOUNT');
  await assertMoneyOpen(pool);
  checkDestination(input.method, input.destination);
  const { customer, snap, limits, charges } = await context(pool, actor, input.accountId, input.amount);
  if (snap.available < input.amount + charges.total) {
    throw conflict(`Insufficient funds. You need ${(input.amount + charges.total) / 100} ${snap.currency} including charges but only ${snap.available / 100} is available.`, 'INSUFFICIENT_FUNDS');
  }
  const needsOtp = input.amount >= limits.policy.otpThreshold || customer.risk_rating === 'HIGH';
  const authorisedWith = await authoriseTransaction({
    userId: actor.userId, pin: input.pin, otp: input.otp, requireOtp: needsOtp,
    context: { type: 'WITHDRAWAL', accountId: input.accountId, amount: input.amount, method: input.method, destination: input.destination ?? null },
  });
  const needsApproval = input.amount > limits.policy.approvalThreshold;

  return withTx(async (tx) => {
    const acc = (await lockAccounts(tx, [input.accountId])).get(input.accountId)!;
    assertUsable(acc, 'DEBIT');
    const total = input.amount + charges.total;
    if (acc.available < total) throw conflict(`Insufficient funds. You need ${total / 100} ${acc.currency} including charges but only ${acc.available / 100} is available.`, 'INSUFFICIENT_FUNDS');
    const reference = await nextRef(tx, 'WDR');
    const hold = await one<{ id: number }>(tx, `INSERT INTO balance_holds (account_id, amount, reason, reference) VALUES ($1,$2,'WITHDRAWAL',$3) RETURNING id`, [acc.id, total, reference]);
    const staffPays = await paidByStaff(tx, input.method);
    const status = needsApproval ? 'PENDING_APPROVAL' : 'APPROVED';
    const w = await one<any>(
      tx,
      `INSERT INTO withdrawals (reference, account_id, customer_id, amount, fee_amount, levy_amount, currency, method, destination, status, hold_id, authorised_with, initiated_by, is_simulated, business_date)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12,$13,$14,$15) RETURNING *`,
      [reference, acc.id, customer.id, input.amount, charges.fees, charges.levies, acc.currency, input.method, JSON.stringify(input.destination ?? {}), status, hold!.id, authorisedWith, actor.userId, await isSimulation(tx), await getBusinessDate(tx)],
    );
    await audit(tx, { actor, ctx, action: 'WITHDRAWAL_REQUESTED', entityType: 'withdrawal', entityId: w.id, summary: `Withdrawal ${reference} of ${input.amount} ${acc.currency} via ${input.method} (${authorisedWith})` });
    if (needsApproval) {
      await notifyStaffWith(tx, 'withdrawals.approve', { category: 'WITHDRAWAL', title: 'Withdrawal needs approval', body: `${reference} - ${input.amount / 100} ${acc.currency} via ${input.method}`, data: { withdrawalId: w.id } });
      await notify(tx, { userId: actor.userId, category: 'WITHDRAWAL', title: 'Withdrawal awaiting approval', body: `Reference ${reference}. Funds are reserved while we review it.`, data: { withdrawalId: w.id } });
      return { id: w.id as number, reference, status: 'PENDING_APPROVAL' };
    }
    if (staffPays) {
      const cash = input.method === 'CASH_OFFICE';
      await notifyStaffWith(tx, 'withdrawals.process', { category: 'WITHDRAWAL', title: cash ? 'Cash withdrawal ready to pay out' : 'Payout ready to be made', body: `${reference} - ${input.amount / 100} ${acc.currency} via ${input.method}`, data: { withdrawalId: w.id } });
      await notify(tx, {
        userId: actor.userId, category: 'WITHDRAWAL', title: cash ? 'Cash withdrawal approved' : 'Withdrawal approved',
        body: cash ? `Reference ${reference}. Visit the office with your ID to collect ${input.amount / 100} ${acc.currency}.` : `Reference ${reference}. We will pay ${input.amount / 100} ${acc.currency} to your ${input.method === 'BANK_TRANSFER' ? 'bank account' : 'mobile wallet'} and message you when it is done.`,
        sms: true, data: { withdrawalId: w.id },
      });
      return { id: w.id as number, reference, status: 'APPROVED' };
    }
    const done = await completeWithdrawal(tx, w, null);
    return { id: w.id as number, reference, status: done };
  });
}

/** Pays out (electronic methods call the channel adapter), posts the ledger entry and captures the hold. */
async function completeWithdrawal(tx: Tx, w: any, processedBy: number | null, manualReference?: string): Promise<'PAID' | 'FAILED'> {
  const acc = (await lockAccounts(tx, [w.account_id])).get(w.account_id)!;
  const charges = await computeChargesFor(tx, w);
  let channelReference: string | null = null;
  if (manualReference) {
    channelReference = manualReference;
  } else if (w.method !== 'CASH_OFFICE') {
    const res = await adapters.payments.payout(tx, { reference: w.reference, amount: w.amount, currency: w.currency, method: w.method, destination: w.destination });
    if (res.status === 'FAILED') {
      await query(tx, `UPDATE balance_holds SET status = 'RELEASED', released_at = now() WHERE id = $1`, [w.hold_id]);
      await query(tx, `UPDATE withdrawals SET status = 'FAILED', rejection_reason = $2 WHERE id = $1`, [w.id, res.reason ?? 'Payout failed']);
      return 'FAILED';
    }
    channelReference = res.channelReference;
  }
  await ensureSettlementFunds(tx, w.currency, w.amount, processedBy ?? undefined);
  // The hold reserved amount + fees; release it first so the debit below is checked against the true available balance.
  await query(tx, `UPDATE balance_holds SET status = 'CAPTURED', released_at = now() WHERE id = $1`, [w.hold_id]);
  const cash = await sys(tx, '1010', w.currency);
  const total = w.amount + w.fee_amount + w.levy_amount;
  const lines: PostingLine[] = [debit(acc.ledgerAccountId, total, `Withdrawal ${w.reference}`), credit(cash, w.amount, `Payout ${w.method}`)];
  for (const c of charges) lines.push(credit(await sys(tx, c.ledgerCode, w.currency), c.amount, c.name));
  const posted = await postEntry(tx, {
    entryType: 'WITHDRAWAL', description: `Withdrawal ${w.reference} via ${w.method.replace('_', ' ').toLowerCase()}`, currency: w.currency, refPrefix: 'TXN',
    createdBy: processedBy ?? w.initiated_by, approvedBy: w.approved_by ?? null, sourceType: 'WITHDRAWAL', sourceId: w.id, idempotencyKey: `withdrawal:${w.id}`, lines,
    metadata: { method: w.method, withdrawalReference: w.reference, fee: w.fee_amount, levy: w.levy_amount, channelReference },
  });
  await query(tx, `UPDATE withdrawals SET status = 'PAID', paid_at = now(), journal_entry_id = $2, channel_reference = $3 WHERE id = $1`, [w.id, posted.id, channelReference]);
  const customer = await one<any>(tx, 'SELECT user_id FROM customers WHERE id = $1', [w.customer_id]);
  await notify(tx, {
    userId: customer.user_id, category: 'WITHDRAWAL', title: 'Withdrawal completed',
    body: `${w.amount / 100} ${w.currency} withdrawn${w.fee_amount ? ` (fee ${w.fee_amount / 100})` : ''}. Reference ${w.reference}.`, sms: true, data: { withdrawalId: w.id },
  });
  await screenTransaction(tx, { kind: 'WITHDRAWAL', customerId: w.customer_id, accountId: w.account_id, amount: w.amount, currency: w.currency, journalEntryId: posted.id });
  return 'PAID';
}

/** Recomputes the charge lines for ledger posting so fee income lands on the right income accounts. */
async function computeChargesFor(tx: Tx, w: any) {
  const c = await computeCharges(tx, { kind: 'WITHDRAWAL', currency: w.currency, amount: w.amount });
  // Fee and levy totals were fixed (and disclosed) at request time; scale lines to match exactly if the tariff changed since.
  const stored = w.fee_amount + w.levy_amount;
  if (c.total === stored) return c.lines;
  const fee = w.fee_amount > 0 ? [{ code: 'WD_CASH', name: 'Cash withdrawal fee', amount: w.fee_amount, kind: 'FEE' as const, ledgerCode: '4210' }] : [];
  const levy = w.levy_amount > 0 ? [{ code: 'LEVY', name: 'Statutory levy', amount: w.levy_amount, kind: 'LEVY' as const, ledgerCode: '2300' }] : [];
  return [...fee, ...levy];
}

export async function approveWithdrawal(id: number, actor: Actor, ctx: RequestCtx) {
  return withTx(async (tx) => {
    const w = await one<any>(tx, 'SELECT * FROM withdrawals WHERE id = $1 FOR UPDATE', [id]);
    if (!w) throw notFound('Withdrawal not found');
    if (w.status !== 'PENDING_APPROVAL') throw conflict('This withdrawal is not waiting for approval', 'BAD_STATE');
    if (w.initiated_by === actor.userId) throw forbidden('You cannot approve your own withdrawal', 'SELF_APPROVAL');
    await query(tx, `UPDATE withdrawals SET status = 'APPROVED', approved_by = $2, approved_at = now() WHERE id = $1`, [id, actor.userId]);
    await audit(tx, { actor, ctx, action: 'WITHDRAWAL_APPROVED', entityType: 'withdrawal', entityId: id, summary: `Withdrawal ${w.reference} approved` });
    if (await paidByStaff(tx, w.method)) {
      const cash = w.method === 'CASH_OFFICE';
      const customer = await one<any>(tx, 'SELECT user_id FROM customers WHERE id = $1', [w.customer_id]);
      await notify(tx, {
        userId: customer.user_id, category: 'WITHDRAWAL', title: cash ? 'Cash withdrawal approved' : 'Withdrawal approved',
        body: cash ? `Reference ${w.reference}. Visit the office with your ID to collect your cash.` : `Reference ${w.reference}. We will pay ${w.amount / 100} ${w.currency} to you and message you when it is done.`, sms: true,
      });
      await notifyStaffWith(tx, 'withdrawals.process', { category: 'WITHDRAWAL', title: cash ? 'Cash withdrawal ready to pay out' : 'Payout ready to be made', body: `${w.reference} - ${w.amount / 100} ${w.currency}`, data: { withdrawalId: id } });
      return { status: 'APPROVED' as const };
    }
    const done = await completeWithdrawal(tx, { ...w, status: 'APPROVED', approved_by: actor.userId }, actor.userId);
    return { status: done };
  });
}

export async function rejectWithdrawal(id: number, reason: string, actor: Actor, ctx: RequestCtx) {
  return withTx(async (tx) => {
    const w = await one<any>(tx, 'SELECT * FROM withdrawals WHERE id = $1 FOR UPDATE', [id]);
    if (!w) throw notFound('Withdrawal not found');
    if (!['PENDING_APPROVAL', 'APPROVED'].includes(w.status)) throw conflict('This withdrawal can no longer be rejected', 'BAD_STATE');
    if (w.initiated_by === actor.userId) throw forbidden('Cancel your own withdrawal instead of rejecting it', 'SELF_APPROVAL');
    await query(tx, `UPDATE balance_holds SET status = 'RELEASED', released_at = now() WHERE id = $1`, [w.hold_id]);
    await query(tx, `UPDATE withdrawals SET status = 'REJECTED', rejection_reason = $2 WHERE id = $1`, [id, reason]);
    await audit(tx, { actor, ctx, action: 'WITHDRAWAL_REJECTED', entityType: 'withdrawal', entityId: id, summary: `Withdrawal ${w.reference} rejected: ${reason}` });
    const customer = await one<any>(tx, 'SELECT user_id FROM customers WHERE id = $1', [w.customer_id]);
    await notify(tx, { userId: customer.user_id, category: 'WITHDRAWAL', title: 'Withdrawal not approved', body: `Withdrawal ${w.reference} was not approved: ${reason}. Your funds are available again.`, sms: true });
  });
}

export async function cancelWithdrawal(id: number, actor: Actor, ctx: RequestCtx) {
  return withTx(async (tx) => {
    const w = await one<any>(tx, 'SELECT * FROM withdrawals WHERE id = $1 FOR UPDATE', [id]);
    if (!w || w.customer_id !== actor.customerId) throw notFound('Withdrawal not found');
    if (!['PENDING_APPROVAL', 'APPROVED'].includes(w.status) || (w.status === 'APPROVED' && !(await paidByStaff(tx, w.method)))) throw conflict('This withdrawal can no longer be cancelled', 'BAD_STATE');
    await query(tx, `UPDATE balance_holds SET status = 'RELEASED', released_at = now() WHERE id = $1`, [w.hold_id]);
    await query(tx, `UPDATE withdrawals SET status = 'CANCELLED' WHERE id = $1`, [id]);
    await audit(tx, { actor, ctx, action: 'WITHDRAWAL_CANCELLED', entityType: 'withdrawal', entityId: id, summary: `Customer cancelled ${w.reference}` });
  });
}

/**
 * Manual cash payout. The officer confirms with their own PIN and records that the customer acknowledged receipt;
 * both acknowledgements are stored with the withdrawal as the signed record.
 */
export async function processCashWithdrawal(id: number, ack: { customerTypedName: string; officerPin: string }, officer: Actor, ctx: RequestCtx) {
  await verifyTxnPin(officer.userId, ack.officerPin);
  return withTx(async (tx) => {
    const w = await one<any>(tx, 'SELECT * FROM withdrawals WHERE id = $1 FOR UPDATE', [id]);
    if (!w) throw notFound('Withdrawal not found');
    if (w.method !== 'CASH_OFFICE') throw badRequest('Only cash withdrawals are paid out manually', 'WRONG_METHOD');
    if (w.status !== 'APPROVED') throw conflict('This withdrawal is not approved for payout', 'BAD_STATE');
    if (w.initiated_by === officer.userId) throw forbidden('You cannot pay out your own withdrawal', 'SELF_APPROVAL');
    const customer = await one<any>(tx, 'SELECT full_name FROM customers WHERE id = $1', [w.customer_id]);
    const now = new Date().toISOString();
    await query(
      tx,
      `UPDATE withdrawals SET processed_by = $2, processed_at = now(), customer_ack = $3::jsonb, officer_ack = $4::jsonb WHERE id = $1`,
      [id, officer.userId, JSON.stringify({ typedName: ack.customerTypedName, expected: customer.full_name, at: now, method: 'RECORDED_ACKNOWLEDGEMENT', ip: ctx.ip ?? null }), JSON.stringify({ officerUserId: officer.userId, officer: officer.label, at: now, confirmedWithPin: true })],
    );
    await audit(tx, { actor: officer, ctx, action: 'WITHDRAWAL_CASH_PAID', entityType: 'withdrawal', entityId: id, summary: `Cash paid out for ${w.reference}; customer acknowledged as "${ack.customerTypedName}"` });
    const done = await completeWithdrawal(tx, { ...w, processed_by: officer.userId }, officer.userId);
    return { status: done };
  });
}

/**
 * Manual settlement for bank and mobile payouts. A staff member pays the customer from the safeguarding bank account (internet banking, a mobile
 * wallet) and records the bank's own reference here, confirming with their PIN. The reference is what the bank statement is matched against.
 */
export async function processManualPayout(id: number, input: { channelReference: string; pin: string }, officer: Actor, ctx: RequestCtx) {
  await verifyTxnPin(officer.userId, input.pin);
  return withTx(async (tx) => {
    const w = await one<any>(tx, 'SELECT * FROM withdrawals WHERE id = $1 FOR UPDATE', [id]);
    if (!w) throw notFound('Withdrawal not found');
    if (w.method === 'CASH_OFFICE') throw badRequest('Cash withdrawals are paid at the counter', 'WRONG_METHOD');
    if ((await adapters.payments.settlement(tx)) !== 'MANUAL') throw badRequest('Payouts are made automatically in this mode', 'WRONG_METHOD');
    if (w.status !== 'APPROVED') throw conflict('This withdrawal is not approved for payout', 'BAD_STATE');
    if (w.initiated_by === officer.userId) throw forbidden('You cannot pay out your own withdrawal', 'SELF_APPROVAL');
    await query(tx, `UPDATE withdrawals SET processed_by = $2, processed_at = now(), officer_ack = $3::jsonb WHERE id = $1`, [id, officer.userId, JSON.stringify({ officerUserId: officer.userId, officer: officer.label, at: new Date().toISOString(), confirmedWithPin: true, bankReference: input.channelReference })]);
    await audit(tx, { actor: officer, ctx, action: 'WITHDRAWAL_MANUAL_PAID', entityType: 'withdrawal', entityId: id, summary: `Payout for ${w.reference} made by ${officer.label}; bank reference ${input.channelReference}` });
    return { status: await completeWithdrawal(tx, { ...w, processed_by: officer.userId }, officer.userId, input.channelReference) };
  });
}

export async function withdrawalLimitsSummary(db: Db, customerId: number, currency: Currency) {
  const customer = await one<any>(db, 'SELECT * FROM customers WHERE id = $1', [customerId]);
  return getLimitPolicy(db, limitTierFor(customer), currency);
}
