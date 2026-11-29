import type { RequestHandler } from 'express';
import { config } from './config';
import { pool } from './db/pool';
import { migrationStatus } from './db/migrate';
import { getMode, type SystemMode } from './services/settings';

/**
 * Whether this deployment can serve people right now. Checked before every request (cached for a few seconds), so a half-configured
 * deployment answers with a clear status page instead of cryptic errors, and can never serve demo data or run against a schema it
 * does not understand.
 */
export type RuntimeState = 'CONFIG_INCOMPLETE' | 'DATABASE_UNREACHABLE' | 'NOT_INITIALISED' | 'MIGRATION_NEEDED' | 'SIMULATION_BLOCKED' | 'READY';

export interface Runtime {
  state: RuntimeState;
  message: string;
  /** Setting names or short descriptions, never values. */
  problems: string[];
  mode: SystemMode | null;
  checkedAt: number;
}

let cache: Runtime | null = null;

async function probe(): Promise<Runtime> {
  const base = { checkedAt: Date.now(), mode: null as SystemMode | null };
  if (config.problems.length) {
    return { ...base, state: 'CONFIG_INCOMPLETE', message: 'The deployment is missing required settings.', problems: [...config.problems] };
  }
  try {
    const status = await migrationStatus(pool);
    if (status.empty) return { ...base, state: 'NOT_INITIALISED', message: 'The database is empty. Run the first-time setup.', problems: [] };
    if (status.pending.length) {
      return { ...base, state: 'MIGRATION_NEEDED', message: `${status.pending.length} database update(s) are waiting to be applied.`, problems: status.pending };
    }
    const mode = await getMode(pool);
    if (mode === 'UNINITIALISED') return { ...base, state: 'NOT_INITIALISED', message: 'The database is prepared but setup has not been completed.', problems: [] };
    if (mode === 'SIMULATION' && !config.deployment.allowSimulation) {
      return { ...base, mode, state: 'SIMULATION_BLOCKED', message: 'This database holds simulated demo data and cannot be used on a live deployment. Point DATABASE_URL at a new, empty database.', problems: [] };
    }
    return { ...base, mode, state: 'READY', message: 'Ready', problems: [] };
  } catch (err: any) {
    const code = err?.code ? ` (${err.code})` : '';
    return { ...base, state: 'DATABASE_UNREACHABLE', message: `The database cannot be reached${code}. Check DATABASE_URL and that the database is running.`, problems: [] };
  }
}

export async function runtimeState(force = false): Promise<Runtime> {
  const ttl = cache?.state === 'READY' ? 20_000 : 2_000;
  if (!force && cache && Date.now() - cache.checkedAt < ttl) return cache;
  cache = await probe();
  return cache;
}

export const resetRuntimeCache = () => {
  cache = null;
};

/** Refuses everything that needs the database to be in order until the deployment is ready. The status endpoints are mounted before it. */
export const requireReady: RequestHandler = async (req, res, next) => {
  const rt = await runtimeState();
  if (rt.state === 'READY') return next();
  res.status(503).json({ error: { code: rt.state, message: rt.message } });
};
