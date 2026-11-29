import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { one, pool, query, withTx } from '../src/db/pool';
import { createApp } from '../src/app';
import { retryOutbox } from '../src/adapters';
import { notify } from '../src/services/notifications';
import { NO_CTX } from '../src/types';
import { Client } from './client';
import { fakeSmtp } from './smtp';
import { bootstrap, makeCustomer, makeStaff, PASSWORD } from './helpers';

const smtp = fakeSmtp();
let server: Server;
let base: string;
let lena: Awaited<ReturnType<typeof makeCustomer>>;
let email: string;

describe('real messages: email codes, queued notices and retries', () => {
  beforeAll(async () => {
    await smtp.listen();
    await bootstrap('SETUP');
    await query(pool, `INSERT INTO system_settings (key, value) VALUES ('registration.open', 'true'::jsonb)`);
    const staff = await makeStaff('Admin', ['SUPER_ADMIN']);
    lena = await makeCustomer('Lena Email', staff, { tier: 'TIER2' });
    email = (await one<{ email: string }>(pool, 'SELECT email FROM users WHERE id = $1', [lena.userId]))!.email;
    server = createApp().listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await new Promise((r) => server.close(r));
    await smtp.close();
  });

  it('emails the sign-in code to a customer on a new device, and never stores it readable', async () => {
    const c = new Client(base);
    const first = await c.call('POST', '/api/auth/login', { identifier: email, password: PASSWORD });
    expect(first.status).toBe(200);
    expect(first.data).toMatchObject({ mfaRequired: true, method: 'OTP' });
    expect(first.data.channel).toMatch(/^email to /);
    expect(first.data.channel).not.toContain(email); // enough to recognise, not to learn

    const code = smtp.lastCode(email);
    const mail = smtp.mails.at(-1)!;
    expect(mail.to.join(' ')).toContain(email);
    expect(mail.data).toContain('Subject: Your Tatmaq verification code');
    expect(mail.data).not.toMatch(/SIMULATION/);

    const row = await one<any>(pool, `SELECT status, body, provider, attempts FROM outbox_messages WHERE user_id = $1 AND kind = 'OTP' ORDER BY id DESC LIMIT 1`, [lena.userId]);
    expect(row).toMatchObject({ status: 'SENT', provider: 'SMTP email', attempts: 1 });
    expect(row.body).not.toContain(code);
    expect(row.body).toContain('••••••');

    expect((await c.call('POST', '/api/auth/mfa', { challenge: first.data.challenge, code: '000000' })).status).toBe(401);
    const second = await c.call('POST', '/api/auth/mfa', { challenge: first.data.challenge, code });
    expect(second.status).toBe(200);
    expect(second.data.csrf).toBeTruthy();
  });

  it('never reveals a code through the demo endpoints outside a demo', async () => {
    const c = new Client(base);
    const login = await c.call('POST', '/api/auth/login', { identifier: email, password: PASSWORD });
    expect((await c.call('GET', `/api/public/sim/code?challenge=${encodeURIComponent(login.data.challenge)}`)).data).toEqual({ code: null });
    expect((await c.call('GET', `/api/public/sim/reset-code?identifier=${encodeURIComponent(email)}`)).data).toEqual({ code: null });
    expect((await c.call('GET', '/api/public/config')).data.demo).toBeNull();
  });

  it('tells the person when the code could not be sent, and issues no session', async () => {
    await smtp.close();
    try {
      const c = new Client(base);
      const down = await c.call('POST', '/api/auth/login', { identifier: email, password: PASSWORD });
      expect(down.status).toBe(502);
      expect(down.data.error.code).toBe('DELIVERY_FAILED');
      expect((await c.call('GET', '/api/auth/me')).data.authenticated).toBe(false);
      expect(await one<any>(pool, `SELECT status, attempts, last_error FROM outbox_messages WHERE kind = 'OTP' ORDER BY id DESC LIMIT 1`)).toMatchObject({ status: 'FAILED', attempts: 1 });
      // Asking to reset a password reveals nothing either way: the answer is the same whether or not the code could be sent.
      const forgot = await c.call('POST', '/api/auth/password/forgot', { identifier: email });
      expect(forgot.status).toBe(200);
    } finally {
      await smtp.listen();
    }
  });

  it('sends other notices only after the transaction commits, and retries the ones that failed', async () => {
    const before = smtp.mails.length;
    // A rolled-back transaction announces nothing.
    await expect(withTx(async (tx) => {
      await notify(tx, { userId: lena.userId, category: 'ACCOUNT', title: 'Never happened', body: 'This payment was rolled back.', email: true });
      throw new Error('rolled back');
    })).rejects.toThrow('rolled back');
    expect(smtp.mails.length).toBe(before);
    expect(await one(pool, `SELECT 1 FROM outbox_messages WHERE body LIKE '%rolled back%'`)).toBeUndefined();

    await withTx((tx) => notify(tx, { userId: lena.userId, category: 'ACCOUNT', title: 'Welcome', body: 'Your profile is ready.', email: true }));
    expect(smtp.mails.length).toBe(before + 1);
    expect(smtp.mails.at(-1)!.data).toContain('Your profile is ready.');
    expect(await one(pool, `SELECT 1 FROM outbox_messages WHERE body = 'Your profile is ready.' AND status = 'SENT'`)).toBeTruthy();

    // The mail server is down when a notice is sent: it is recorded as failed, then delivered on the daily retry.
    await smtp.close();
    await withTx((tx) => notify(tx, { userId: lena.userId, category: 'ACCOUNT', title: 'Later', body: 'Sent after the outage.', email: true }));
    expect(await one<any>(pool, `SELECT status, attempts FROM outbox_messages WHERE body = 'Sent after the outage.'`)).toMatchObject({ status: 'FAILED', attempts: 1 });
    await smtp.listen();
    expect(await retryOutbox()).toMatchObject({ sent: 1 });
    expect(await one<any>(pool, `SELECT status, attempts FROM outbox_messages WHERE body = 'Sent after the outage.'`)).toMatchObject({ status: 'SENT', attempts: 2 });
    expect(smtp.mails.at(-1)!.data).toContain('Sent after the outage.');
    expect(await retryOutbox()).toEqual({ sent: 0, failed: 0 });

    // Verification codes are never retried: they would arrive after they expired.
    expect(await one(pool, `SELECT 1 FROM outbox_messages WHERE kind = 'OTP' AND status = 'FAILED' AND attempts > 1`)).toBeUndefined();
  });
});
