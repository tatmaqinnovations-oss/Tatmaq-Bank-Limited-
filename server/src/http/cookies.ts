import type { CookieOptions, Request } from 'express';
import { config } from '../config';

/**
 * Options for every cookie this app sets. Normally SameSite=Lax, and Secure whenever the request came over HTTPS.
 *
 * A deployment that explicitly allows another site to frame it (ALLOW_EMBEDDING=true, as the sandbox preview does) needs
 * SameSite=None, Secure and Partitioned instead, or browsers refuse to send the cookie from inside the frame and nobody can sign in there.
 * Requests that change anything still need the CSRF token, so this does not open a cross-site request path.
 */
export function cookieOptions(req: Request, extra: CookieOptions = {}): CookieOptions {
  const site: CookieOptions = config.deployment.crossSiteCookies ? { sameSite: 'none', secure: true, partitioned: true } : { sameSite: 'lax', secure: req.secure };
  return { httpOnly: true, path: '/', ...site, ...extra };
}
