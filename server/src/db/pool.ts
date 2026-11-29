import pg from 'pg';
import { config } from '../config';
import { connectionOptions } from './connection';

// BIGINT -> number (guarded). DATE -> 'YYYY-MM-DD' string so no timezone shifting ever happens to value dates.
pg.types.setTypeParser(20, (v) => {
  const n = Number(v);
  if (!Number.isSafeInteger(n)) throw new Error(`bigint ${v} is outside the safe integer range`);
  return n;
});
pg.types.setTypeParser(1082, (v) => v);

// With no DATABASE_URL (a misconfigured deployment) the pool is never used: the runtime guard answers 503 before any query runs.
export const pool = new pg.Pool({
  ...(config.databaseUrl ? connectionOptions(config.databaseUrl) : {}),
  max: config.database.poolMax,
  // Serverless instances come and go; do not hold idle connections against the pooler's limit.
  idleTimeoutMillis: config.deployment.production ? 10_000 : 30_000,
  connectionTimeoutMillis: 15_000,
});
pool.on('error', (err) => console.error('[db] idle client error', err.message));

export type Db = pg.Pool | pg.PoolClient;
export type Tx = pg.PoolClient;

export async function query<T = any>(db: Db, text: string, params: unknown[] = []): Promise<T[]> {
  const res = await db.query(text, params as any[]);
  return res.rows as T[];
}

export async function one<T = any>(db: Db, text: string, params: unknown[] = []): Promise<T | undefined> {
  const rows = await query<T>(db, text, params);
  return rows[0];
}

const RETRYABLE = new Set(['40001', '40P01']);

const afterCommitHooks = new WeakMap<pg.PoolClient, Array<() => Promise<void>>>();

/**
 * Runs `fn` once the surrounding transaction has committed (so a rolled-back payment never sends its message). Outside a transaction it
 * runs straight away. Hooks never throw into the caller: delivery problems are theirs to record.
 */
export async function afterCommit(db: Db, fn: () => Promise<void>): Promise<void> {
  const hooks = afterCommitHooks.get(db as pg.PoolClient);
  if (hooks) hooks.push(fn);
  else await fn().catch((err) => console.error('[after-commit]', err?.message ?? err));
}

/** Runs fn inside a transaction. Serialization failures and deadlocks are retried a few times. */
export async function withTx<T>(fn: (tx: Tx) => Promise<T>, attempts = 3): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    const client = await pool.connect();
    const hooks: Array<() => Promise<void>> = [];
    afterCommitHooks.set(client, hooks);
    let result: T;
    try {
      await client.query('BEGIN');
      result = await fn(client);
      await client.query('COMMIT');
    } catch (err: any) {
      let broken = false;
      await client.query('ROLLBACK').catch(() => { broken = true; });
      afterCommitHooks.delete(client);
      client.release(broken);
      if (RETRYABLE.has(err?.code) && attempt < attempts) continue;
      throw err;
    }
    afterCommitHooks.delete(client);
    client.release();
    await Promise.all(hooks.map((h) => h().catch((err) => console.error('[after-commit]', err?.message ?? err))));
    return result;
  }
}
