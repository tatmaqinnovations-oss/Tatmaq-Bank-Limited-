import { assertConfigured, config } from './config';
import { pool } from './db/pool';
import { createApp } from './app';
import { bootstrapReferenceData } from './bootstrap';
import { runDailyJobs, dailyDue } from './ops/jobs';
import { backupDue, createBackup } from './ops/backup';
import { runtimeState } from './runtime';
import { getMode } from './services/settings';

/**
 * The long-running server (a VM, a container, the sandbox). It applies pending migrations when it starts, serves the web app and the API,
 * and runs the daily job and the backup schedule on a timer. A serverless deployment uses src/vercel.ts instead and the host's cron.
 */
async function main() {
  assertConfigured();
  if (config.deployment.autoMigrate) {
    const { migrations } = await bootstrapReferenceData();
    if (migrations.length) console.log(`[db] applied ${migrations.join(', ')}`);
  }
  const app = createApp();
  const mode = await getMode(pool);
  const server = app.listen(config.port, '0.0.0.0', () => {
    console.log(`Tatmaq (${mode === 'UNINITIALISED' ? 'first-run setup needed' : `${mode} mode`}) listening on http://0.0.0.0:${config.port}`);
  });
  let timer: NodeJS.Timeout | undefined;
  if (config.deployment.timers) {
    const tick = async () => {
      if ((await runtimeState()).state !== 'READY') return;
      try {
        if (await dailyDue()) {
          const r = await runDailyJobs('TIMER');
          if (r.rolledDays) console.log(`[daily] closed ${r.rolledDays} day(s); business date is now ${r.businessDate}`);
        }
      } catch (err) {
        console.error('[daily] failed', err);
      }
      try {
        if (await backupDue()) {
          const run = await createBackup({ trigger: 'SCHEDULED' });
          console.log(`[backup] ${run.fileName} (${run.sizeBytes} bytes, verified: ${run.verifiedOk})`);
        }
      } catch (err) {
        console.error('[backup] failed', (err as Error).message);
      }
    };
    await tick();
    timer = setInterval(tick, 15 * 60_000);
  }
  const stop = () => {
    if (timer) clearInterval(timer);
    server.close(() => pool.end().then(() => process.exit(0)));
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
