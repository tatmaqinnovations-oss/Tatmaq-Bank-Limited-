import { Db, query, Tx } from '../db/pool';
import { sha256 } from '../lib/crypto';
import { Actor, RequestCtx } from '../types';

export interface AuditInput {
  actor?: Actor | null;
  action: string;
  entityType?: string;
  entityId?: string | number;
  summary?: string;
  before?: unknown;
  after?: unknown;
  ctx?: RequestCtx;
}

const GENESIS = '0'.repeat(64);

function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonical(obj[k])}`)
    .join(',')}}`;
}

interface HashFields {
  ts: string;
  actor_user_id: number | null;
  actor_label: string | null;
  actor_role: string | null;
  action: string;
  entity_type: string | null;
  entity_id: string | null;
  summary: string | null;
  before: unknown;
  after: unknown;
}

const chainHash = (prev: string, f: HashFields) => sha256(prev + canonical(f));

// What is hashed must be exactly what is stored: JSON drops undefined properties, so round-trip before hashing.
const normalise = (v: unknown) => (v === undefined ? null : JSON.parse(JSON.stringify(v)));

/**
 * Appends to the audit trail. Each row carries the hash of the previous row, so any later edit, deletion or
 * re-ordering is detectable by verifyAuditChain(). The table is also append-only at the database level.
 */
export async function audit(tx: Tx, input: AuditInput): Promise<void> {
  await tx.query('SELECT pg_advisory_xact_lock(7001)');
  const last = await tx.query('SELECT hash FROM audit_logs ORDER BY id DESC LIMIT 1');
  const prev: string = last.rows[0]?.hash ?? GENESIS;
  const fields: HashFields = {
    ts: new Date().toISOString(),
    actor_user_id: input.actor && input.actor.userId > 0 ? input.actor.userId : null,
    actor_label: input.actor?.label ?? null,
    actor_role: input.actor?.roles?.[0] ?? null,
    action: input.action,
    entity_type: input.entityType ?? null,
    entity_id: input.entityId === undefined ? null : String(input.entityId),
    summary: input.summary ?? null,
    before: normalise(input.before),
    after: normalise(input.after),
  };
  await tx.query(
    `INSERT INTO audit_logs (ts, actor_user_id, actor_label, actor_role, action, entity_type, entity_id, summary,
                             before, after, ip, user_agent, request_id, prev_hash, hash)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb,$11,$12,$13,$14,$15)`,
    [
      fields.ts, fields.actor_user_id, fields.actor_label, fields.actor_role, fields.action, fields.entity_type,
      fields.entity_id, fields.summary, JSON.stringify(fields.before), JSON.stringify(fields.after),
      input.ctx?.ip ?? null, input.ctx?.userAgent ?? null, input.ctx?.requestId ?? null, prev, chainHash(prev, fields),
    ],
  );
}

export interface ChainVerification {
  valid: boolean;
  checked: number;
  firstBadId: number | null;
  reason?: string;
}

export async function verifyAuditChain(db: Db): Promise<ChainVerification> {
  const rows = await query<any>(db, 'SELECT * FROM audit_logs ORDER BY id ASC');
  let prev = GENESIS;
  for (const r of rows) {
    if (r.prev_hash !== prev) return { valid: false, checked: rows.length, firstBadId: r.id, reason: 'previous hash does not match' };
    const fields: HashFields = {
      ts: new Date(r.ts).toISOString(),
      actor_user_id: r.actor_user_id,
      actor_label: r.actor_label,
      actor_role: r.actor_role,
      action: r.action,
      entity_type: r.entity_type,
      entity_id: r.entity_id,
      summary: r.summary,
      before: r.before,
      after: r.after,
    };
    if (chainHash(prev, fields) !== r.hash) return { valid: false, checked: rows.length, firstBadId: r.id, reason: 'row contents were altered' };
    prev = r.hash;
  }
  return { valid: true, checked: rows.length, firstBadId: null };
}
