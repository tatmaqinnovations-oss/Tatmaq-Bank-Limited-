import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { assertConfigured, config } from '../config';
import { connectionOptions } from './connection';
import { embeddedMigrations } from './embedded';
import { pool } from './pool';

const dir = path.join(import.meta.dirname ?? '.', 'migrations');

/** One lock key for everything that changes the schema, so two deployments starting together cannot interleave. */
const MIGRATION_LOCK = 7000;

export function migrationFiles(): Array<{ name: string; sql: string }> {
  if (embeddedMigrations) {
    return Object.keys(embeddedMigrations).sort().map((name) => ({ name, sql: embeddedMigrations![name] }));
  }
  return fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort().map((name) => ({ name, sql: fs.readFileSync(path.join(dir, name), 'utf8') }));
}

/** A pool for work that needs a real session (migrations, backups): DATABASE_SESSION_URL when given, otherwise DATABASE_URL. */
export const sessionPool = () => new pg.Pool({ ...connectionOptions(config.database.sessionUrl), max: 2, connectionTimeoutMillis: 20_000 });

// Row level security with no policies means "nobody but the owner". The app connects as the owner, so it is unaffected, while a
// Supabase project's public Data API (the anon and authenticated roles) sees nothing. Runs after every migration, so a table added
// later is closed by default instead of relying on whoever wrote it to remember.
const HARDEN = `
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC;
DO $$
DECLARE
  t RECORD;
  r TEXT;
BEGIN
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND NOT rowsecurity LOOP
    BEGIN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t.tablename);
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END LOOP;
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      BEGIN
        EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM %I', r);
        EXECUTE format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM %I', r);
        EXECUTE format('REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM %I', r);
        EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM %I', r);
        EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM %I', r);
        EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM %I', r);
      EXCEPTION WHEN insufficient_privilege THEN NULL;
      END;
    END IF;
  END LOOP;
END $$;`;

/** Runs under the migration lock: two processes changing privileges in the catalogue at once make Postgres answer "tuple concurrently updated". */
export async function hardenSchema(db: pg.Pool | pg.PoolClient = pool): Promise<void> {
  const client = 'release' in db ? db : await db.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock($1)', [MIGRATION_LOCK]);
    await client.query(HARDEN);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    if (client !== db) (client as pg.PoolClient).release();
  }
}

/** Applies every migration that has not run yet, each in its own transaction. Safe to call from several processes at once. */
export async function runMigrations(p: pg.Pool = pool): Promise<string[]> {
  const client = await p.connect();
  const applied: string[] = [];
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock($1)', [MIGRATION_LOCK]);
    await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())');
    await client.query('COMMIT');
    for (const m of migrationFiles()) {
      await client.query('BEGIN');
      try {
        await client.query('SELECT pg_advisory_xact_lock($1)', [MIGRATION_LOCK]);
        const seen = await client.query('SELECT 1 FROM schema_migrations WHERE name = $1', [m.name]);
        if (seen.rowCount) {
          await client.query('COMMIT');
          continue;
        }
        await client.query(m.sql);
        await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [m.name]);
        await client.query('COMMIT');
        applied.push(m.name);
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw new Error(`migration ${m.name} failed: ${(err as Error).message}`);
      }
    }
    await hardenSchema(client);
  } finally {
    client.release();
  }
  return applied;
}

export interface MigrationStatus {
  /** There is no schema_migrations table at all: nothing has ever been installed here. */
  empty: boolean;
  applied: string[];
  pending: string[];
}

export async function migrationStatus(db: pg.Pool | pg.PoolClient = pool): Promise<MigrationStatus> {
  const exists = await db.query(`SELECT to_regclass('public.schema_migrations') AS t`);
  const wanted = migrationFiles().map((m) => m.name);
  if (!exists.rows[0].t) return { empty: true, applied: [], pending: wanted };
  const applied = (await db.query('SELECT name FROM schema_migrations ORDER BY name')).rows.map((r) => r.name as string);
  return { empty: false, applied, pending: wanted.filter((n) => !applied.includes(n)) };
}

/** What a row level security audit of the public schema finds. Used by the health page and the go-live checks. */
export async function exposureReport(db: pg.Pool | pg.PoolClient = pool): Promise<{ tablesWithoutRls: string[]; apiRolesCanRead: boolean }> {
  const open = await db.query(`SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND NOT rowsecurity ORDER BY tablename`);
  const roles = await db.query(`SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated')`);
  let apiRolesCanRead = false;
  for (const r of roles.rows) {
    const q = await db.query(
      `SELECT EXISTS (SELECT 1 FROM pg_tables t WHERE t.schemaname = 'public' AND has_table_privilege($1, format('public.%I', t.tablename), 'SELECT')) AS yes`,
      [r.rolname],
    );
    if (q.rows[0].yes) apiRolesCanRead = true;
  }
  return { tablesWithoutRls: open.rows.map((r) => r.tablename as string), apiRolesCanRead };
}

/** Test and demo helper: wipes everything (including append-only ledger tables) and re-applies migrations. */
export async function resetDatabase(): Promise<void> {
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await runMigrations();
}

if (import.meta.url === `file://${process.argv[1]}`) {
  assertConfigured();
  const p = sessionPool();
  runMigrations(p)
    .then((applied) => {
      console.log(applied.length ? `applied: ${applied.join(', ')}` : 'database is up to date');
      return p.end();
    })
    .catch((err) => {
      console.error(err.message);
      process.exit(1);
    });
}
