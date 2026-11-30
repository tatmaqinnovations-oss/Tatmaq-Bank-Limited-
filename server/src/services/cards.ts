import { Db, Tx, one, pool, query, withTx } from '../db/pool';
import { adapters } from '../adapters';
import { Currency } from '../lib/money';
import { AppError, badRequest, conflict, forbidden, notFound, unprocessable } from '../lib/errors';
import { nextRef } from '../lib/ids';
import { Actor, RequestCtx } from '../types';
import { audit } from './audit';
import { sys } from './chart';
import { computeCharges } from './fees';
import { credit, debit, lockAccounts, postEntry, PostingLine } from './ledger';
import { assertOwnsAccount, assertUsable } from './accounts';
import { authoriseTransaction } from './authorise';
import { ensureSettlementFunds } from './safeguarding';
import { notify, notifyStaffWith } from './notifications';
import { getBusinessDate, getMode, isSimulation } from './settings';
import { screenTransaction } from './compliance';
import { generateCardApplication } from './forms';
import { cardAddress } from '../lib/cardcode';
import { renderQrCard } from './pdf';

/**
 * Card management. Tatmaq's QR cards have a public code instead of a card number; whatever issuer creates a card holds any card number,
 * CVV and PIN. This system stores an opaque issuer token, the code's last four characters and the status, and drives freeze, limits and
 * replacement through the issuer adapter. It never stores or displays a card number, CVV or PIN, and cards are never branded as Visa or
 * Mastercard. The customer's own Tatmaq PIN authorises payments (see qrpay.ts).
 */
const view = (c: any) => ({
  id: c.id, reference: c.reference, cardType: c.card_type as 'PHYSICAL' | 'VIRTUAL', status: c.status as string, networkLabel: c.network_label, last4: c.last4,
  expiryMonth: c.expiry_month, expiryYear: c.expiry_year, holderName: c.holder_name, limits: c.limits, accountId: c.account_id, accountNumber: c.account_number,
  currency: c.currency as Currency, feeAmount: c.fee_amount, requestedAt: c.requested_at, issuedAt: c.issued_at, activatedAt: c.activated_at, simulated: c.is_simulated,
  customerName: c.full_name ?? null, rejectionReason: c.rejection_reason,
  publicCode: (c.public_code as string | null) ?? null, printedAt: c.printed_at ?? null, printCount: (c.print_count as number) ?? 0,
});

/** Staff see the last four characters of a card's code, never the whole code: the code plus a PIN is what pays. */
export const staffView = <T extends { publicCode?: string | null }>(c: T): Omit<T, 'publicCode'> => {
  const { publicCode: _omit, ...rest } = c;
  return rest;
};

const SELECT = `SELECT c.*, a.account_number, a.currency, cu.full_name FROM cards c JOIN accounts a ON a.id = c.account_id JOIN customers cu ON cu.id = c.customer_id`;

export async function listCards(db: Db, f: { customerId?: number; status?: string } = {}) {
  const params: unknown[] = [];
  const where: string[] = [];
  if (f.customerId) { params.push(f.customerId); where.push(`c.customer_id = $${params.length}`); }
  if (f.status) { params.push(f.status); where.push(`c.status = $${params.length}`); }
  return (await query<any>(db, `${SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY c.id DESC LIMIT 200`, params)).map(view);
}

async function ownCard(db: Db, actor: Actor, id: number) {
  const c = await one<any>(db, `${SELECT} WHERE c.id = $1`, [id]);
  if (!c || c.customer_id !== actor.customerId) throw notFound('Card not found');
  return c;
}

/** The exact terms a customer accepted when they asked for the card: the version and a hash of the text. */
export interface TermsAcceptance { version: string; hash: string }

export async function requestCard(input: { accountId: number; type: 'PHYSICAL' | 'VIRTUAL' }, actor: Actor, ctx: RequestCtx, replacesCardId?: number, acceptance?: TermsAcceptance) {
  if (!actor.customerId) throw forbidden('Only customers can request cards');
  if (!(await adapters.cards.available(pool))) throw new AppError(501, 'CARDS_UNAVAILABLE', 'Cards are not available.');
  await assertOwnsAccount(pool, actor.customerId, input.accountId);
  return withTx(async (tx) => {
    const customer = await one<any>(tx, 'SELECT * FROM customers WHERE id = $1', [actor.customerId]);
    if (customer.status !== 'ACTIVE') throw forbidden('Your profile must be active to request a card', 'ACCOUNT_NOT_USABLE');
    if (customer.kyc_tier === 'TIER1') throw forbidden('Cards need verification level Tier 2 or higher. Upload proof of residence to upgrade.', 'KYC_TIER_TOO_LOW');
    const acc = (await lockAccounts(tx, [input.accountId])).get(input.accountId)!;
    assertUsable(acc, 'DEBIT');
    if (acc.category === 'FIXED_TERM') throw badRequest('Cards cannot be linked to a fixed deposit', 'BAD_ACCOUNT');
    const open = await one<{ n: number }>(tx, `SELECT count(*) AS n FROM cards WHERE account_id = $1 AND card_type = $2 AND status IN ('REQUESTED','ISSUED','ACTIVE','FROZEN')`, [input.accountId, input.type]);
    if (!replacesCardId && open!.n >= 2) throw conflict('That account already has the maximum number of cards of this type', 'LIMIT_REACHED');
    const reference = await nextRef(tx, 'CRD');
    const feeCode = replacesCardId ? 'CARD_REPLACE' : input.type === 'PHYSICAL' ? 'CARD_ISSUE_PHYSICAL' : 'CARD_ISSUE_VIRTUAL';
    const charges = await computeCharges(tx, { kind: replacesCardId ? 'CARD_REPLACE' : 'CARD_ISSUE', currency: acc.currency, code: feeCode });
    const card = await one<any>(
      tx,
      `INSERT INTO cards (reference, customer_id, account_id, card_type, holder_name, fee_amount, limits, replaces_card_id, is_simulated)
       VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9) RETURNING id`,
      [reference, actor.customerId, acc.id, input.type, customer.full_name.toUpperCase(), charges.total, JSON.stringify({ dailyPurchase: null, dailyAtm: null, onlineEnabled: true }), replacesCardId ?? null, await isSimulation(tx)],
    );
    if (acceptance) await query(tx, 'UPDATE cards SET terms_accepted_at = now(), terms_version = $2, terms_hash = $3 WHERE id = $1', [card.id, acceptance.version, acceptance.hash]);
    await audit(tx, { actor, ctx, action: 'CARD_REQUESTED', entityType: 'card', entityId: card.id, summary: `${input.type} card requested for account ${acc.accountNumber}${acceptance ? `; card terms ${acceptance.version} accepted` : ''}` });
    await generateCardApplication(tx, card.id, actor);
    if (input.type === 'VIRTUAL') {
      await issueCardInTx(tx, card.id, actor, true);
      return { id: card.id as number, reference, status: 'ACTIVE' };
    }
    await notifyStaffWith(tx, 'cards.manage', { category: 'CARD', title: 'Card request to approve', body: `${customer.full_name} requested a physical card (${reference}).`, data: { cardId: card.id } });
    await notify(tx, { userId: actor.userId, category: 'CARD', title: 'Card request received', body: `Reference ${reference}. We will let you know when it is approved.`, data: { cardId: card.id } });
    return { id: card.id as number, reference, status: 'REQUESTED' };
  });
}

/** Asks the issuer to create the card, charges the (at-cost) fee and records the opaque token and last four digits. */
async function issueCardInTx(tx: Tx, cardId: number, actor: Actor, activate: boolean) {
  const card = await one<any>(tx, `${SELECT} WHERE c.id = $1 FOR UPDATE OF c`, [cardId]);
  if (!card || !['REQUESTED'].includes(card.status)) throw conflict('This card request cannot be issued', 'BAD_STATE');
  const issued = await adapters.cards.issue(tx, { holderName: card.holder_name, type: card.card_type, currency: card.currency });
  // Before launch the ledger is locked, so a card is issued without its fee: pre-launch cards can be made and printed ahead of opening day.
  const prelaunch = (await getMode(tx)) === 'SETUP';
  if (prelaunch && card.fee_amount > 0) await query(tx, 'UPDATE cards SET fee_amount = 0 WHERE id = $1', [cardId]);
  if (card.fee_amount > 0 && !prelaunch) {
    const acc = (await lockAccounts(tx, [card.account_id])).get(card.account_id)!;
    if (acc.available < card.fee_amount) throw conflict(`The account needs ${card.fee_amount / 100} ${acc.currency} available to pay the card fee`, 'INSUFFICIENT_FUNDS');
    const lines: PostingLine[] = [debit(acc.ledgerAccountId, card.fee_amount, 'Card fee'), credit(await sys(tx, '4220', acc.currency), card.fee_amount, 'Card fee')];
    await postEntry(tx, { entryType: 'CARD_FEE', description: `Card fee ${card.reference}`, currency: acc.currency, refPrefix: 'FEE', createdBy: actor.userId, sourceType: 'CARD', sourceId: cardId, lines });
  }
  await query(
    tx,
    `UPDATE cards SET status = $2, issuer_token = $3, last4 = $4, expiry_month = $5, expiry_year = $6, issued_at = now(), activated_at = CASE WHEN $7 THEN now() ELSE NULL END, decided_by = $8,
            public_code = $9, network_label = CASE WHEN $9::text IS NULL THEN network_label ELSE 'TATMAQ_QR' END WHERE id = $1`,
    [cardId, activate ? 'ACTIVE' : 'ISSUED', issued.token, issued.last4, issued.expiryMonth, issued.expiryYear, activate, actor.userId, issued.publicCode ?? null],
  );
  const customer = await one<any>(tx, 'SELECT user_id FROM customers WHERE id = $1', [card.customer_id]);
  await notify(tx, {
    userId: customer.user_id, category: 'CARD', title: activate ? 'Your virtual card is ready' : 'Your card is approved',
    body: activate ? `Virtual card ending ${issued.last4} is active.` : `Card ending ${issued.last4} has been issued. Activate it when it arrives.`, sms: true, data: { cardId },
  });
}

export async function approveCard(cardId: number, actor: Actor, ctx: RequestCtx) {
  return withTx(async (tx) => {
    const card = await one<any>(tx, 'SELECT * FROM cards WHERE id = $1', [cardId]);
    if (!card) throw notFound('Card not found');
    const customer = await one<any>(tx, 'SELECT user_id FROM customers WHERE id = $1', [card.customer_id]);
    if (customer.user_id === actor.userId) throw forbidden('You cannot approve your own card', 'SELF_APPROVAL');
    await issueCardInTx(tx, cardId, actor, false);
    await audit(tx, { actor, ctx, action: 'CARD_APPROVED', entityType: 'card', entityId: cardId, summary: `Card ${card.reference} approved and issued` });
  });
}

/**
 * The print-ready PDF of a physical card (front and back, standard card size). Printing is recorded: who, when and how many times, so a
 * second print of the same card is visible. The code printed is the card's own, so a reprint of a damaged card is the same card.
 */
export async function printCard(cardId: number, origin: string, actor: Actor, ctx: RequestCtx) {
  return withTx(async (tx) => {
    const c = await one<any>(tx, `${SELECT} WHERE c.id = $1 FOR UPDATE OF c`, [cardId]);
    if (!c) throw notFound('Card not found');
    if (c.card_type !== 'PHYSICAL') throw conflict('Only physical cards are printed', 'NOT_PHYSICAL');
    if (!c.public_code || !['ISSUED', 'ACTIVE', 'FROZEN'].includes(c.status)) throw conflict('This card cannot be printed in its current state', 'BAD_STATE');
    const buffer = await renderQrCard({ holderName: c.holder_name, code: c.public_code, expiryMonth: c.expiry_month, expiryYear: c.expiry_year, reference: c.reference, address: cardAddress(origin, c.public_code), simulated: c.is_simulated });
    await query(tx, 'UPDATE cards SET printed_at = now(), printed_by = $2, print_count = print_count + 1 WHERE id = $1', [cardId, actor.userId]);
    await audit(tx, { actor, ctx, action: 'CARD_PRINTED', entityType: 'card', entityId: cardId, summary: `Card ${c.reference} printed (copy ${c.print_count + 1})` });
    return { filename: `tatmaq-card-${c.reference}.pdf`, buffer, mime: 'application/pdf' };
  });
}

export async function rejectCard(cardId: number, reason: string, actor: Actor, ctx: RequestCtx) {
  return withTx(async (tx) => {
    const card = await one<any>(tx, 'SELECT * FROM cards WHERE id = $1 FOR UPDATE', [cardId]);
    if (!card || card.status !== 'REQUESTED') throw conflict('Only pending requests can be rejected', 'BAD_STATE');
    await query(tx, `UPDATE cards SET status = 'REJECTED', rejection_reason = $2, decided_by = $3 WHERE id = $1`, [cardId, reason, actor.userId]);
    const customer = await one<any>(tx, 'SELECT user_id FROM customers WHERE id = $1', [card.customer_id]);
    await notify(tx, { userId: customer.user_id, category: 'CARD', title: 'Card request declined', body: reason, sms: true });
    await audit(tx, { actor, ctx, action: 'CARD_REJECTED', entityType: 'card', entityId: cardId, summary: `Card ${card.reference} rejected: ${reason}` });
  });
}

export async function activateCard(cardId: number, input: { last4: string; pin: string }, actor: Actor, ctx: RequestCtx) {
  await authoriseTransaction({ userId: actor.userId, pin: input.pin, requireOtp: false, context: { type: 'CARD_ACTIVATE', cardId } });
  return withTx(async (tx) => {
    const c = await ownCard(tx, actor, cardId);
    if (c.status !== 'ISSUED') throw conflict('This card is not waiting for activation', 'BAD_STATE');
    if (String(c.last4).toUpperCase() !== input.last4.trim().toUpperCase()) throw unprocessable('Those are not the last four characters of the code on your card', 'BAD_CARD_DETAILS');
    await query(tx, `UPDATE cards SET status = 'ACTIVE', activated_at = now() WHERE id = $1`, [cardId]);
    await adapters.cards.setStatus(tx, c.issuer_token, 'ACTIVE');
    await audit(tx, { actor, ctx, action: 'CARD_ACTIVATED', entityType: 'card', entityId: cardId, summary: `Card ${c.reference} activated` });
  });
}

export async function setCardFrozen(cardId: number, frozen: boolean, actor: Actor, ctx: RequestCtx) {
  return withTx(async (tx) => {
    const c = await ownCard(tx, actor, cardId);
    if (frozen && c.status !== 'ACTIVE') throw conflict('Only an active card can be frozen', 'BAD_STATE');
    if (!frozen && c.status !== 'FROZEN') throw conflict('This card is not frozen', 'BAD_STATE');
    await query(tx, `UPDATE cards SET status = $2, frozen_at = CASE WHEN $3 THEN now() ELSE NULL END WHERE id = $1`, [cardId, frozen ? 'FROZEN' : 'ACTIVE', frozen]);
    await adapters.cards.setStatus(tx, c.issuer_token, frozen ? 'FROZEN' : 'ACTIVE');
    await audit(tx, { actor, ctx, action: frozen ? 'CARD_FROZEN' : 'CARD_UNFROZEN', entityType: 'card', entityId: cardId, summary: `Card ${c.reference} ${frozen ? 'frozen' : 'unfrozen'} by the customer` });
    await notify(tx, { userId: actor.userId, category: 'CARD', title: frozen ? 'Card frozen' : 'Card unfrozen', body: `Your card ending ${c.last4} is now ${frozen ? 'frozen' : 'active'}.`, sms: true });
  });
}

export async function reportCardLost(cardId: number, orderReplacement: boolean, actor: Actor, ctx: RequestCtx) {
  const result = await withTx(async (tx) => {
    const c = await ownCard(tx, actor, cardId);
    if (!['ACTIVE', 'FROZEN', 'ISSUED'].includes(c.status)) throw conflict('This card cannot be reported lost', 'BAD_STATE');
    await query(tx, `UPDATE cards SET status = 'LOST', closed_at = now() WHERE id = $1`, [cardId]);
    await adapters.cards.setStatus(tx, c.issuer_token, 'LOST');
    await audit(tx, { actor, ctx, action: 'CARD_LOST', entityType: 'card', entityId: cardId, summary: `Card ${c.reference} reported lost or stolen` });
    await notify(tx, { userId: actor.userId, category: 'CARD', title: 'Card blocked', body: `Card ending ${c.last4} is blocked permanently. ${orderReplacement ? 'A replacement was requested.' : ''}`, sms: true });
    return { accountId: c.account_id, type: c.card_type as 'PHYSICAL' | 'VIRTUAL' };
  });
  if (orderReplacement) return { replacement: await requestCard({ accountId: result.accountId, type: result.type }, actor, ctx, cardId) };
  return { replacement: null };
}

export const REPLACEMENT_REASONS = ['DAMAGED', 'EXPIRED', 'NOT_RECEIVED', 'OTHER'] as const;

/** Replacement for a card that is not lost or stolen (those go through reportCardLost). The old card is closed for good and a new request is filed with the replacement fee. */
export async function replaceCard(cardId: number, reason: (typeof REPLACEMENT_REASONS)[number], actor: Actor, ctx: RequestCtx) {
  const old = await withTx(async (tx) => {
    const c = await ownCard(tx, actor, cardId);
    if (!['ACTIVE', 'FROZEN', 'ISSUED'].includes(c.status)) throw conflict('This card cannot be replaced', 'BAD_STATE');
    await query(tx, `UPDATE cards SET status = 'CLOSED', closed_at = now() WHERE id = $1`, [cardId]);
    await adapters.cards.setStatus(tx, c.issuer_token, 'CLOSED');
    await audit(tx, { actor, ctx, action: 'CARD_REPLACEMENT_REQUESTED', entityType: 'card', entityId: cardId, summary: `Card ${c.reference} closed for replacement (${reason.toLowerCase().replace('_', ' ')})` });
    await notify(tx, { userId: actor.userId, category: 'CARD', title: 'Card closed for replacement', body: `Card ending ${c.last4} is closed. A replacement was requested. Any replacement fee is shown on the request.`, sms: true });
    return { accountId: c.account_id, type: c.card_type as 'PHYSICAL' | 'VIRTUAL', acceptance: c.terms_version ? { version: c.terms_version as string, hash: c.terms_hash as string } : undefined };
  });
  // The holder asked for the replacement themselves, under the terms they accepted for the card it replaces.
  return { replacement: await requestCard({ accountId: old.accountId, type: old.type }, actor, ctx, cardId, old.acceptance) };
}

export async function setCardLimits(cardId: number, limits: { dailyPurchase: number | null; dailyAtm: number | null; onlineEnabled: boolean }, actor: Actor, ctx: RequestCtx) {
  return withTx(async (tx) => {
    const c = await ownCard(tx, actor, cardId);
    if (!['ACTIVE', 'FROZEN', 'ISSUED'].includes(c.status)) throw conflict('Limits can only be set on a live card', 'BAD_STATE');
    for (const k of ['dailyPurchase', 'dailyAtm'] as const) if (limits[k] !== null && (!Number.isSafeInteger(limits[k]) || (limits[k] as number) < 0)) throw unprocessable('Limits must be positive amounts', 'BAD_LIMIT');
    await query(tx, 'UPDATE cards SET limits = $2::jsonb WHERE id = $1', [cardId, JSON.stringify(limits)]);
    await audit(tx, { actor, ctx, action: 'CARD_LIMITS_SET', entityType: 'card', entityId: cardId, summary: `Card ${c.reference} limits updated`, after: limits });
  });
}

export async function cardTransactions(db: Db, cardId: number) {
  const rows = await query<any>(db, 'SELECT * FROM card_transactions WHERE card_id = $1 ORDER BY id DESC LIMIT 100', [cardId]);
  return rows.map((r) => ({ id: r.id, kind: r.kind, amount: r.amount, currency: r.currency, merchant: r.merchant, status: r.status, declineReason: r.decline_reason, createdAt: r.created_at, simulated: r.is_simulated }));
}

export async function ownedCardTransactions(db: Db, actor: Actor, cardId: number) {
  await ownCard(db, actor, cardId);
  return cardTransactions(db, cardId);
}

/**
 * Simulation tool standing in for the card network's authorisation message. In live operation the issuer sends this
 * to us; the checks below (status, limits, funds) are the same ones an authorisation host would apply.
 */
export async function simulateCardAuthorisation(input: { cardId: number; amount: number; merchant: string; kind: 'PURCHASE' | 'ATM' | 'ONLINE' }, actor: Actor | null) {
  if (!(await isSimulation(pool))) throw forbidden('Card authorisations can only be simulated in simulation mode', 'NOT_SIMULATION');
  if (!Number.isSafeInteger(input.amount) || input.amount <= 0) throw unprocessable('Enter an amount greater than zero', 'BAD_AMOUNT');
  return withTx(async (tx) => {
    const card = await one<any>(tx, `${SELECT} WHERE c.id = $1 FOR UPDATE OF c`, [input.cardId]);
    if (!card) throw notFound('Card not found');
    const decline = async (reason: string) => {
      await query(tx, `INSERT INTO card_transactions (card_id, account_id, kind, amount, currency, merchant, status, decline_reason) VALUES ($1,$2,$3,$4,$5,$6,'DECLINED',$7)`, [card.id, card.account_id, input.kind, input.amount, card.currency, input.merchant, reason]);
      return { approved: false as const, reason };
    };
    if (card.status !== 'ACTIVE') return decline(`Card is ${card.status.toLowerCase()}`);
    if (input.kind === 'ONLINE' && card.limits?.onlineEnabled === false) return decline('Online payments are switched off for this card');
    const today = await getBusinessDate(tx);
    const cap = input.kind === 'ATM' ? card.limits?.dailyAtm : card.limits?.dailyPurchase;
    if (cap) {
      const used = await one<{ n: string }>(tx, `SELECT COALESCE(SUM(amount),0) AS n FROM card_transactions WHERE card_id = $1 AND status = 'APPROVED' AND ($2 = 'ATM') = (kind = 'ATM') AND created_at::date = $3::date`, [card.id, input.kind, today]);
      if (Number(used!.n) + input.amount > cap) return decline('Daily card limit would be exceeded');
    }
    const acc = (await lockAccounts(tx, [card.account_id])).get(card.account_id)!;
    if (acc.status !== 'ACTIVE') return decline('Account is not active');
    if (acc.available < input.amount) return decline('Insufficient funds');
    await ensureSettlementFunds(tx, acc.currency, input.amount, actor?.userId);
    const posted = await postEntry(tx, {
      entryType: 'CARD_PURCHASE', description: `${input.kind === 'ATM' ? 'ATM withdrawal' : 'Card payment'} - ${input.merchant}`, currency: acc.currency, refPrefix: 'TXN', createdBy: actor?.userId ?? null, sourceType: 'CARD', sourceId: card.id,
      lines: [debit(acc.ledgerAccountId, input.amount), credit(await sys(tx, '1010', acc.currency), input.amount)], metadata: { merchant: input.merchant, cardLast4: card.last4, kind: input.kind },
    });
    await query(tx, `INSERT INTO card_transactions (card_id, account_id, kind, amount, currency, merchant, status, journal_entry_id) VALUES ($1,$2,$3,$4,$5,$6,'APPROVED',$7)`, [card.id, card.account_id, input.kind, input.amount, acc.currency, input.merchant, posted.id]);
    // The card scheme settles with the partner bank, which shows up on the bank statement for reconciliation.
    await query(tx, `INSERT INTO channel_statement_lines (channel, currency, value_date, direction, amount, reference, description, is_simulated) VALUES ('CARD_SETTLEMENT',$1,$2,'DEBIT',$3,$4,$5,TRUE)`, [acc.currency, today, input.amount, posted.reference, `Card settlement: ${input.merchant}`]);
    const customer = await one<any>(tx, 'SELECT user_id FROM customers WHERE id = $1', [card.customer_id]);
    await notify(tx, { userId: customer.user_id, category: 'CARD', title: 'Card transaction', body: `${input.amount / 100} ${acc.currency} at ${input.merchant} on card ending ${card.last4}.`, sms: true });
    await screenTransaction(tx, { kind: 'CARD', customerId: card.customer_id, accountId: card.account_id, amount: input.amount, currency: acc.currency, journalEntryId: posted.id });
    return { approved: true as const, reference: posted.reference };
  });
}
