import rateLimit, { type ClientRateLimitInfo, type Options, type Store } from 'express-rate-limit';
import { config } from '../config';
import { one, pool, query } from '../db/pool';

/**
 * Request counters kept in Postgres. Serverless instances do not share memory, so an in-memory counter would let an attacker spread
 * guesses across instances; a shared counter cannot be dodged that way. One small statement per limited request.
 */
export class PostgresStore implements Store {
  localKeys = false;
  prefix: string;
  private windowMs = 15 * 60_000;

  constructor(name: string) {
    this.prefix = `${name}:`;
  }

  init(options: Options) {
    this.windowMs = options.windowMs;
  }

  async increment(key: string): Promise<ClientRateLimitInfo> {
    const row = await one<{ hits: number; reset_at: Date }>(
      pool,
      `INSERT INTO rate_limits (key, hits, reset_at) VALUES ($1, 1, now() + $2 * interval '1 millisecond')
       ON CONFLICT (key) DO UPDATE SET
         hits = CASE WHEN rate_limits.reset_at <= now() THEN 1 ELSE rate_limits.hits + 1 END,
         reset_at = CASE WHEN rate_limits.reset_at <= now() THEN now() + $2 * interval '1 millisecond' ELSE rate_limits.reset_at END
       RETURNING hits, reset_at`,
      [this.prefix + key, this.windowMs],
    );
    return { totalHits: row!.hits, resetTime: row!.reset_at };
  }

  async decrement(key: string) {
    await query(pool, 'UPDATE rate_limits SET hits = GREATEST(hits - 1, 0) WHERE key = $1', [this.prefix + key]);
  }

  async resetKey(key: string) {
    await query(pool, 'DELETE FROM rate_limits WHERE key = $1', [this.prefix + key]);
  }
}

/** Removes counters whose window has passed. Called by the daily job. */
export async function purgeRateLimits(): Promise<number> {
  return (await pool.query(`DELETE FROM rate_limits WHERE reset_at < now() - interval '1 hour'`)).rowCount ?? 0;
}

/**
 * `shared: false` keeps counters in memory, for endpoints that must work before the database exists. `failuresOnly` counts only the attempts that
 * fail: that is what stops guessing, while a branch where many staff sign in from one address on a busy morning is never locked out by
 * successful sign-ins. (Each account is also locked after repeated wrong passwords, in the database.)
 */
export const limiter = (name: string, limit: number, windowMs = 15 * 60_000, message = 'Too many attempts. Please wait a few minutes and try again.', opts: { shared?: boolean; failuresOnly?: boolean } = {}) =>
  rateLimit({
    windowMs,
    limit,
    skipSuccessfulRequests: !!opts.failuresOnly,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    validate: { trustProxy: false, xForwardedForHeader: false },
    // Tests share one process and one IP, so they use the default in-memory counters.
    ...(config.isTest || opts.shared === false ? {} : { store: new PostgresStore(name) }),
    // If the database hiccups, let the request through: sign-in lockouts are enforced in the database as well.
    passOnStoreError: true,
    message: { error: { code: 'RATE_LIMITED', message } },
  });
