import type pg from 'pg';
import { Db, pool, query } from './db/pool';
import { runMigrations } from './db/migrate';
import { todayCAT } from './lib/dates';
import { ensureChart } from './services/chart';
import { seedRbac } from './services/rbac';
import { seedLoanProducts, seedSavingsProducts } from './services/products';
import { seedChargesAndLimits } from './services/fees';
import { setBusinessDate } from './services/settings';

/**
 * Gives a new installation its mode. SETUP (online, customer money locked) for anything real; SIMULATION only for the local demo.
 * The mode is written once: the database refuses to change it afterwards except from SETUP to PRODUCTION through an approved go-live.
 */
export async function initialiseInstallation(db: Db, mode: 'SIMULATION' | 'SETUP'): Promise<'created' | 'exists'> {
  const rows = await query(db, `INSERT INTO system_settings (key, value) VALUES ('system.mode', to_jsonb($1::text)) ON CONFLICT (key) DO NOTHING RETURNING key`, [mode]);
  if (!rows.length) return 'exists';
  // The business date must exist from day one, otherwise it would follow the calendar and end of day would never run for the days that passed.
  await setBusinessDate(db, todayCAT());
  return 'created';
}

/**
 * Reference data every installation needs: chart of accounts, roles, products, tariff and limits. Safe to run again and again: it creates
 * what is missing and never overwrites what staff have changed. `initialMode` is applied only to a database that has no mode yet.
 * Pass `migrationPool` to apply the schema over a session-mode connection while the rest uses the normal (pooled) one.
 */
export async function bootstrapReferenceData(opts: { initialMode?: 'SIMULATION' | 'SETUP'; migrationPool?: pg.Pool } = {}): Promise<{ migrations: string[]; mode: 'created' | 'exists' | 'unset' }> {
  const migrations = await runMigrations(opts.migrationPool ?? pool);
  await ensureChart(pool);
  await seedRbac(pool);
  await seedSavingsProducts(pool);
  await seedLoanProducts(pool);
  await seedChargesAndLimits(pool);
  const mode = opts.initialMode ? await initialiseInstallation(pool, opts.initialMode) : 'unset';
  return { migrations, mode };
}
