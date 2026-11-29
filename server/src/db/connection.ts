import type { PoolConfig } from 'pg';
import { config } from '../config';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]', '']);

/**
 * Turns a Postgres URL into node-postgres options and decides about TLS in one place.
 *
 * `sslmode` in the URL is deliberately ignored: node-postgres has changed what `require` means between versions, and Supabase's pooler
 * certificates are signed by Supabase's own CA, which Node does not know. TLS is controlled by DATABASE_SSL instead:
 *   auto     encrypt unless the host is this machine (default); the certificate is checked only when DATABASE_CA_CERT is given
 *   require  always encrypt, certificate not checked
 *   verify   always encrypt and check the certificate (against DATABASE_CA_CERT if given, otherwise the system store)
 *   disable  never encrypt (only for a database on the same machine)
 */
export function connectionOptions(url: string, opts: { ssl?: typeof config.database.ssl; caCert?: string } = {}): PoolConfig {
  const u = new URL(url);
  const mode = opts.ssl ?? config.database.ssl;
  const caCert = opts.caCert ?? config.database.caCert;
  const local = LOCAL_HOSTS.has(u.hostname) || u.hostname.startsWith('169.254.');
  let ssl: PoolConfig['ssl'] = false;
  if (mode === 'verify' || (mode === 'auto' && !local && caCert)) ssl = { rejectUnauthorized: true, ...(caCert ? { ca: caCert } : {}) };
  else if (mode === 'require' || (mode === 'auto' && !local)) ssl = { rejectUnauthorized: false };
  return {
    host: u.hostname,
    port: u.port ? Number(u.port) : 5432,
    user: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
    database: decodeURIComponent(u.pathname.slice(1)) || undefined,
    ssl,
  };
}

/** Whether connections to this URL are encrypted and the server's identity is checked. Shown on the system health page. */
export function tlsPosture(url: string): 'verified' | 'encrypted' | 'local' | 'plain' {
  if (!url) return 'plain';
  const o = connectionOptions(url);
  if (o.ssl) return typeof o.ssl === 'object' && o.ssl.rejectUnauthorized ? 'verified' : 'encrypted';
  return LOCAL_HOSTS.has(o.host ?? '') ? 'local' : 'plain';
}
