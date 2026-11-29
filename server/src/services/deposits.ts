import { Db, Tx, one, pool, query, withTx } from '../db/pool';
import { adapters } from '../adapters';
import { Currency } from '../lib/money';
import { badRequest, conflict, forbidden, notFound, unprocessable } from '../lib/errors';
import { nextRef } from '../lib/ids';
import { Actor, RequestCtx } from '../types';
import { audit } from './audit';
import { sys } from './chart';
import { credit, debit, lockAccounts, postEntry } from './ledger';
import { assertUsable, assertOwnsAccount } from './accounts';
import { assertBalanceCap, getLimitPolicy, limitTierFor } from './limits';
import { notify, notifyStaffWith } from './notifications';
import { screenTransaction } from './compliance';
import { assertMoneyOpen, getBusinessDate, getSetting, isSimulation } from './settings';

export type DepositChannel = 'CASH_OFFICE' | 'BANK_TRANSFER' | 'MOBILE_MONEY' | 'PARTNER_BANK' | 'OTHER';

const view = (d: any) => ({
  id: d.id, reference: d.reference, accountId: d.account_id, accountNumber: d.account_number, customerName: d.full_name, amount: d.amount, currency: d.currency as Currency,
  channel: d.channel as DepositChannel, channelReference: d.channel_reference, payerName: d.payer_name, status: d.status as string,
  channelConfirmed: d.channel_confirmed, verificationNotes: d.verification_notes, rejectionReason: d.rejection_reason, submittedAt: d.submitted_at,
  postedAt: d.posted_at, verifiedAt: d.verified_at, approvedAt: d.approved_at, simulated: d.is_simulated, proofDocumentId: d.proof_document_id,
  journalReference: d.journal_reference ?? null, needsSecondApproval: d.needs_second_approval ?? false,
});

const SELECT = `SELECT d.*, a.account_number, c.full_name, je.reference AS journal_reference
                  FROM deposits d JOIN accounts a ON a.id = d.account_id JOIN customers c ON c.id = d.customer_id
                  LEFT JOIN journal_entries je ON je.id = d.journal_entry_id`;

export async function getDeposit(db: Db, id: number) {
  const row = await one<any>(db, `${SELECT} WHERE d.id = $1`, [id]);
  if (!row) throw notFound('Deposit not found');
  return view(row);
}

export async function listDeposits(db: Db, f: { status?: string; accountId?: number; customerId?: number; limit?: number }) {
  const params: unknown[] = [];
  const where: string[] = [];
  if (f.status) { params.push(f.status); where.push(`d.status = $${params.length}`); }
  if (f.accountId) { params.push(f.accountId); where.push(`d.account_id = $${params.length}`); }
  if (f.customerId) { params.push(f.customerId); where.push(`d.customer_id = $${params.length}`); }
  params.push(Math.min(f.limit ?? 100, 500));
  const rows = await query<any>(db, `${SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY d.id DESC LIMIT $${params.length}`, params);
  return rows.map(view);
}

async function thresholdFor(db: Db, currency: Currency): Promise<number> {
  return (await getSetting(db, 'approval.thresholds'))[currency].deposit;
}

/**
 * A customer says money has been sent or paid in. Nothing is credited: the request waits for verification by staff
 * (and, above the approval threshold, a second person) before it reaches the ledger.
 */
export async function submitDeposit(
  input: { accountId: number; amount: number; channel: DepositChannel; channelReference?: string; payerName?: string; proofDocumentId?: number | null },
  actor: Actor,
  ctx: RequestCtx,
) {
  if (!actor.customerId) throw forbidden('Only customers can submit deposits');
  await assertMoneyOpen(pool);
  if (!Number.isSafeInteger(input.amount) || input.amount <= 0) throw unprocessable('Enter a deposit amount greater than zero', 'BAD_AMOUNT');
  await assertOwnsAccount(pool, actor.customerId, input.accountId);
  return withTx(async (tx) => {
    const acc = (await lockAccounts(tx, [input.accountId])).get(input.accountId)!;
    assertUsable(acc, 'CREDIT');
    if (acc.category === 'FIXED_TERM') throw conflict('Top-ups to a fixed-term deposit are not allowed. Open a new fixed-term deposit instead.', 'FIXED_TERM_LOCKED');
    const reference = await nextRef(tx, 'DEP');
    const simulated = await isSimulation(tx);
    const row = await one<any>(
      tx,
      `INSERT INTO deposits (reference, account_id, customer_id, amount, currency, channel, channel_reference, payer_name, proof_document_id, initiated_by, is_simulated, business_date)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
      [reference, acc.id, actor.customerId, input.amount, acc.currency, input.channel, input.channelReference ?? null, input.payerName ?? null, input.proofDocumentId ?? null, actor.userId, simulated, await getBusinessDate(tx)],
    );
    await audit(tx, { actor, ctx, action: 'DEPOSIT_SUBMITTED', entityType: 'deposit', entityId: row.id, summary: `Deposit ${reference} of ${input.amount} ${acc.currency} submitted via ${input.channel}` });
    await notify(tx, { userId: actor.userId, category: 'DEPOSIT', title: 'Deposit received for verification', body: `Reference ${reference}. Your balance will update once the deposit is verified.`, data: { depositId: row.id } });
    await notifyStaffWith(tx, 'deposits.verify', { category: 'DEPOSIT', title: 'Deposit awaiting verification', body: `${reference} - ${input.amount / 100} ${acc.currency} via ${input.channel}`, data: { depositId: row.id } });
    return { id: row.id as number, reference };
  });
}

/** A staff member records cash handed over at the office. A different staff member must verify it. */
export async function recordCashDeposit(
  input: { accountNumber: string; amount: number; payerName?: string; notes?: string },
  officer: Actor,
  ctx: RequestCtx,
) {
  if (!Number.isSafeInteger(input.amount) || input.amount <= 0) throw unprocessable('Enter an amount greater than zero', 'BAD_AMOUNT');
  await assertMoneyOpen(pool);
  return withTx(async (tx) => {
    const target = await one<any>(tx, `SELECT a.id, a.customer_id, a.currency, c.user_id AS customer_user FROM accounts a JOIN customers c ON c.id = a.customer_id WHERE a.account_number = $1`, [input.accountNumber]);
    if (!target) throw notFound('No account with that number');
    if (target.customer_user === officer.userId) throw forbidden('You cannot record a cash deposit into your own account', 'SELF_DEALING');
    const acc = (await lockAccounts(tx, [target.id])).get(target.id)!;
    assertUsable(acc, 'CREDIT');
    const reference = await nextRef(tx, 'DEP');
    const row = await one<any>(
      tx,
      `INSERT INTO deposits (reference, account_id, customer_id, amount, currency, channel, payer_name, initiated_by, receiving_officer_id, verification_notes, is_simulated, business_date)
       VALUES ($1,$2,$3,$4,$5,'CASH_OFFICE',$6,$7,$7,$8,$9,$10) RETURNING id`,
      [reference, acc.id, target.customer_id, input.amount, acc.currency, input.payerName ?? null, officer.userId, input.notes ?? null, await isSimulation(tx), await getBusinessDate(tx)],
    );
    await audit(tx, { actor: officer, ctx, action: 'DEPOSIT_CASH_RECORDED', entityType: 'deposit', entityId: row.id, summary: `Cash deposit ${reference} recorded by ${officer.label}` });
    await notifyStaffWith(tx, 'deposits.verify', { category: 'DEPOSIT', title: 'Cash deposit awaiting verification', body: `${reference} - ${input.amount / 100} ${acc.currency} recorded by ${officer.label}`, data: { depositId: row.id } });
    return { id: row.id as number, reference };
  });
}

/** Posts the verified deposit to the ledger. Called only after every required check has passed. */
async function postDeposit(tx: Tx, d: any, approvedBy: number | null, createdBy: number | null) {
  const acc = (await lockAccounts(tx, [d.account_id])).get(d.account_id)!;
  assertUsable(acc, 'CREDIT');
  const customer = await one<any>(tx, 'SELECT * FROM customers WHERE id = $1', [d.customer_id]);
  const policy = await getLimitPolicy(tx, limitTierFor(customer), d.currency);
  assertBalanceCap(policy, acc.ledger, d.amount);
  const cash = await sys(tx, '1010', d.currency);
  const posted = await postEntry(tx, {
    entryType: 'DEPOSIT', description: `Deposit via ${d.channel.replace('_', ' ').toLowerCase()} ${d.reference}`, currency: d.currency, refPrefix: 'TXN',
    createdBy, approvedBy, sourceType: 'DEPOSIT', sourceId: d.id, idempotencyKey: `deposit:${d.id}`,
    lines: [debit(cash, d.amount), credit(acc.ledgerAccountId, d.amount)],
    metadata: { channel: d.channel, channelReference: d.channel_reference, depositReference: d.reference },
  });
  await query(tx, `UPDATE deposits SET status = 'POSTED', journal_entry_id = $2, posted_at = now() WHERE id = $1`, [d.id, posted.id]);
  await adapters.payments.recordInbound(tx, { reference: d.reference, amount: d.amount, currency: d.currency, channel: d.channel, description: `Deposit ${d.reference}` });
  await notify(tx, { userId: customer.user_id, category: 'DEPOSIT', title: 'Deposit credited', body: `${d.amount / 100} ${d.currency} was added to account ${acc.accountNumber}. Reference ${d.reference}.`, sms: true, data: { depositId: d.id } });
  await screenTransaction(tx, { kind: 'DEPOSIT', customerId: d.customer_id, accountId: d.account_id, amount: d.amount, currency: d.currency, journalEntryId: posted.id });
  return posted;
}

export async function verifyDeposit(depositId: number, actor: Actor, ctx: RequestCtx, notes?: string) {
  return withTx(async (tx) => {
    const d = await one<any>(tx, 'SELECT * FROM deposits WHERE id = $1 FOR UPDATE', [depositId]);
    if (!d) throw notFound('Deposit not found');
    if (d.status !== 'PENDING_VERIFICATION') throw conflict(`This deposit is ${d.status.toLowerCase().replace('_', ' ')}`, 'BAD_STATE');
    if (d.initiated_by === actor.userId) throw forbidden('You cannot verify a deposit you submitted or recorded yourself', 'SELF_APPROVAL');
    const threshold = await thresholdFor(tx, d.currency);
    await query(tx, `UPDATE deposits SET verified_by = $2, verified_at = now(), verification_notes = COALESCE($3, verification_notes) WHERE id = $1`, [depositId, actor.userId, notes ?? null]);
    if (d.amount <= threshold) {
      await postDeposit(tx, { ...d, verified_by: actor.userId }, null, actor.userId);
      await audit(tx, { actor, ctx, action: 'DEPOSIT_VERIFIED_POSTED', entityType: 'deposit', entityId: depositId, summary: `Deposit ${d.reference} verified and credited` });
      return { status: 'POSTED' as const };
    }
    await query(tx, `UPDATE deposits SET status = 'VERIFIED' WHERE id = $1`, [depositId]);
    await audit(tx, { actor, ctx, action: 'DEPOSIT_VERIFIED', entityType: 'deposit', entityId: depositId, summary: `Deposit ${d.reference} verified; second approval required (above ${threshold / 100} ${d.currency})` });
    await notifyStaffWith(tx, 'deposits.approve', { category: 'DEPOSIT', title: 'Deposit needs second approval', body: `${d.reference} - ${d.amount / 100} ${d.currency}`, data: { depositId } });
    return { status: 'VERIFIED' as const };
  });
}

/** Second check for deposits above the verification threshold. */
export async function approveDeposit(depositId: number, actor: Actor, ctx: RequestCtx) {
  return withTx(async (tx) => {
    const d = await one<any>(tx, 'SELECT * FROM deposits WHERE id = $1 FOR UPDATE', [depositId]);
    if (!d) throw notFound('Deposit not found');
    if (d.status !== 'VERIFIED') throw conflict('Only verified deposits waiting for a second approval can be approved', 'BAD_STATE');
    if (d.initiated_by === actor.userId || d.verified_by === actor.userId) throw forbidden('A different person must give the second approval', 'SELF_APPROVAL');
    await query(tx, `UPDATE deposits SET approved_by = $2, approved_at = now() WHERE id = $1`, [depositId, actor.userId]);
    await postDeposit(tx, d, actor.userId, d.verified_by);
    await audit(tx, { actor, ctx, action: 'DEPOSIT_APPROVED', entityType: 'deposit', entityId: depositId, summary: `Deposit ${d.reference} approved and credited` });
  });
}

export async function rejectDeposit(depositId: number, reason: string, actor: Actor, ctx: RequestCtx) {
  return withTx(async (tx) => {
    const d = await one<any>(tx, 'SELECT * FROM deposits WHERE id = $1 FOR UPDATE', [depositId]);
    if (!d) throw notFound('Deposit not found');
    if (!['PENDING_VERIFICATION', 'VERIFIED'].includes(d.status)) throw conflict('This deposit can no longer be rejected', 'BAD_STATE');
    if (d.initiated_by === actor.userId) throw forbidden('You cannot reject your own submission; cancel it instead', 'SELF_APPROVAL');
    await query(tx, `UPDATE deposits SET status = 'REJECTED', rejection_reason = $2 WHERE id = $1`, [depositId, reason]);
    await audit(tx, { actor, ctx, action: 'DEPOSIT_REJECTED', entityType: 'deposit', entityId: depositId, summary: `Deposit ${d.reference} rejected: ${reason}` });
    const customer = await one<any>(tx, 'SELECT user_id FROM customers WHERE id = $1', [d.customer_id]);
    await notify(tx, { userId: customer.user_id, category: 'DEPOSIT', title: 'Deposit not accepted', body: `Deposit ${d.reference} could not be verified: ${reason}.`, sms: true });
  });
}

export async function cancelOwnDeposit(depositId: number, actor: Actor, ctx: RequestCtx) {
  return withTx(async (tx) => {
    const d = await one<any>(tx, 'SELECT * FROM deposits WHERE id = $1 FOR UPDATE', [depositId]);
    if (!d || d.customer_id !== actor.customerId) throw notFound('Deposit not found');
    if (d.status !== 'PENDING_VERIFICATION') throw conflict('Only deposits that are still waiting for verification can be cancelled', 'BAD_STATE');
    await query(tx, `UPDATE deposits SET status = 'CANCELLED' WHERE id = $1`, [depositId]);
    await audit(tx, { actor, ctx, action: 'DEPOSIT_CANCELLED', entityType: 'deposit', entityId: depositId, summary: `Customer cancelled ${d.reference}` });
  });
}

/**
 * Simulation tool: stands in for the payment partner's callback ("we received the money"). In live operation this
 * is the partner's signed webhook. It counts as the verification step for bank and mobile channels.
 */
export async function simulateChannelConfirmation(depositId: number, actor: Actor, ctx: RequestCtx) {
  if (!(await isSimulation(pool))) throw forbidden('Channel confirmation can only be simulated in simulation mode', 'NOT_SIMULATION');
  return withTx(async (tx) => {
    const d = await one<any>(tx, 'SELECT * FROM deposits WHERE id = $1 FOR UPDATE', [depositId]);
    if (!d) throw notFound('Deposit not found');
    if (d.status !== 'PENDING_VERIFICATION') throw conflict('Deposit is not waiting for verification', 'BAD_STATE');
    if (d.channel === 'CASH_OFFICE') throw badRequest('Cash deposits are verified by staff, not by a channel callback', 'WRONG_CHANNEL');
    await query(tx, `UPDATE deposits SET channel_confirmed = TRUE, verification_notes = 'Confirmed by simulated channel callback' WHERE id = $1`, [depositId]);
    const threshold = await thresholdFor(tx, d.currency);
    if (d.amount <= threshold) {
      await postDeposit(tx, d, null, null);
      await audit(tx, { actor, ctx, action: 'DEPOSIT_CHANNEL_CONFIRMED', entityType: 'deposit', entityId: depositId, summary: `Simulated channel confirmed ${d.reference}; credited` });
      return { status: 'POSTED' as const };
    }
    await query(tx, `UPDATE deposits SET status = 'VERIFIED' WHERE id = $1`, [depositId]);
    await audit(tx, { actor, ctx, action: 'DEPOSIT_CHANNEL_CONFIRMED', entityType: 'deposit', entityId: depositId, summary: `Simulated channel confirmed ${d.reference}; second approval required` });
    await notifyStaffWith(tx, 'deposits.approve', { category: 'DEPOSIT', title: 'Deposit needs second approval', body: `${d.reference} - ${d.amount / 100} ${d.currency}`, data: { depositId } });
    return { status: 'VERIFIED' as const };
  });
}
