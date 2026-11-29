import fs from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { config } from '../src/config';
import { connectionOptions, tlsPosture } from '../src/db/connection';
import { exposureReport, hardenSchema, migrationFiles, migrationStatus, runMigrations } from '../src/db/migrate';
import { one, pool, query, withTx } from '../src/db/pool';
import { PostgresStore, purgeRateLimits } from '../src/http/ratelimit';
import { dailyDue, runDailyJobs } from '../src/ops/jobs';
import { readDocumentUnchecked, storeDocument } from '../src/services/documents';
import { setBusinessDate } from '../src/services/settings';
import { importStatement, parseDate, parseMoney, parseStatement } from '../src/services/statementImport';
import { referencesIn, listStatementLines } from '../src/services/recon';
import { processManualPayout, requestWithdrawal } from '../src/services/withdrawals';
import { cancelWithdrawal } from '../src/services/withdrawals';
import { addDays, todayCAT } from '../src/lib/dates';
import { NO_CTX } from '../src/types';
import { bootstrap, deposit, fundInstitution, goLive, makeCustomer, makeStaff, PIN } from './helpers';

const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('not really a picture, but it has the right signature')]);

describe('database connections', () => {
  const remote = 'postgres://postgres.abcd:p%40ss%2Fword@aws-0-eu.pooler.supabase.com:6543/postgres?sslmode=require';

  it('encrypts anything that is not on this machine, and decodes the URL properly', () => {
    const o = connectionOptions(remote, { ssl: 'auto', caCert: undefined });
    expect(o).toMatchObject({ host: 'aws-0-eu.pooler.supabase.com', port: 6543, user: 'postgres.abcd', password: 'p@ss/word', database: 'postgres' });
    expect(o.ssl).toEqual({ rejectUnauthorized: false });
    expect(connectionOptions('postgres://u:p@127.0.0.1/db', { ssl: 'auto' }).ssl).toBe(false);
    expect(connectionOptions('postgres://u:p@localhost:5433/db', { ssl: 'auto' })).toMatchObject({ port: 5433, ssl: false });
  });

  it('checks the certificate whenever it is given a CA, or asked to', () => {
    const ca = '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----';
    expect(connectionOptions(remote, { ssl: 'auto', caCert: ca }).ssl).toEqual({ rejectUnauthorized: true, ca });
    expect(connectionOptions(remote, { ssl: 'verify' }).ssl).toEqual({ rejectUnauthorized: true });
    expect(connectionOptions(remote, { ssl: 'require', caCert: ca }).ssl).toEqual({ rejectUnauthorized: false });
    expect(connectionOptions(remote, { ssl: 'disable' }).ssl).toBe(false);
  });

  it('reports how a connection is protected', () => {
    expect(tlsPosture('postgres://u:p@127.0.0.1/db')).toBe('local');
    expect(tlsPosture('')).toBe('plain');
    expect(tlsPosture(remote)).toBe('encrypted');
  });
});

describe('the schema is applied once, in order, and closed to the public Data API', () => {
  it('survives two deployments migrating at the same moment', async () => {
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    const [a, b] = await Promise.all([runMigrations(), runMigrations()]);
    const everything = migrationFiles().map((m) => m.name);
    expect([...a, ...b].sort()).toEqual(everything); // each migration applied exactly once, by whichever got there first
    expect(await migrationStatus()).toEqual({ empty: false, applied: everything, pending: [] });
    expect(await runMigrations()).toEqual([]);
  });

  it('turns on row level security for every table, including ones added later', async () => {
    expect((await exposureReport()).tablesWithoutRls).toEqual([]);
    await query(pool, 'CREATE TABLE forgotten (id int)');
    expect((await exposureReport()).tablesWithoutRls).toEqual(['forgotten']);
    await hardenSchema();
    expect((await exposureReport()).tablesWithoutRls).toEqual([]);
    await query(pool, 'DROP TABLE forgotten');
  });

  it('keeps migrations additive and free of anything a managed Postgres refuses', () => {
    for (const m of migrationFiles()) {
      expect(m.sql, m.name).not.toMatch(/CREATE EXTENSION/i);
      expect(m.sql, m.name).not.toMatch(/\bDROP (TABLE|COLUMN|SCHEMA)\b/i);
    }
  });
});

describe('upgrading an installation from before modes existed', () => {
  const upTo = async (last: string) => {
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    for (const m of migrationFiles().filter((f) => f.name <= last)) await pool.query(m.sql);
  };
  const ninth = () => migrationFiles().find((m) => m.name.startsWith('009'))!.sql;

  it('keeps a demo that already has people as SIMULATION, instead of mistaking it for a new install', async () => {
    await upTo('008_online_runtime.sql');
    await query(pool, `INSERT INTO users (kind, username, password_hash) VALUES ('STAFF', 'old@demo.test', 'x')`);
    await pool.query(ninth());
    expect((await one<any>(pool, `SELECT value FROM system_settings WHERE key = 'system.mode'`)).value).toBe('SIMULATION');
  });

  it('leaves an empty database without a mode, so first-run setup applies', async () => {
    await upTo('008_online_runtime.sql');
    await pool.query(ninth());
    expect(await one(pool, `SELECT 1 FROM system_settings WHERE key = 'system.mode'`)).toBeUndefined();
  });
});

describe('documents live in the database, encrypted', () => {
  beforeAll(async () => {
    await bootstrap('SETUP');
  });

  it('stores only ciphertext, reads it back whole, and notices tampering', async () => {
    const stored = await withTx((tx) => storeDocument(tx, { kind: 'KYC_ID', customerId: null, filename: 'id.png', data: png, uploadedBy: null }));
    const row = await one<any>(pool, 'SELECT * FROM documents WHERE id = $1', [stored.id]);
    expect(row.storage_path).toBe('db');
    expect(row.is_simulated).toBe(false);
    const blob = await one<{ data: Buffer }>(pool, 'SELECT data FROM document_blobs WHERE document_id = $1', [stored.id]);
    expect(blob!.data.includes(Buffer.from('not really a picture'))).toBe(false);
    expect((await readDocumentUnchecked(stored.id)).data.equals(png)).toBe(true);

    await query(pool, 'UPDATE document_blobs SET data = set_byte(data, 3, get_byte(data, 3) # 1) WHERE document_id = $1', [stored.id]);
    await expect(readDocumentUnchecked(stored.id)).rejects.toThrow();
  });

  it('still reads files written to disk by earlier versions, and writes there when asked to', async () => {
    const saved = config.storage.driver;
    config.storage.driver = 'disk';
    try {
      const stored = await withTx((tx) => storeDocument(tx, { kind: 'KYC_ID', customerId: null, filename: 'old.png', data: png, uploadedBy: null }));
      const row = await one<any>(pool, 'SELECT storage_path FROM documents WHERE id = $1', [stored.id]);
      expect(row.storage_path).toMatch(/\.bin$/);
      expect(fs.existsSync(path.join(config.uploadDir, row.storage_path))).toBe(true);
      expect(await one(pool, 'SELECT 1 FROM document_blobs WHERE document_id = $1', [stored.id])).toBeUndefined();
      expect((await readDocumentUnchecked(stored.id)).data.equals(png)).toBe(true);
      fs.rmSync(path.join(config.uploadDir, row.storage_path));
    } finally {
      config.storage.driver = saved;
    }
  });

  it('keeps uploads under what a serverless request can carry', async () => {
    expect(config.storage.maxUploadBytes).toBeLessThanOrEqual(4 * 1024 * 1024);
    const big = Buffer.concat([png, Buffer.alloc(config.storage.maxUploadBytes)]);
    await expect(withTx((tx) => storeDocument(tx, { kind: 'KYC_ID', customerId: null, filename: 'big.png', data: big, uploadedBy: null }))).rejects.toMatchObject({ code: 'FILE_TOO_LARGE' });
  });
});

describe('request counters shared between instances', () => {
  it('counts within a window, starts again after it, and can be reset', async () => {
    const a = new PostgresStore('t');
    const b = new PostgresStore('t'); // another instance of the app
    a.init({ windowMs: 60_000 } as any);
    b.init({ windowMs: 60_000 } as any);
    expect((await a.increment('1.2.3.4')).totalHits).toBe(1);
    expect((await b.increment('1.2.3.4')).totalHits).toBe(2); // the other instance sees it
    expect((await a.increment('5.6.7.8')).totalHits).toBe(1); // another client is separate
    expect((await new PostgresStore('other').increment('1.2.3.4')).totalHits).toBe(1); // and so is another limiter
    await a.decrement('1.2.3.4');
    expect((await b.increment('1.2.3.4')).totalHits).toBe(2);
    await query(pool, `UPDATE rate_limits SET reset_at = now() - interval '1 second' WHERE key = 't:1.2.3.4'`);
    expect((await a.increment('1.2.3.4')).totalHits).toBe(1); // the window passed
    await a.resetKey('1.2.3.4');
    expect(await one(pool, `SELECT 1 FROM rate_limits WHERE key = 't:1.2.3.4'`)).toBeUndefined();
    await query(pool, `UPDATE rate_limits SET reset_at = now() - interval '2 hours'`);
    expect(await purgeRateLimits()).toBeGreaterThan(0);
  });
});

describe('the daily job', () => {
  beforeAll(async () => {
    await bootstrap('SETUP');
  });

  it('closes the days that have passed, tidies up, records every run, and is due once a day', async () => {
    const staff = await makeStaff('Daily Admin', ['SUPER_ADMIN']);
    expect(await dailyDue()).toBe(true);
    await setBusinessDate(pool, addDays(todayCAT(), -3));
    await query(pool, `INSERT INTO otp_codes (user_id, purpose, code_hash, expires_at) VALUES ($1, 'LOGIN', 'x', now() - interval '3 days')`, [staff.userId]);
    const res = await runDailyJobs('MANUAL');
    expect(res).toMatchObject({ rolledDays: 3, businessDate: todayCAT(), outbox: { sent: 0, failed: 0 }, cleaned: { codes: 1 } });
    expect(await query(pool, 'SELECT 1 FROM otp_codes')).toHaveLength(0);
    expect(await query(pool, `SELECT business_date FROM eod_runs ORDER BY business_date`)).toHaveLength(3);
    expect(await dailyDue()).toBe(false);
    const runs = await query<any>(pool, `SELECT ok, detail FROM job_runs WHERE job = 'daily'`);
    expect(runs).toEqual([{ ok: true, detail: expect.objectContaining({ trigger: 'MANUAL', rolledDays: 3 }) }]);
    expect(await runDailyJobs('CRON')).toMatchObject({ rolledDays: 0 }); // nothing left to close, and no harm done
  });
});

describe('reading a bank statement', () => {
  it('understands the dates, amounts and layouts banks produce', () => {
    expect(parseDate('2026-03-31')).toBe('2026-03-31');
    expect(parseDate('31/03/2026')).toBe('2026-03-31');
    expect(parseDate('1.4.2026')).toBe('2026-04-01');
    expect(parseDate('31/02/2026')).toBeNull();
    expect(parseDate('March')).toBeNull();
    expect(parseMoney('1,234.56')).toBe(123_456);
    expect(parseMoney('(50.00)')).toBe(-5_000);
    expect(parseMoney('-0.5')).toBe(-50);
    expect(parseMoney('USD 12.30')).toBe(1_230);
    expect(parseMoney('1.234,50')).toBe(123_450);
    expect(parseMoney('250')).toBe(25_000);
    expect(parseMoney('')).toBeNull();

    const debitCredit = parseStatement('Date,Description,Reference,Debit,Credit,Balance\n2026-03-02,"EFT, John Doe",REF1,,100.00,100.00\n2026-03-03,Fee,,2.50,,97.50\n2026-03-04,Opening,,,,97.50\n');
    expect(debitCredit).toEqual([
      { valueDate: '2026-03-02', direction: 'CREDIT', amount: 10_000, reference: 'REF1', description: 'EFT, John Doe' },
      { valueDate: '2026-03-03', direction: 'DEBIT', amount: 250, reference: 'Fee', description: 'Fee' },
    ]);
    const signed = parseStatement('Transaction Date;Narrative;Amount\n03/03/2026;Salary;-1 200,00\n04/03/2026;Refund;45.00\n');
    expect(signed.map((l) => [l.direction, l.amount])).toEqual([['DEBIT', 120_000], ['CREDIT', 4_500]]);
    expect(() => parseStatement('Description,Amount\nx,1')).toThrow(/date column/);
    expect(() => parseStatement('Date,Description\n2026-03-01,x')).toThrow(/amount columns/);
    expect(() => parseStatement('Date,Debit,Credit\n2026-03-01,1,2')).toThrow(/both a debit and a credit/);
    expect(() => parseStatement('Date,Amount\nsoon,5')).toThrow(/Line 2/);
  });

  it('finds Tatmaq references however the bank wrote them', () => {
    expect(referencesIn('EFT from J DOE DEP-20261129-000123 thanks')).toEqual(['DEP-20261129-000123']);
    expect(referencesIn('dep20261129000123')).toEqual(['DEP-20261129-000123']);
    expect(referencesIn('wdr 20261129 000045 / TXN-20261130-000009')).toEqual(['WDR-20261129-000045', 'TXN-20261130-000009']);
    expect(referencesIn('invoice 20261129000123')).toEqual([]);
  });
});

describe('running without a payment partner: staff settle, the bank statement proves it', () => {
  let officer: Awaited<ReturnType<typeof makeStaff>>;
  let verifier: Awaited<ReturnType<typeof makeStaff>>;
  let finance: Awaited<ReturnType<typeof makeStaff>>;
  let ann: Awaited<ReturnType<typeof makeCustomer>>;
  let depositRef: string;

  beforeAll(async () => {
    await bootstrap('SETUP');
    await goLive();
    officer = await makeStaff('Counter Officer', ['BANKING_ADMIN']);
    verifier = await makeStaff('Verifier', ['BANKING_ADMIN']);
    finance = await makeStaff('Finance', ['FINANCE_OFFICER']);
    await fundInstitution(1_000_000);
    ann = await makeCustomer('Ann Manual', officer, { tier: 'TIER2' });
    const dep = await deposit(ann, 60_000, officer, verifier);
    depositRef = (await one<any>(pool, 'SELECT reference FROM deposits WHERE id = $1', [dep.id])).reference;
  });

  it('invents no bank statement of its own: the deposit sits unmatched until the real statement arrives', async () => {
    expect(await listStatementLines(pool, { currency: 'USD' })).toEqual([]);
    const csv = `Date,Description,Debit,Credit\n${todayCAT()},"EFT FROM ANN MANUAL ${depositRef.toLowerCase().replace(/-/g, ' ')}",,600.00\n${todayCAT()},BANK CHARGE,3.50,\n`;
    const first = await withTx((tx) => importStatement(tx, { currency: 'USD', channel: 'PARTNER_BANK', fileName: 'march.csv', data: Buffer.from(csv) }, finance, NO_CTX));
    expect(first).toMatchObject({ rows: 2, added: 2, duplicates: 0, matched: 1 });
    const lines = await listStatementLines(pool, { currency: 'USD' });
    expect(lines.find((l) => l.amount === 60_000)).toMatchObject({ status: 'MATCHED', simulated: false });
    expect(lines.find((l) => l.amount === 350)).toMatchObject({ status: 'UNMATCHED' }); // a real exception for a person to resolve

    // An overlapping statement adds only what is new.
    const second = await withTx((tx) => importStatement(tx, { currency: 'USD', channel: 'PARTNER_BANK', fileName: 'march-again.csv', data: Buffer.from(`${csv}${todayCAT()},Interest,,1.00\n`) }, finance, NO_CTX));
    expect(second).toMatchObject({ rows: 3, added: 1, duplicates: 2 });
  });

  it('holds a bank payout for staff to make, then posts it when they confirm with their PIN', async () => {
    // Under the one-time-code threshold, so it goes straight to the staff queue.
    const wd = await requestWithdrawal({ accountId: ann.account.id, amount: 9_000, method: 'BANK_TRANSFER', destination: { bankName: 'CBZ', accountNumber: '1234567', accountName: 'Ann Manual' }, pin: PIN }, ann.actor, NO_CTX);
    expect(wd).toMatchObject({ status: 'APPROVED' });
    const row = await one<any>(pool, 'SELECT * FROM withdrawals WHERE id = $1', [wd.id]);
    expect(row.status).toBe('APPROVED');
    expect(await one(pool, `SELECT 1 FROM journal_entries WHERE entry_type = 'WITHDRAWAL'`)).toBeUndefined(); // nothing paid, nothing posted

    await expect(processManualPayout(wd.id, { channelReference: 'FPB-889911', pin: '1357' }, officer, NO_CTX)).rejects.toMatchObject({ code: 'BAD_PIN' });
    const paid = await processManualPayout(wd.id, { channelReference: 'FPB-889911', pin: PIN }, officer, NO_CTX);
    expect(paid).toEqual({ status: 'PAID' });
    expect(await one<any>(pool, 'SELECT status, channel_reference, processed_by FROM withdrawals WHERE id = $1', [wd.id])).toMatchObject({ status: 'PAID', channel_reference: 'FPB-889911', processed_by: officer.userId });
    expect(await one<any>(pool, `SELECT metadata FROM journal_entries WHERE entry_type = 'WITHDRAWAL'`)).toMatchObject({ metadata: { channelReference: 'FPB-889911' } });
    await expect(processManualPayout(wd.id, { channelReference: 'AGAIN-1', pin: PIN }, officer, NO_CTX)).rejects.toMatchObject({ code: 'BAD_STATE' });

    // The bank statement then proves the payout, by the withdrawal's reference in the narrative.
    const ref = row.reference as string;
    const matched = await withTx((tx) => importStatement(tx, { currency: 'USD', channel: 'PARTNER_BANK', fileName: 'payouts.csv', data: Buffer.from(`Date,Description,Debit,Credit\n${todayCAT()},"PAYMENT TO ANN ${ref}",90.00,\n`) }, finance, NO_CTX));
    expect(matched.matched).toBe(1);
  });

  it('lets the customer withdraw a request staff have not paid yet, and nobody pay their own', async () => {
    const wd = await requestWithdrawal({ accountId: ann.account.id, amount: 2_000, method: 'MOBILE_MONEY', destination: { provider: 'EcoCash', number: '0771234567' }, pin: PIN }, ann.actor, NO_CTX);
    expect(wd.status).toBe('APPROVED');
    await expect(processManualPayout(wd.id, { channelReference: 'EC-1', pin: PIN }, ann.actor, NO_CTX)).rejects.toMatchObject({ status: 403 });
    await cancelWithdrawal(wd.id, ann.actor, NO_CTX);
    expect((await one<any>(pool, 'SELECT status FROM withdrawals WHERE id = $1', [wd.id])).status).toBe('CANCELLED');
    const cash = await requestWithdrawal({ accountId: ann.account.id, amount: 2_000, method: 'CASH_OFFICE', pin: PIN }, ann.actor, NO_CTX);
    await expect(processManualPayout(cash.id, { channelReference: 'N/A-1', pin: PIN }, officer, NO_CTX)).rejects.toMatchObject({ code: 'WRONG_METHOD' });
  });
});
