import { Db, Tx, one, query } from '../db/pool';
import { badRequest, conflict, forbidden } from '../lib/errors';
import { Actor, RequestCtx } from '../types';
import { audit } from './audit';
import { createApprovalRequest, registerApprovalType } from './approvals';
import { ATTESTATION, gateStatus } from './gate';
import { notifyStaffWith } from './notifications';
import { getMode, setSetting } from './settings';
import { resetRuntimeCache } from '../runtime';

/** Only an installation in SETUP mode can go live: a demo never can, and a live one already has. */
export async function assertCanGoLive(tx: Db): Promise<void> {
  const mode = await getMode(tx);
  if (mode !== 'SETUP') throw conflict(mode === 'PRODUCTION' ? 'Tatmaq is already live.' : 'Only an installation in SETUP mode can go live.', 'BAD_STATE');
}

/**
 * Raises the request to go live. A different Super Administrator must approve it, and the database refuses the switch without that
 * approval. Both people confirm with their PIN and a fresh authenticator code, and the requester signs the attestation by name.
 */
export async function requestGoLive(tx: Tx, input: { typedName: string; attestation: string }, actor: Actor, ctx: RequestCtx) {
  if (!actor.permissions.has('*') && !actor.permissions.has('system.golive')) throw forbidden('Only a Super Administrator can ask to go live', 'MISSING_PERMISSION');
  await assertCanGoLive(tx);
  if (input.attestation.trim() !== ATTESTATION) throw badRequest('The confirmation text does not match', 'BAD_ATTESTATION');
  if (input.typedName.trim().toLowerCase() !== actor.label.trim().toLowerCase()) throw badRequest('Type your full name exactly as it appears on your staff profile to sign.', 'BAD_SIGNATURE');
  const open = await one(tx, `SELECT 1 FROM approval_requests WHERE type = 'GO_LIVE' AND status = 'PENDING'`);
  if (open) throw conflict('A go-live request is already waiting for approval.', 'ALREADY_PENDING');
  const status = await gateStatus(tx);
  if (!status.liveAllowed) {
    await audit(tx, { actor, ctx, action: 'GO_LIVE_REFUSED', entityType: 'settings', entityId: 'system.mode', summary: `Go live refused: ${status.missing.length} requirement(s) outstanding`, after: { missing: status.missing } });
    throw badRequest(`Tatmaq cannot go live yet. Outstanding: ${status.items.filter((i) => i.required && !i.done).map((i) => i.label).join('; ')}.`, 'GATE_CLOSED', { missing: status.missing });
  }
  return createApprovalRequest(
    tx,
    {
      type: 'GO_LIVE',
      title: 'Switch Tatmaq to live operation (customer money starts moving)',
      payload: { attestation: ATTESTATION, typedName: input.typedName.trim(), evidence: status.licence, items: status.items.map((i) => ({ key: i.key, done: i.done, required: i.required, detail: i.detail })) },
    },
    actor,
    ctx,
  );
}

registerApprovalType('GO_LIVE', {
  createPermission: 'system.golive',
  decidePermission: 'system.golive',
  async execute(tx, req, approver, ctx) {
    await assertCanGoLive(tx);
    // The evidence is checked again now: a lot can change between the request and the approval.
    const status = await gateStatus(tx);
    if (!status.liveAllowed) throw badRequest(`Tatmaq cannot go live: ${status.items.filter((i) => i.required && !i.done).map((i) => i.label).join('; ')}.`, 'GATE_CLOSED', { missing: status.missing });
    // The decision is written first so the database's own rule for this switch can see it; decideApproval records the note afterwards.
    await query(tx, `UPDATE approval_requests SET status = 'APPROVED', decided_by = $2, decided_at = now() WHERE id = $1`, [req.id, approver.userId]);
    await query(tx, `UPDATE system_settings SET value = to_jsonb('PRODUCTION'::text), updated_by = $1, updated_at = now() WHERE key = 'system.mode'`, [approver.userId]);
    const names = await query<{ user_id: number; full_name: string }>(tx, 'SELECT user_id, full_name FROM employees WHERE user_id = ANY($1::bigint[])', [[req.requested_by, approver.userId]]);
    const nameOf = (id: number) => names.find((n) => n.user_id === id)?.full_name ?? String(id);
    await setSetting(tx, 'system.go_live', { at: new Date().toISOString(), approvalReference: req.reference, requestedBy: nameOf(req.requested_by), approvedBy: nameOf(approver.userId), attestation: req.payload.attestation }, approver.userId);
    await setSetting(tx, 'registration.open', true, approver.userId);
    await audit(tx, { actor: approver, ctx, action: 'GO_LIVE', entityType: 'settings', entityId: 'system.mode', summary: `Tatmaq went live. Requested by ${nameOf(req.requested_by)}, approved by ${nameOf(approver.userId)} (${req.reference}).`, before: { mode: 'SETUP' }, after: { mode: 'PRODUCTION' } });
    await notifyStaffWith(tx, 'approvals.view', { category: 'SYSTEM', title: 'Tatmaq is now live', body: 'Customer money can now move. Every deposit and withdrawal is real.' });
    resetRuntimeCache();
    return { mode: 'PRODUCTION' };
  },
});

