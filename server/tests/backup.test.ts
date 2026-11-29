import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { config } from '../src/config';
import { pool, one } from '../src/db/pool';
import { createBackup, listBackups, pruneBackups, restoreBackup, restoreToolProblem, reverifyBackup, verifyBackupFile } from '../src/ops/backup';
import { Actor } from '../src/types';
import { bootstrap, makeCustomer, makeStaff } from './helpers';

let admin: Actor;
let officer: Actor;

const customers = async () => Number((await one<{ n: string }>(pool, 'SELECT count(*) AS n FROM customers'))!.n);

describe('encrypted backups', () => {
  beforeAll(async () => {
    fs.rmSync(config.backup.dir, { recursive: true, force: true });
    await bootstrap();
    admin = await makeStaff('Admin One', ['SUPER_ADMIN']);
    officer = await makeStaff('Officer Banking', ['BANKING_ADMIN']);
    await makeCustomer('Backup Customer', officer);
  });
  afterAll(async () => {
    fs.rmSync(config.backup.dir, { recursive: true, force: true });
    await pool.end();
  });

  it('takes a backup that is sealed, recorded and proven restorable', async () => {
    const run = await createBackup({ trigger: 'MANUAL', actor: admin });
    expect(run.status).toBe('OK');
    expect(run.verifiedOk).toBe(true);
    expect(run.sha256).toHaveLength(64);
    expect(run.summary).toMatchObject({ customers: 1 });
    const file = path.join(config.backup.dir, run.fileName!);
    expect(fs.statSync(file).size).toBe(run.sizeBytes);
    expect((fs.statSync(file).mode & 0o077)).toBe(0); // readable by its owner only

    // Nothing readable inside: not the format's own marker, not a customer's name.
    const bytes = fs.readFileSync(file);
    expect(bytes.subarray(0, 5).toString()).toBe('TMBK1');
    expect(bytes.includes(Buffer.from('PGDMP'))).toBe(false);
    expect(bytes.includes(Buffer.from('Backup Customer'))).toBe(false);

    const audited = await one<{ n: string }>(pool, `SELECT count(*) AS n FROM audit_logs WHERE action = 'BACKUP_CREATED'`);
    expect(Number(audited!.n)).toBe(1);
  });

  it('detects a single altered byte, and refuses the wrong key', async () => {
    const [run] = await listBackups();
    const original = path.join(config.backup.dir, run!.fileName!);
    const damaged = path.join(os.tmpdir(), `damaged-${Date.now()}.tar.enc`);
    const bytes = Buffer.from(fs.readFileSync(original));
    bytes[Math.floor(bytes.length / 2)] ^= 0x01;
    fs.writeFileSync(damaged, bytes);
    const bad = await verifyBackupFile(damaged);
    expect(bad.ok).toBe(false);
    expect(bad.message).toMatch(/integrity check/);
    fs.rmSync(damaged);

    const wrongKey = await verifyBackupFile(original, crypto.randomBytes(32));
    expect(wrongKey.ok).toBe(false);
    expect(wrongKey.message).toMatch(/integrity check|different key/);

    const notOurs = path.join(os.tmpdir(), `notes-${Date.now()}.txt`);
    fs.writeFileSync(notOurs, 'this is not a backup file at all, just some ordinary text');
    expect((await verifyBackupFile(notOurs)).message).toMatch(/not a Tatmaq backup/);
    fs.rmSync(notOurs);
  });

  it('re-verifies a stored backup on request and notices when its file has gone', async () => {
    const [run] = await listBackups();
    expect((await reverifyBackup(run!.id, admin)).verifiedOk).toBe(true);
    const file = path.join(config.backup.dir, run!.fileName!);
    fs.renameSync(file, `${file}.moved`);
    const missing = await reverifyBackup(run!.id, admin);
    expect(missing.verifiedOk).toBe(false);
    expect(missing.error).toMatch(/missing/);
    fs.renameSync(`${file}.moved`, file);
    expect((await reverifyBackup(run!.id, admin)).verifiedOk).toBe(true);
  });

  it('restores the system to the moment of the backup, and will not overwrite data unless told to', async () => {
    const run = (await listBackups())[0]!;
    const file = path.join(config.backup.dir, run.fileName!);
    expect(await customers()).toBe(1);
    await makeCustomer('Later Customer', officer); // added after the backup was taken
    expect(await customers()).toBe(2);

    await expect(restoreBackup({ file, databaseUrl: config.databaseUrl })).rejects.toThrow(/already contains data/);
    expect(await customers()).toBe(2); // refused, nothing changed

    const uploads = fs.mkdtempSync(path.join(os.tmpdir(), 'restored-uploads-'));
    const out = await restoreBackup({ file, databaseUrl: config.databaseUrl, uploadsDir: uploads, force: true });
    expect(out.tables).toBeGreaterThan(30);
    expect(await customers()).toBe(1);
    expect(await listBackups()).toHaveLength(0); // history is as it stood when the dump began; the dump never holds a record of itself
    expect(await one(pool, `SELECT 1 FROM customers WHERE full_name = 'Later Customer'`)).toBeUndefined();
    expect(await one(pool, `SELECT 1 FROM customers WHERE full_name = 'Backup Customer'`)).toBeTruthy();
    expect(fs.readdirSync(uploads).length).toBe(out.documents); // the stored documents came back too
    fs.rmSync(uploads, { recursive: true, force: true });

    // The ledger came back whole.
    const t = await one<{ d: string; c: string }>(pool, 'SELECT COALESCE(SUM(debit),0) AS d, COALESCE(SUM(credit),0) AS c FROM ledger_lines');
    expect(t!.d).toBe(t!.c);
  });

  it('keeps only the newest backups on disk and records what it removed', async () => {
    for (let i = 0; i < 3; i++) await createBackup({ trigger: 'MANUAL', actor: admin });
    const before = (await listBackups()).filter((r) => r.status === 'OK' && !r.prunedAt);
    expect(before).toHaveLength(3);
    const removed = await pruneBackups(2);
    expect(removed).toBe(before.length - 2);
    const after = await listBackups();
    const kept = after.filter((r) => r.status === 'OK' && !r.prunedAt);
    expect(kept).toHaveLength(2);
    for (const r of kept) expect(fs.existsSync(path.join(config.backup.dir, r.fileName!))).toBe(true);
    for (const r of after.filter((x) => x.prunedAt)) expect(fs.existsSync(path.join(config.backup.dir, r.fileName!))).toBe(false);
    expect(after[0]!.id).toBeGreaterThan(after[after.length - 1]!.id); // newest first
  });
});

describe('restore tool check', () => {
  it('explains plainly when pg_restore is newer than the database, and says nothing when they fit', () => {
    expect(restoreToolProblem(18, 15)).toMatch(/PostgreSQL 18.*runs PostgreSQL 15.*Install the PostgreSQL 15 client tools/);
    expect(restoreToolProblem(17, 16)).toMatch(/cannot restore into an older server/);
    expect(restoreToolProblem(15, 15)).toBeNull();
    expect(restoreToolProblem(16, 15)).toBeNull(); // older than 17 sends nothing an older server rejects
    expect(restoreToolProblem(18, 17)).toBeNull();
    expect(restoreToolProblem(17, 18)).toBeNull();
  });
});
