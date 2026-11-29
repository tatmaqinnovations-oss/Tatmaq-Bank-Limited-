import crypto from 'node:crypto';
import { Db, Tx, one, query } from '../db/pool';
import { hashPassword } from '../lib/crypto';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors';
import { nextStaffNumber, normalisePhone } from '../lib/ids';
import { passwordProblem } from '../lib/secrets-policy';
import { Actor, RequestCtx } from '../types';
import { audit } from './audit';
import { ROLES } from './rbac';
import { revokeOtherSessions } from './auth';

function temporaryPassword(): string {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnopqrstuvwxyz';
  const digits = '23456789';
  const symbols = '!@#$%^&*';
  const pick = (set: string) => set[crypto.randomInt(0, set.length)];
  const all = upper + lower + digits + symbols;
  const chars = [pick(upper), pick(lower), pick(digits), pick(symbols), ...Array.from({ length: 10 }, () => pick(all))];
  for (let i = chars.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

export async function createStaff(
  tx: Tx,
  input: { fullName: string; email: string; phone: string; jobTitle?: string; department?: string; roles: string[]; chosenPassword?: string },
  actor: Actor,
  ctx: RequestCtx,
): Promise<{ userId: number; staffNumber: string; temporaryPassword: string }> {
  if (!input.roles.length) throw badRequest('Assign at least one role', 'NO_ROLE');
  for (const r of input.roles) if (!ROLES[r]) throw badRequest(`Unknown role ${r}`, 'BAD_ROLE');
  // Normally the new person receives a temporary password and must replace it. The first administrator chooses their own.
  const password = input.chosenPassword ?? temporaryPassword();
  if (input.chosenPassword) {
    const problem = passwordProblem(password, [input.fullName, ...input.fullName.split(/\s+/), input.email.split('@')[0]]);
    if (problem) throw badRequest(problem, 'WEAK_PASSWORD');
  }
  const email = input.email.trim().toLowerCase();
  try {
    const user = await one<{ id: number }>(
      tx,
      `INSERT INTO users (kind, username, email, phone, password_hash, status, mfa_required, must_change_password)
       VALUES ('STAFF',$1,$1,$2,$3,'ACTIVE',TRUE,$4) RETURNING id`,
      [email, normalisePhone(input.phone), await hashPassword(password), !input.chosenPassword],
    );
    const staffNumber = await nextStaffNumber(tx);
    await query(tx, `INSERT INTO employees (user_id, staff_number, full_name, job_title, department) VALUES ($1,$2,$3,$4,$5)`, [user!.id, staffNumber, input.fullName.trim(), input.jobTitle ?? null, input.department ?? null]);
    for (const r of input.roles) await query(tx, 'INSERT INTO user_roles (user_id, role_code) VALUES ($1,$2)', [user!.id, r]);
    await audit(tx, { actor, ctx, action: 'STAFF_CREATED', entityType: 'staff', entityId: user!.id, summary: `Created staff ${input.fullName.trim()} (${staffNumber}) with roles ${input.roles.join(', ')}`, after: { roles: input.roles } });
    return { userId: user!.id, staffNumber, temporaryPassword: password };
  } catch (err: any) {
    if (err?.code === '23505') throw conflict('A user with that email or phone already exists', 'DUPLICATE');
    throw err;
  }
}

export async function listStaff(db: Db) {
  const rows = await query<any>(
    db,
    `SELECT u.id, u.username, u.email, u.phone, u.status, u.last_login_at, e.staff_number, e.full_name, e.job_title, e.department,
            COALESCE(array_agg(ur.role_code) FILTER (WHERE ur.role_code IS NOT NULL), '{}') AS roles,
            EXISTS (SELECT 1 FROM staff_totp t WHERE t.user_id = u.id AND t.confirmed_at IS NOT NULL) AS authenticator
       FROM users u JOIN employees e ON e.user_id = u.id LEFT JOIN user_roles ur ON ur.user_id = u.id
      WHERE u.kind = 'STAFF' GROUP BY u.id, e.user_id ORDER BY e.full_name`,
  );
  return rows.map((r) => ({ id: r.id, staffNumber: r.staff_number, fullName: r.full_name, email: r.email, phone: r.phone, jobTitle: r.job_title, department: r.department, status: r.status, lastLoginAt: r.last_login_at, roles: r.roles as string[], authenticator: r.authenticator as boolean }));
}

export async function setStaffRoles(tx: Tx, userId: number, roles: string[], actor: Actor, ctx: RequestCtx) {
  if (userId === actor.userId) throw forbidden('You cannot change your own roles', 'SELF_APPROVAL');
  if (!roles.length) throw badRequest('Assign at least one role', 'NO_ROLE');
  for (const r of roles) if (!ROLES[r]) throw badRequest(`Unknown role ${r}`, 'BAD_ROLE');
  const before = (await query<{ role_code: string }>(tx, 'SELECT role_code FROM user_roles WHERE user_id = $1', [userId])).map((r) => r.role_code);
  await query(tx, 'DELETE FROM user_roles WHERE user_id = $1', [userId]);
  for (const r of roles) await query(tx, 'INSERT INTO user_roles (user_id, role_code) VALUES ($1,$2)', [userId, r]);
  await audit(tx, { actor, ctx, action: 'STAFF_ROLES_CHANGED', entityType: 'staff', entityId: userId, summary: `Roles changed to ${roles.join(', ')}`, before: { roles: before }, after: { roles } });
}

export async function setStaffStatus(tx: Tx, userId: number, status: 'ACTIVE' | 'DISABLED', actor: Actor, ctx: RequestCtx) {
  if (userId === actor.userId) throw forbidden('You cannot disable your own account', 'SELF_APPROVAL');
  const u = await one<any>(tx, `SELECT id FROM users WHERE id = $1 AND kind = 'STAFF'`, [userId]);
  if (!u) throw notFound('Staff member not found');
  await query(tx, 'UPDATE users SET status = $2 WHERE id = $1', [userId, status]);
  if (status === 'DISABLED') await query(tx, 'UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [userId]);
  await audit(tx, { actor, ctx, action: status === 'DISABLED' ? 'STAFF_DISABLED' : 'STAFF_ENABLED', entityType: 'staff', entityId: userId, summary: `Staff access set to ${status}` });
}

export async function resetStaffPassword(tx: Tx, userId: number, actor: Actor, ctx: RequestCtx): Promise<string> {
  if (userId === actor.userId) throw forbidden('Use change password for your own account', 'SELF_APPROVAL');
  const u = await one<any>(tx, `SELECT id FROM users WHERE id = $1 AND kind = 'STAFF'`, [userId]);
  if (!u) throw notFound('Staff member not found');
  const password = temporaryPassword();
  await query(tx, 'UPDATE users SET password_hash = $2, must_change_password = TRUE, failed_logins = 0, locked_until = NULL WHERE id = $1', [userId, await hashPassword(password)]);
  await audit(tx, { actor, ctx, action: 'STAFF_PASSWORD_RESET', entityType: 'staff', entityId: userId, summary: 'Temporary password issued' });
  await revokeOtherSessions(userId, null);
  return password;
}

/** Removes a colleague's authenticator and recovery codes (a lost phone). They enrol a new one at their next sign-in and are signed out now. */
export async function resetStaffAuthenticator(tx: Tx, userId: number, actor: Actor, ctx: RequestCtx) {
  if (userId === actor.userId) throw forbidden('Ask another Super Administrator to reset your authenticator, or sign in with a recovery code.', 'SELF_APPROVAL');
  const u = await one<any>(tx, `SELECT id FROM users WHERE id = $1 AND kind = 'STAFF'`, [userId]);
  if (!u) throw notFound('Staff member not found');
  await query(tx, 'DELETE FROM staff_recovery_codes WHERE user_id = $1', [userId]);
  await query(tx, 'DELETE FROM staff_totp WHERE user_id = $1', [userId]);
  await audit(tx, { actor, ctx, action: 'STAFF_AUTHENTICATOR_RESET', entityType: 'staff', entityId: userId, summary: `Authenticator reset by ${actor.label}; the person must enrol again at their next sign-in` });
  await query(tx, 'UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [userId]);
}
