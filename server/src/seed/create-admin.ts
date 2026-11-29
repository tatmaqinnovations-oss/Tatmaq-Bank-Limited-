/**
 * Creates the first Super Administrator on a clean installation:
 *
 *   npm run create-admin -- --name "Full Name" --email you@company.example --phone 0771234567
 *
 * A clean database contains reference data only (chart of accounts, roles, products, tariff, limits). It has no customers, no staff and
 * no balances, so this command is how the first person gets in when the web setup page is not used. A new database is put in SETUP mode
 * (online, customer money locked). It prints a one-time temporary password. At first sign-in that person replaces it, chooses a transaction
 * PIN and enrols an authenticator app. Run it where shell access is the root of trust.
 */
import { pool, one, withTx } from '../db/pool';
import { assertConfigured } from '../config';
import { bootstrapReferenceData } from '../bootstrap';
import { getMode } from '../services/settings';
import { createStaff } from '../services/staff';
import { NO_CTX, SYSTEM_ACTOR } from '../types';

const arg = (name: string): string | undefined => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : undefined;
};

export async function createFirstAdmin(input: { name: string; email: string; phone: string; force?: boolean }) {
  await bootstrapReferenceData({ initialMode: 'SETUP' });
  const existing = await one<{ n: number }>(pool, `SELECT count(*) AS n FROM user_roles ur JOIN users u ON u.id = ur.user_id WHERE ur.role_code = 'SUPER_ADMIN' AND u.status = 'ACTIVE'`);
  if (existing && existing.n > 0 && !input.force) {
    throw new Error('A Super Administrator already exists. Sign in and add staff from Staff and roles, or pass --force if you are recovering access.');
  }
  return withTx((tx) => createStaff(tx, { fullName: input.name, email: input.email, phone: input.phone, jobTitle: 'Super Administrator', roles: ['SUPER_ADMIN'] }, SYSTEM_ACTOR, NO_CTX));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const name = arg('name');
  const email = arg('email');
  const phone = arg('phone');
  if (!name || !email || !phone) {
    console.error('Usage: npm run create-admin -- --name "Full Name" --email you@company.example --phone 0771234567 [--force]');
    process.exit(2);
  }
  Promise.resolve()
    .then(() => assertConfigured())
    .then(() => createFirstAdmin({ name, email, phone, force: process.argv.includes('--force') }))
    .then(async (r) => {
      console.log(`\nSuper Administrator created: ${email} (${r.staffNumber})`);
      console.log(`Temporary password: ${r.temporaryPassword}`);
      console.log((await getMode(pool)) === 'SIMULATION'
        ? 'Sign in, replace the password and choose a transaction PIN. In the demo, staff sign in with a one-time code that appears on the sign-in page.\n'
        : 'Sign in, replace the password, choose a transaction PIN and set up your authenticator app (you will be shown a QR code and recovery codes).\n');
    })
    .catch((err) => {
      console.error(err.message ?? err);
      process.exitCode = 1;
    })
    .finally(() => pool.end());
}
