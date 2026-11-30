import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { config } from '../src/config';
import { pool, one } from '../src/db/pool';
import { createApp } from '../src/app';
import { Actor } from '../src/types';
import { Client as HttpClient } from './client';
import { bootstrap, deposit, fundInstitution, latestOtp, makeCustomer, makeStaff, PASSWORD, PIN } from './helpers';

let server: Server;
let base: string;

class Client extends HttpClient {
  constructor() {
    super(base);
  }
}

const idem = () => crypto.randomUUID();

let admin: Actor, officer: Actor, finance: Actor;
let alice: Awaited<ReturnType<typeof makeCustomer>>;
let bob: Awaited<ReturnType<typeof makeCustomer>>;

describe('HTTP API', () => {
  beforeAll(async () => {
    await bootstrap();
    admin = await makeStaff('Admin', ['SUPER_ADMIN']);
    officer = await makeStaff('Officer', ['BANKING_ADMIN']);
    finance = await makeStaff('Finance', ['FINANCE_OFFICER']);
    await fundInstitution(1_000_000);
    alice = await makeCustomer('Alice Http', officer, { tier: 'TIER2' });
    bob = await makeCustomer('Bob Http', officer, { tier: 'TIER2' });
    await deposit(alice, 50_000, officer, finance);
    server = createApp().listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await new Promise((r) => server.close(r));
    await pool.end();
  });

  it('refuses anonymous access to banking and admin data', async () => {
    const c = new Client();
    expect((await c.call('GET', '/api/me/overview')).status).toBe(401);
    expect((await c.call('GET', '/api/admin/dashboard')).status).toBe(401);
    const me = await c.call('GET', '/api/auth/me');
    expect(me.data.authenticated).toBe(false);
  });

  it('keeps cookies SameSite=Lax, and relaxes that only where framing by another site is allowed on purpose', async () => {
    const cookie = async () => (await new Client().raw('GET', '/api/public/config')).headers.get('set-cookie') ?? '';
    expect(await cookie()).toMatch(/HttpOnly/);
    expect(await cookie()).toMatch(/SameSite=Lax/);
    expect(await cookie()).not.toMatch(/Partitioned|SameSite=None/);
    config.deployment.crossSiteCookies = true;
    try {
      const framed = await cookie();
      for (const attribute of ['HttpOnly', 'Secure', 'Partitioned', 'SameSite=None']) expect(framed).toContain(attribute);
    } finally {
      config.deployment.crossSiteCookies = false;
    }
  });

  it('sends hardened headers and hides the framework', async () => {
    const res = await new Client().raw('GET', '/api/public/config');
    expect(res.headers.get('x-powered-by')).toBeNull();
    expect(res.headers.get('content-security-policy')).toContain("default-src 'self'");
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('permissions-policy')).toBe('camera=(self), microphone=(), geolocation=(), payment=()'); // the QR scanner needs the camera, on this site only
    const cfg = await res.json();
    expect(cfg.simulation).toBe(true);
    expect(cfg.notice).toContain('SIMULATION');
  });

  it('signs a customer in with a one-time code on a new device and exposes only their own data', async () => {
    const c = new Client();
    await c.signIn('cust1@example.test', alice.userId);
    const me = await c.call('GET', '/api/auth/me');
    expect(me.data.actor.kind).toBe('CUSTOMER');
    expect(me.data.profile.fullName).toBe('Alice Http');
    const ov = await c.call('GET', '/api/me/overview');
    expect(ov.status).toBe(200);
    expect(ov.data.accounts[0].ledger).toBe(50_000);
    // Another customer's account is invisible.
    const other = await c.call('GET', `/api/me/accounts/${bob.account.id}`);
    expect(other.status).toBe(404);
    // Customers cannot reach staff endpoints.
    expect((await c.call('GET', '/api/admin/dashboard')).status).toBe(403);
  });

  it('requires the CSRF token on state-changing requests from a signed-in session', async () => {
    const c = new Client();
    await c.signIn('cust1@example.test', alice.userId);
    const res = await c.call('POST', '/api/me/transfers/lookup', { accountNumber: bob.account.account_number }, { csrf: false });
    expect(res.status).toBe(403);
    expect(res.data.error.code).toBe('CSRF');
    const ok = await c.call('POST', '/api/me/transfers/lookup', { accountNumber: bob.account.account_number });
    expect(ok.status).toBe(200);
    expect(ok.data.accountName).toBe('Bob Http');
  });

  it('applies a transfer once even when the request is retried, and rejects a missing idempotency key', async () => {
    const c = new Client();
    await c.signIn('cust1@example.test', alice.userId);
    const body = { fromAccountId: alice.account.id, toAccountNumber: bob.account.account_number, amount: 2_500, narrative: 'Retry test', pin: PIN };
    expect((await c.call('POST', '/api/me/transfers', body)).status).toBe(400);
    const key = idem();
    const first = await c.call('POST', '/api/me/transfers', body, { idem: key });
    expect(first.status).toBe(201);
    const second = await c.call('POST', '/api/me/transfers', body, { idem: key });
    expect(second.status).toBe(201);
    expect(second.headers.get('idempotent-replay')).toBe('true');
    expect(second.data.reference).toBe(first.data.reference);
    const bal = await c.call('GET', `/api/me/accounts/${alice.account.id}`);
    expect(bal.data.account.ledger).toBe(50_000 - 2_500 - 25); // charged once, not twice: US$25.00 plus the 1% fee
    // Same key, different request: refused.
    const reused = await c.call('POST', '/api/me/transfers', { ...body, amount: 3_000 }, { idem: key });
    expect(reused.status).toBe(422);
    expect(reused.data.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  it('returns validation errors by field and a clear message for a wrong PIN', async () => {
    const c = new Client();
    await c.signIn('cust1@example.test', alice.userId);
    const bad = await c.call('POST', '/api/me/transfers', { fromAccountId: alice.account.id, toAccountNumber: 'abc', amount: -5, pin: '12' }, { idem: idem() });
    expect(bad.status).toBe(422);
    expect(bad.data.error.details.toAccountNumber).toBeTruthy();
    const wrong = await c.call('POST', '/api/me/transfers', { fromAccountId: alice.account.id, toAccountNumber: bob.account.account_number, amount: 1_000, pin: '1357' }, { idem: idem() });
    expect(wrong.status).toBe(401);
    expect(wrong.data.error.code).toBe('BAD_PIN');
  });

  it('runs the deposit workflow across customer and staff and issues a PDF receipt', async () => {
    const cust = new Client();
    await cust.signIn('cust2@example.test', bob.userId);
    const dep = await cust.call('POST', '/api/me/deposits', { accountId: bob.account.id, amount: 12_000, channel: 'BANK_TRANSFER', channelReference: 'FBC123' }, { idem: idem() });
    expect(dep.status).toBe(201);
    const staff = new Client();
    await staff.signIn(officer.label === 'Officer' ? 'staff2@tatmaq.test' : '', officer.userId);
    const verified = await staff.call('POST', `/api/admin/deposits/${dep.data.id}/verify`, {});
    expect(verified.status).toBe(200);
    expect(verified.data.status).toBe('POSTED');
    const receipt = await cust.call('GET', `/api/me/deposits/${dep.data.id}/receipt`);
    expect(receipt.status).toBe(200);
    expect((receipt.data as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
    expect(receipt.headers.get('content-type')).toContain('application/pdf');
  });

  it('downloads statements as PDF and CSV', async () => {
    const c = new Client();
    await c.signIn('cust1@example.test', alice.userId);
    const today = (await one<{ value: string }>(pool, `SELECT value FROM system_settings WHERE key = 'system.business_date'`))!.value;
    const pdf = await c.call('GET', `/api/me/accounts/${alice.account.id}/statement?from=2026-01-01&to=${today}&format=pdf`);
    expect(pdf.status).toBe(200);
    expect((pdf.data as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
    const csv = await c.call('GET', `/api/me/accounts/${alice.account.id}/statement?from=2026-01-01&to=${today}&format=csv`);
    expect(csv.status).toBe(200);
    expect(csv.data).toContain('Closing balance');
  });

  it('enforces staff permissions by role', async () => {
    const off = new Client();
    await off.signIn('staff2@tatmaq.test', officer.userId);
    expect((await off.call('GET', '/api/admin/deposits')).status).toBe(200);
    expect((await off.call('POST', '/api/admin/loans/applications/1/decide', { decision: 'APPROVE', notes: 'x' })).status).toBe(403);
    expect((await off.call('GET', '/api/admin/staff')).status).toBe(403);
    expect((await off.call('GET', '/api/admin/reports/trial-balance')).status).toBe(200);
    const fin = new Client();
    await fin.signIn('staff3@tatmaq.test', finance.userId);
    const tb = await fin.call('GET', '/api/admin/reports/trial-balance?currency=USD');
    expect(tb.status).toBe(200);
    expect(tb.data.report.meta.balanced).toBe(true);
    const csv = await fin.call('GET', '/api/admin/reports/trial-balance?currency=USD&format=csv');
    expect(csv.data).toContain('Debit');
    expect((await fin.call('GET', '/api/admin/audit')).status).toBe(403);
    const root = new Client();
    await root.signIn('staff1@tatmaq.test', admin.userId);
    const chain = await root.call('GET', '/api/admin/audit/verify');
    expect(chain.data.valid).toBe(true);
    const gate = await root.call('GET', '/api/admin/settings');
    expect(gate.data.gate.liveAllowed).toBe(false);
    // A demo installation can never go live, whoever asks.
    const live = await root.call('POST', '/api/admin/go-live/request', { pin: PIN, code: '123456', typedName: 'Admin', attestation: gate.data.gate.attestation });
    expect(live.status).toBe(409);
    expect(live.data.error.code).toBe('BAD_STATE');
  });

  it('locks an account after repeated wrong passwords', async () => {
    const c = new Client();
    for (let i = 0; i < 5; i++) {
      const r = await c.call('POST', '/api/auth/login', { identifier: 'cust2@example.test', password: 'Wrong-Password-1!' });
      expect(r.status).toBe(401);
    }
    const locked = await c.call('POST', '/api/auth/login', { identifier: 'cust2@example.test', password: PASSWORD });
    expect(locked.status).toBe(429);
    await pool.query('UPDATE users SET failed_logins = 0, locked_until = NULL WHERE id = $1', [bob.userId]);
  });
});
