import type { Request, RequestHandler, Response } from 'express';
import { one, pool, query } from '../db/pool';
import { sha256 } from '../lib/crypto';
import { AppError, badRequest, conflict, unauthorized } from '../lib/errors';

/**
 * Money-moving endpoints require an Idempotency-Key. A retry with the same key and body returns the original result
 * instead of moving money twice (flaky mobile networks, double taps, replayed requests).
 */
export function idempotent(handler: (req: Request, res: Response) => Promise<{ status?: number; body: unknown }>): RequestHandler {
  return async (req, res) => {
    const key = req.get('idempotency-key');
    if (!key || key.length < 8 || key.length > 80) throw badRequest('This request needs an Idempotency-Key header (8 to 80 characters).', 'IDEMPOTENCY_KEY_REQUIRED');
    if (!req.auth) throw unauthorized();
    const userId = req.auth.actor.userId;
    const fingerprint = sha256(`${req.method} ${req.originalUrl} ${JSON.stringify(req.body ?? {})}`);
    const inserted = await query(pool, `INSERT INTO idempotency_keys (user_id, key, fingerprint) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING key`, [userId, key, fingerprint]);
    if (!inserted.length) {
      const existing = await one<any>(pool, 'SELECT * FROM idempotency_keys WHERE user_id = $1 AND key = $2', [userId, key]);
      if (existing.fingerprint !== fingerprint) throw new AppError(422, 'IDEMPOTENCY_KEY_REUSED', 'That Idempotency-Key was already used for a different request.');
      if (existing.response) {
        res.setHeader('Idempotent-Replay', 'true');
        return void res.status(existing.status_code ?? 200).json(existing.response);
      }
      throw conflict('The first attempt of this request is still being processed. Wait a moment before retrying.', 'IN_PROGRESS');
    }
    try {
      const out = await handler(req, res);
      const status = out.status ?? 200;
      await query(pool, 'UPDATE idempotency_keys SET status_code = $3, response = $4::jsonb WHERE user_id = $1 AND key = $2', [userId, key, status, JSON.stringify(out.body)]);
      res.status(status).json(out.body);
    } catch (err) {
      // Failed attempts do not consume the key, so the customer can fix the problem (for example enter a code) and retry.
      await query(pool, 'DELETE FROM idempotency_keys WHERE user_id = $1 AND key = $2', [userId, key]);
      throw err;
    }
  };
}
