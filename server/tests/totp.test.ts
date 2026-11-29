import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { one, pool, query } from '../src/db/pool';
import { createApp } from '../src/app';
import {
  base32Decode, base32Encode, beginEnrolment, confirmEnrolment, hasTotp, hotp, issueRecoveryCodes, matchTotp, resetTotp, timeStep, totpCode, totpStatus, verifyStaffCode, verifyTotpCode,
} from '../src/services/totp';
import { Client } from './client';
import { bootstrap, makeStaff, PASSWORD, PIN } from './helpers';

const RFC_KEY = Buffer.from('12345678901234567890', 'ascii');

describe('authenticator codes (RFC 6238)', () => {
  it('matches the published test vectors', () => {
    // RFC 6238 appendix B, HMAC-SHA1, eight digits.
    const vectors: Array<[number, string]> = [[59, '94287082'], [1111111109, '07081804'], [1111111111, '14050471'], [1234567890, '89005924'], [2000000000, '69279037'], [20000000000, '65353130']];
    for (const [t, code] of vectors) expect(hotp(RFC_KEY, Math.floor(t / 30), 8)).toBe(code);
  });

  it('round-trips base32 and accepts what authenticator apps display', () => {
    for (let n = 1; n < 40; n++) {
      const buf = crypto.randomBytes(n);
      expect(base32Decode(base32Encode(buf)).equals(buf)).toBe(true);
    }
    expect(base32Encode(Buffer.from('foobar'))).toBe('MZXW6YTBOI'); // RFC 4648
    expect(base32Decode('mzxw 6ytb-oi').toString()).toBe('foobar');
  });

  it('allows one time step of clock drift and no more', () => {
    const now = Date.UTC(2026, 5, 1, 12, 0, 0);
    const code = totpCode(RFC_KEY, now);
    expect(matchTotp(RFC_KEY, code, now)).toBe(timeStep(now));
    expect(matchTotp(RFC_KEY, code, now + 30_000)).toBe(timeStep(now));
    expect(matchTotp(RFC_KEY, code, now + 60_000)).toBeNull();
    expect(matchTotp(RFC_KEY, 'abcdef', now)).toBeNull();
    expect(matchTotp(RFC_KEY, '12345', now)).toBeNull();
  });
});

describe('enrolling and using an authenticator', () => {
  beforeAll(async () => {
    await bootstrap('SETUP');
  });

  it('keeps the secret encrypted, makes each code single use, and issues recovery codes once', async () => {
    const ops = await makeStaff('Ops One', ['BANKING_ADMIN']);
    expect(await hasTotp(ops.userId)).toBe(false);

    const enrolment = await beginEnrolment(ops.userId);
    expect(enrolment.otpauthUrl).toMatch(/^otpauth:\/\/totp\/Tatmaq%3A.+secret=[A-Z2-7]+&issuer=Tatmaq/);
    expect(enrolment.qrDataUrl).toMatch(/^data:image\/png;base64,/);
    const stored = await one<any>(pool, 'SELECT * FROM staff_totp WHERE user_id = $1', [ops.userId]);
    expect(stored.pending_secret_enc).not.toContain(enrolment.secret); // sealed, not stored as typed
    expect(stored.confirmed_at).toBeNull();
    expect((await beginEnrolment(ops.userId)).secret).toBe(enrolment.secret); // repeating the step shows the same QR code

    const secret = base32Decode(enrolment.secret);
    await expect(confirmEnrolment(ops.userId, '000000')).rejects.toMatchObject({ code: 'BAD_OTP' });
    const first = await confirmEnrolment(ops.userId, totpCode(secret));
    expect(first.recoveryCodes).toHaveLength(10);
    expect(first.recoveryCodes![0]).toMatch(/^[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}$/);
    expect(await hasTotp(ops.userId)).toBe(true);

    // The code that enrolled the device is spent; the next time step's code is good once.
    expect(await verifyTotpCode(ops.userId, totpCode(secret))).toBe(false);
    const next = totpCode(secret, Date.now() + 30_000);
    expect(await verifyTotpCode(ops.userId, next)).toBe(true);
    expect(await verifyTotpCode(ops.userId, next)).toBe(false);

    // Recovery codes work once each, in any case or spacing, and a new set replaces the old one.
    const [a, b] = first.recoveryCodes!;
    expect(await verifyStaffCode(ops.userId, a!.toUpperCase())).toBe('RECOVERY');
    expect(await verifyStaffCode(ops.userId, a!)).toBeNull();
    expect((await totpStatus(ops.userId)).recoveryCodesLeft).toBe(9);
    const fresh = await issueRecoveryCodes(ops.userId);
    expect(await verifyStaffCode(ops.userId, b!)).toBeNull();
    expect(await verifyStaffCode(ops.userId, fresh[0]!.replace(/-/g, ' '))).toBeNull(); // spaces are not dashes
    expect(await verifyStaffCode(ops.userId, fresh[1]!.replace(/-/g, ''))).toBe('RECOVERY');

    await resetTotp(ops.userId);
    expect(await hasTotp(ops.userId)).toBe(false);
    expect(await query(pool, 'SELECT 1 FROM staff_recovery_codes WHERE user_id = $1', [ops.userId])).toHaveLength(0);
  });

  it('replaces a device without losing access until the new one is proven', async () => {
    const ops = await makeStaff('Ops Two', ['BANKING_ADMIN']);
    const oldSecret = base32Decode((await beginEnrolment(ops.userId)).secret);
    await confirmEnrolment(ops.userId, totpCode(oldSecret));
    const replacement = await beginEnrolment(ops.userId);
    const newSecret = base32Decode(replacement.secret);
    expect(replacement.secret).not.toBe(base32Encode(oldSecret));
    // Until the new app is confirmed the old one still signs in.
    expect(await verifyTotpCode(ops.userId, totpCode(oldSecret, Date.now() + 30_000))).toBe(true);
    const done = await confirmEnrolment(ops.userId, totpCode(newSecret));
    expect(done.recoveryCodes).toBeNull(); // the existing recovery codes stay valid
    expect(await verifyTotpCode(ops.userId, totpCode(oldSecret, Date.now() - 30_000))).toBe(false);
    expect(await verifyTotpCode(ops.userId, totpCode(newSecret, Date.now() + 30_000))).toBe(true);
  });
});

describe('signing in as staff on a real installation', () => {
  let server: Server;
  let base: string;

  beforeAll(async () => {
    await bootstrap('SETUP');
    server = createApp().listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await new Promise((r) => server.close(r));
  });

  it('forces an authenticator at first sign-in, then asks for it every time, with recovery codes and lockout', async () => {
    const staff = await makeStaff('Real Admin', ['SUPER_ADMIN']);
    const email = (await one<{ username: string }>(pool, 'SELECT username FROM users WHERE id = $1', [staff.userId]))!.username;
    const c = new Client(base);

    // First sign-in: the password is right but no second factor exists yet, so a session is not issued.
    const first = await c.call('POST', '/api/auth/login', { identifier: email, password: PASSWORD });
    expect(first.status).toBe(200);
    expect(first.data.enrolmentRequired).toBe(true);
    expect(first.data.csrf).toBeUndefined();
    expect((await c.call('GET', '/api/auth/me')).data.authenticated).toBe(false);

    // An enrolment challenge cannot be used as a code challenge, and the other way round.
    expect((await c.call('POST', '/api/auth/mfa', { challenge: first.data.challenge, code: '123456' })).status).toBe(401);

    const start = await c.call('POST', '/api/auth/totp/start', { challenge: first.data.challenge });
    expect(start.status).toBe(200);
    const secret = base32Decode(start.data.secret);
    expect((await c.call('POST', '/api/auth/totp/confirm', { challenge: first.data.challenge, code: '000000' })).status).toBe(401);
    const done = await c.call('POST', '/api/auth/totp/confirm', { challenge: first.data.challenge, code: totpCode(secret) });
    expect(done.status).toBe(200);
    expect(done.data.recoveryCodes).toHaveLength(10);
    c.csrf = done.data.csrf;
    expect((await c.call('GET', '/api/auth/me')).data.authenticated).toBe(true);
    expect((await c.call('GET', '/api/auth/totp')).data).toMatchObject({ enrolled: true, recoveryCodesLeft: 10 });
    await c.call('POST', '/api/auth/logout');

    // Next sign-in asks for the authenticator code, and says so.
    const second = await new Client(base).call('POST', '/api/auth/login', { identifier: email, password: PASSWORD });
    expect(second.data).toMatchObject({ mfaRequired: true, method: 'TOTP', channel: 'your authenticator app' });
    const c2 = new Client(base);
    const login = await c2.call('POST', '/api/auth/login', { identifier: email, password: PASSWORD });
    expect((await c2.call('POST', '/api/auth/mfa', { challenge: login.data.challenge, code: '111111' })).status).toBe(401);
    const ok = await c2.call('POST', '/api/auth/mfa', { challenge: login.data.challenge, code: totpCode(secret, Date.now() + 30_000) });
    expect(ok.status).toBe(200);

    // A recovery code signs in once and the person is told.
    const c3 = new Client(base);
    const l3 = await c3.call('POST', '/api/auth/login', { identifier: email, password: PASSWORD });
    const recovery = done.data.recoveryCodes[0] as string;
    expect((await c3.call('POST', '/api/auth/mfa', { challenge: l3.data.challenge, code: recovery })).status).toBe(200);
    const c4 = new Client(base);
    const l4 = await c4.call('POST', '/api/auth/login', { identifier: email, password: PASSWORD });
    expect((await c4.call('POST', '/api/auth/mfa', { challenge: l4.data.challenge, code: recovery })).status).toBe(401);
    expect(await one(pool, `SELECT 1 FROM audit_logs WHERE action = 'AUTH_RECOVERY_CODE_USED' AND entity_id = $1`, [String(staff.userId)])).toBeTruthy();

    // Guessing codes locks the account like guessing passwords does, even when the next guess would have been right.
    await query(pool, 'UPDATE users SET failed_logins = 0, locked_until = NULL WHERE id = $1', [staff.userId]);
    const c5 = new Client(base);
    const l5 = await c5.call('POST', '/api/auth/login', { identifier: email, password: PASSWORD });
    for (let i = 0; i < 5; i++) expect((await c5.call('POST', '/api/auth/mfa', { challenge: l5.data.challenge, code: `00000${i}` })).status).toBe(401);
    const locked = await c5.call('POST', '/api/auth/mfa', { challenge: l5.data.challenge, code: totpCode(secret, Date.now() + 30_000) });
    expect(locked.status).toBe(429);
  });

  it('lets a Super Administrator reset a colleague, who then enrols again', async () => {
    const boss = await makeStaff('Boss', ['SUPER_ADMIN']);
    const colleague = await makeStaff('Colleague', ['BANKING_ADMIN']);
    const bossEmail = (await one<{ username: string }>(pool, 'SELECT username FROM users WHERE id = $1', [boss.userId]))!.username;
    const colleagueEmail = (await one<{ username: string }>(pool, 'SELECT username FROM users WHERE id = $1', [colleague.userId]))!.username;

    const enrolFor = async (email: string) => {
      const c = new Client(base);
      const l = await c.call('POST', '/api/auth/login', { identifier: email, password: PASSWORD });
      const start = await c.call('POST', '/api/auth/totp/start', { challenge: l.data.challenge });
      const secret = base32Decode(start.data.secret);
      const done = await c.call('POST', '/api/auth/totp/confirm', { challenge: l.data.challenge, code: totpCode(secret) });
      c.csrf = done.data.csrf;
      return { c, secret };
    };
    const bossSession = await enrolFor(bossEmail);
    const colleagueSession = await enrolFor(colleagueEmail);
    expect((await colleagueSession.c.call('GET', '/api/auth/me')).data.authenticated).toBe(true);

    expect((await bossSession.c.call('POST', `/api/admin/staff/${boss.userId}/reset-mfa`, { pin: PIN })).status).toBe(403); // not your own
    expect((await bossSession.c.call('POST', `/api/admin/staff/${colleague.userId}/reset-mfa`, { pin: '1357' })).status).toBe(401); // wrong PIN
    const reset = await bossSession.c.call('POST', `/api/admin/staff/${colleague.userId}/reset-mfa`, { pin: PIN });
    expect(reset.status).toBe(200);
    expect(await hasTotp(colleague.userId)).toBe(false);
    expect((await colleagueSession.c.call('GET', '/api/auth/me')).data.authenticated).toBe(false); // signed out everywhere

    const again = await new Client(base).call('POST', '/api/auth/login', { identifier: colleagueEmail, password: PASSWORD });
    expect(again.data.enrolmentRequired).toBe(true);
  });
});
