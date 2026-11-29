import fs from 'node:fs';
import path from 'node:path';
import cookieParser from 'cookie-parser';
import express, { type Express } from 'express';
import helmet from 'helmet';
import { config } from './config';
import { adminRouter } from './http/routes/admin';
import { authRouter } from './http/routes/auth';
import { cronRouter } from './http/routes/cron';
import { customerRouter } from './http/routes/customer';
import { publicConfig, publicRouter } from './http/routes/public';
import { setupRouter } from './http/routes/setup';
import { authenticateRequest, csrfProtection, errorHandler, requestContext } from './http/middleware';
import { requireReady } from './runtime';

// Importing these registers their maker-checker executors.
import './services/loanOps';
import './services/goLive';
import './services/legalPublish';

/**
 * The HTTP application. Everything under /api is JSON (plus PDF and CSV downloads); everything else is the built web app, which a
 * long-running server serves itself and a serverless deployment leaves to the host's CDN. A browser may embed the app only where
 * ALLOW_EMBEDDING says so (the sandbox preview does; a deployed instance never does by default).
 */
export function createApp(): Express {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  const embed = process.env.ALLOW_EMBEDDING ? process.env.ALLOW_EMBEDDING === 'true' : !config.deployment.production;
  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: false,
        directives: {
          'default-src': ["'self'"],
          'script-src': ["'self'"],
          'style-src': ["'self'", "'unsafe-inline'"],
          'img-src': ["'self'", 'data:', 'blob:'],
          'font-src': ["'self'", 'data:'],
          'connect-src': ["'self'"],
          'object-src': ["'self'"],
          'frame-src': ["'self'"],
          'base-uri': ["'self'"],
          'form-action': ["'self'"],
          'frame-ancestors': embed ? ['*'] : ["'none'"],
        },
      },
      frameguard: embed ? false : { action: 'deny' },
      crossOriginEmbedderPolicy: false,
      crossOriginResourcePolicy: { policy: 'same-origin' },
    }),
  );
  // The camera is for this site only (QR card payments scan with it); nothing else a browser can switch on is needed.
  app.use((_req, res, next) => { res.setHeader('Permissions-Policy', 'camera=(self), microphone=(), geolocation=(), payment=()'); next(); });
  app.use(cookieParser());
  app.use(requestContext);
  app.use(express.json({ limit: '1mb' }));

  const api = express.Router();
  // These work before (and explain why) the deployment is ready, so they come first and touch the database as little as possible.
  api.get('/health', (_req, res) => res.json({ ok: true }));
  api.get('/public/config', publicConfig);
  api.use('/setup', setupRouter);
  api.use('/cron', cronRouter);
  // Everything below needs a database that is reachable, migrated and in a mode this deployment may serve.
  api.use(requireReady);
  api.use(authenticateRequest, csrfProtection);
  api.use('/public', publicRouter);
  api.use('/auth', authRouter);
  api.use('/me', customerRouter);
  api.use('/admin', adminRouter);
  api.use((_req, res) => res.status(404).json({ error: { code: 'NOT_FOUND', message: 'That endpoint does not exist' } }));
  app.use('/api', api);

  const dist = config.clientDist;
  if (!config.deployment.bundled && fs.existsSync(path.join(dist, 'index.html'))) {
    app.use(express.static(dist, { index: false, maxAge: '1h', setHeaders: (res, file) => { if (file.endsWith('index.html')) res.setHeader('Cache-Control', 'no-store'); } }));
    // Single-page app: any other page request returns the shell and the router takes over in the browser. A path with a file extension
    // that was not found above is a missing asset, so it gets a real 404 rather than HTML (which would break a stale cached page confusingly).
    app.use((req, res, next) => {
      if ((req.method !== 'GET' && req.method !== 'HEAD') || req.path.startsWith('/api/') || path.extname(req.path)) return next();
      res.setHeader('Cache-Control', 'no-store');
      res.sendFile(path.join(dist, 'index.html'));
    });
  } else if (!config.deployment.bundled) {
    app.get('/', (_req, res) => res.type('text').send('Tatmaq API is running. Build the web app with: npm run build'));
  }
  app.use(errorHandler);
  return app;
}
