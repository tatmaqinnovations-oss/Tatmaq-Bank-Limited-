import { retryOutbox } from '../adapters';
import { one, pool, query } from '../db/pool';
import { purgeRateLimits } from '../http/ratelimit';
import { todayCAT } from '../lib/dates';
import { catchUpToToday } from '../services/eod';
import { getBusinessDate } from '../services/settings';
import { complaintReminders } from '../services/complaints';

export interface DailyResult {
  rolledDays: number;
  businessDate: string;
  outbox: { sent: number; failed: number };
  cleaned: { sessions: number; codes: number; rateLimits: number };
  complaints: { open: number; overdue: number; dueSoon: number; unassigned: number; holdingUpdates: number };
}

async function housekeeping(): Promise<DailyResult['cleaned']> {
  const sessions = await pool.query(`DELETE FROM sessions WHERE expires_at < now() - interval '7 days' OR (revoked_at IS NOT NULL AND revoked_at < now() - interval '7 days')`);
  const codes = await pool.query(`DELETE FROM otp_codes WHERE expires_at < now() - interval '2 days'`);
  return { sessions: sessions.rowCount ?? 0, codes: codes.rowCount ?? 0, rateLimits: await purgeRateLimits() };
}

/**
 * The daily job: closes any business days that have passed (interest, maturities, loan housekeeping, reconciliation matching), retries
 * undelivered messages and clears out expired sessions and codes. Every run is recorded in job_runs, which the health page and the
 * go-live checks read. Safe to run twice: end of day itself is locked and never repeats a date.
 */
export async function runDailyJobs(trigger: 'CRON' | 'TIMER' | 'MANUAL'): Promise<DailyResult> {
  const run = await one<{ id: number }>(pool, `INSERT INTO job_runs (job, detail) VALUES ('daily', $1::jsonb) RETURNING id`, [JSON.stringify({ trigger })]);
  try {
    const rolledDays = await catchUpToToday();
    const outbox = await retryOutbox();
    const cleaned = await housekeeping();
    const complaints = await complaintReminders(pool);
    const result = { rolledDays, businessDate: await getBusinessDate(pool), outbox, cleaned, complaints };
    await query(pool, `UPDATE job_runs SET finished_at = now(), ok = TRUE, detail = $2::jsonb WHERE id = $1`, [run!.id, JSON.stringify({ trigger, ...result })]);
    return result;
  } catch (err: any) {
    await query(pool, `UPDATE job_runs SET finished_at = now(), ok = FALSE, error = $2 WHERE id = $1`, [run!.id, String(err?.message ?? err).slice(0, 500)]);
    throw err;
  }
}

/** True when no successful daily run has happened yet today (Harare time). The long-running server's timer asks before each attempt. */
export async function dailyDue(): Promise<boolean> {
  const last = await one<{ day: string }>(pool, `SELECT (started_at AT TIME ZONE 'Africa/Harare')::date::text AS day FROM job_runs WHERE job = 'daily' AND ok ORDER BY id DESC LIMIT 1`);
  return !last || last.day < todayCAT();
}
