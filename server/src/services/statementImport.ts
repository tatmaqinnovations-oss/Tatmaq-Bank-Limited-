import crypto from 'node:crypto';
import { Db, Tx, one, query } from '../db/pool';
import { Currency } from '../lib/money';
import { badRequest, unprocessable } from '../lib/errors';
import { Actor, RequestCtx } from '../types';
import { audit } from './audit';
import { autoMatch } from './recon';

/**
 * Bank statement import. Without a payment partner the safeguarding bank's own statement is the external record that reconciliation
 * proves the ledger against. The finance team exports it as CSV from internet banking and uploads it here; lines are matched to deposits
 * and payouts by the Tatmaq reference quoted in the payment, and whatever is left over is an exception for a person to resolve.
 */

export interface ParsedLine {
  valueDate: string;
  direction: 'CREDIT' | 'DEBIT';
  amount: number;
  reference: string;
  description: string;
}

/** Splits CSV text into rows, honouring quotes. Accepts comma, semicolon or tab as the separator. */
export function parseCsv(text: string): string[][] {
  const clean = text.replace(/^\uFEFF/, '');
  const firstLine = clean.split(/\r?\n/, 1)[0] ?? '';
  const sep = [',', ';', '\t'].map((s) => ({ s, n: firstLine.split(s).length })).sort((a, b) => b.n - a.n)[0]!.s;
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i]!;
    if (quoted) {
      if (ch === '"' && clean[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === sep) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && clean[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some((c) => c.trim() !== '')) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim() !== '')) rows.push(row);
  return rows.map((r) => r.map((c) => c.trim()));
}

/** Accepts 2026-03-31, 31/03/2026, 31-03-2026 and 31.03.2026 (day first, as Zimbabwean banks write it). */
export function parseDate(raw: string): string | null {
  const s = raw.trim();
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  const dmy = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})/);
  const [y, m, d] = iso ? [iso[1], iso[2], iso[3]] : dmy ? [dmy[3], dmy[2], dmy[1]] : [];
  if (!y || !m || !d) return null;
  const date = `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
  const t = new Date(`${date}T00:00:00Z`);
  return Number.isNaN(t.getTime()) || t.toISOString().slice(0, 10) !== date ? null : date;
}

/** "1,234.56", "(50.00)", "-50.00" and "50.00-" all become whole cents. Returns null for an empty or unreadable cell. */
export function parseMoney(raw: string): number | null {
  let s = raw.replace(/[^\d.,()\-+]/g, '');
  if (!s) return null;
  const negative = /^\(.*\)$/.test(s) || s.startsWith('-') || s.endsWith('-');
  s = s.replace(/[()+-]/g, '');
  // The last separator is the decimal point only when one or two digits follow it.
  const dec = s.match(/[.,](\d{1,2})$/);
  const whole = (dec ? s.slice(0, s.length - dec[0].length) : s).replace(/[.,]/g, '');
  const cents = dec ? Number(dec[1]!.padEnd(2, '0')) : 0;
  if (!/^\d+$/.test(whole || '0')) return null;
  const value = Number(whole || '0') * 100 + cents;
  return negative ? -value : value;
}

const HEADERS = {
  date: ['date', 'value date', 'transaction date', 'posting date', 'trans date', 'booking date'],
  description: ['description', 'narrative', 'details', 'particulars', 'transaction details', 'remarks', 'memo'],
  reference: ['reference', 'ref', 'transaction id', 'transaction reference', 'cheque no', 'document no', 'trans ref'],
  debit: ['debit', 'debits', 'withdrawal', 'withdrawals', 'money out', 'paid out', 'dr'],
  credit: ['credit', 'credits', 'deposit', 'deposits', 'money in', 'paid in', 'cr'],
  amount: ['amount', 'transaction amount', 'value'],
  type: ['type', 'dr/cr', 'cr/dr', 'debit/credit'],
};

const findColumn = (header: string[], names: string[]) => header.findIndex((h) => names.includes(h.toLowerCase().replace(/[_]+/g, ' ').trim()));

/** Reads a statement export into lines. Throws a readable error for the first thing it cannot understand. */
export function parseStatement(text: string): ParsedLine[] {
  const rows = parseCsv(text);
  if (rows.length < 2) throw unprocessable('The file has no statement lines', 'EMPTY_STATEMENT');
  const header = rows[0]!;
  const col = {
    date: findColumn(header, HEADERS.date),
    description: findColumn(header, HEADERS.description),
    reference: findColumn(header, HEADERS.reference),
    debit: findColumn(header, HEADERS.debit),
    credit: findColumn(header, HEADERS.credit),
    amount: findColumn(header, HEADERS.amount),
    type: findColumn(header, HEADERS.type),
  };
  if (col.date < 0) throw unprocessable('Could not find a date column. The first row must name its columns, for example: Date, Description, Reference, Debit, Credit.', 'BAD_STATEMENT');
  if (col.debit < 0 && col.credit < 0 && col.amount < 0) throw unprocessable('Could not find amount columns. Use Debit and Credit columns, or a single signed Amount column.', 'BAD_STATEMENT');
  const out: ParsedLine[] = [];
  rows.slice(1).forEach((r, i) => {
    const at = `Line ${i + 2}`;
    const valueDate = parseDate(r[col.date] ?? '');
    if (!valueDate) throw unprocessable(`${at}: "${r[col.date] ?? ''}" is not a date`, 'BAD_STATEMENT');
    let direction: 'CREDIT' | 'DEBIT';
    let cents: number;
    if (col.debit >= 0 || col.credit >= 0) {
      const debit = col.debit >= 0 ? parseMoney(r[col.debit] ?? '') : null;
      const credit = col.credit >= 0 ? parseMoney(r[col.credit] ?? '') : null;
      if (debit && credit) throw unprocessable(`${at}: has both a debit and a credit`, 'BAD_STATEMENT');
      if (!debit && !credit) return; // a balance-only or blank line
      direction = credit ? 'CREDIT' : 'DEBIT';
      cents = Math.abs((credit || debit)!);
    } else {
      const signed = parseMoney(r[col.amount] ?? '');
      if (signed === null || signed === 0) return;
      const marker = col.type >= 0 ? (r[col.type] ?? '').toLowerCase() : '';
      direction = marker.startsWith('d') ? 'DEBIT' : marker.startsWith('c') ? 'CREDIT' : signed < 0 ? 'DEBIT' : 'CREDIT';
      cents = Math.abs(signed);
    }
    if (!Number.isSafeInteger(cents) || cents <= 0) throw unprocessable(`${at}: the amount is not valid`, 'BAD_STATEMENT');
    const description = (col.description >= 0 ? r[col.description] : '') ?? '';
    out.push({ valueDate, direction, amount: cents, reference: ((col.reference >= 0 ? r[col.reference] : '') || description).slice(0, 120), description: description.slice(0, 240) });
  });
  if (!out.length) throw unprocessable('The file has no lines with an amount', 'EMPTY_STATEMENT');
  return out;
}

/**
 * Stores the lines (a line already imported is skipped, so uploading an overlapping statement is safe), then matches what it can.
 * Two genuinely identical lines on one day in one file are kept apart by their order in the file.
 */
export async function importStatement(
  tx: Tx,
  input: { currency: Currency; channel: string; fileName: string; data: Buffer },
  actor: Actor,
  ctx: RequestCtx,
) {
  if (input.data.length === 0) throw badRequest('That file is empty', 'EMPTY_FILE');
  const lines = parseStatement(input.data.toString('utf8'));
  const fileSha = crypto.createHash('sha256').update(input.data).digest('hex');
  const batch = await one<{ id: number }>(
    tx,
    `INSERT INTO statement_imports (file_name, file_sha256, currency, channel, rows_total, rows_new, rows_duplicate, imported_by) VALUES ($1,$2,$3,$4,$5,0,0,$6) RETURNING id`,
    [input.fileName.replace(/[^\w.\- ]+/g, '_').slice(0, 120), fileSha, input.currency, input.channel, lines.length, actor.userId > 0 ? actor.userId : null],
  );
  const seen = new Map<string, number>();
  let added = 0;
  for (const l of lines) {
    const base = [input.currency, l.valueDate, l.direction, l.amount, l.reference, l.description].join('|');
    const nth = (seen.get(base) ?? 0) + 1;
    seen.set(base, nth);
    const hash = crypto.createHash('sha256').update(`${input.channel}|${base}|${nth}`).digest('hex');
    const inserted = await query(
      tx,
      `INSERT INTO channel_statement_lines (channel, currency, value_date, direction, amount, reference, description, is_simulated, import_id, line_hash)
       VALUES ($1,$2,$3,$4,$5,$6,$7,FALSE,$8,$9) ON CONFLICT (line_hash) WHERE line_hash IS NOT NULL DO NOTHING RETURNING id`,
      [input.channel, input.currency, l.valueDate, l.direction, l.amount, l.reference, l.description, batch!.id, hash],
    );
    if (inserted.length) added++;
  }
  const matched = (await autoMatch(tx, input.currency, actor, ctx)).matched;
  await query(tx, 'UPDATE statement_imports SET rows_new = $2, rows_duplicate = $3, rows_matched = $4 WHERE id = $1', [batch!.id, added, lines.length - added, matched]);
  await audit(tx, { actor, ctx, action: 'STATEMENT_IMPORTED', entityType: 'statement_import', entityId: batch!.id, summary: `Imported ${added} new statement line(s) from ${input.fileName} (${lines.length - added} already present); ${matched} matched to the ledger` });
  return { importId: batch!.id, rows: lines.length, added, duplicates: lines.length - added, matched };
}

export async function listImports(db: Db, limit = 20) {
  const rows = await query<any>(db, `SELECT i.*, e.full_name AS imported_by_name FROM statement_imports i LEFT JOIN employees e ON e.user_id = i.imported_by ORDER BY i.id DESC LIMIT $1`, [limit]);
  return rows.map((r) => ({ id: r.id, fileName: r.file_name, currency: r.currency as Currency, channel: r.channel, rows: r.rows_total, added: r.rows_new, duplicates: r.rows_duplicate, matched: r.rows_matched, importedBy: r.imported_by_name, importedAt: r.imported_at }));
}
