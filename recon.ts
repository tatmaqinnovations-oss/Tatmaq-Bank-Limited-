import { Db, Tx, one, query } from '../db/pool';
import { Currency } from '../lib/money';
import { conflict, forbidden, notFound, unprocessable } from '../lib/errors';
import { nextRef } from '../lib/ids';
import { Actor, RequestCtx } from '../types';
import { audit } from './audit';
import { sys } from './chart';
import { credit, debit, postEntry } from './ledger';
import { getBusinessDate } from './settings';
import { safeguardingPosition } from './safeguarding';
import { addDays } from '../lib/dates';

const lineView = (l: any) => ({
  id: l.id, channel: l.channel, currency: l.currency as Currency, valueDate: l.value_date, direction: l.direction as 'CREDIT' | 'DEBIT', amount: l.amount, reference: l.reference,
  description: l.description, status: l.status as string, matchedEntry: l.matched_reference ?? null, note: l.note, simulated: l.is_simulated,
});

export async function listStatementLines(db: Db, f: { currency: Currency; status?: string; limit?: number }) {
  const rows = await query<any>(
    db,
    `SELECT s.*, je.reference AS matched_reference FROM channel_statement_lines s LEFT JOIN journal_entries je ON je.id = s.matched_entry_id
      WHERE s.currency = $1 ${f.status ? 'AND s.status = $3' : ''} ORDER BY s.id DESC LIMIT $2`,
    f.status ? [f.currency, f.limit ?? 200, f.status] : [f.currency, f.limit ?? 200],
  );
  return rows.map(lineView);
}

/**
 * Tatmaq references quoted somewhere in a bank narrative, in canonical form. Customers and staff type them into payment references and
 * banks often drop the hyphens or add spaces: "DEP20261129000123" and "dep 20261129 000123" both mean DEP-20261129-000123.
 */
export function referencesIn(text: string): string[] {
  const found = new Set<string>();
  for (const m of text.toUpperCase().matchAll(/\b(DEP|WDR|TXN|CRD|BKC)[\s-]?(\d{8})[\s-]?(\d{6})\b/g)) found.add(`${m[1]}-${m[2]}-${m[3]}`);
  return [...found];
}

/** Matches the partner bank's statement lines to ledger postings by reference and amount. Anything left over is an exception to investigate. */
export async function autoMatch(tx: Tx, currency: Currency, actor: Actor, ctx: RequestCtx) {
  const cash = await sys(tx, '1010', currency);
  const lines = await query<any>(tx, `SELECT * FROM channel_statement_lines WHERE currency = $1 AND status = 'UNMATCHED' ORDER BY id`, [currency]);
  let matched = 0;
  for (const l of lines) {
    const hit = await one<{ id: number }>(
      tx,
      `SELECT je.id FROM journal_entries je JOIN ledger_lines ll ON ll.entry_id = je.id AND ll.ledger_account_id = $4
        WHERE je.currency = $1 AND je.entry_type IN ('DEPOSIT','WITHDRAWAL','CARD_PURCHASE')
          AND (je.reference = ANY($2::text[]) OR je.metadata->>'depositReference' = ANY($2::text[]) OR je.metadata->>'withdrawalReference' = ANY($2::text[]))
          AND ((ll.debit = $3 AND $5 = 'CREDIT') OR (ll.credit = $3 AND $5 = 'DEBIT'))
          AND NOT EXISTS (SELECT 1 FROM channel_statement_lines x WHERE x.matched_entry_id = je.id) LIMIT 1`,
      [currency, [l.reference, ...referencesIn(`${l.reference} ${l.description ?? ''}`)], l.amount, cash, l.direction],
    );
    if (hit) {
      await query(tx, `UPDATE channel_statement_lines SET status = 'MATCHED', matched_entry_id = $2, matched_by = $3, matched_at = now() WHERE id = $1`, [l.id, hit.id, actor.userId > 0 ? actor.userId : null]);
      matched++;
    }
  }
  if (lines.length) await audit(tx, { actor, ctx, action: 'RECON_AUTOMATCH', entityType: 'reconciliation', entityId: currency, summary: `Auto-matched ${matched} of ${lines.length} statement lines in ${currency}` });
  return { matched, remaining: lines.length - matched };
}

/** Deals with one unmatched line. Postings go through the normal ledger, so every adjustment is traceable. */
export async function resolveLine(
  tx: Tx,
  lineId: number,
  action: 'POST_BANK_CHARGE' | 'POST_UNALLOCATED_RECEIPT' | 'MARK_EXCEPTION',
  note: string,
  actor: Actor,
  ctx: RequestCtx,
) {
  const l = await one<any>(tx, 'SELECT * FROM channel_statement_lines WHERE id = $1 FOR UPDATE', [lineId]);
  if (!l) throw notFound('Statement line not found');
  if (l.status === 'MATCHED') throw conflict('This line is already matched', 'BAD_STATE');
  const currency: Currency = l.currency;
  const cash = await sys(tx, '1010', currency);
  let entryId: number | null = null;
  if (action === 'POST_BANK_CHARGE') {
    if (l.direction !== 'DEBIT') throw unprocessable('Only money leaving the bank can be posted as a bank charge', 'BAD_ACTION');
    const posted = await postEntry(tx, {
      entryType: 'BANK_CHARGE', description: `Partner bank charge: ${l.description ?? l.reference}`, currency, refPrefix: 'BKC', createdBy: actor.userId,
      lines: [debit(await sys(tx, '5360', currency), l.amount), credit(cash, l.amount)], metadata: { statementLine: l.id, note },
    });
    entryId = posted.id;
  } else if (action === 'POST_UNALLOCATED_RECEIPT') {
    if (l.direction !== 'CREDIT') throw unprocessable('Only money received can be held as an unallocated receipt', 'BAD_ACTION');
    const posted = await postEntry(tx, {
      entryType: 'UNALLOCATED_RECEIPT', description: `Unidentified receipt held in suspense: ${l.description ?? l.reference}`, currency, refPrefix: 'SUS', createdBy: actor.userId,
      lines: [debit(cash, l.amount), credit(await sys(tx, '2400', currency), l.amount)], metadata: { statementLine: l.id, note },
    });
    entryId = posted.id;
  }
  await query(tx, `UPDATE channel_statement_lines SET status = $2, matched_entry_id = $3, matched_by = $4, matched_at = now(), note = $5 WHERE id = $1`, [lineId, action === 'MARK_EXCEPTION' ? 'EXCEPTION' : 'MATCHED', entryId, actor.userId, note]);
  await audit(tx, { actor, ctx, action: `RECON_${action}`, entityType: 'statement_line', entityId: lineId, summary: `${action.replace(/_/g, ' ').toLowerCase()}: ${l.reference} (${l.amount / 100} ${currency}). ${note}` });
}

/** Simulation tool: the partner bank debits a fee that the ledger knows nothing about, so reconciliation has something to find. */
export async function injectStatementException(db: Db, input: { currency: Currency; direction: 'CREDIT' | 'DEBIT'; amount: number; description: string }, actor: Actor) {
  const valueDate = await getBusinessDate(db);
  const ref = await nextRef(db, 'BNK');
  await query(db, `INSERT INTO channel_statement_lines (channel, currency, value_date, direction, amount, reference, description, is_simulated) VALUES ('PARTNER_BANK',$1,$2,$3,$4,$5,$6,TRUE)`, [input.currency, valueDate, input.direction, input.amount, ref, input.description]);
  return { reference: ref, by: actor.label };
}

export async function createReconciliationRecord(tx: Tx, input: { currency: Currency; from: string; to: string; notes?: string }, actor: Actor, ctx: RequestCtx) {
  const cash = await sys(tx, '1010', input.currency);
  const ledger = await one<{ n: string }>(tx, `SELECT COALESCE(SUM(l.debit - l.credit),0) AS n FROM ledger_lines l JOIN journal_entries je ON je.id = l.entry_id WHERE l.ledger_account_id = $1 AND je.business_date <= $2`, [cash, input.to]);
  const stmt = await one<{ n: string }>(tx, `SELECT COALESCE(SUM(CASE WHEN direction = 'CREDIT' THEN amount ELSE -amount END),0) AS n FROM channel_statement_lines WHERE currency = $1 AND value_date <= $2`, [input.currency, input.to]);
  const open = await one<{ n: number }>(tx, `SELECT count(*) AS n FROM channel_statement_lines WHERE currency = $1 AND status <> 'MATCHED' AND value_date <= $2`, [input.currency, input.to]);
  const reference = await nextRef(tx, 'REC');
  const row = await one<{ id: number }>(
    tx,
    `INSERT INTO reconciliation_records (reference, currency, period_start, period_end, ledger_balance, statement_balance, difference, unmatched_lines, prepared_by, notes)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
    [reference, input.currency, input.from, input.to, Number(ledger!.n), Number(stmt!.n), Number(ledger!.n) - Number(stmt!.n), open!.n, actor.userId, input.notes ?? null],
  );
  await audit(tx, { actor, ctx, action: 'RECON_PREPARED', entityType: 'reconciliation', entityId: row!.id, summary: `${reference}: ledger ${Number(ledger!.n) / 100}, statement ${Number(stmt!.n) / 100}, ${open!.n} unmatched` });
  return { id: row!.id, reference };
}

export async function approveReconciliation(tx: Tx, id: number, actor: Actor, ctx: RequestCtx) {
  const r = await one<any>(tx, 'SELECT * FROM reconciliation_records WHERE id = $1 FOR UPDATE', [id]);
  if (!r) throw notFound('Reconciliation not found');
  if (r.status !== 'OPEN') throw conflict('Already approved', 'BAD_STATE');
  if (r.prepared_by === actor.userId) throw forbidden('A different person must approve a reconciliation you prepared', 'SELF_APPROVAL');
  if (r.difference !== 0 || r.unmatched_lines > 0) throw unprocessable('Resolve the difference and every unmatched line before approving', 'NOT_RECONCILED');
  await query(tx, `UPDATE reconciliation_records SET status = 'RECONCILED', approved_by = $2, approved_at = now() WHERE id = $1`, [id, actor.userId]);
  await audit(tx, { actor, ctx, action: 'RECON_APPROVED', entityType: 'reconciliation', entityId: id, summary: `${r.reference} reconciled and approved` });
}

export async function listReconciliations(db: Db) {
  const rows = await query<any>(db, `SELECT r.*, p.full_name AS preparer, a.full_name AS approver FROM reconciliation_records r LEFT JOIN employees p ON p.user_id = r.prepared_by LEFT JOIN employees a ON a.user_id = r.approved_by ORDER BY r.id DESC LIMIT 50`);
  return rows.map((r) => ({ id: r.id, reference: r.reference, currency: r.currency as Currency, from: r.period_start, to: r.period_end, ledgerBalance: r.ledger_balance, statementBalance: r.statement_balance, difference: r.difference, unmatched: r.unmatched_lines, status: r.status as string, preparer: r.preparer, approver: r.approver, createdAt: r.created_at }));
}

/**
 * Settlement monitoring. For each payment channel and day: what our ledger says was collected and paid out, what the partner's statement
 * says moved, and the difference. Also shows payouts still waiting, payouts that failed, and whether customer money is fully backed.
 */
export async function settlementReport(db: Db, currency: Currency, days = 14) {
  const to = await getBusinessDate(db);
  const from = addDays(to, -(days - 1));
  const collections = await query<any>(db, `SELECT channel, business_date AS day, count(*) AS n, COALESCE(SUM(amount),0)::bigint AS amount FROM deposits WHERE status = 'POSTED' AND currency = $1 AND business_date BETWEEN $2 AND $3 GROUP BY 1, 2`, [currency, from, to]);
  const payouts = await query<any>(db, `SELECT method AS channel, business_date AS day, count(*) AS n, COALESCE(SUM(amount),0)::bigint AS amount FROM withdrawals WHERE status = 'PAID' AND currency = $1 AND business_date BETWEEN $2 AND $3 GROUP BY 1, 2`, [currency, from, to]);
  const statement = await query<any>(
    db,
    `SELECT channel, value_date AS day, COALESCE(SUM(amount) FILTER (WHERE direction = 'CREDIT'),0)::bigint AS credits, COALESCE(SUM(amount) FILTER (WHERE direction = 'DEBIT'),0)::bigint AS debits,
            count(*) FILTER (WHERE status <> 'MATCHED') AS open_lines
       FROM channel_statement_lines WHERE currency = $1 AND value_date BETWEEN $2 AND $3 GROUP BY 1, 2`,
    [currency, from, to],
  );
  const rows = new Map<string, any>();
  const row = (channel: string, day: string) => {
    const k = `${channel}|${day}`;
    if (!rows.has(k)) rows.set(k, { channel, day, collections: { count: 0, amount: 0 }, payouts: { count: 0, amount: 0 }, statementIn: 0, statementOut: 0, openLines: 0 });
    return rows.get(k);
  };
  for (const c of collections) row(c.channel, c.day).collections = { count: Number(c.n), amount: Number(c.amount) };
  for (const p of payouts) row(p.channel, p.day).payouts = { count: Number(p.n), amount: Number(p.amount) };
  for (const l of statement) { const r = row(l.channel, l.day); r.statementIn = Number(l.credits); r.statementOut = Number(l.debits); r.openLines = Number(l.open_lines); }
  const table = [...rows.values()]
    .map((r) => {
      const expectedNet = r.collections.amount - r.payouts.amount;
      const statementNet = r.statementIn - r.statementOut;
      return { ...r, expectedNet, statementNet, difference: expectedNet - statementNet };
    })
    .sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : a.channel.localeCompare(b.channel)));

  const waiting = await one<any>(db, `SELECT count(*) AS n, COALESCE(SUM(amount),0)::bigint AS amount FROM withdrawals WHERE status IN ('PENDING_APPROVAL','APPROVED') AND currency = $1`, [currency]);
  const failed = await query<any>(db, `SELECT id, reference, method, amount, rejection_reason, business_date FROM withdrawals WHERE status = 'FAILED' AND currency = $1 AND business_date BETWEEN $2 AND $3 ORDER BY id DESC LIMIT 20`, [currency, from, to]);
  const position = await safeguardingPosition(db, currency);
  return {
    currency, from, to, position, table,
    waiting: { count: Number(waiting.n), amount: Number(waiting.amount) },
    failedPayouts: failed.map((f) => ({ id: f.id, reference: f.reference, method: f.method, amount: Number(f.amount), reason: f.rejection_reason, date: f.business_date })),
    totals: {
      collected: table.reduce((s, r) => s + r.collections.amount, 0), paidOut: table.reduce((s, r) => s + r.payouts.amount, 0),
      statementNet: table.reduce((s, r) => s + r.statementNet, 0), difference: table.reduce((s, r) => s + r.difference, 0), openLines: table.reduce((s, r) => s + r.openLines, 0),
    },
  };
}
