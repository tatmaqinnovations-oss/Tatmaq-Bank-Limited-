import { Db, one, pool, query, withTx } from '../db/pool';
import { Currency } from '../lib/money';
import { badRequest, forbidden, notFound } from '../lib/errors';
import { Actor, RequestCtx } from '../types';
import { audit } from './audit';
import { accountSnapshot } from './ledger';
import { interestSummary } from './interest';
import { isSimulation } from './settings';
import { renderReceipt, renderStatement, StatementData } from './pdf';
import { readDocumentUnchecked, storeDocument } from './documents';

export interface StatementRow { date: string; reference: string; description: string; debit: number; credit: number; balance: number; kind: string }

/** Opening balance, every movement in the period (fees split out as their own line) and the closing balance, straight from the ledger. */
export async function buildStatement(db: Db, accountId: number, from: string, to: string) {
  if (from > to) throw badRequest('The start date must be before the end date', 'BAD_PERIOD');
  const snap = await accountSnapshot(db, accountId);
  const opening = await one<{ n: string }>(
    db,
    `SELECT COALESCE(SUM(l.credit - l.debit), 0) AS n FROM ledger_lines l JOIN journal_entries je ON je.id = l.entry_id WHERE l.ledger_account_id = $1 AND je.business_date < $2`,
    [snap.ledgerAccountId, from],
  );
  const lines = await query<any>(
    db,
    `SELECT l.id, l.debit, l.credit, je.reference, je.entry_type, je.description, je.business_date, je.metadata
       FROM ledger_lines l JOIN journal_entries je ON je.id = l.entry_id
      WHERE l.ledger_account_id = $1 AND je.business_date BETWEEN $2 AND $3 ORDER BY l.id`,
    [snap.ledgerAccountId, from, to],
  );
  let balance = Number(opening!.n);
  const rows: StatementRow[] = [];
  const totals = { deposits: 0, withdrawals: 0, interest: 0, charges: 0 };
  const byKind = new Map<string, { moneyIn: number; moneyOut: number }>();
  const tally = (kind: string, moneyIn: number, moneyOut: number) => {
    const e = byKind.get(kind) ?? { moneyIn: 0, moneyOut: 0 };
    e.moneyIn += moneyIn;
    e.moneyOut += moneyOut;
    byKind.set(kind, e);
  };
  for (const l of lines) {
    const fee = l.debit > 0 ? Number(l.metadata?.fee ?? 0) + Number(l.metadata?.levy ?? 0) : 0;
    const isFeeEntry = ['ACCOUNT_FEE', 'CARD_FEE', 'LOAN_FEE'].includes(l.entry_type);
    const main = l.debit - fee;
    if (l.credit > 0) {
      balance += l.credit;
      rows.push({ date: l.business_date, reference: l.reference, description: l.description, debit: 0, credit: l.credit, balance, kind: l.entry_type });
      tally(l.entry_type, l.credit, 0);
      if (l.entry_type === 'INTEREST_PAYMENT') totals.interest += l.credit;
      else totals.deposits += l.credit;
    } else if (isFeeEntry) {
      balance -= l.debit;
      rows.push({ date: l.business_date, reference: l.reference, description: l.description, debit: l.debit, credit: 0, balance, kind: l.entry_type });
      tally('CHARGES', 0, l.debit);
      totals.charges += l.debit;
    } else {
      balance -= main;
      rows.push({ date: l.business_date, reference: l.reference, description: l.description, debit: main, credit: 0, balance, kind: l.entry_type });
      tally(l.entry_type, 0, main);
      totals.withdrawals += main;
      if (fee > 0) {
        balance -= fee;
        rows.push({ date: l.business_date, reference: l.reference, description: 'Charges on the transaction above', debit: fee, credit: 0, balance, kind: 'FEE' });
        tally('CHARGES', 0, fee);
        totals.charges += fee;
      }
    }
  }
  const breakdown = [...byKind].map(([kind, v]) => ({ kind, moneyIn: v.moneyIn, moneyOut: v.moneyOut }));
  return { snap, openingBalance: Number(opening!.n), closingBalance: balance, rows, totals, breakdown };
}

export async function statementForActor(accountId: number, from: string, to: string, actor: Actor, ctx: RequestCtx) {
  const meta = await one<any>(
    pool,
    `SELECT a.customer_id, a.account_number, a.currency, p.name AS product_name, c.full_name, c.customer_number
       FROM accounts a JOIN customers c ON c.id = a.customer_id LEFT JOIN savings_products p ON p.id = a.product_id WHERE a.id = $1`,
    [accountId],
  );
  if (!meta) throw notFound('Account not found');
  if (actor.kind === 'CUSTOMER' ? meta.customer_id !== actor.customerId : !(actor.permissions.has('*') || actor.permissions.has('accounts.view') || actor.permissions.has('reports.view'))) {
    throw forbidden('You cannot open that statement');
  }
  const data = await buildStatement(pool, accountId, from, to);
  const generatedAt = new Date();
  const reference = `STM-${meta.account_number}-${from.replace(/-/g, '')}-${to.replace(/-/g, '')}-${generatedAt.getTime().toString(36).toUpperCase()}`;
  const accrued = ['SAVINGS', 'FIXED_TERM'].includes(data.snap.category) ? (await interestSummary(pool, accountId)).accrued : undefined;
  const pdfData: StatementData = {
    reference, customerName: meta.full_name, customerNumber: meta.customer_number, accountNumber: meta.account_number, productName: meta.product_name ?? `${data.snap.category} account`,
    currency: meta.currency as Currency, periodFrom: from, periodTo: to, openingBalance: data.openingBalance, closingBalance: data.closingBalance, totals: data.totals,
    rows: data.rows, simulated: await isSimulation(pool), generatedAt, accruedInterest: accrued,
  };
  await withTx((tx) => audit(tx, { actor, ctx, action: 'STATEMENT_GENERATED', entityType: 'account', entityId: accountId, summary: `Statement ${reference} generated for ${meta.account_number} (${from} to ${to})` }));
  return { reference, accountNumber: meta.account_number, data: pdfData };
}

export const statementPdf = async (accountId: number, from: string, to: string, actor: Actor, ctx: RequestCtx) => {
  const s = await statementForActor(accountId, from, to, actor, ctx);
  return { filename: `${s.reference}.pdf`, buffer: await renderStatement(s.data) };
};

export async function statementCsv(accountId: number, from: string, to: string, actor: Actor, ctx: RequestCtx) {
  const s = await statementForActor(accountId, from, to, actor, ctx);
  const esc = (v: unknown) => `"${String(v).replace(/"/g, '""')}"`;
  const lines = [
    ['Date', 'Reference', 'Description', 'Money out', 'Money in', 'Balance'].join(','),
    ['', '', 'Opening balance', '', '', (s.data.openingBalance / 100).toFixed(2)].map(esc).join(','),
    ...s.data.rows.map((r) => [r.date, r.reference, r.description, r.debit ? (r.debit / 100).toFixed(2) : '', r.credit ? (r.credit / 100).toFixed(2) : '', (r.balance / 100).toFixed(2)].map(esc).join(',')),
    ['', '', 'Closing balance', '', '', (s.data.closingBalance / 100).toFixed(2)].map(esc).join(','),
  ];
  return { filename: `${s.reference}.csv`, text: lines.join('\n') };
}

// ----------------------------------------------------------------------------- receipts

type ReceiptKind = 'deposit' | 'withdrawal' | 'transfer' | 'repayment';

/** The acknowledgements recorded when cash is handed over, as receipt rows: the customer's typed name and the officer's PIN confirmation. */
export function acknowledgementRows(w: { customer_ack?: any; officer_ack?: any }): Array<[string, string]> {
  const when = (v: string) => new Date(v).toLocaleString('en-GB', { timeZone: 'Africa/Harare', dateStyle: 'medium', timeStyle: 'short' });
  const rows: Array<[string, string]> = [];
  if (w.customer_ack) rows.push(['Customer acknowledgement', `${w.customer_ack.typedName} confirmed receipt of the cash on ${when(w.customer_ack.at)}`]);
  if (w.officer_ack) rows.push(['Officer acknowledgement', `${w.officer_ack.officer} handed over the cash and confirmed with their PIN on ${when(w.officer_ack.at)}`]);
  return rows;
}

const mask = (v: unknown) => {
  const s = String(v ?? '');
  return s.length > 4 ? `${'*'.repeat(s.length - 4)}${s.slice(-4)}` : s;
};

/** Receipts are generated once, stored encrypted and never regenerated, so a reference always shows the same record. */
export async function receiptPdf(kind: ReceiptKind, id: number, actor: Actor, ctx: RequestCtx) {
  const permFor = { deposit: 'deposits.view', withdrawal: 'withdrawals.view', transfer: 'transfers.view', repayment: 'loans.view' }[kind];
  let allowed = actor.kind === 'STAFF' && (actor.permissions.has('*') || actor.permissions.has(permFor));
  let ownerId: number;
  let data: Parameters<typeof renderReceipt>[0];

  if (kind === 'deposit') {
    const d = await one<any>(pool, `SELECT d.*, a.account_number, c.full_name, c.id AS cid, o.full_name AS officer FROM deposits d JOIN accounts a ON a.id = d.account_id JOIN customers c ON c.id = d.customer_id LEFT JOIN employees o ON o.user_id = d.receiving_officer_id WHERE d.id = $1`, [id]);
    if (!d) throw notFound('Deposit not found');
    if (d.status !== 'POSTED') throw badRequest('A receipt is issued once the deposit is verified and credited', 'NOT_POSTED');
    ownerId = d.cid;
    allowed = allowed || (actor.kind === 'CUSTOMER' && actor.customerId === d.cid);
    data = {
      kindLabel: 'Deposit receipt', reference: d.reference, customerName: d.full_name, accountNumber: d.account_number, amount: d.amount, currency: d.currency, date: d.posted_at ?? d.submitted_at,
      status: 'Verified and credited', simulated: d.is_simulated,
      rows: [['Payment method', d.channel.replace('_', ' ')], ['Channel reference', d.channel_reference ?? '-'], ['Paid in by', d.payer_name ?? d.full_name], ['Receiving officer', d.officer ?? 'Not applicable (digital channel)'], ['Verification', d.channel_confirmed ? 'Confirmed by payment channel' : 'Verified by Tatmaq staff']],
    };
  } else if (kind === 'withdrawal') {
    const w = await one<any>(pool, `SELECT w.*, a.account_number, c.full_name, c.id AS cid, o.full_name AS officer FROM withdrawals w JOIN accounts a ON a.id = w.account_id JOIN customers c ON c.id = w.customer_id LEFT JOIN employees o ON o.user_id = w.processed_by WHERE w.id = $1`, [id]);
    if (!w) throw notFound('Withdrawal not found');
    if (w.status !== 'PAID') throw badRequest('A receipt is issued once the withdrawal has been paid', 'NOT_PAID');
    ownerId = w.cid;
    allowed = allowed || (actor.kind === 'CUSTOMER' && actor.customerId === w.cid);
    const dest = w.destination?.number ? `${w.destination.provider} ${mask(w.destination.number)}` : w.destination?.accountNumber ? `${w.destination.bankName} ${mask(w.destination.accountNumber)}` : 'Collected at the Tatmaq office';
    const acks = acknowledgementRows(w);
    data = {
      kindLabel: 'Withdrawal receipt', reference: w.reference, customerName: w.full_name, accountNumber: w.account_number, amount: w.amount, currency: w.currency, date: w.paid_at ?? w.requested_at,
      status: 'Paid', simulated: w.is_simulated,
      rows: [['Method', w.method.replace('_', ' ')], ['Paid to', dest], ['Fee', `${(w.fee_amount / 100).toFixed(2)} ${w.currency}`], ['Authorised with', w.authorised_with], ['Paying officer', w.officer ?? 'Not applicable (digital channel)'], ...acks, ['Channel reference', w.channel_reference ?? '-']],
    };
  } else if (kind === 'transfer') {
    const t = await one<any>(pool, `SELECT t.*, fa.account_number AS from_no, fc.full_name AS from_name, fc.id AS fcid, ta.account_number AS to_no, tc.full_name AS to_name, tc.id AS tcid FROM transfers t JOIN accounts fa ON fa.id = t.from_account_id JOIN customers fc ON fc.id = fa.customer_id JOIN accounts ta ON ta.id = t.to_account_id JOIN customers tc ON tc.id = ta.customer_id WHERE t.id = $1`, [id]);
    if (!t) throw notFound('Transfer not found');
    ownerId = t.fcid;
    // Both the sender and the recipient may keep the confirmation.
    allowed = allowed || (actor.kind === 'CUSTOMER' && (actor.customerId === t.fcid || actor.customerId === t.tcid));
    const card = t.channel === 'QR_CARD';
    data = {
      kindLabel: card ? 'Card payment confirmation' : 'Transfer confirmation', reference: t.reference, customerName: t.from_name, accountNumber: t.from_no, amount: t.amount, currency: t.currency, date: t.created_at, status: 'Completed', simulated: t.is_simulated,
      rows: card
        ? [['Paid to', `${t.to_name} (${t.to_no})`], ['Note', t.narrative ?? '-'], ['Merchant charge (paid by the merchant)', `${(t.fee_amount / 100).toFixed(2)} ${t.currency}`], ['Transfer tax (paid by the cardholder)', `${(t.levy_amount / 100).toFixed(2)} ${t.currency}`], ['Authorised with', t.authorised_with]]
        : [['Sent to', `${t.to_name} (${t.to_no})`], ['Narrative', t.narrative ?? '-'], ['Fee', `${(t.fee_amount / 100).toFixed(2)} ${t.currency}`], ['Levy (tax)', `${(t.levy_amount / 100).toFixed(2)} ${t.currency}`], ['Authorised with', t.authorised_with]],
    };
  } else {
    const r = await one<any>(pool, `SELECT r.*, l.reference AS loan_ref, l.currency, l.principal_outstanding, l.customer_id, c.full_name, a.account_number, l.is_simulated FROM loan_repayments r JOIN loans l ON l.id = r.loan_id JOIN customers c ON c.id = l.customer_id JOIN accounts a ON a.id = l.account_id WHERE r.id = $1`, [id]);
    if (!r) throw notFound('Repayment not found');
    ownerId = r.customer_id;
    allowed = allowed || (actor.kind === 'CUSTOMER' && actor.customerId === r.customer_id);
    data = {
      kindLabel: 'Loan repayment receipt', reference: r.reference, customerName: r.full_name, accountNumber: r.account_number, amount: r.amount, currency: r.currency, date: r.paid_at, status: 'Received', simulated: r.is_simulated,
      rows: [['Loan', r.loan_ref], ['Applied to principal', `${(r.principal_part / 100).toFixed(2)} ${r.currency}`], ['Applied to interest', `${(r.interest_part / 100).toFixed(2)} ${r.currency}`], ['Type', r.type.replace('_', ' ')], ['Principal still outstanding', `${(r.principal_outstanding / 100).toFixed(2)} ${r.currency}`]],
    };
  }
  if (!allowed) throw forbidden('You cannot open that receipt');
  const existing = await one<{ id: number }>(pool, `SELECT id FROM documents WHERE kind = 'RECEIPT' AND related_type = $1 AND related_id = $2`, [`receipt_${kind}`, id]);
  if (existing) {
    const stored = await readDocumentUnchecked(existing.id);
    return { filename: stored.filename, buffer: stored.data };
  }
  const pdf = await renderReceipt(data);
  await withTx(async (tx) => {
    await storeDocument(tx, { kind: 'RECEIPT', customerId: ownerId, relatedType: `receipt_${kind}`, relatedId: id, filename: `${data.reference}.pdf`, data: pdf, uploadedBy: actor.userId, generated: true });
    await audit(tx, { actor, ctx, action: 'RECEIPT_ISSUED', entityType: kind, entityId: id, summary: `${data.kindLabel} ${data.reference} issued to ${actor.label}` });
  });
  return { filename: `${data.reference}.pdf`, buffer: pdf };
}

/** The six figures every customer should be able to see for a period, plus what they are made of. Same numbers as the statement. */
export async function accountPeriodSummary(db: Db, accountId: number, from: string, to: string) {
  const s = await buildStatement(db, accountId, from, to);
  const accrued = ['SAVINGS', 'FIXED_TERM'].includes(s.snap.category) ? (await interestSummary(db, accountId)).accrued : null;
  return {
    accountId, currency: s.snap.currency as Currency, from, to, openingBalance: s.openingBalance, closingBalance: s.closingBalance,
    deposits: s.totals.deposits, withdrawals: s.totals.withdrawals, interestEarned: s.totals.interest, charges: s.totals.charges, breakdown: s.breakdown, interestAccruedNotPaid: accrued,
  };
}
