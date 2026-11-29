/**
 * Recovery for a locked-out administrator: removes a staff member's authenticator and recovery codes, signs them out, and lets them enrol
 * a new authenticator at their next sign-in.
 *
 *   npm run reset-mfa -- --email someone@company.example
 *
 * This is for the case where nobody else can do it from the Staff page (for example the only Super Administrator lost their phone and
 * their recovery codes). Run it where shell access is the root of trust, with the deployment's DATABASE_URL. The reset is audited.
 */
import { assertConfigured } from '../config';
import { one, pool, query, withTx } from '../db/pool';
import { audit } from '../services/audit';
import { resetTotp } from '../services/totp';
import { NO_CTX, SYSTEM_ACTOR } from '../types';

const arg = (name: string): string | undefined => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : undefined;
};

export async function resetAuthenticatorByEmail(email: string): Promise<{ userId: number; name: string }> {
  const user = await one<{ id: number; full_name: string }>(
    pool,
    `SELECT u.id, e.full_name FROM users u JOIN employees e ON e.user_id = u.id WHERE u.kind = 'STAFF' AND lower(u.email) = lower($1)`,
    [email.trim()],
  );
  if (!user) throw new Error(`No staff member has the email ${email}`);
  await resetTotp(user.id);
  await query(pool, 'UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [user.id]);
  await withTx((tx) => audit(tx, { actor: SYSTEM_ACTOR, ctx: NO_CTX, action: 'STAFF_AUTHENTICATOR_RESET', entityType: 'staff', entityId: user.id, summary: `Authenticator reset from the command line for ${user.full_name}` }));
  return { userId: user.id, name: user.full_name };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const email = arg('email');
  if (!email) {
    console.error('Usage: npm run reset-mfa -- --email someone@company.example');
    process.exit(2);
  }
  Promise.resolve()
    .then(() => assertConfigured())
    .then(() => resetAuthenticatorByEmail(email))
    .then((r) => console.log(`\nAuthenticator removed for ${r.name}. They are signed out and will set up a new one at their next sign-in.\n`))
    .catch((err) => {
      console.error(err.message ?? err);
      process.exitCode = 1;
    })
    .finally(() => pool.end());
}
