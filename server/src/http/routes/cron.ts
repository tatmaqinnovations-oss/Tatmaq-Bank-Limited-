import { Router, type RequestHandler } from 'express';
import { config } from '../../config';
import { safeEqual, sha256 } from '../../lib/crypto';
import { AppError, unauthorized } from '../../lib/errors';
import { runDailyJobs } from '../../ops/jobs';
import { runtimeState } from '../../runtime';

/**
 * Entry points for the host's scheduler (Vercel Cron, or any caller holding the secret). Vercel sends `Authorization: Bearer <CRON_SECRET>`
 * to the path in vercel.json whenever the CRON_SECRET environment variable exists.
 */
export const cronRouter = Router();

const authorised: RequestHandler = (req, _res, next) => {
  const secret = config.deployment.cronSecret;
  if (!secret) return next(new AppError(503, 'CRON_DISABLED', 'CRON_SECRET is not set, so scheduled jobs are switched off.'));
  const given = (req.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
  if (!given || !safeEqual(sha256(given), sha256(secret))) return next(unauthorized('Not allowed', 'BAD_CRON_SECRET'));
  next();
};

cronRouter.all('/daily', authorised, async (_req, res) => {
  const rt = await runtimeState();
  if (rt.state !== 'READY') throw new AppError(503, rt.state, rt.message);
  res.json({ ok: true, ...(await runDailyJobs('CRON')) });
});
