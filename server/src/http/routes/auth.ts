import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { config } from '../../config';
import { pool } from '../../db/pool';
import { cookieOptions } from '../cookies';
import { limiter } from '../ratelimit';
import { intParam, parse, requireAuth, requireMfa, requireStaff } from '../middleware';
import * as auth from '../../services/auth';
import { customerByUser, publicProfile, registerCustomer, resubmitApplication } from '../../services/customers';
import { unreadCount } from '../../services/notifications';
import { beginEnrolment, confirmEnrolment, issueRecoveryCodes, totpStatus } from '../../services/totp';
import { getBusinessDate, getMode } from '../../services/settings';

const phone = z.string().min(9).max(20);
const kin = z.object({ name: z.string().min(2).max(100), phone, relationship: z.string().min(2).max(60), address: z.string().max(250).optional() });

const registerSchema = z.object({
  type: z.enum(['INDIVIDUAL', 'BUSINESS']).default('INDIVIDUAL'),
  fullName: z.string().trim().min(3).max(120),
  dateOfBirth: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use the format YYYY-MM-DD'),
  nationalId: z.string().trim().min(5).max(30),
  idDocumentType: z.enum(['NATIONAL_ID', 'PASSPORT', 'DRIVERS_LICENCE']).default('NATIONAL_ID'),
  phone,
  email: z.union([z.string().email().max(120), z.literal('')]).optional(),
  address: z.string().trim().min(5).max(250),
  nextOfKin: kin,
  business: z.object({ name: z.string().min(2).max(120), registrationNumber: z.string().max(60).optional(), taxNumber: z.string().max(60).optional(), activity: z.string().max(120).optional() }).nullish(),
  employment: z.object({ employer: z.string().max(120).optional(), jobTitle: z.string().max(120).optional(), employmentType: z.string().max(40).optional(), monthsEmployed: z.number().int().min(0).max(720).optional() }).nullish(),
  password: z.string().min(10).max(128),
  currencies: z.array(z.enum(['USD', 'ZWG'])).min(1).default(['USD']),
  acceptedTerms: z.boolean(),
});

function setSession(req: Request, res: Response, s: auth.NewSession) {
  res.cookie(config.session.cookieName, s.token, cookieOptions(req, { expires: s.expiresAt }));
}

async function snapshot(req: Request) {
  const a = req.auth!;
  const customer = a.actor.kind === 'CUSTOMER' ? await customerByUser(pool, a.actor.userId) : null;
  return {
    authenticated: true as const,
    csrf: a.csrf,
    user: a.user,
    actor: { kind: a.actor.kind, label: a.actor.label, roles: a.actor.roles, permissions: a.actor.permissions.has('*') ? ['*'] : [...a.actor.permissions] },
    profile: customer ? publicProfile(customer) : null,
    unreadNotifications: await unreadCount(pool, a.actor.userId),
    businessDate: await getBusinessDate(pool),
    mode: await getMode(pool),
  };
}

export const authRouter = Router();

authRouter.post('/register', limiter('register', 10), async (req, res) => {
  const body = parse(registerSchema, req.body);
  const out = await registerCustomer({ ...body, email: body.email || null }, req.ctx);
  res.status(201).json({ ok: true, customerId: out.customerId, message: 'Application received. Sign in to upload your documents and track approval.' });
});

authRouter.post('/login', limiter('login', 30, undefined, undefined, { failuresOnly: true }), async (req, res) => {
  const { identifier, password } = parse(z.object({ identifier: z.string().min(3).max(120), password: z.string().min(1).max(128) }), req.body);
  const result = await auth.login(identifier, password, req.ctx);
  if (result.status === 'MFA_REQUIRED') return void res.json({ mfaRequired: true, challenge: result.challenge, channel: result.channel, method: result.method });
  if (result.status === 'ENROLMENT_REQUIRED') return void res.json({ enrolmentRequired: true, challenge: result.challenge });
  setSession(req, res, result.session);
  res.json({ ok: true, csrf: result.session.csrf, user: result.user });
});

// A code sent to the person's phone or email is 6 digits. Staff may also use a recovery code (xxxx-xxxx-xxxx).
authRouter.post('/mfa', limiter('mfa', 30, undefined, undefined, { failuresOnly: true }), async (req, res) => {
  const { challenge, code } = parse(z.object({ challenge: z.string().min(10), code: z.string().trim().min(6, 'Enter your code').max(20) }), req.body);
  const result = await auth.completeMfa(challenge, code, req.ctx);
  setSession(req, res, result.session);
  res.json({ ok: true, csrf: result.session.csrf, user: result.user });
});

/** First sign-in of a staff member: set up the authenticator app. The challenge comes from the password step. */
authRouter.post('/totp/start', limiter('totp', 30), async (req, res) => {
  const { challenge } = parse(z.object({ challenge: z.string().min(10) }), req.body);
  res.json(await auth.startAuthenticatorEnrolment(challenge));
});

authRouter.post('/totp/confirm', limiter('totp', 30), async (req, res) => {
  const { challenge, code } = parse(z.object({ challenge: z.string().min(10), code: z.string().regex(/^\d{6}$/, 'Enter the 6 digit code from your authenticator app') }), req.body);
  const result = await auth.finishAuthenticatorEnrolment(challenge, code, req.ctx);
  setSession(req, res, result.session);
  res.json({ ok: true, csrf: result.session.csrf, user: result.user, recoveryCodes: result.recoveryCodes });
});

// Managing the authenticator once signed in. Changing the second factor needs the password and a current code, so a borrowed session cannot do it.
const reauth = z.object({ password: z.string().min(1).max(128), code: z.string().regex(/^\d{6}$/, 'Enter the 6 digit code from your authenticator app') });

authRouter.get('/totp', requireStaff, requireMfa, async (req, res) => res.json(await totpStatus(req.auth!.actor.userId)));

authRouter.post('/totp/recovery-codes', requireStaff, requireMfa, limiter('totp-manage', 10), async (req, res) => {
  const b = parse(reauth, req.body);
  await auth.confirmStaffIdentity(req.auth!.actor.userId, b.password, b.code);
  res.json({ recoveryCodes: await issueRecoveryCodes(req.auth!.actor.userId) });
});

authRouter.post('/totp/replace/start', requireStaff, requireMfa, limiter('totp-manage', 10), async (req, res) => {
  const b = parse(reauth, req.body);
  await auth.confirmStaffIdentity(req.auth!.actor.userId, b.password, b.code);
  res.json(await beginEnrolment(req.auth!.actor.userId));
});

authRouter.post('/totp/replace/confirm', requireStaff, requireMfa, limiter('totp-manage', 10), async (req, res) => {
  const b = parse(z.object({ code: z.string().regex(/^\d{6}$/, 'Enter the 6 digit code from your new authenticator app') }), req.body);
  await confirmEnrolment(req.auth!.actor.userId, b.code);
  res.json({ ok: true });
});

authRouter.get('/me', async (req, res) => {
  if (!req.auth) return void res.json({ authenticated: false });
  res.json(await snapshot(req));
});

authRouter.post('/logout', requireAuth, async (req, res) => {
  await auth.logout(req.auth!.sessionId);
  res.clearCookie(config.session.cookieName, cookieOptions(req));
  res.json({ ok: true });
});

authRouter.post('/password/change', requireAuth, async (req, res) => {
  const b = parse(z.object({ currentPassword: z.string().min(1), newPassword: z.string().min(10).max(128) }), req.body);
  await auth.changePassword(req.auth!.actor.userId, b.currentPassword, b.newPassword, req.auth!.sessionId);
  res.json({ ok: true });
});

authRouter.post('/password/forgot', limiter('forgot', 10), async (req, res) => {
  const b = parse(z.object({ identifier: z.string().min(3).max(120) }), req.body);
  await auth.requestPasswordReset(b.identifier);
  res.json({ ok: true, message: 'If that account exists we have sent a verification code.' });
});

authRouter.post('/password/reset', limiter('reset', 10), async (req, res) => {
  const b = parse(z.object({ identifier: z.string().min(3), code: z.string().regex(/^\d{6}$/), newPassword: z.string().min(10).max(128) }), req.body);
  await auth.resetPassword(b.identifier, b.code, b.newPassword);
  res.json({ ok: true });
});

authRouter.post('/pin/set', requireAuth, async (req, res) => {
  const b = parse(z.object({ password: z.string().min(1), pin: z.string().regex(/^\d{4,6}$/, 'A PIN is 4 to 6 digits') }), req.body);
  await auth.setInitialPin(req.auth!.actor.userId, b.password, b.pin);
  res.json({ ok: true });
});

authRouter.post('/pin/change', requireAuth, async (req, res) => {
  const b = parse(z.object({ currentPin: z.string().regex(/^\d{4,6}$/), newPin: z.string().regex(/^\d{4,6}$/, 'A PIN is 4 to 6 digits') }), req.body);
  await auth.changePin(req.auth!.actor.userId, b.currentPin, b.newPin);
  res.json({ ok: true });
});

authRouter.post('/pin/reset/request', requireAuth, limiter('pin-reset-request', 10), async (req, res) => {
  await auth.requestPinReset(req.auth!.actor.userId);
  res.json({ ok: true });
});

authRouter.post('/pin/reset', requireAuth, limiter('pin-reset', 10), async (req, res) => {
  const b = parse(z.object({ code: z.string().regex(/^\d{6}$/), newPin: z.string().regex(/^\d{4,6}$/) }), req.body);
  await auth.resetPin(req.auth!.actor.userId, b.code, b.newPin);
  res.json({ ok: true });
});

authRouter.get('/sessions', requireAuth, async (req, res) => {
  res.json({ sessions: await auth.listSessions(req.auth!.actor.userId, req.auth!.sessionId), history: await auth.loginHistory(req.auth!.actor.userId) });
});

authRouter.delete('/sessions/:id', requireAuth, async (req, res) => {
  await auth.revokeSession(req.auth!.actor.userId, intParam(req, 'id'));
  res.json({ ok: true });
});

authRouter.post('/application/resubmit', requireAuth, async (req, res) => {
  const b = parse(z.object({ address: z.string().min(5).max(250).optional(), nextOfKin: kin.optional() }), req.body);
  await resubmitApplication(req.auth!.actor.userId, b);
  res.json({ ok: true });
});
