import crypto from 'node:crypto';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { ZodError, ZodType } from 'zod';
import { config } from '../config';
import { cookieOptions } from './cookies';
import { AppError, forbidden, unauthorized, unprocessable } from '../lib/errors';
import { randomToken, safeEqual } from '../lib/crypto';
import { AuthContext, authenticate } from '../services/auth';
import { RequestCtx } from '../types';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      auth?: AuthContext;
      ctx: RequestCtx;
    }
  }
}

const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);
const DAY = 86_400_000;

export const requestContext: RequestHandler = (req, res, next) => {
  const requestId = crypto.randomUUID();
  let deviceId = req.cookies?.[config.session.deviceCookieName] as string | undefined;
  if (!deviceId || !/^[\w-]{16,64}$/.test(deviceId)) {
    deviceId = randomToken(16);
    res.cookie(config.session.deviceCookieName, deviceId, cookieOptions(req, { maxAge: 365 * DAY }));
  }
  req.ctx = { ip: req.ip, userAgent: req.get('user-agent') ?? undefined, requestId, deviceId };
  res.setHeader('x-request-id', requestId);
  next();
};

export const authenticateRequest: RequestHandler = async (req, _res, next) => {
  const token = req.cookies?.[config.session.cookieName] as string | undefined;
  if (token) {
    const auth = await authenticate(token);
    if (auth) req.auth = auth;
  }
  next();
};

/**
 * State-changing requests from a signed-in browser must carry the per-session CSRF token. Requests with no session
 * (sign in, register) are only accepted from the same origin.
 */
export const csrfProtection: RequestHandler = (req, _res, next) => {
  if (SAFE.has(req.method)) return next();
  if (req.auth) {
    const header = req.get('x-csrf-token');
    if (!header || !safeEqual(header, req.auth.csrf)) throw forbidden('Your session security token is missing or wrong. Refresh the page and try again.', 'CSRF');
    return next();
  }
  const origin = req.get('origin');
  if (origin) {
    try {
      if (new URL(origin).host !== req.get('host')) throw forbidden('Cross-site request blocked', 'CSRF');
    } catch (e) {
      if (e instanceof AppError) throw e;
      throw forbidden('Cross-site request blocked', 'CSRF');
    }
  }
  next();
};

export const requireAuth: RequestHandler = (req, _res, next) => (req.auth ? next() : next(unauthorized()));

export const requireStaff: RequestHandler = (req, _res, next) => {
  if (!req.auth) return next(unauthorized());
  if (req.auth.actor.kind !== 'STAFF') return next(forbidden('Staff access only'));
  next();
};

export const requireCustomer: RequestHandler = (req, _res, next) => {
  if (!req.auth) return next(unauthorized());
  if (req.auth.actor.kind !== 'CUSTOMER' || !req.auth.actor.customerId) return next(forbidden('Customer access only'));
  next();
};

/** Banking features are only for approved customers; applicants can sign in to upload documents and track their application. */
export const requireActiveCustomer: RequestHandler = (req, _res, next) => {
  if (!req.auth) return next(unauthorized());
  if (req.auth.actor.kind !== 'CUSTOMER') return next(forbidden('Customer access only'));
  if (req.auth.user.status !== 'ACTIVE') return next(forbidden('Your application is still being reviewed. Banking opens once it is approved.', 'NOT_APPROVED'));
  next();
};

export const requirePermission = (...perms: string[]): RequestHandler => (req, _res, next) => {
  if (!req.auth) return next(unauthorized());
  const a = req.auth.actor;
  if (a.kind !== 'STAFF') return next(forbidden('Staff access only'));
  if (a.permissions.has('*') || perms.some((p) => a.permissions.has(p))) return next();
  next(forbidden(`You need the ${perms[0]} permission to do that`, 'MISSING_PERMISSION'));
};

export const requireMfa: RequestHandler = (req, _res, next) => {
  if (req.auth && req.auth.actor.kind === 'STAFF' && !req.auth.mfaVerified) return next(forbidden('Sign in again with your verification code', 'MFA_REQUIRED'));
  next();
};

export function parse<T>(schema: ZodType<T>, data: unknown): T {
  const r = schema.safeParse(data);
  if (r.success) return r.data;
  throw unprocessable('Please check the highlighted fields', 'VALIDATION', fieldErrors(r.error));
}

function fieldErrors(err: ZodError) {
  const out: Record<string, string> = {};
  for (const i of err.issues) {
    const key = i.path.join('.') || '_';
    if (!out[key]) out[key] = i.message;
  }
  return out;
}

export const errorHandler = (err: any, req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof AppError) {
    return res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details, requestId: req.ctx?.requestId } });
  }
  if (err?.type === 'entity.too.large') return res.status(413).json({ error: { code: 'TOO_LARGE', message: 'That request is too large' } });
  if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: { code: 'BAD_JSON', message: 'That request could not be read' } });
  if (err?.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: { code: 'FILE_TOO_LARGE', message: `Files must be ${config.storage.maxUploadBytes / 1024 / 1024} MB or smaller` } });
  // Database integrity errors mean a rule was broken that the application layer should have caught; never expose internals.
  console.error(`[error] ${req.method} ${req.originalUrl} ${req.ctx?.requestId}`, err?.stack ?? err);
  res.status(500).json({ error: { code: 'INTERNAL', message: 'Something went wrong on our side. Nothing was changed. Please try again, quoting the reference.', requestId: req.ctx?.requestId } });
};

export const intParam = (req: Request, name: string): number => {
  const raw = req.params[name];
  const n = Number(Array.isArray(raw) ? raw[0] : raw);
  if (!Number.isSafeInteger(n) || n <= 0) throw unprocessable(`Bad ${name}`, 'BAD_ID');
  return n;
};
