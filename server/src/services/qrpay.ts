import { Db, one, pool, query, withTx } from '../db/pool';
import { AppError, forbidden, notFound, unprocessable } from '../lib/errors';
import { parseCardCode } from '../lib/cardcode';
import { Currency, formatMinor } from '../lib/money';
import { nextRef } from '../lib/ids';
import { Actor, RequestCtx } from '../types';
import { audit } from './audit';
import { assertUsable, assertOwnsAccount } from './accounts';
import { verifyTxnPin } from './auth';
import { screenTransaction } from './compliance';
import { credit, debit, lockAccounts, postEntry, accountSnapshot, PostingLine } from './ledger';
import { sys } from './chart';
import { currentLegal, termsHash } from './legalDocs';
import { computeCharges } from './fees';
import { assertBalanceCap, assertWithinLimits, getLimitPolicy, limitTierFor } from './limits';
import { notify } from './notifications';
import { assertMoneyOpen, getBusinessDate, getMode, getSetting, isSimulation, setSetting } from './settings';

/**
 * Tatmaq QR card payments.
 *
 * A card is identified by its public code (printed on it and held in its QR). The cardholder's own Tatmaq PIN authorises each payment, so a
 * photographed or copied QR is useless on its own, and the PIN lock after wrong attempts protects the card. A payment is a transfer from the
 * cardholder to a merchant: a customer whom a Super Administrator has allowed to accept card payments. It posts to the ledger like any other
 * transfer, counts toward the same limits, and is screened like any other transfer.
 *
 * Because the PIN is typed on the merchant's device, payments are kept small: each one stays below the amount at which a transfer would need
 * a one-time code, and a daily cap applies to every card. Larger payments belong in the app.
 *
 * The whole facility is off until a Super Administrator switches it on, confirming it is permitted under Tatmaq's licence.
 */

const SELECT_CARD = `SELECT c.*, a.account_number, a.currency, a.status AS account_status, cu.full_name, cu.user_id, cu.status AS customer_status, cu.kyc_tier, cu.type AS customer_type
                       FROM cards c JOIN accounts a ON a.id = c.account_id JOIN customers cu ON cu.id = c.customer_id`;

/** First name and the initial of the last, enough for a shopkeeper to say hello and not enough to identify anyone to a stranger. */
export const maskName = (full: string) => {
  const parts = String(full).trim().split(/\s+/);
  return parts.length < 2 ? parts[0]! : `${parts[0]} ${parts[parts.length - 1]![0]!.toUpperCase()}.`;
};

/** QR payments run when the installation is in the demo, or in live operation after a Super Administrator has switched them on. */
export async function cardPaymentsEnabled(db: Db): Promise<boolean> {
  return (await isSimulation(db)) || (await getSetting(db, 'cardpay.enabled'));
}

/** True when a payment could go through right now: the switch is on and customer money is open. */
export async function cardPaymentsOpen(db: Db): Promise<boolean> {
  const mode = await getMode(db);
  return mode !== 'SETUP' && mode !== 'UNINITIALISED' && (await cardPaymentsEnabled(db));
}

async function assertCardPaymentsOpen(db: Db) {
  await assertMoneyOpen(db);
  if (!(await cardPaymentsEnabled(db))) throw new AppError(403, 'CARD_PAYMENTS_OFF', 'QR card payments have not been switched on yet.');
}

async function assertMerchant(db: Db, actor: Actor) {
  if (!actor.customerId) throw forbidden('Only customers can accept card payments', 'NOT_A_MERCHANT');
  const c = await one<any>(db, 'SELECT * FROM customers WHERE id = $1', [actor.customerId]);
  if (!c?.merchant_enabled || c.status !== 'ACTIVE') throw forbidden('Your account is not set up to accept card payments. Please ask Tatmaq.', 'NOT_A_MERCHANT');
  // The Reserve Bank's guidelines: a merchant takes part only after acknowledging the terms, never automatically.
  if (!c.merchant_terms_accepted_at) throw forbidden('Please read and confirm the merchant terms in the app before you take a payment.', 'MERCHANT_TERMS_NEEDED');
  return c;
}

/** A card works through the end of the month printed on it. */
const unexpired = (c: { expiry_month: number | null; expiry_year: number | null }) =>
  c.expiry_month != null && c.expiry_year != null && Date.UTC(c.expiry_year, c.expiry_month, 1) > Date.now();

const usable = (c: any) => c.status === 'ACTIVE' && c.customer_status === 'ACTIVE' && unexpired(c) && c.account_status === 'ACTIVE';

/**
 * The most a QR payment can be, and the daily cap a card has until its owner sets one. A payment must stay below the amount at which a
 * transfer would need a one-time code, since the merchant's device cannot collect one.
 */
export async function qrLimitsFor(db: Db, customer: { kyc_tier: string; type: string }, currency: Currency) {
  const policy = await getLimitPolicy(db, limitTierFor(customer), currency);
  return { perPayment: Math.max(0, Math.min(policy.perTxn, policy.otpThreshold - 1)), dailyDefault: Math.min(policy.dailyTransfer, policy.otpThreshold * 2) };
}

/** Adds the QR limits to a customer's own cards, so the app can say what each card can do. */
export async function withQrLimits<T extends { currency: Currency }>(db: Db, customerId: number, cards: T[]) {
  const customer = await one<any>(db, 'SELECT kyc_tier, type FROM customers WHERE id = $1', [customerId]);
  const out = [];
  for (const c of cards) out.push({ ...c, qrLimits: customer ? await qrLimitsFor(db, customer, c.currency) : null });
  return out;
}

// ---------------------------------------------------------------------------------------------- the merchant's side

/** Checks a scanned or typed code before the amount and PIN are asked for. Says as little as it can to someone holding a code. */
/** What a card payment of `amount` costs each side: the merchant's charge comes out of what they receive, and any transfer tax is added to what the cardholder pays. */
export async function paymentQuote(db: Db, currency: Currency, amount: number) {
  const charges = await computeCharges(db, { kind: 'QR_PAYMENT', currency, amount });
  const fee = charges.fees;
  const levy = charges.levies;
  return { amount, fee, levy, total: amount + levy, net: amount - fee, charges };
}

export async function lookupCard(codeInput: string, actor: Actor, amount?: number) {
  await assertCardPaymentsOpen(pool);
  await assertMerchant(pool, actor);
  const generic = notFound('That card was not recognised or cannot be used.', 'CARD_NOT_USABLE');
  const code = parseCardCode(codeInput);
  if (!code) throw generic;
  const c = await one<any>(pool, `${SELECT_CARD} WHERE c.public_code = $1`, [code]);
  if (!c || !usable(c)) throw generic;
  const q = amount && Number.isSafeInteger(amount) && amount > 0 ? await paymentQuote(pool, c.currency, amount) : null;
  return { code, holder: maskName(c.full_name), currency: c.currency as Currency, last4: c.last4 as string, quote: q ? { amount: q.amount, fee: q.fee, levy: q.levy, total: q.total, net: q.net } : null };
}

export interface PaymentInput { code: string; amount: number; reference?: string; receivingAccountId?: number; pin: string }
export type PaymentResult =
  | { approved: true; reference: string; amount: number; fee: number; levy: number; net: number; total: number; currency: Currency; holder: string; at: string; merchantName: string }
  | { approved: false; reason: string };

async function recordDecline(db: Db, card: any, merchant: any, amount: number, reason: string) {
  await query(
    db,
    `INSERT INTO card_transactions (card_id, account_id, kind, amount, currency, merchant, status, decline_reason, is_simulated, acceptor_customer_id)
     VALUES ($1,$2,'PURCHASE',$3,$4,$5,'DECLINED',$6,$7,$8)`,
    [card.id, card.account_id, amount, card.currency, merchant.full_name, reason, await isSimulation(db), merchant.id],
  );
}

/** Takes a payment from a QR card into the merchant's account. A decline is an answer, not an error: it is recorded and returned. */
export async function acceptPayment(input: PaymentInput, actor: Actor, ctx: RequestCtx): Promise<PaymentResult> {
  await assertCardPaymentsOpen(pool);
  const merchant = await assertMerchant(pool, actor);
  if (!Number.isSafeInteger(input.amount) || input.amount <= 0) throw unprocessable('Enter an amount greater than zero', 'BAD_AMOUNT');
  const code = parseCardCode(input.code);
  if (!code) throw unprocessable('That is not a Tatmaq card code', 'BAD_CARD_CODE');
  const card = await one<any>(pool, `${SELECT_CARD} WHERE c.public_code = $1`, [code]);
  if (!card) throw notFound('That card was not recognised or cannot be used.', 'CARD_NOT_USABLE');

  // A decline is recorded on the connection that is making the decision: inside the transaction below, that must be the transaction's own,
  // because it holds a lock on the card that any other connection would wait for.
  const declineOn = (db: Db) => async (reason: string): Promise<PaymentResult> => { await recordDecline(db, card, merchant, input.amount, reason); return { approved: false, reason }; };
  const decline = declineOn(pool);
  if (!usable(card)) return decline('This card cannot be used');
  if (card.customer_id === merchant.id) return decline('A card cannot pay its own account holder');

  // The merchant's receiving account: the one named, or their main account in the card's currency.
  let receivingId = input.receivingAccountId;
  if (receivingId) await assertOwnsAccount(pool, merchant.id, receivingId);
  else {
    const main = await one<{ id: number }>(pool, `SELECT id FROM accounts WHERE customer_id = $1 AND currency = $2 AND status = 'ACTIVE' AND category <> 'FIXED_TERM' ORDER BY (category = 'CURRENT') DESC, id LIMIT 1`, [merchant.id, card.currency]);
    if (!main) return decline(`The merchant has no ${card.currency} account to receive this payment`);
    receivingId = main.id;
  }
  const receiving = await accountSnapshot(pool, receivingId);
  if (receiving.currency !== card.currency) return decline(`This card pays in ${card.currency}, but that account is in ${receiving.currency}`);
  if (receiving.category === 'FIXED_TERM') return decline('The merchant cannot receive into that account');
  assertUsable(receiving, 'CREDIT');

  // The PIN is checked before anything about the cardholder's money is revealed or decided.
  try {
    await verifyTxnPin(card.user_id, input.pin);
  } catch (e: any) {
    if (e instanceof AppError && (e.code === 'BAD_PIN' || e.status === 429)) await recordDecline(pool, card, merchant, input.amount, e.status === 429 ? 'PIN locked' : 'Wrong PIN');
    throw e;
  }

  const quote = await paymentQuote(pool, card.currency, input.amount);
  const limits = await qrLimitsFor(pool, { kyc_tier: card.kyc_tier, type: card.customer_type }, card.currency);
  if (input.amount > limits.perPayment) return decline(`Over the ${formatMinor(limits.perPayment, card.currency)} limit for a QR payment`);

  return withTx(async (tx): Promise<PaymentResult> => {
    const decline = declineOn(tx);
    const fresh = await one<any>(tx, `${SELECT_CARD} WHERE c.id = $1 FOR UPDATE OF c`, [card.id]);
    if (!usable(fresh)) return decline('This card cannot be used');
    const today = await getBusinessDate(tx);
    const cap: number = fresh.limits?.dailyPurchase ?? limits.dailyDefault;
    const used = await one<{ n: string }>(tx, `SELECT COALESCE(SUM(amount), 0) AS n FROM transfers WHERE card_id = $1 AND channel = 'QR_CARD' AND status = 'POSTED' AND business_date = $2`, [fresh.id, today]);
    if (Number(used!.n) + input.amount > cap) return decline('Over the daily limit for this card');
    try {
      await assertWithinLimits(tx, { customerId: fresh.customer_id, tier: limitTierFor({ kyc_tier: fresh.kyc_tier, type: fresh.customer_type }), currency: fresh.currency, kind: 'TRANSFER', amount: input.amount });
    } catch (e: any) {
      if (e instanceof AppError && e.code === 'LIMIT_EXCEEDED') {
        await notify(tx, { userId: fresh.user_id, category: 'CARD', title: 'Card payment declined', body: e.message, data: { cardId: fresh.id } });
        return decline('Over a limit on the cardholder’s account');
      }
      throw e;
    }
    const locked = await lockAccounts(tx, [fresh.account_id, receiving.id]);
    const from = locked.get(fresh.account_id)!;
    const to = locked.get(receiving.id)!;
    if (from.status !== 'ACTIVE' || from.category === 'FIXED_TERM') return decline('The cardholder’s account cannot pay');
    if (from.available < quote.total) return decline('Insufficient funds');
    try {
      assertBalanceCap(await getLimitPolicy(tx, limitTierFor(merchant), to.currency), to.ledger, quote.net, 'recipient');
    } catch {
      return decline('The merchant’s account is at its balance limit');
    }

    const reference = await nextRef(tx, 'TRF');
    // The cardholder pays the amount plus any transfer tax; the merchant receives the amount less Tatmaq's charge; the charge is income and the tax is held for ZIMRA.
    const lines: PostingLine[] = [debit(from.ledgerAccountId, quote.total, `Card payment ${reference}`), credit(to.ledgerAccountId, quote.net, `Card payment ${reference}`)];
    for (const c of quote.charges.lines) lines.push(credit(await sys(tx, c.ledgerCode, from.currency), c.amount, c.name));
    const less = quote.fee > 0 ? ` (${formatMinor(input.amount, from.currency)} less ${formatMinor(quote.fee, from.currency)} merchant charge)` : '';
    const posted = await postEntry(tx, {
      entryType: 'CARD_PAYMENT', description: `QR card payment ${reference}: ${maskName(fresh.full_name)} to ${merchant.full_name}${less}`, currency: from.currency, refPrefix: 'TXN',
      createdBy: actor.userId, sourceType: 'TRANSFER', lines,
      metadata: { transferReference: reference, channel: 'QR_CARD', cardLast4: fresh.last4, narrative: input.reference ?? null, merchant: merchant.full_name, merchantFee: quote.fee, levy: quote.levy },
    });
    const sim = await isSimulation(tx);
    const t = await one<any>(
      tx,
      `INSERT INTO transfers (reference, from_account_id, to_account_id, amount, fee_amount, levy_amount, currency, narrative, journal_entry_id, initiated_by, authorised_with, is_simulated, business_date, channel, card_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'PIN',$11,$12,'QR_CARD',$13) RETURNING id`,
      [reference, from.id, to.id, input.amount, quote.fee, quote.levy, from.currency, input.reference ?? null, posted.id, actor.userId, sim, today, fresh.id],
    );
    await query(
      tx,
      `INSERT INTO card_transactions (card_id, account_id, kind, amount, currency, merchant, status, journal_entry_id, is_simulated, acceptor_customer_id, transfer_id)
       VALUES ($1,$2,'PURCHASE',$3,$4,$5,'APPROVED',$6,$7,$8,$9)`,
      [fresh.id, fresh.account_id, input.amount, from.currency, merchant.full_name, posted.id, sim, merchant.id, t.id],
    );
    await audit(tx, { actor, ctx, action: 'CARD_PAYMENT_POSTED', entityType: 'transfer', entityId: t.id, summary: `QR card payment ${reference}: ${formatMinor(input.amount, from.currency)} from card ${fresh.reference} to ${merchant.full_name}` });
    await notify(tx, { userId: fresh.user_id, category: 'CARD', title: 'Card payment', body: `${formatMinor(input.amount, from.currency)} paid to ${merchant.full_name} with your card ending ${fresh.last4}${quote.levy > 0 ? `, plus ${formatMinor(quote.levy, from.currency)} transfer tax` : ''}. Reference ${reference}. Not you? Freeze the card in the app.`, sms: true, data: { cardId: fresh.id, transferId: t.id } });
    await notify(tx, { userId: merchant.user_id, category: 'TRANSFER_IN', title: 'Card payment received', body: `${formatMinor(quote.net, to.currency)} received${quote.fee > 0 ? ` (${formatMinor(input.amount, to.currency)} less the ${formatMinor(quote.fee, to.currency)} merchant charge)` : ''}. Reference ${reference}. Paid by ${maskName(fresh.full_name)}${maskName(fresh.full_name).endsWith('.') ? '' : '.'}`, data: { transferId: t.id } });
    await screenTransaction(tx, { kind: 'CARD', customerId: fresh.customer_id, accountId: from.id, amount: input.amount, currency: from.currency, journalEntryId: posted.id });
    return { approved: true, reference, amount: input.amount, fee: quote.fee, levy: quote.levy, net: quote.net, total: quote.total, currency: from.currency as Currency, holder: maskName(fresh.full_name), at: new Date().toISOString(), merchantName: merchant.full_name as string };
  });
}

/** What the merchant's Accept page shows: whether they can take payments, today's takings and recent activity. */
export async function merchantOverview(actor: Actor) {
  if (!actor.customerId) return { merchant: false, termsAccepted: false, open: false, accounts: [], today: [], recent: [] };
  const c = await one<any>(pool, 'SELECT * FROM customers WHERE id = $1', [actor.customerId]);
  const merchant = !!c?.merchant_enabled && c.status === 'ACTIVE';
  const termsAccepted = merchant && !!c.merchant_terms_accepted_at;
  const open = termsAccepted && (await cardPaymentsOpen(pool));
  if (!merchant) return { merchant: false, termsAccepted: false, open: false, accounts: [], today: [], recent: [] };
  const today = await getBusinessDate(pool);
  const accounts = await query<any>(pool, `SELECT id, account_number, currency, category FROM accounts WHERE customer_id = $1 AND status = 'ACTIVE' AND category <> 'FIXED_TERM' ORDER BY id`, [c.id]);
  const takings = await query<any>(pool, `SELECT t.currency, count(*) AS n, COALESCE(SUM(t.amount), 0) AS total, COALESCE(SUM(t.fee_amount), 0) AS fees FROM transfers t JOIN accounts ta ON ta.id = t.to_account_id WHERE ta.customer_id = $1 AND t.channel = 'QR_CARD' AND t.status = 'POSTED' AND t.business_date = $2 GROUP BY t.currency`, [c.id, today]);
  const recent = await query<any>(
    pool,
    `SELECT ct.id, ct.amount, ct.currency, ct.status, ct.decline_reason, ct.created_at, cu.full_name AS holder, t.reference
       FROM card_transactions ct JOIN cards cd ON cd.id = ct.card_id JOIN customers cu ON cu.id = cd.customer_id LEFT JOIN transfers t ON t.id = ct.transfer_id
      WHERE ct.acceptor_customer_id = $1 ORDER BY ct.id DESC LIMIT 20`,
    [c.id],
  );
  return {
    merchant: true, termsAccepted, open,
    accounts: accounts.map((a) => ({ id: a.id, accountNumber: a.account_number, currency: a.currency, category: a.category })),
    today: takings.map((r) => ({ currency: r.currency as Currency, count: Number(r.n), total: Number(r.total), fees: Number(r.fees), net: Number(r.total) - Number(r.fees) })),
    recent: recent.map((r) => ({ id: r.id, amount: r.amount, currency: r.currency as Currency, status: r.status as string, reason: r.decline_reason as string | null, at: r.created_at, holder: maskName(r.holder), reference: r.reference as string | null })),
  };
}

// ---------------------------------------------------------------------------------------------- staff controls

/** Switches QR card payments on or off. Switching on is a statement by a Super Administrator, kept in the audit trail. */
export async function setCardPaymentsEnabled(enabled: boolean, confirmed: boolean, actor: Actor, ctx: RequestCtx) {
  if (enabled && !confirmed) throw unprocessable('Confirm that QR card payments are permitted under Tatmaq’s licence before switching them on.', 'CONFIRMATION_REQUIRED');
  // The Reserve Bank's retail payment guidelines: no one issues a retail payment instrument without its authorisation. Live installations must have it on record.
  const gate = await getSetting(pool, 'regulatory.gate');
  if (enabled && (await getMode(pool)) === 'PRODUCTION' && !gate.paymentAuthorisationReference?.trim()) {
    throw unprocessable('Record the Reserve Bank’s authorisation of the QR card as a payment instrument under Go live before switching card payments on.', 'AUTHORISATION_MISSING');
  }
  await withTx(async (tx) => {
    await setSetting(tx, 'cardpay.enabled', enabled, actor.userId);
    await audit(tx, {
      actor, ctx, action: enabled ? 'CARD_PAYMENTS_ENABLED' : 'CARD_PAYMENTS_DISABLED', entityType: 'settings', entityId: 'cardpay.enabled',
      summary: enabled ? `QR card payments switched on. The administrator confirmed they are permitted under Tatmaq’s licence and have been reviewed by counsel${gate.paymentAuthorisationReference ? `. Reserve Bank authorisation on record: ${gate.paymentAuthorisationReference}` : ''}.` : 'QR card payments switched off.',
    });
  });
}

export async function cardPaymentsStatus(db: Db) {
  const mode = await getMode(db);
  return { enabled: await getSetting(db, 'cardpay.enabled'), open: await cardPaymentsOpen(db), mode, simulation: mode === 'SIMULATION' };
}

/** Allows or stops a customer accepting QR card payments. */
export async function setMerchant(customerId: number, enabled: boolean, reason: string, actor: Actor, ctx: RequestCtx) {
  return withTx(async (tx) => {
    const c = await one<any>(tx, 'SELECT * FROM customers WHERE id = $1 FOR UPDATE', [customerId]);
    if (!c) throw notFound('Customer not found');
    if (enabled) {
      if (c.status !== 'ACTIVE') throw unprocessable('Only an active customer can accept card payments', 'CUSTOMER_NOT_ACTIVE');
      const acc = await one(tx, `SELECT 1 FROM accounts WHERE customer_id = $1 AND status = 'ACTIVE' AND category <> 'FIXED_TERM'`, [customerId]);
      if (!acc) throw unprocessable('The customer needs an active account to receive payments', 'NO_ACCOUNT');
    }
    // Each approval starts afresh: the merchant must acknowledge the terms again before taking a payment.
    await query(tx, `UPDATE customers SET merchant_enabled = $2, merchant_enabled_at = CASE WHEN $2 THEN now() ELSE NULL END, merchant_enabled_by = CASE WHEN $2 THEN $3::bigint ELSE NULL END,
                       merchant_terms_accepted_at = NULL, merchant_terms_version = NULL, merchant_terms_hash = NULL WHERE id = $1`, [customerId, enabled, actor.userId]);
    await audit(tx, { actor, ctx, action: enabled ? 'MERCHANT_ENABLED' : 'MERCHANT_DISABLED', entityType: 'customer', entityId: customerId, summary: `${c.full_name} ${enabled ? 'can now' : 'can no longer'} accept QR card payments: ${reason}` });
    await notify(tx, {
      userId: c.user_id, category: 'CARD', title: enabled ? 'You can accept card payments' : 'Card payments switched off',
      body: enabled ? 'Your account can now take Tatmaq QR card payments. Open Accept payments in the app.' : 'Your account can no longer take Tatmaq QR card payments.',
    });
  });
}

/** The merchant confirms the merchant terms with their PIN. The version and a hash of the exact text are kept. */
export async function acceptMerchantTerms(pin: string, actor: Actor, ctx: RequestCtx) {
  if (!actor.customerId) throw forbidden('Only customers can accept card payments', 'NOT_A_MERCHANT');
  const c = await one<any>(pool, 'SELECT * FROM customers WHERE id = $1', [actor.customerId]);
  if (!c?.merchant_enabled || c.status !== 'ACTIVE') throw forbidden('Your account is not set up to accept card payments. Please ask Tatmaq.', 'NOT_A_MERCHANT');
  await verifyTxnPin(c.user_id, pin);
  const terms = (await currentLegal(pool)).terms;
  const hash = termsHash(terms);
  await withTx(async (tx) => {
    await query(tx, 'UPDATE customers SET merchant_terms_accepted_at = now(), merchant_terms_version = $2, merchant_terms_hash = $3 WHERE id = $1', [c.id, terms.version, hash]);
    await audit(tx, { actor, ctx, action: 'MERCHANT_TERMS_ACCEPTED', entityType: 'customer', entityId: c.id, summary: `${c.full_name} confirmed the merchant terms (version ${terms.version})` });
  });
  return { accepted: true, version: terms.version };
}
