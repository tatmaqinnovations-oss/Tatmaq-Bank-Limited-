import crypto from 'node:crypto';
import { config } from '../config';
import { Db, one, pool, query, withTx } from '../db/pool';
import { hashPassword, hashPin, hashSessionToken, randomToken, safeEqual, verifyPassword, verifyPin } from '../lib/crypto';
import { badRequest, forbidden, tooMany, unauthorized, unprocessable } from '../lib/errors';
import { passwordProblem, pinProblem } from '../lib/secrets-policy';
import { normalisePhone } from '../lib/ids';
import { Actor, RequestCtx } from '../types';
import { loadPermissions } from './rbac';
import { notify } from './notifications';
import { issueOtp, verifyOtp } from './otp';
import { audit } from './audit';
import { getMode } from './settings';
import { beginEnrolment, confirmEnrolment, hasTotp, verifyStaffCode, verifyTotpCode, type Enrolment } from './totp';

const MAX_LOGIN_FAILURES = 5;
const LOCK_MINUTES = 15;
const MAX_PIN_FAILURES = 3;
const PIN_LOCK_MINUTES = 30;

export interface AuthContext {
  actor: Actor;
  sessionId: number;
  csrf: string;
  mfaVerified: boolean;
  user: { id: number; kind: 'CUSTOMER' | 'STAFF'; username: string; status: string; mustChangePassword: boolean; hasPin: boolean; phone: string | null; email: string | null };
}

export interface NewSession {
  token: string;
  csrf: string;
  expiresAt: Date;
}

export type LoginResult =
  | { status: 'OK'; session: NewSession; user: AuthContext['user'] }
  | { status: 'MFA_REQUIRED'; challenge: string; channel: string; method: 'OTP' | 'TOTP' }
  | { status: 'ENROLMENT_REQUIRED'; challenge: string };

/** What a sign-in challenge may be used for: entering a second-factor code, or enrolling the authenticator app. */
type ChallengePurpose = 'MFA' | 'ENROL';

let dummyHash: Promise<string> | null = null;
const getDummyHash = () => (dummyHash ??= hashPassword('not-a-real-password-just-for-timing'));

async function findUser(db: Db, identifier: string) {
  const id = identifier.trim();
  const phone = /^[+\d][\d\s+()-]{6,}$/.test(id) ? normalisePhone(id) : null;
  return one<any>(
    db,
    `SELECT u.* FROM users u LEFT JOIN customers c ON c.user_id = u.id
      WHERE lower(u.username) = lower($1) OR lower(u.email) = lower($1) OR ($2::text IS NOT NULL AND u.phone = $2) OR c.customer_number = upper($1)
      ORDER BY (lower(u.username) = lower($1)) DESC LIMIT 1`,
    [id, phone],
  );
}

const publicUser = (u: any): AuthContext['user'] => ({
  id: u.id, kind: u.kind, username: u.username, status: u.status, mustChangePassword: u.must_change_password,
  hasPin: !!u.pin_hash, phone: u.phone, email: u.email,
});

function signChallenge(payload: { uid: number; did: string; exp: number; p?: ChallengePurpose }): string {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', config.secrets.sessionPepper).update(`mfa:${body}`).digest('base64url');
  return `${body}.${sig}`;
}

function readChallenge(token: string, purpose: ChallengePurpose = 'MFA'): { uid: number; did: string } {
  const [body, sig] = token.split('.');
  if (!body || !sig) throw unauthorized('Invalid or expired verification session', 'BAD_CHALLENGE');
  const expected = crypto.createHmac('sha256', config.secrets.sessionPepper).update(`mfa:${body}`).digest('base64url');
  if (!safeEqual(sig, expected)) throw unauthorized('Invalid or expired verification session', 'BAD_CHALLENGE');
  const payload = JSON.parse(Buffer.from(body, 'base64url').toString());
  if (payload.exp < Date.now()) throw unauthorized('Verification session expired. Please sign in again.', 'BAD_CHALLENGE');
  if ((payload.p ?? 'MFA') !== purpose) throw unauthorized('Invalid or expired verification session', 'BAD_CHALLENGE');
  return payload;
}

/** Simulation only: lets the sign-in page show the code a real bank would have texted. Never exposed in live mode. */
export const challengeUserId = (challenge: string): number => readChallenge(challenge).uid;

async function recordLogin(db: Db, userId: number | null, username: string, success: boolean, reason: string | null, ctx: RequestCtx) {
  await query(db, `INSERT INTO login_events (user_id, username, success, reason, ip, user_agent, device_id) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [
    userId, username.slice(0, 120), success, reason, ctx.ip ?? null, ctx.userAgent?.slice(0, 240) ?? null, ctx.deviceId ?? null,
  ]);
}

export async function login(identifier: string, password: string, ctx: RequestCtx): Promise<LoginResult> {
  const user = await findUser(pool, identifier);
  if (!user) {
    await verifyPassword(password, await getDummyHash()); // keep timing similar whether or not the user exists
    await recordLogin(pool, null, identifier, false, 'UNKNOWN_USER', ctx);
    throw unauthorized('Incorrect sign-in details', 'BAD_CREDENTIALS');
  }
  if (user.locked_until && new Date(user.locked_until) > new Date()) {
    await recordLogin(pool, user.id, identifier, false, 'LOCKED', ctx);
    throw tooMany('This account is temporarily locked after too many failed attempts. Try again later or reset your password.');
  }
  const ok = await verifyPassword(password, user.password_hash);
  if (!ok) {
    const updated = await one<{ failed_logins: number; locked_until: Date | null }>(
      pool,
      `UPDATE users SET failed_logins = failed_logins + 1,
              locked_until = CASE WHEN failed_logins + 1 >= $2 THEN now() + ($3 || ' minutes')::interval ELSE locked_until END
        WHERE id = $1 RETURNING failed_logins, locked_until`,
      [user.id, MAX_LOGIN_FAILURES, String(LOCK_MINUTES)],
    );
    await recordLogin(pool, user.id, identifier, false, 'BAD_PASSWORD', ctx);
    if (updated && updated.failed_logins >= MAX_LOGIN_FAILURES) {
      await notify(pool, { userId: user.id, category: 'SECURITY', title: 'Account locked', body: `Your account was locked for ${LOCK_MINUTES} minutes after repeated failed sign-ins.`, sms: true });
    }
    throw unauthorized('Incorrect sign-in details', 'BAD_CREDENTIALS');
  }
  if (user.status === 'DISABLED') {
    await recordLogin(pool, user.id, identifier, false, 'DISABLED', ctx);
    throw forbidden('Your access has been disabled. Please contact Tatmaq support.', 'ACCOUNT_DISABLED');
  }

  const deviceId = ctx.deviceId ?? randomToken(16);
  // Staff of a real installation use an authenticator app: it needs no SMS provider and cannot be intercepted on the phone network.
  // The demo (SIMULATION) keeps the texted code so the whole flow can be shown without any setup.
  if (user.kind === 'STAFF' && user.status !== 'PENDING' && (await getMode(pool)) !== 'SIMULATION') {
    const enrolled = await hasTotp(user.id);
    const challenge = signChallenge({ uid: user.id, did: deviceId, exp: Date.now() + 10 * 60_000, p: enrolled ? 'MFA' : 'ENROL' });
    await recordLogin(pool, user.id, identifier, true, enrolled ? 'MFA_TOTP' : 'ENROL_REQUIRED', ctx);
    return enrolled ? { status: 'MFA_REQUIRED', challenge, channel: 'your authenticator app', method: 'TOTP' } : { status: 'ENROLMENT_REQUIRED', challenge };
  }
  const trusted = await one(pool, 'SELECT 1 FROM trusted_devices WHERE user_id = $1 AND device_id = $2', [user.id, deviceId]);
  // Staff always use a second factor. Customers use one on any device they have not verified before.
  const needsMfa = user.status !== 'PENDING' && (user.kind === 'STAFF' || user.mfa_required || !trusted);
  if (needsMfa) {
    const sent = await issueOtp(pool, user.id, 'LOGIN');
    await recordLogin(pool, user.id, identifier, true, 'MFA_SENT', ctx);
    return {
      status: 'MFA_REQUIRED',
      challenge: signChallenge({ uid: user.id, did: deviceId, exp: Date.now() + 10 * 60_000 }),
      channel: `${sent.channel === 'SMS' ? 'SMS' : 'email'} to ${sent.sentTo}`,
      method: 'OTP',
    };
  }
  return { status: 'OK', session: await startSession(user, deviceId, ctx, false), user: publicUser(user) };
}

/** Counts a wrong second-factor code like a wrong password: repeated failures lock the account for a while. */
async function registerSecondFactorFailure(userId: number, identifier: string, reason: string, ctx: RequestCtx) {
  const updated = await one<{ failed_logins: number }>(
    pool,
    `UPDATE users SET failed_logins = failed_logins + 1,
            locked_until = CASE WHEN failed_logins + 1 >= $2 THEN now() + ($3 || ' minutes')::interval ELSE locked_until END
      WHERE id = $1 RETURNING failed_logins`,
    [userId, MAX_LOGIN_FAILURES, String(LOCK_MINUTES)],
  );
  await recordLogin(pool, userId, identifier, false, reason, ctx);
  if (updated && updated.failed_logins >= MAX_LOGIN_FAILURES) {
    await notify(pool, { userId, category: 'SECURITY', title: 'Account locked', body: `Your account was locked for ${LOCK_MINUTES} minutes after repeated wrong verification codes.` });
  }
}

export async function completeMfa(challenge: string, code: string, ctx: RequestCtx): Promise<{ session: NewSession; user: AuthContext['user'] }> {
  const { uid, did } = readChallenge(challenge, 'MFA');
  const user = await one<any>(pool, 'SELECT * FROM users WHERE id = $1', [uid]);
  if (!user || user.status === 'DISABLED') throw unauthorized('Invalid verification session', 'BAD_CHALLENGE');
  if (user.locked_until && new Date(user.locked_until) > new Date()) throw tooMany('This account is temporarily locked after too many failed attempts. Try again later.');
  if (user.kind === 'STAFF' && (await getMode(pool)) !== 'SIMULATION') {
    const used = await verifyStaffCode(uid, code);
    if (!used) {
      await registerSecondFactorFailure(uid, user.username, 'BAD_TOTP', { ...ctx, deviceId: did });
      throw unauthorized('That code is not correct. Use the current code from your authenticator app, or one of your recovery codes.', 'BAD_OTP');
    }
    if (used === 'RECOVERY') {
      await notify(pool, { userId: uid, category: 'SECURITY', title: 'Recovery code used', body: 'You signed in with a recovery code. If that was not you, tell a Super Administrator now. Consider replacing your authenticator and recovery codes.' });
      await withTx((tx) => audit(tx, { action: 'AUTH_RECOVERY_CODE_USED', entityType: 'user', entityId: uid, summary: `${user.username} signed in with a recovery code`, ctx }));
    }
  } else if (!(await verifyOtp(pool, uid, 'LOGIN', code.trim()))) {
    await recordLogin(pool, uid, user.username, false, 'BAD_OTP', { ...ctx, deviceId: did });
    throw unauthorized('That code is not correct or has expired', 'BAD_OTP');
  }
  await query(
    pool,
    `INSERT INTO trusted_devices (user_id, device_id, label) VALUES ($1,$2,$3)
     ON CONFLICT (user_id, device_id) DO UPDATE SET last_seen_at = now()`,
    [uid, did, (ctx.userAgent ?? 'device').slice(0, 80)],
  );
  return { session: await startSession(user, did, { ...ctx, deviceId: did }, true), user: publicUser(user) };
}

/** Password plus a current authenticator code: what it takes to change the second factor itself. */
export async function confirmStaffIdentity(userId: number, password: string, code: string): Promise<void> {
  const user = await one<any>(pool, 'SELECT * FROM users WHERE id = $1', [userId]);
  if (!user || user.kind !== 'STAFF' || !(await verifyPassword(password, user.password_hash))) throw unauthorized('Your password is not correct', 'BAD_CREDENTIALS');
  if (!(await verifyTotpCode(userId, code))) throw unauthorized('That authenticator code is not correct', 'BAD_OTP');
}

/** First sign-in of a staff member on a real installation: shows the QR code for their authenticator app. */
export async function startAuthenticatorEnrolment(challenge: string): Promise<Enrolment> {
  const { uid } = readChallenge(challenge, 'ENROL');
  return beginEnrolment(uid);
}

/** Confirms the first code from the new authenticator, hands out the recovery codes, and signs the person in. */
export async function finishAuthenticatorEnrolment(challenge: string, code: string, ctx: RequestCtx) {
  const { uid, did } = readChallenge(challenge, 'ENROL');
  const user = await one<any>(pool, 'SELECT * FROM users WHERE id = $1', [uid]);
  if (!user || user.status === 'DISABLED') throw unauthorized('Invalid verification session', 'BAD_CHALLENGE');
  if (user.locked_until && new Date(user.locked_until) > new Date()) throw tooMany('This account is temporarily locked after too many failed attempts. Try again later.');
  let recoveryCodes: string[] | null;
  try {
    ({ recoveryCodes } = await confirmEnrolment(uid, code));
  } catch (e) {
    await registerSecondFactorFailure(uid, user.username, 'BAD_TOTP', { ...ctx, deviceId: did });
    throw e;
  }
  await query(pool, `INSERT INTO trusted_devices (user_id, device_id, label) VALUES ($1,$2,$3) ON CONFLICT (user_id, device_id) DO UPDATE SET last_seen_at = now()`, [uid, did, (ctx.userAgent ?? 'device').slice(0, 80)]);
  await withTx((tx) => audit(tx, { action: 'AUTH_AUTHENTICATOR_ENROLLED', entityType: 'user', entityId: uid, summary: `${user.username} enrolled an authenticator app`, ctx }));
  return { session: await startSession(user, did, { ...ctx, deviceId: did }, true), user: publicUser(user), recoveryCodes: recoveryCodes ?? [] };
}

async function startSession(user: any, deviceId: string, ctx: RequestCtx, mfaVerified: boolean): Promise<NewSession> {
  const token = randomToken(32);
  const csrf = randomToken(24);
  const expiresAt = new Date(Date.now() + config.session.absoluteHours * 3_600_000);
  await query(
    pool,
    `INSERT INTO sessions (token_hash, user_id, csrf_token, device_id, ip, user_agent, mfa_verified, expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [hashSessionToken(token), user.id, csrf, deviceId, ctx.ip ?? null, ctx.userAgent?.slice(0, 240) ?? null, mfaVerified, expiresAt],
  );
  await query(pool, 'UPDATE users SET failed_logins = 0, locked_until = NULL, last_login_at = now() WHERE id = $1', [user.id]);
  await recordLogin(pool, user.id, user.username, true, mfaVerified ? 'OK_MFA' : 'OK', { ...ctx, deviceId });
  if (user.kind === 'CUSTOMER' && user.status !== 'PENDING') {
    await notify(pool, {
      userId: user.id, category: 'SECURITY', title: 'New sign-in to your account',
      body: `Signed in from ${shortAgent(ctx.userAgent)}${ctx.ip ? ` (${ctx.ip})` : ''}. If this was not you, change your password now.`,
      sms: mfaVerified,
    });
  }
  return { token, csrf, expiresAt };
}

export const shortAgent = (ua?: string) => {
  if (!ua) return 'an unknown device';
  const browser = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'a browser';
  const os = /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Windows/.test(ua) ? 'Windows' : /Mac OS/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : 'unknown OS';
  return `${browser} on ${os}`;
};

export async function authenticate(token: string): Promise<AuthContext | null> {
  const row = await one<any>(
    pool,
    `SELECT s.id AS session_id, s.csrf_token, s.mfa_verified, s.last_seen_at, u.*
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now()
        AND s.last_seen_at > now() - make_interval(mins => $2) AND u.status <> 'DISABLED'`,
    [hashSessionToken(token), config.session.idleMinutes],
  );
  if (!row) return null;
  if (Date.now() - new Date(row.last_seen_at).getTime() > 30_000) {
    await query(pool, 'UPDATE sessions SET last_seen_at = now() WHERE id = $1', [row.session_id]);
  }
  const { roles, permissions } = await loadPermissions(pool, row.id);
  let label = row.username;
  let customerId: number | undefined;
  if (row.kind === 'CUSTOMER') {
    const c = await one<{ id: number; full_name: string }>(pool, 'SELECT id, full_name FROM customers WHERE user_id = $1', [row.id]);
    if (c) { label = c.full_name; customerId = c.id; }
  } else {
    const e = await one<{ full_name: string }>(pool, 'SELECT full_name FROM employees WHERE user_id = $1', [row.id]);
    if (e) label = e.full_name;
  }
  return {
    actor: { userId: row.id, kind: row.kind, label, roles, permissions, customerId },
    sessionId: row.session_id,
    csrf: row.csrf_token,
    mfaVerified: row.mfa_verified,
    user: publicUser(row),
  };
}

export async function logout(sessionId: number) {
  await query(pool, 'UPDATE sessions SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL', [sessionId]);
}

export async function revokeOtherSessions(userId: number, keepSessionId: number | null) {
  await query(pool, 'UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL AND id <> COALESCE($2, -1)', [userId, keepSessionId]);
}

export async function listSessions(userId: number, currentSessionId: number) {
  const rows = await query<any>(
    pool,
    `SELECT id, ip, user_agent, created_at, last_seen_at FROM sessions
      WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > now() ORDER BY last_seen_at DESC`,
    [userId],
  );
  return rows.map((r) => ({ id: r.id, ip: r.ip, device: shortAgent(r.user_agent), createdAt: r.created_at, lastSeenAt: r.last_seen_at, current: r.id === currentSessionId }));
}

export async function revokeSession(userId: number, sessionId: number) {
  await query(pool, 'UPDATE sessions SET revoked_at = now() WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL', [sessionId, userId]);
}

export async function loginHistory(userId: number, limit = 15) {
  return query(pool, 'SELECT success, reason, ip, user_agent, at FROM login_events WHERE user_id = $1 ORDER BY id DESC LIMIT $2', [userId, limit]);
}

// ----------------------------------------------------------------------------- password

async function personalBits(db: Db, userId: number): Promise<string[]> {
  const u = await one<any>(db, 'SELECT username, email, phone FROM users WHERE id = $1', [userId]);
  const c = await one<any>(db, 'SELECT full_name FROM customers WHERE user_id = $1', [userId]);
  return [u?.username ?? '', (u?.email ?? '').split('@')[0], u?.phone ?? '', ...(c?.full_name ? c.full_name.split(/\s+/) : [])];
}

export async function changePassword(userId: number, current: string, next: string, keepSessionId: number | null) {
  const user = await one<any>(pool, 'SELECT * FROM users WHERE id = $1', [userId]);
  if (!user || !(await verifyPassword(current, user.password_hash))) throw unauthorized('Your current password is not correct', 'BAD_CREDENTIALS');
  const problem = passwordProblem(next, await personalBits(pool, userId));
  if (problem) throw unprocessable(problem, 'WEAK_PASSWORD');
  if (await verifyPassword(next, user.password_hash)) throw unprocessable('Choose a password you have not used before', 'WEAK_PASSWORD');
  await withTx(async (tx) => {
    await query(tx, 'UPDATE users SET password_hash = $1, must_change_password = FALSE WHERE id = $2', [await hashPassword(next), userId]);
    await audit(tx, { action: 'AUTH_PASSWORD_CHANGED', entityType: 'user', entityId: userId, summary: 'Password changed by the user', actor: { userId, kind: user.kind, label: user.username, roles: [], permissions: new Set() } });
  });
  await revokeOtherSessions(userId, keepSessionId);
  await notify(pool, { userId, category: 'SECURITY', title: 'Password changed', body: 'Your password was changed and other devices were signed out.', sms: true });
}

export async function requestPasswordReset(identifier: string) {
  const user = await findUser(pool, identifier);
  if (user && user.status !== 'DISABLED') {
    // The response never reveals whether the account exists, so a delivery problem is logged rather than reported.
    await issueOtp(pool, user.id, 'PASSWORD_RESET').catch((err) => console.error('[password-reset] code not sent:', err?.message ?? err));
  }
}

export async function resetPassword(identifier: string, code: string, newPassword: string) {
  const user = await findUser(pool, identifier);
  if (!user || !(await verifyOtp(pool, user.id, 'PASSWORD_RESET', code.trim()))) throw unauthorized('That code is not correct or has expired', 'BAD_OTP');
  const problem = passwordProblem(newPassword, await personalBits(pool, user.id));
  if (problem) throw unprocessable(problem, 'WEAK_PASSWORD');
  await withTx(async (tx) => {
    await query(tx, 'UPDATE users SET password_hash = $1, failed_logins = 0, locked_until = NULL, must_change_password = FALSE WHERE id = $2', [await hashPassword(newPassword), user.id]);
    await audit(tx, { action: 'AUTH_PASSWORD_RESET', entityType: 'user', entityId: user.id, summary: 'Password reset using a one-time code' });
  });
  await revokeOtherSessions(user.id, null);
  await notify(pool, { userId: user.id, category: 'SECURITY', title: 'Password reset', body: 'Your password was reset. All devices were signed out.', sms: true });
}

// ----------------------------------------------------------------------------- transaction PIN

export async function setInitialPin(userId: number, password: string, pin: string) {
  const user = await one<any>(pool, 'SELECT * FROM users WHERE id = $1', [userId]);
  if (!user || !(await verifyPassword(password, user.password_hash))) throw unauthorized('Your password is not correct', 'BAD_CREDENTIALS');
  if (user.pin_hash) throw badRequest('A transaction PIN is already set. Use change PIN instead.', 'PIN_EXISTS');
  const problem = pinProblem(pin);
  if (problem) throw unprocessable(problem, 'WEAK_PIN');
  await query(pool, 'UPDATE users SET pin_hash = $1, pin_failed = 0, pin_locked_until = NULL WHERE id = $2', [await hashPin(pin), userId]);
  await notify(pool, { userId, category: 'SECURITY', title: 'Transaction PIN set', body: 'Your transaction PIN is now active.', sms: true });
}

export async function changePin(userId: number, currentPin: string, newPin: string) {
  await verifyTxnPin(userId, currentPin);
  const problem = pinProblem(newPin);
  if (problem) throw unprocessable(problem, 'WEAK_PIN');
  await query(pool, 'UPDATE users SET pin_hash = $1 WHERE id = $2', [await hashPin(newPin), userId]);
  await notify(pool, { userId, category: 'SECURITY', title: 'Transaction PIN changed', body: 'Your transaction PIN was changed.', sms: true });
}

export async function requestPinReset(userId: number) {
  await issueOtp(pool, userId, 'PIN_RESET');
}

export async function resetPin(userId: number, code: string, newPin: string) {
  if (!(await verifyOtp(pool, userId, 'PIN_RESET', code.trim()))) throw unauthorized('That code is not correct or has expired', 'BAD_OTP');
  const problem = pinProblem(newPin);
  if (problem) throw unprocessable(problem, 'WEAK_PIN');
  await query(pool, 'UPDATE users SET pin_hash = $1, pin_failed = 0, pin_locked_until = NULL WHERE id = $2', [await hashPin(newPin), userId]);
  await notify(pool, { userId, category: 'SECURITY', title: 'Transaction PIN reset', body: 'Your transaction PIN was reset.', sms: true });
}

/**
 * Checks a transaction PIN in its own committed statement. It must run BEFORE (not inside) the money transaction:
 * failed-attempt counters have to survive even though the payment is rejected and rolled back.
 */
export async function verifyTxnPin(userId: number, pin: string): Promise<void> {
  const user = await one<any>(pool, 'SELECT id, pin_hash, pin_failed, pin_locked_until FROM users WHERE id = $1', [userId]);
  if (!user?.pin_hash) throw badRequest('Set a transaction PIN before making payments', 'PIN_NOT_SET');
  if (user.pin_locked_until && new Date(user.pin_locked_until) > new Date()) {
    throw tooMany('Your PIN is locked after too many wrong attempts. Reset it with a one-time code.');
  }
  if (await verifyPin(pin, user.pin_hash)) {
    if (user.pin_failed > 0) await query(pool, 'UPDATE users SET pin_failed = 0, pin_locked_until = NULL WHERE id = $1', [userId]);
    return;
  }
  const updated = await one<{ pin_failed: number }>(
    pool,
    `UPDATE users SET pin_failed = pin_failed + 1,
            pin_locked_until = CASE WHEN pin_failed + 1 >= $2 THEN now() + ($3 || ' minutes')::interval ELSE pin_locked_until END
      WHERE id = $1 RETURNING pin_failed`,
    [userId, MAX_PIN_FAILURES, String(PIN_LOCK_MINUTES)],
  );
  const left = Math.max(0, MAX_PIN_FAILURES - (updated?.pin_failed ?? MAX_PIN_FAILURES));
  if (left === 0) {
    await notify(pool, { userId, category: 'SECURITY', title: 'PIN locked', body: `Your transaction PIN was locked for ${PIN_LOCK_MINUTES} minutes after repeated wrong attempts.`, sms: true });
    throw tooMany('Your PIN is now locked after too many wrong attempts. Reset it with a one-time code.');
  }
  throw unauthorized(`Incorrect PIN. ${left} attempt${left === 1 ? '' : 's'} left.`, 'BAD_PIN');
}
