import { expect } from 'vitest';
import { latestOtp, PASSWORD } from './helpers';

/** A browser stand-in for the HTTP tests: keeps cookies, sends the CSRF token, and decodes JSON, PDF and text answers. */
export class Client {
  jar = new Map<string, string>();
  csrf = '';
  constructor(private base: string) {}
  async raw(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const h: Record<string, string> = { ...headers };
    if (body !== undefined) h['content-type'] = 'application/json';
    if (this.jar.size) h.cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ');
    const res = await fetch(this.base + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
    for (const c of res.headers.getSetCookie?.() ?? []) {
      const [pair] = c.split(';');
      const i = pair.indexOf('=');
      const name = pair.slice(0, i);
      const val = pair.slice(i + 1);
      if (/expires=Thu, 01 Jan 1970/i.test(c) || val === '') this.jar.delete(name);
      else this.jar.set(name, val);
    }
    return res;
  }
  async call(method: string, path: string, body?: unknown, opts: { idem?: string | false; csrf?: boolean } = {}) {
    const headers: Record<string, string> = {};
    if (opts.csrf !== false && this.csrf) headers['x-csrf-token'] = this.csrf;
    if (opts.idem !== false && method !== 'GET' && opts.idem) headers['idempotency-key'] = opts.idem;
    const res = await this.raw(method, path, body, headers);
    const type = res.headers.get('content-type') ?? '';
    const data = type.includes('json') ? await res.json() : type.includes('pdf') ? Buffer.from(await res.arrayBuffer()) : await res.text();
    return { status: res.status, data: data as any, headers: res.headers };
  }
  async signIn(identifier: string, userId: number) {
    const first = await this.call('POST', '/api/auth/login', { identifier, password: PASSWORD });
    expect(first.status).toBe(200);
    let result = first.data;
    if (first.data.mfaRequired) {
      const code = await latestOtp(userId);
      const second = await this.call('POST', '/api/auth/mfa', { challenge: first.data.challenge, code });
      expect(second.status).toBe(200);
      result = second.data;
    }
    this.csrf = result.csrf;
    return result;
  }
}
