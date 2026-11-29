import { Db, Tx, one, query } from '../db/pool';
import { Currency } from '../lib/money';
import { todayCAT } from '../lib/dates';
import { Actor, RequestCtx } from '../types';
import { audit } from './audit';
import { notifyStaffWith } from './notifications';
import { getBusinessDate, getSetting } from './settings';
import { conflict, notFound } from '../lib/errors';

interface Screen {
  kind: 'TRANSFER' | 'WITHDRAWAL' | 'DEPOSIT' | 'CARD';
  customerId: number;
  accountId: number;
  amount: number;
  currency: Currency;
  journalEntryId?: number;
}

async function raise(tx: Tx, rule: string, severity: 'LOW' | 'MEDIUM' | 'HIGH', s: Screen, details: Record<string, unknown>) {
  // One open alert per rule and account in a rolling hour is enough; do not flood the reviewers.
  const dup = await one(
    tx,
    `SELECT 1 FROM suspicious_alerts WHERE rule_code = $1 AND account_id = $2 AND status IN ('OPEN','UNDER_REVIEW') AND created_at > now() - interval '1 hour'`,
    [rule, s.accountId],
  );
  if (dup) return;
  await query(
    tx,
    `INSERT INTO suspicious_alerts (rule_code, severity, customer_id, account_id, journal_entry_id, details) VALUES ($1,$2,$3,$4,$5,$6::jsonb)`,
    [rule, severity, s.customerId, s.accountId, s.journalEntryId ?? null, JSON.stringify({ kind: s.kind, amount: s.amount, currency: s.currency, ...details })],
  );
  await notifyStaffWith(tx, 'compliance.view', { category: 'COMPLIANCE', title: `${severity} alert: ${rule.replace(/_/g, ' ').toLowerCase()}`, body: `Account activity needs review (${s.kind.toLowerCase()} of ${s.amount / 100} ${s.currency}).` });
}

/**
 * Rule-based transaction monitoring. Alerts never block a payment on their own; they put it in front of a person.
 * Thresholds scale from US$ using the configured reference rate for ZiG.
 */
export async function screenTransaction(tx: Tx, s: Screen): Promise<void> {
  const rate = await getSetting(tx, 'system.reference_rate_zwg_per_usd');
  const usd = (n: number) => (s.currency === 'USD' ? n : Math.round(n / rate));
  const reporting = await getSetting(tx, 'fund.reporting_threshold_usd');
  const amountUsd = usd(s.amount);
  const today = await getBusinessDate(tx);

  if (amountUsd >= reporting) await raise(tx, 'HIGH_VALUE', 'MEDIUM', s, { thresholdUsd: reporting });

  // Structuring: several deposits/withdrawals just under the reporting threshold on one business day.
  if (s.kind === 'DEPOSIT' || s.kind === 'WITHDRAWAL') {
    const lo = Math.round(reporting * 0.9);
    const rows = await query<{ n: number }>(
      tx,
      `SELECT count(*) AS n FROM (
         SELECT amount, currency FROM deposits WHERE customer_id = $1 AND business_date = $2 AND status <> 'REJECTED'
         UNION ALL SELECT amount, currency FROM withdrawals WHERE customer_id = $1 AND business_date = $2 AND status <> 'REJECTED') t
        WHERE (CASE WHEN currency = 'USD' THEN amount ELSE round(amount / $4::numeric) END) BETWEEN $3 AND $5`,
      [s.customerId, today, lo, rate, reporting - 1],
    );
    if ((rows[0]?.n ?? 0) >= 3) await raise(tx, 'STRUCTURING', 'HIGH', s, { note: 'Three or more transactions just below the reporting threshold today' });
  }

  if (s.kind === 'TRANSFER' || s.kind === 'WITHDRAWAL') {
    // Velocity: many outgoing transfers in one business day, or a burst in a few minutes when running in real time.
    const day = await one<{ n: number }>(tx, `SELECT count(*) AS n FROM transfers WHERE from_account_id = $1 AND business_date = $2 AND status = 'POSTED'`, [s.accountId, today]);
    if ((day?.n ?? 0) >= 8) await raise(tx, 'VELOCITY', 'MEDIUM', s, { transfersToday: day!.n });
    if (today === todayCAT()) {
      const burst = await one<{ n: number }>(tx, `SELECT count(*) AS n FROM transfers WHERE from_account_id = $1 AND created_at > now() - interval '10 minutes'`, [s.accountId]);
      if ((burst?.n ?? 0) >= 5) await raise(tx, 'VELOCITY', 'HIGH', s, { transfersInTenMinutes: burst!.n });
    }
    // Rapid pass-through: money arrives and almost all of it leaves within the hour.
    if (amountUsd >= 30_000) {
      const inbound = await one<{ n: string }>(
        tx,
        `SELECT COALESCE(SUM(l.credit), 0) AS n FROM ledger_lines l JOIN journal_entries je ON je.id = l.entry_id
           JOIN accounts a ON a.ledger_account_id = l.ledger_account_id
          WHERE a.id = $1 AND l.credit > 0 AND je.entry_type IN ('DEPOSIT','TRANSFER') AND je.posted_at > now() - interval '1 hour'`,
        [s.accountId],
      );
      if (Number(inbound!.n) >= s.amount * 0.9) await raise(tx, 'PASS_THROUGH', 'MEDIUM', s, { note: 'Funds received and sent on within the hour' });
    }
    // Unusually large against the account's own history.
    const hist = await one<{ n: number; avg: string }>(tx, `SELECT count(*) AS n, COALESCE(AVG(amount), 0) AS avg FROM transfers WHERE from_account_id = $1 AND status = 'POSTED' AND created_at > now() - interval '90 days'`, [s.accountId]);
    if ((hist?.n ?? 0) >= 5 && s.amount > Number(hist!.avg) * 5 && amountUsd >= 20_000) await raise(tx, 'UNUSUAL_AMOUNT', 'LOW', s, { average: Math.round(Number(hist!.avg)) });
  }

  const age = await one<{ fresh: boolean }>(tx, `SELECT (opened_at > now() - interval '24 hours') AS fresh FROM accounts WHERE id = $1`, [s.accountId]);
  if (age?.fresh && amountUsd >= 20_000 && (s.kind === 'TRANSFER' || s.kind === 'WITHDRAWAL')) await raise(tx, 'NEW_ACCOUNT_LARGE', 'MEDIUM', s, { note: 'Large outgoing payment within 24 hours of opening' });
}

export async function listAlerts(db: Db, f: { status?: string; limit?: number } = {}) {
  return query<any>(
    db,
    `SELECT s.*, c.full_name, c.customer_number, a.account_number FROM suspicious_alerts s
       LEFT JOIN customers c ON c.id = s.customer_id LEFT JOIN accounts a ON a.id = s.account_id
      ${f.status ? 'WHERE s.status = $2' : ''} ORDER BY (s.status = 'OPEN') DESC, s.id DESC LIMIT $1`,
    f.status ? [f.limit ?? 100, f.status] : [f.limit ?? 100],
  );
}

export async function reviewAlert(tx: Tx, id: number, status: 'UNDER_REVIEW' | 'CLEARED' | 'ESCALATED', notes: string, actor: Actor, ctx: RequestCtx) {
  const a = await one<any>(tx, 'SELECT * FROM suspicious_alerts WHERE id = $1 FOR UPDATE', [id]);
  if (!a) throw notFound('Alert not found');
  if (a.status === 'CLEARED') throw conflict('This alert is already cleared');
  await query(tx, `UPDATE suspicious_alerts SET status = $2, review_notes = $3, reviewed_by = $4, reviewed_at = now() WHERE id = $1`, [id, status, notes, actor.userId]);
  await audit(tx, { actor, ctx, action: `ALERT_${status}`, entityType: 'alert', entityId: id, summary: `Alert ${a.rule_code} marked ${status}: ${notes}`, before: { status: a.status }, after: { status } });
}
