import { Router } from 'express';
import { z } from 'zod';
import { adminSchema, createInitialAdmin, initialiseDatabase, setupStatus } from '../../services/setup';
import { limiter } from '../ratelimit';
import { parse } from '../middleware';

/** First-run setup. Mounted before the readiness check, because it is what makes an empty deployment ready. */
export const setupRouter = Router();

// Counters live in memory: these endpoints must work before the database has any tables.
const guard = limiter('setup', 15, 15 * 60_000, 'Too many setup attempts. Wait a few minutes.', { shared: false });
const token = z.string().min(1).max(200);

setupRouter.get('/status', async (_req, res) => res.json(await setupStatus()));

setupRouter.post('/initialise', guard, async (req, res) => {
  const b = parse(z.object({ token }), req.body);
  res.json(await initialiseDatabase(b.token));
});

setupRouter.post('/admin', guard, async (req, res) => {
  const b = parse(adminSchema.extend({ token }), req.body);
  await createInitialAdmin(b.token, b, req.ctx);
  res.status(201).json({ ok: true });
});
