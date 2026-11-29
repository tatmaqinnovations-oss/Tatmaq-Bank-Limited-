import { z } from 'zod';
import { config } from '../config';
import { one, pool, withTx } from '../db/pool';
import { sessionPool } from '../db/migrate';
import { bootstrapReferenceData } from '../bootstrap';
import { safeEqual, sha256 } from '../lib/crypto';
import { badRequest, conflict, forbidden, unauthorized } from '../lib/errors';
import { RequestCtx, SYSTEM_ACTOR } from '../types';
import { audit } from './audit';
import { createStaff } from './staff';
import { resetRuntimeCache, runtimeState } from '../runtime';

/**
 * First-run setup for a new deployment. It does only two things (prepare the database, create the first Super Administrator) and
 * stops being available the moment an administrator exists. Both steps need SETUP_TOKEN, a long random value set in the host's
 * environment variables, so only the person who controls the deployment can set it up.
 */

export const hasAdmin = async () =>
  !!(await one(pool, `SELECT 1 FROM user_roles ur JOIN users u ON u.id = ur.user_id WHERE ur.role_code = 'SUPER_ADMIN' AND u.status = 'ACTIVE' LIMIT 1`).catch(() => undefined));

export async function setupStatus() {
  const rt = await runtimeState(true);
  const initialised = rt.state === 'READY' || rt.state === 'MIGRATION_NEEDED' || rt.state === 'SIMULATION_BLOCKED';
  const adminExists = initialised ? await hasAdmin() : false;
  const done = rt.state === 'READY' && adminExists;
  return {
    state: rt.state,
    message: rt.message,
    // Names of missing settings (never values) are listed whenever the deployment is not ready, so the setup page can say what to fix.
    problems: done ? [] : rt.problems,
    setupTokenConfigured: !!config.deployment.setupToken,
    initialised,
    adminExists,
    done,
    mode: done ? rt.mode : null,
  };
}

function checkToken(given: string) {
  const expected = config.deployment.setupToken;
  if (!expected) throw forbidden('Setup is switched off. Set SETUP_TOKEN (at least 24 random characters) in the deployment settings, redeploy, and try again.', 'SETUP_DISABLED');
  if (!safeEqual(sha256(given), sha256(expected))) throw unauthorized('That setup token is not correct.', 'BAD_SETUP_TOKEN');
}

/** Creates the schema and the reference data (chart of accounts, roles, products, tariff, limits) and puts a new installation in SETUP mode. */
export async function initialiseDatabase(token: string) {
  checkToken(token);
  if (config.problems.length) throw badRequest(`Fix the deployment settings first: ${config.problems.join('; ')}`, 'CONFIG_INCOMPLETE');
  // Once an administrator exists this only applies database updates that a new release brought along.
  if ((await runtimeState(true)).state === 'READY' && (await hasAdmin())) throw conflict('Setup has already been completed.', 'ALREADY_SET_UP');
  const migrationPool = sessionPool();
  try {
    const result = await bootstrapReferenceData({ initialMode: 'SETUP', migrationPool });
    resetRuntimeCache();
    return result;
  } finally {
    await migrationPool.end();
  }
}

export const adminSchema = z.object({
  fullName: z.string().trim().min(3).max(120),
  email: z.string().email().max(120),
  phone: z.string().min(9).max(20),
  password: z.string().min(10).max(128),
});

/** Creates the first Super Administrator with a password they chose. Their authenticator app is enrolled at first sign-in. */
export async function createInitialAdmin(token: string, input: z.infer<typeof adminSchema>, ctx: RequestCtx) {
  checkToken(token);
  const rt = await runtimeState(true);
  if (rt.state !== 'READY') throw conflict('Prepare the database first.', 'NOT_INITIALISED');
  return withTx(async (tx) => {
    await tx.query('SELECT pg_advisory_xact_lock(7004)');
    const exists = await one(tx, `SELECT 1 FROM user_roles ur JOIN users u ON u.id = ur.user_id WHERE ur.role_code = 'SUPER_ADMIN' AND u.status = 'ACTIVE' LIMIT 1`);
    if (exists) throw conflict('Setup has already been completed.', 'ALREADY_SET_UP');
    const admin = await createStaff(tx, { fullName: input.fullName, email: input.email, phone: input.phone, jobTitle: 'Super Administrator', roles: ['SUPER_ADMIN'], chosenPassword: input.password }, SYSTEM_ACTOR, ctx);
    await audit(tx, { actor: SYSTEM_ACTOR, ctx, action: 'SETUP_COMPLETED', entityType: 'staff', entityId: admin.userId, summary: `First Super Administrator created through the setup page (${input.email})` });
    return { staffNumber: admin.staffNumber };
  });
}
