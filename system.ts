import { adapterStatus } from '../adapters';
import { config } from '../config';
import { tlsPosture } from '../db/connection';
import { exposureReport, migrationStatus } from '../db/migrate';
import { one, pool, query } from '../db/pool';
import { getBusinessDate, getMode } from './settings';

export const APP_VERSION = process.env.TATMAQ_VERSION ?? 'dev';

/** Everything an operator needs to see at a glance. Counts and names only: no secrets and no personal data. */
export async function systemHealth() {
  const [mode, migrations, exposure, daily, backup, outbox, adapters, businessDate] = await Promise.all([
    getMode(pool),
    migrationStatus(pool),
    exposureReport(pool),
    one<any>(pool, `SELECT started_at, finished_at, ok, error, detail FROM job_runs WHERE job = 'daily' ORDER BY id DESC LIMIT 1`),
    one<any>(pool, `SELECT started_at, status, verified_ok, file_name, size_bytes FROM backup_runs ORDER BY id DESC LIMIT 1`),
    query<{ status: string; n: number }>(pool, `SELECT status, count(*) AS n FROM outbox_messages WHERE created_at > now() - interval '7 days' GROUP BY status`),
    adapterStatus(pool),
    getBusinessDate(pool),
  ]);
  return {
    version: APP_VERSION,
    mode,
    businessDate,
    host: {
      platform: config.deployment.vercel ? 'Vercel' : 'Server',
      node: process.version,
      region: process.env.VERCEL_REGION ?? null,
      commit: process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7) ?? null,
      publicUrl: config.deployment.publicUrl ?? null,
    },
    database: {
      tls: tlsPosture(config.databaseUrl),
      sessionUrlSeparate: config.database.sessionUrl !== config.databaseUrl,
      applied: migrations.applied.length,
      pending: migrations.pending,
      tablesWithoutRls: exposure.tablesWithoutRls,
      apiRolesCanRead: exposure.apiRolesCanRead,
    },
    jobs: {
      cronConfigured: !!config.deployment.cronSecret || config.deployment.timers,
      scheduler: config.deployment.timers ? 'timer' : config.deployment.cronSecret ? 'cron' : 'none',
      lastDaily: daily ? { at: daily.started_at, ok: daily.ok, error: daily.error, detail: daily.detail } : null,
    },
    backups: { last: backup ? { at: backup.started_at, status: backup.status, verified: backup.verified_ok, file: backup.file_name, bytes: backup.size_bytes === null ? null : Number(backup.size_bytes) } : null },
    messaging: { ...adapters.messaging, queue: Object.fromEntries(outbox.map((o) => [o.status, Number(o.n)])) },
    settlement: adapters.payments,
    warnings: config.warnings,
  };
}
