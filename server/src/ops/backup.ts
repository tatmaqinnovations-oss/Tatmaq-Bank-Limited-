import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import pg from 'pg';
import { config } from '../config';
import { connectionOptions } from '../db/connection';
import { sessionPool } from '../db/migrate';
import { one, pool, query, withTx } from '../db/pool';
import { audit } from '../services/audit';
import { notifyStaffWith } from '../services/notifications';
import { Actor, NO_CTX, SYSTEM_ACTOR } from '../types';

const exec = promisify(execFile);

/**
 * Encrypted backups. One backup is a single file holding the whole database (pg_dump) and every uploaded document (already encrypted
 * with the document key), sealed with AES-256-GCM under a separate backup key. The authentication tag means any change to the file, even
 * one flipped bit, is detected. Secrets (the peppers and the keys) are deliberately NOT inside the file: keep them in a secret manager,
 * apart from the backups, or the backups are useless to a thief and to you alike.
 */
const MAGIC = Buffer.from('TMBK1\n');
const TAG_BYTES = 16;

export interface BackupRun {
  id: number; startedAt: string; finishedAt: string | null; status: 'RUNNING' | 'OK' | 'FAILED'; trigger: 'SCHEDULED' | 'MANUAL'; fileName: string | null; sizeBytes: number | null;
  sha256: string | null; summary: Record<string, number> | null; verifiedAt: string | null; verifiedOk: boolean | null; error: string | null; prunedAt: string | null;
}

const view = (r: any): BackupRun => ({
  id: r.id, startedAt: r.started_at, finishedAt: r.finished_at, status: r.status, trigger: r.trigger, fileName: r.file_name, sizeBytes: r.size_bytes === null ? null : Number(r.size_bytes),
  sha256: r.sha256, summary: r.summary, verifiedAt: r.verified_at, verifiedOk: r.verified_ok, error: r.error, prunedAt: r.pruned_at,
});

/** Connection settings as PG* variables, so the database password is never on a command line where other users could read it. */
function pgEnv(url: string): NodeJS.ProcessEnv {
  const u = new URL(url);
  const local = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(u.hostname);
  // A database on another machine is always reached over TLS; DATABASE_SSL=disable is the one explicit way out.
  const sslmode = config.database.ssl === 'disable' ? 'disable' : local ? (u.searchParams.get('sslmode') ?? process.env.PGSSLMODE ?? 'prefer') : 'require';
  return { ...process.env, PGHOST: u.hostname, PGPORT: u.port || '5432', PGUSER: decodeURIComponent(u.username), PGPASSWORD: decodeURIComponent(u.password), PGDATABASE: decodeURIComponent(u.pathname.slice(1)), PGSSLMODE: sslmode };
}

async function run(cmd: string, args: string[], env?: NodeJS.ProcessEnv) {
  try {
    return await exec(cmd, args, { env, maxBuffer: 32 * 1024 * 1024 });
  } catch (e: any) {
    throw new Error(`${cmd} failed: ${String(e.stderr || e.message).trim().split('\n').slice(-3).join(' ')}`);
  }
}

// ----------------------------------------------------------------------------- sealing and opening a file

export async function encryptFile(src: string, dest: string, key: Buffer): Promise<void> {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const out = fs.createWriteStream(dest, { mode: 0o600 });
  out.write(Buffer.concat([MAGIC, iv]));
  await pipeline(fs.createReadStream(src), cipher, out, { end: false });
  out.end(cipher.getAuthTag());
  await new Promise<void>((resolve, reject) => { out.on('finish', resolve); out.on('error', reject); });
}

/** Throws if the file is not one of ours, was damaged or altered, or was sealed with a different key. */
export async function decryptFile(src: string, dest: string, key: Buffer): Promise<void> {
  const size = fs.statSync(src).size;
  const headerLen = MAGIC.length + 12;
  if (size < headerLen + TAG_BYTES) throw new Error('That is not a Tatmaq backup file');
  const fd = fs.openSync(src, 'r');
  const header = Buffer.alloc(headerLen);
  const tag = Buffer.alloc(TAG_BYTES);
  fs.readSync(fd, header, 0, headerLen, 0);
  fs.readSync(fd, tag, 0, TAG_BYTES, size - TAG_BYTES);
  fs.closeSync(fd);
  if (!header.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error('That is not a Tatmaq backup file');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, header.subarray(MAGIC.length));
  decipher.setAuthTag(tag);
  try {
    await pipeline(fs.createReadStream(src, { start: headerLen, end: size - TAG_BYTES - 1 }), decipher, fs.createWriteStream(dest, { mode: 0o600 }));
  } catch {
    throw new Error('The backup failed its integrity check: it was altered, damaged, or sealed with a different key');
  }
}

async function sha256File(file: string): Promise<string> {
  const h = crypto.createHash('sha256');
  await pipeline(fs.createReadStream(file), h);
  return h.digest('hex');
}

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tatmaq-backup-'));
const rm = (dir: string) => fs.rmSync(dir, { recursive: true, force: true });

function countFiles(dir: string): number {
  if (!fs.existsSync(dir)) return 0;
  return fs.readdirSync(dir, { withFileTypes: true }).reduce((n, e) => n + (e.isDirectory() ? countFiles(path.join(dir, e.name)) : 1), 0);
}

// ----------------------------------------------------------------------------- verification

/** Opens the backup and proves it can be restored: the seal is intact, the archive lists the database and the pg_restore catalogue reads. */
export async function verifyBackupFile(file: string, key = config.secrets.backupKey): Promise<{ ok: boolean; message: string; tables?: number; documents?: number }> {
  const dir = tmp();
  try {
    await decryptFile(file, path.join(dir, 'bundle.tar'), key);
    const listing = (await run('tar', ['-tf', path.join(dir, 'bundle.tar')])).stdout.split('\n').filter(Boolean);
    if (!listing.includes('database.dump')) return { ok: false, message: 'The backup does not contain a database dump' };
    await run('tar', ['-xf', path.join(dir, 'bundle.tar'), '-C', dir, 'database.dump']);
    const catalogue = (await run('pg_restore', ['--list', path.join(dir, 'database.dump')])).stdout;
    const tables = (catalogue.match(/ TABLE public /g) ?? []).length;
    if (tables < 10) return { ok: false, message: `The database dump looks incomplete (${tables} tables)` };
    return { ok: true, message: 'The backup is intact and restorable', tables, documents: listing.filter((n) => n.startsWith('uploads/') && !n.endsWith('/')).length };
  } catch (e: any) {
    return { ok: false, message: e.message };
  } finally {
    rm(dir);
  }
}

// ----------------------------------------------------------------------------- creating and listing

export async function listBackups(limit = 30): Promise<BackupRun[]> {
  return (await query<any>(pool, 'SELECT * FROM backup_runs ORDER BY id DESC LIMIT $1', [limit])).map(view);
}

/**
 * Takes a backup now, proves it is restorable, applies the retention rule and records the result. Failures are recorded and staff are told.
 * The record is written only once the file exists, so a backup never contains a half-finished entry about itself.
 */
export async function createBackup(opts: { trigger: 'SCHEDULED' | 'MANUAL'; actor?: Actor | null } = { trigger: 'SCHEDULED' }): Promise<BackupRun> {
  const actor = opts.actor ?? SYSTEM_ACTOR;
  const startedAt = new Date();
  // One backup at a time, across every process. A session-level lock needs a real session, so it is taken over the session connection
  // (DATABASE_SESSION_URL), never through a transaction pooler.
  const lockPool = sessionPool();
  const lock = await lockPool.connect();
  const dir = tmp();
  try {
    const got = await lock.query('SELECT pg_try_advisory_lock(7003) AS ok');
    if (!got.rows[0].ok) throw new Error('A backup is already running');
    fs.mkdirSync(config.backup.dir, { recursive: true, mode: 0o700 });
    // Only Tatmaq's own schema: a managed Postgres (Supabase) also holds schemas of its own that a restore elsewhere cannot recreate. Privileges
    // are left out so the dump never names a role the restore target does not have; row level security stays in it.
    await run('pg_dump', ['-Fc', '--no-owner', '--no-privileges', '--schema=public', '-f', path.join(dir, 'database.dump')], pgEnv(config.database.sessionUrl));
    // Documents live in the database (and so in the dump). Files on disk exist only for installations that chose DOCUMENT_STORAGE=disk.
    const tarArgs = ['-cf', path.join(dir, 'bundle.tar'), '-C', dir, 'database.dump'];
    if (fs.existsSync(path.join(config.dataDir, 'uploads'))) tarArgs.push('-C', config.dataDir, 'uploads');
    await run('tar', tarArgs);
    const stamp = startedAt.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
    const fileName = `tatmaq-backup-${stamp}-${crypto.randomBytes(3).toString('hex')}.tar.enc`;
    const dest = path.join(config.backup.dir, fileName);
    await encryptFile(path.join(dir, 'bundle.tar'), dest, config.secrets.backupKey);
    const counts = await one<any>(pool, `SELECT (SELECT count(*) FROM customers) AS customers, (SELECT count(*) FROM accounts) AS accounts, (SELECT count(*) FROM journal_entries) AS journal_entries, (SELECT count(*) FROM documents) AS documents`);
    const summary = { customers: Number(counts.customers), accounts: Number(counts.accounts), journalEntries: Number(counts.journal_entries), documents: Number(counts.documents), uploadedFiles: countFiles(path.join(config.dataDir, 'uploads')) };
    const check = await verifyBackupFile(dest);
    const saved = await one<any>(
      pool,
      `INSERT INTO backup_runs (started_at, finished_at, status, trigger, triggered_by, file_name, size_bytes, sha256, summary, verified_at, verified_ok, error)
       VALUES ($1, now(), 'OK', $2, $3, $4, $5, $6, $7::jsonb, now(), $8, $9) RETURNING *`,
      [startedAt, opts.trigger, actor.userId > 0 ? actor.userId : null, fileName, fs.statSync(dest).size, await sha256File(dest), JSON.stringify(summary), check.ok, check.ok ? null : check.message],
    );
    if (!check.ok) throw new Error(`The backup was written but failed verification: ${check.message}`);
    await withTx((tx) => audit(tx, { actor, ctx: NO_CTX, action: 'BACKUP_CREATED', entityType: 'backup', entityId: saved.id, summary: `Encrypted backup ${fileName} created and verified`, after: summary }));
    await pruneBackups();
    return view(saved);
  } catch (e: any) {
    const msg = String(e.message).slice(0, 500);
    const failed = await one<{ id: number }>(pool, `INSERT INTO backup_runs (started_at, finished_at, status, trigger, triggered_by, error) VALUES ($1, now(), 'FAILED', $2, $3, $4) RETURNING id`, [startedAt, opts.trigger, actor.userId > 0 ? actor.userId : null, msg]);
    await withTx(async (tx) => {
      await audit(tx, { actor, ctx: NO_CTX, action: 'BACKUP_FAILED', entityType: 'backup', entityId: failed!.id, summary: `Backup failed: ${msg.slice(0, 200)}` });
      await notifyStaffWith(tx, 'settings.manage', { category: 'SYSTEM', title: 'Backup failed', body: `The ${opts.trigger.toLowerCase()} backup did not complete: ${msg.slice(0, 160)}` });
    });
    throw e;
  } finally {
    await lock.query('SELECT pg_advisory_unlock(7003)').catch(() => undefined);
    lock.release();
    await lockPool.end().catch(() => undefined);
    rm(dir);
  }
}

/** Re-checks an existing backup file and records the outcome. Do this regularly: a backup nobody has tried to open is only a hope. */
export async function reverifyBackup(id: number, actor: Actor): Promise<BackupRun> {
  const r = await one<any>(pool, 'SELECT * FROM backup_runs WHERE id = $1', [id]);
  if (!r || r.status !== 'OK' || !r.file_name) throw new Error('That backup has no file to check');
  const file = path.join(config.backup.dir, r.file_name);
  if (!fs.existsSync(file)) {
    await query(pool, `UPDATE backup_runs SET verified_at = now(), verified_ok = FALSE, error = 'The backup file is missing from disk' WHERE id = $1`, [id]);
  } else {
    const check = await verifyBackupFile(file);
    const hashOk = (await sha256File(file)) === r.sha256;
    const ok = check.ok && hashOk;
    await query(pool, `UPDATE backup_runs SET verified_at = now(), verified_ok = $2, error = $3 WHERE id = $1`, [id, ok, ok ? null : check.ok ? 'The file no longer matches its recorded fingerprint' : check.message]);
  }
  await withTx((tx) => audit(tx, { actor, ctx: NO_CTX, action: 'BACKUP_VERIFIED', entityType: 'backup', entityId: id, summary: `Backup ${r.file_name} re-verified` }));
  return view((await one<any>(pool, 'SELECT * FROM backup_runs WHERE id = $1', [id]))!);
}

/** Keeps the newest `keep` good backups on disk and removes the older files. The history of what ran stays in the table. */
export async function pruneBackups(keep = config.backup.keep): Promise<number> {
  const old = await query<any>(pool, `SELECT id, file_name FROM backup_runs WHERE status = 'OK' AND pruned_at IS NULL ORDER BY id DESC OFFSET $1`, [Math.max(1, keep)]);
  for (const r of old) {
    fs.rmSync(path.join(config.backup.dir, r.file_name), { force: true });
    await query(pool, 'UPDATE backup_runs SET pruned_at = now() WHERE id = $1', [r.id]);
  }
  return old.length;
}

/** True when no successful backup has been taken within the schedule. Used by the server's own timer. */
export async function backupDue(): Promise<boolean> {
  if (!config.backup.everyHours || config.isTest) return false;
  const last = await one<{ started_at: string; status: string }>(pool, `SELECT started_at, status FROM backup_runs ORDER BY id DESC LIMIT 1`);
  if (!last) return true;
  const age = Date.now() - new Date(last.started_at).getTime();
  // A failed attempt is retried after an hour, not after a whole day, but not every 15 minutes either: each failure alerts staff.
  return last.status === 'FAILED' ? age >= 3_600_000 : age >= config.backup.everyHours * 3_600_000;
}

// ----------------------------------------------------------------------------- restoring

/**
 * pg_restore from PostgreSQL 17 or later sends `SET transaction_timeout`, which older servers reject, so it cannot restore into a database
 * running 15 or 16. Returns a plain explanation when the tools and the database do not fit, or null when they do.
 */
export function restoreToolProblem(toolMajor: number, serverMajor: number): string | null {
  if (toolMajor >= 17 && serverMajor < 17) {
    return `This computer's pg_restore is PostgreSQL ${toolMajor}, but the database runs PostgreSQL ${serverMajor}, and version 17 or later cannot restore into an older server. Install the PostgreSQL ${serverMajor} client tools and run the restore again.`;
  }
  return null;
}

async function assertRestoreToolsFit(client: pg.Client) {
  const version = (await run('pg_restore', ['--version'])).stdout;
  const tool = Number(/PostgreSQL\)\s+(\d+)/.exec(version)?.[1]);
  const server = Math.floor(Number((await client.query(`SHOW server_version_num`)).rows[0].server_version_num) / 10000);
  const problem = Number.isFinite(tool) ? restoreToolProblem(tool, server) : null;
  if (problem) throw new Error(problem);
}

/**
 * Restores a backup into a database and its documents into a folder. This replaces data, so it refuses a target that already holds
 * customers or ledger entries unless `force` is set. Secrets are not part of the backup: start the restored system with the same ones.
 */
export async function restoreBackup(opts: { file: string; databaseUrl: string; uploadsDir?: string; force?: boolean; key?: Buffer }): Promise<{ tables: number; documents: number }> {
  const key = opts.key ?? config.secrets.backupKey;
  const client = new pg.Client(connectionOptions(opts.databaseUrl));
  await client.connect();
  try {
    await assertRestoreToolsFit(client);
    const exists = await client.query(`SELECT to_regclass('public.journal_entries') AS t`);
    if (exists.rows[0].t) {
      const n = await client.query(`SELECT (SELECT count(*) FROM customers) + (SELECT count(*) FROM journal_entries) AS n`);
      if (Number(n.rows[0].n) > 0 && !opts.force) throw new Error('The target database already contains data. Restoring replaces it; pass force to confirm.');
    }
  } finally {
    await client.end();
  }
  const dir = tmp();
  try {
    await decryptFile(opts.file, path.join(dir, 'bundle.tar'), key);
    await run('tar', ['-xf', path.join(dir, 'bundle.tar'), '-C', dir]);
    const env = pgEnv(opts.databaseUrl);
    await run('pg_restore', ['--clean', '--if-exists', '--no-owner', '--exit-on-error', '-d', env.PGDATABASE as string, path.join(dir, 'database.dump')], env);
    let documents = 0;
    if (opts.uploadsDir && fs.existsSync(path.join(dir, 'uploads'))) {
      fs.mkdirSync(opts.uploadsDir, { recursive: true });
      fs.cpSync(path.join(dir, 'uploads'), opts.uploadsDir, { recursive: true });
      documents = countFiles(path.join(dir, 'uploads'));
    }
    const catalogue = (await run('pg_restore', ['--list', path.join(dir, 'database.dump')])).stdout;
    return { tables: (catalogue.match(/ TABLE public /g) ?? []).length, documents };
  } finally {
    rm(dir);
  }
}
