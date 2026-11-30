/**
 * Prepares the database during a deployment build (and by hand: npm run prepare:database). It applies any database updates and the
 * reference data (chart of accounts, roles, starting products and charges) and, on an empty database, puts the installation in SETUP mode.
 * It never touches customers, money or settings that people have changed.
 *
 * On Vercel only a production build does this, so a preview build of a branch can never alter the live database. Set
 * SKIP_DATABASE_PREPARE=1 to skip it and apply updates yourself with `npm run migrate`.
 */
import { config } from '../config';
import { bootstrapReferenceData } from '../bootstrap';
import { sessionPool } from '../db/migrate';
import { pool, withTx } from '../db/pool';
import { publishCounselWording } from '../services/legalPublish';

async function main() {
  if (process.env.SKIP_DATABASE_PREPARE === '1') return void console.log('[prepare] skipped (SKIP_DATABASE_PREPARE=1)');
  if (config.deployment.vercel && process.env.VERCEL_ENV !== 'production') {
    return void console.log(`[prepare] skipped: this is a ${process.env.VERCEL_ENV ?? 'non-production'} build, and only production builds change the database`);
  }
  if (!config.databaseUrl) return void console.log('[prepare] skipped: DATABASE_URL is not set. The site will show its setup page until it is.');
  if (config.problems.length) {
    return void console.log(`[prepare] skipped: the deployment settings are incomplete (${config.problems.join('; ')}). The site will list them on its setup page.`);
  }
  const migrationPool = sessionPool();
  try {
    const { migrations, mode } = await bootstrapReferenceData({ initialMode: 'SETUP', migrationPool });
    console.log(migrations.length ? `[prepare] applied ${migrations.join(', ')}` : '[prepare] the database is up to date');
    if (mode === 'created') console.log('[prepare] new installation: SETUP mode (customer money locked until go-live)');
    else {
      // An installation that already exists and has published nothing gets counsel's wording of the terms, once. It stays a draft until approval is recorded.
      const published = await withTx((tx) => publishCounselWording(tx));
      if (published) console.log(`[prepare] published counsel's customer terms, version ${published} (shown as a draft until counsel's approval is recorded under Go live)`);
    }
  } finally {
    await migrationPool.end();
    await pool.end();
  }
}

main().catch((err) => {
  console.error(`[prepare] FAILED: ${err.message ?? err}`);
  console.error('[prepare] Check DATABASE_URL / DATABASE_SESSION_URL and that the database is reachable. To deploy without touching the database, set SKIP_DATABASE_PREPARE=1.');
  process.exit(1);
});
