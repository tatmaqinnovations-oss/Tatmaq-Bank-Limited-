import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { config } from '../src/config';
import { one, pool, query } from '../src/db/pool';
import { createApp } from '../src/app';
import { resetRuntimeCache, runtimeState } from '../src/runtime';
import { Client } from './client';
import { bootstrap } from './helpers';

const TOKEN = process.env.SETUP_TOKEN!;
const CRON = process.env.CRON_SECRET!;

let server: Server;
let base: string;

describe('first-run setup of an empty deployment', () => {
  beforeAll(async () => {
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    resetRuntimeCache();
    server = createApp().listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await new Promise((r) => server.close(r));
  });

  it('answers with a clear status instead of errors while nothing is set up', async () => {
    const c = new Client(base);
    expect((await c.call('GET', '/api/health')).data).toEqual({ ok: true });
    const cfg = await c.call('GET', '/api/public/config');
    expect(cfg.status).toBe(200);
    expect(cfg.data).toMatchObject({ ready: false, state: 'NOT_INITIALISED' });
    for (const [method, path] of [['GET', '/api/admin/dashboard'], ['GET', '/api/me/overview'], ['POST', '/api/auth/login'], ['GET', '/api/public/tariff']] as const) {
      const res = await c.call(method, path, method === 'POST' ? { identifier: 'a@b.test', password: 'x' } : undefined);
      expect(res.status, path).toBe(503);
      expect(res.data.error.code, path).toBe('NOT_INITIALISED');
    }
    expect((await c.call('GET', '/api/setup/status')).data).toMatchObject({ state: 'NOT_INITIALISED', initialised: false, adminExists: false, done: false, setupTokenConfigured: true, mode: null });
  });

  it('wants the setup token for everything it does', async () => {
    const c = new Client(base);
    expect((await c.call('POST', '/api/setup/initialise', { token: 'wrong' })).data.error.code).toBe('BAD_SETUP_TOKEN');
    expect((await c.call('POST', '/api/setup/admin', { token: 'wrong', fullName: 'Nobody Here', email: 'n@x.test', phone: '0771111111', password: 'Sup3r-Secret-Pass!' })).status).toBe(401);
    const saved = config.deployment.setupToken;
    config.deployment.setupToken = undefined;
    try {
      const off = await c.call('POST', '/api/setup/initialise', { token: TOKEN });
      expect(off.status).toBe(403);
      expect(off.data.error.code).toBe('SETUP_DISABLED');
      expect((await c.call('GET', '/api/setup/status')).data.setupTokenConfigured).toBe(false);
    } finally {
      config.deployment.setupToken = saved;
    }
    expect((await query(pool, `SELECT to_regclass('public.users') AS t`))[0]!.t).toBeNull(); // nothing was created
  });

  it('prepares the database and puts the installation in SETUP mode with reference data and no people or money', async () => {
    const c = new Client(base);
    const res = await c.call('POST', '/api/setup/initialise', { token: TOKEN });
    expect(res.status).toBe(200);
    expect(res.data.migrations.length).toBeGreaterThanOrEqual(9);
    expect(res.data.mode).toBe('created');

    const cfg = (await c.call('GET', '/api/public/config')).data;
    expect(cfg).toMatchObject({ ready: true, mode: 'SETUP', simulation: false, registrationOpen: false, demo: null, features: { moneyMovement: false, cards: true, qrPayments: false, loans: false } });
    expect(cfg.notice).toContain('not yet taking money');
    expect(cfg.emailRequired).toBe(true); // no SMS provider: codes go by email

    // Reference data exists; people, customers and money do not. The business date starts today so end of day will run for the days that pass.
    const counts = await one<any>(pool, `SELECT (SELECT count(*) FROM ledger_accounts WHERE kind = 'SYSTEM') AS chart, (SELECT count(*) FROM roles) AS roles, (SELECT count(*) FROM savings_products) AS products,
      (SELECT count(*) FROM users) AS users, (SELECT count(*) FROM customers) AS customers, (SELECT count(*) FROM journal_entries) AS entries`);
    expect(counts.chart).toBeGreaterThan(20);
    expect(counts.roles).toBe(3);
    expect(counts.products).toBeGreaterThan(5);
    expect([counts.users, counts.customers, counts.entries]).toEqual([0, 0, 0]);
    expect((await one<any>(pool, `SELECT value FROM system_settings WHERE key = 'system.business_date'`)).value).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(await one(pool, `SELECT 1 FROM system_settings WHERE key = 'demo.hints'`)).toBeUndefined();

    // Applying it again is harmless.
    expect((await c.call('POST', '/api/setup/initialise', { token: TOKEN })).data.migrations).toEqual([]);
  });

  it('creates the first Super Administrator once, with a password they chose, and then closes itself', async () => {
    const c = new Client(base);
    const admin = { token: TOKEN, fullName: 'Founder One', email: 'founder@tatmaq.example', phone: '0771234567', password: 'A-Very-Long-Passphrase-42' };
    expect((await c.call('POST', '/api/setup/admin', { ...admin, password: 'short' })).status).toBe(422);
    const weak = await c.call('POST', '/api/setup/admin', { ...admin, password: 'Founder-Tatmaq-1' });
    expect(weak.status).toBe(400);
    expect(weak.data.error.code).toBe('WEAK_PASSWORD');

    const ok = await c.call('POST', '/api/setup/admin', admin);
    expect(ok.status).toBe(201);
    const user = await one<any>(pool, `SELECT u.must_change_password, u.pin_hash, u.status, e.full_name FROM users u JOIN employees e ON e.user_id = u.id WHERE u.username = 'founder@tatmaq.example'`);
    expect(user).toMatchObject({ must_change_password: false, pin_hash: null, status: 'ACTIVE', full_name: 'Founder One' });
    expect(await one(pool, `SELECT 1 FROM audit_logs WHERE action = 'SETUP_COMPLETED'`)).toBeTruthy();

    const again = await c.call('POST', '/api/setup/admin', { ...admin, email: 'second@tatmaq.example', phone: '0772345678' });
    expect(again.status).toBe(409);
    expect(again.data.error.code).toBe('ALREADY_SET_UP');
    expect((await c.call('POST', '/api/setup/initialise', { token: TOKEN })).data.error.code).toBe('ALREADY_SET_UP');
    expect((await c.call('GET', '/api/setup/status')).data).toMatchObject({ state: 'READY', done: true, adminExists: true, mode: 'SETUP', problems: [] });

    // The new administrator signs in and is taken straight to authenticator set-up.
    const login = await c.call('POST', '/api/auth/login', { identifier: 'founder@tatmaq.example', password: admin.password });
    expect(login.data.enrolmentRequired).toBe(true);
  });

  it('runs the daily job for the host scheduler, and only for the holder of the secret', async () => {
    const c = new Client(base);
    expect((await c.call('GET', '/api/cron/daily')).status).toBe(401);
    expect((await c.raw('GET', '/api/cron/daily', undefined, { authorization: 'Bearer nope' })).status).toBe(401);
    const saved = config.deployment.cronSecret;
    config.deployment.cronSecret = undefined;
    expect((await c.raw('GET', '/api/cron/daily', undefined, { authorization: `Bearer ${CRON}` })).status).toBe(503);
    config.deployment.cronSecret = saved;
    const res = await c.raw('GET', '/api/cron/daily', undefined, { authorization: `Bearer ${CRON}` });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, rolledDays: 0, outbox: { sent: 0, failed: 0 } });
    expect(await one(pool, `SELECT 1 FROM job_runs WHERE job = 'daily' AND ok`)).toBeTruthy();
    // Behind a Vercel cron the request is a plain GET; a POST works too, for anything else that holds the secret.
    expect((await c.raw('POST', '/api/cron/daily', undefined, { authorization: `Bearer ${CRON}` })).status).toBe(200);
  });
});

describe('what stops a deployment from serving', () => {
  beforeAll(async () => {
    await bootstrap('SETUP');
    server = createApp().listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await new Promise((r) => server.close(r));
  });

  it('refuses a database full of demo data when simulation is not allowed', async () => {
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await bootstrap('SIMULATION');
    config.deployment.allowSimulation = false;
    try {
      resetRuntimeCache();
      const rt = await runtimeState(true);
      expect(rt.state).toBe('SIMULATION_BLOCKED');
      const cfg = (await new Client(base).call('GET', '/api/public/config')).data;
      expect(cfg).toMatchObject({ ready: false, state: 'SIMULATION_BLOCKED' });
      expect(cfg.message).toContain('simulated demo data');
      expect((await new Client(base).call('GET', '/api/auth/me')).status).toBe(503);
    } finally {
      config.deployment.allowSimulation = true;
      resetRuntimeCache();
    }
    expect((await runtimeState(true)).state).toBe('READY');
  });

  it('notices missing settings, pending database updates and an unreachable database', async () => {
    await bootstrap('SETUP');
    config.problems.push('DOC_ENCRYPTION_KEY is not set');
    try {
      const rt = await runtimeState(true);
      expect(rt).toMatchObject({ state: 'CONFIG_INCOMPLETE', problems: ['DOC_ENCRYPTION_KEY is not set'] });
      expect((await new Client(base).call('GET', '/api/setup/status')).data.problems).toEqual(['DOC_ENCRYPTION_KEY is not set']);
      expect((await new Client(base).call('GET', '/api/me/overview')).data.error.code).toBe('CONFIG_INCOMPLETE');
    } finally {
      config.problems.pop();
    }

    await query(pool, `DELETE FROM schema_migrations WHERE name = '007_backups.sql'`);
    const pending = await runtimeState(true);
    expect(pending).toMatchObject({ state: 'MIGRATION_NEEDED', problems: ['007_backups.sql'] });
    await query(pool, `INSERT INTO schema_migrations (name) VALUES ('007_backups.sql')`);
    expect((await runtimeState(true)).state).toBe('READY');
  });
});
