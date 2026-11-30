import { Db, Tx, one, query, withTx } from '../db/pool';
import { Currency } from '../lib/money';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors';
import { nextRef } from '../lib/ids';
import { Actor, RequestCtx } from '../types';
import { audit } from './audit';
import { sys } from './chart';
import { credit, debit, postEntry, PostingLine, reverseEntry } from './ledger';
import { notify, notifyStaffWith } from './notifications';
import { applyCustomerStatus } from './customers';
import { FeeRow, validateFeeConfig } from './fees';
import { loanPriceGuard, LoanProductChanges, withChanges } from './pricing';
import { getSetting, setSetting } from './settings';

/**
 * Maker-checker. A request is created by one person and can only be decided by a different person who holds the
 * permission for that type. The database also refuses decided_by = requested_by, so the rule cannot be bypassed in code.
 */
export interface ApprovalType {
  /** Permission needed to raise this kind of request. */
  createPermission: string;
  /** Permission needed to approve it. */
  decidePermission: string;
  execute: (tx: Tx, req: any, approver: Actor, ctx: RequestCtx) => Promise<unknown>;
}

const registry = new Map<string, ApprovalType>();
export const registerApprovalType = (type: string, def: ApprovalType) => registry.set(type, def);

const has = (a: Actor, p: string) => a.permissions.has('*') || a.permissions.has(p);

export async function createApprovalRequest(
  tx: Tx,
  input: { type: string; title: string; payload: Record<string, unknown>; amount?: number; currency?: Currency },
  actor: Actor,
  ctx: RequestCtx,
) {
  const def = registry.get(input.type);
  if (!def) throw badRequest(`Unknown approval type ${input.type}`, 'BAD_APPROVAL_TYPE');
  if (!has(actor, def.createPermission)) throw forbidden('You are not allowed to raise that kind of request');
  const reference = await nextRef(tx, 'APR');
  const row = await one<{ id: number }>(
    tx,
    `INSERT INTO approval_requests (reference, type, title, payload, amount, currency, requested_by) VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7) RETURNING id`,
    [reference, input.type, input.title, JSON.stringify(input.payload), input.amount ?? null, input.currency ?? null, actor.userId],
  );
  await audit(tx, { actor, ctx, action: 'APPROVAL_REQUESTED', entityType: 'approval', entityId: row!.id, summary: `${reference}: ${input.title}` });
  await notifyStaffWith(tx, def.decidePermission, { category: 'APPROVAL', title: 'Approval needed', body: `${input.title} (requested by ${actor.label})`, data: { approvalId: row!.id } });
  return { id: row!.id, reference };
}

export async function decideApproval(requestId: number, decision: 'APPROVE' | 'REJECT', note: string, actor: Actor, ctx: RequestCtx) {
  return withTx(async (tx) => {
    const req = await one<any>(tx, 'SELECT * FROM approval_requests WHERE id = $1 FOR UPDATE', [requestId]);
    if (!req) throw notFound('Request not found');
    if (req.status !== 'PENDING') throw conflict(`This request is already ${req.status.toLowerCase()}`, 'BAD_STATE');
    const def = registry.get(req.type);
    if (!def) throw badRequest('Unknown approval type', 'BAD_APPROVAL_TYPE');
    if (!has(actor, def.decidePermission)) throw forbidden('You are not allowed to decide that kind of request');
    if (req.requested_by === actor.userId) throw forbidden('You cannot approve a request you raised yourself', 'SELF_APPROVAL');
    if (decision === 'REJECT') {
      await query(tx, `UPDATE approval_requests SET status = 'REJECTED', decided_by = $2, decided_at = now(), decision_note = $3 WHERE id = $1`, [requestId, actor.userId, note]);
      await audit(tx, { actor, ctx, action: 'APPROVAL_REJECTED', entityType: 'approval', entityId: requestId, summary: `${req.reference} rejected: ${note}` });
      await notify(tx, { userId: req.requested_by, category: 'APPROVAL', title: 'Request rejected', body: `${req.title}: ${note}` });
      return { status: 'REJECTED' as const };
    }
    const result = await def.execute(tx, req, actor, ctx);
    await query(tx, `UPDATE approval_requests SET status = 'APPROVED', decided_by = $2, decided_at = now(), decision_note = $3, result = $4::jsonb WHERE id = $1`, [requestId, actor.userId, note || null, JSON.stringify(result ?? null)]);
    await audit(tx, { actor, ctx, action: 'APPROVAL_APPROVED', entityType: 'approval', entityId: requestId, summary: `${req.reference} approved: ${req.title}` });
    await notify(tx, { userId: req.requested_by, category: 'APPROVAL', title: 'Request approved', body: req.title });
    return { status: 'APPROVED' as const, result };
  });
}

export async function cancelApproval(requestId: number, actor: Actor, ctx: RequestCtx) {
  return withTx(async (tx) => {
    const req = await one<any>(tx, 'SELECT * FROM approval_requests WHERE id = $1 FOR UPDATE', [requestId]);
    if (!req || req.requested_by !== actor.userId) throw notFound('Request not found');
    if (req.status !== 'PENDING') throw conflict('Only pending requests can be cancelled', 'BAD_STATE');
    await query(tx, `UPDATE approval_requests SET status = 'CANCELLED', decided_at = now() WHERE id = $1`, [requestId]);
    await audit(tx, { actor, ctx, action: 'APPROVAL_CANCELLED', entityType: 'approval', entityId: requestId, summary: `${req.reference} cancelled by its requester` });
  });
}

export async function listApprovals(db: Db, f: { status?: string; limit?: number } = {}) {
  const rows = await query<any>(
    db,
    `SELECT r.*, m.full_name AS requester, d.full_name AS decider
       FROM approval_requests r
       LEFT JOIN employees m ON m.user_id = r.requested_by LEFT JOIN employees d ON d.user_id = r.decided_by
      ${f.status ? 'WHERE r.status = $2' : ''} ORDER BY (r.status = 'PENDING') DESC, r.id DESC LIMIT $1`,
    f.status ? [f.limit ?? 100, f.status] : [f.limit ?? 100],
  );
  return rows.map((r) => ({
    id: r.id, reference: r.reference, type: r.type, title: r.title, payload: r.payload, amount: r.amount, currency: r.currency, status: r.status,
    requester: r.requester, requestedBy: r.requested_by, decider: r.decider, decisionNote: r.decision_note, result: r.result, createdAt: r.created_at, decidedAt: r.decided_at,
  }));
}

export const approvalTypes = () => [...registry.keys()];

// ----------------------------------------------------------------------------- executors

registerApprovalType('FUND_CONTRIBUTION', {
  createPermission: 'fund.contribute',
  decidePermission: 'fund.approve',
  async execute(tx, req, approver) {
    const p = req.payload as { kind: 'CAPITAL' | 'MEMBER_CONTRIBUTION' | 'BORROWING'; amount: number; currency: Currency; source: string; evidenceRef: string };
    const target = p.kind === 'CAPITAL' ? '3000' : p.kind === 'MEMBER_CONTRIBUTION' ? '3100' : '2500';
    const posted = await postEntry(tx, {
      entryType: 'FUND_CONTRIBUTION', description: `${p.kind.replace('_', ' ').toLowerCase()} from ${p.source}`, currency: p.currency, refPrefix: 'FND',
      createdBy: req.requested_by, approvedBy: approver.userId, sourceType: 'APPROVAL', sourceId: req.id,
      lines: [debit(await sys(tx, '1020', p.currency), p.amount), credit(await sys(tx, target, p.currency), p.amount)], metadata: { source: p.source, evidenceRef: p.evidenceRef },
    });
    return { journal: posted.reference };
  },
});

registerApprovalType('FUND_EXPENSE', {
  createPermission: 'fund.expense',
  decidePermission: 'fund.approve',
  async execute(tx, req, approver) {
    const p = req.payload as { category: string; amount: number; currency: Currency; payee: string; description: string };
    const posted = await postEntry(tx, {
      entryType: 'EXPENSE', description: `${p.description} (${p.payee})`, currency: p.currency, refPrefix: 'EXP', createdBy: req.requested_by, approvedBy: approver.userId,
      sourceType: 'APPROVAL', sourceId: req.id, lines: [debit(await sys(tx, p.category, p.currency), p.amount), credit(await sys(tx, '1020', p.currency), p.amount)], metadata: { payee: p.payee },
    });
    return { journal: posted.reference };
  },
});

registerApprovalType('MANUAL_ADJUSTMENT', {
  createPermission: 'adjustments.create',
  decidePermission: 'adjustments.approve',
  async execute(tx, req, approver) {
    const p = req.payload as { currency: Currency; description: string; reason: string; lines: Array<{ code: string; side: 'DEBIT' | 'CREDIT'; amount: number }> };
    const lines: PostingLine[] = [];
    for (const l of p.lines) {
      const id = /^\d{4}$/.test(l.code)
        ? await sys(tx, l.code, p.currency)
        : (await one<{ id: number }>(tx, `SELECT la.id FROM ledger_accounts la WHERE la.code = $1 AND la.currency = $2`, [`CA-${l.code}`, p.currency]))?.id;
      if (!id) throw badRequest(`Unknown ledger account ${l.code}`, 'BAD_LEDGER_ACCOUNT');
      lines.push(l.side === 'DEBIT' ? debit(id, l.amount, p.reason) : credit(id, l.amount, p.reason));
    }
    const posted = await postEntry(tx, {
      entryType: 'ADJUSTMENT', description: `Manual adjustment: ${p.description}`, currency: p.currency, refPrefix: 'ADJ', createdBy: req.requested_by, approvedBy: approver.userId,
      sourceType: 'APPROVAL', sourceId: req.id, lines, metadata: { reason: p.reason },
    });
    return { journal: posted.reference };
  },
});

registerApprovalType('JOURNAL_REVERSAL', {
  createPermission: 'adjustments.create',
  decidePermission: 'adjustments.approve',
  async execute(tx, req, approver) {
    const p = req.payload as { entryId: number; reason: string };
    const posted = await reverseEntry(tx, p.entryId, { reason: p.reason, createdBy: req.requested_by, approvedBy: approver.userId });
    return { journal: posted.reference };
  },
});

registerApprovalType('CUSTOMER_STATUS', {
  createPermission: 'accounts.restrict',
  decidePermission: 'accounts.close',
  async execute(tx, req, approver, ctx) {
    const p = req.payload as { customerId: number; status: 'ACTIVE' | 'CLOSED'; reason: string };
    await applyCustomerStatus(tx, p.customerId, p.status, p.reason, approver, ctx);
    return { customerId: p.customerId, status: p.status };
  },
});

registerApprovalType('FEE_CHANGE', {
  createPermission: 'fees.manage',
  decidePermission: 'settings.manage',
  async execute(tx, req, approver, ctx) {
    const p = req.payload as { code: string; currency: Currency; changes: Partial<Record<keyof FeeRow, unknown>> };
    const before = await one<any>(tx, 'SELECT * FROM fee_schedule WHERE code = $1 AND currency = $2 FOR UPDATE', [p.code, p.currency]);
    if (!before) throw notFound('Fee not found');
    const merged = { ...before, ...p.changes } as FeeRow;
    await validateFeeConfig(tx, merged);
    await query(
      tx,
      `UPDATE fee_schedule SET calc=$3, flat_amount=$4, percent_bps=$5, min_amount=$6, max_amount=$7, free_per_month=$8, exempt_amount_up_to=$9, exempt_balance_up_to=$10, active=$11, updated_by=$12, updated_at=now()
        WHERE code=$1 AND currency=$2`,
      [p.code, p.currency, merged.calc, merged.flat_amount, merged.percent_bps, merged.min_amount, merged.max_amount, merged.free_per_month, merged.exempt_amount_up_to, merged.exempt_balance_up_to, merged.active, approver.userId],
    );
    await audit(tx, { actor: approver, ctx, action: 'FEE_CHANGED', entityType: 'fee', entityId: `${p.code}-${p.currency}`, summary: `Fee ${p.code} (${p.currency}) changed`, before: { flat: before.flat_amount, bps: before.percent_bps, free: before.free_per_month, active: before.active }, after: p.changes });
    return { code: p.code };
  },
});

registerApprovalType('LEVY_CHANGE', {
  createPermission: 'fees.manage',
  decidePermission: 'settings.manage',
  async execute(tx, req, approver, ctx) {
    const p = req.payload as { code: string; currency: Currency; enabled: boolean; percentBps?: number; capAmount?: number | null; exemptAmountUpTo?: number };
    const before = await one<any>(tx, 'SELECT * FROM levies WHERE code = $1 AND currency = $2 FOR UPDATE', [p.code, p.currency]);
    if (!before) throw notFound('Levy not found');
    await query(tx, `UPDATE levies SET enabled=$3, percent_bps=COALESCE($4, percent_bps), cap_amount=COALESCE($5, cap_amount), exempt_amount_up_to=COALESCE($6, exempt_amount_up_to), updated_by=$7, updated_at=now() WHERE code=$1 AND currency=$2`,
      [p.code, p.currency, p.enabled, p.percentBps ?? null, p.capAmount ?? null, p.exemptAmountUpTo ?? null, approver.userId]);
    await audit(tx, { actor: approver, ctx, action: 'LEVY_CHANGED', entityType: 'levy', entityId: `${p.code}-${p.currency}`, summary: `Levy ${p.code} (${p.currency}) ${p.enabled ? 'enabled' : 'disabled'}`, before: { enabled: before.enabled, bps: before.percent_bps }, after: p });
    return { code: p.code };
  },
});

registerApprovalType('INTEREST_TAX_CHANGE', {
  createPermission: 'fees.manage',
  decidePermission: 'settings.manage',
  async execute(tx, req, approver, ctx) {
    const p = req.payload as { enabled: boolean; rateBps: number; individualsOnly: boolean };
    if (!Number.isInteger(p.rateBps) || p.rateBps < 0 || p.rateBps > 5000) throw badRequest('The rate must be between 0% and 50%', 'BAD_RATE');
    const before = await getSetting(tx, 'tax.interest_withholding');
    await setSetting(tx, 'tax.interest_withholding', { enabled: !!p.enabled, rateBps: p.rateBps, individualsOnly: !!p.individualsOnly }, approver.userId);
    await audit(tx, { actor: approver, ctx, action: 'INTEREST_TAX_CHANGED', entityType: 'settings', entityId: 'tax.interest_withholding', summary: `Tax on savings interest ${p.enabled ? `switched on at ${p.rateBps / 100}%${p.individualsOnly ? ' for individuals' : ' for everyone'}` : 'switched off'}`, before, after: p });
    return { enabled: p.enabled };
  },
});

registerApprovalType('LOAN_PRODUCT_CHANGE', {
  createPermission: 'loans.products',
  decidePermission: 'settings.manage',
  async execute(tx, req, approver, ctx) {
    const p = req.payload as { code: string; changes: LoanProductChanges };
    const before = await one<any>(tx, 'SELECT * FROM loan_products WHERE code = $1 FOR UPDATE', [p.code]);
    if (!before) throw notFound('Loan product not found');
    const next = withChanges(before, p.changes);
    // Checked again here, since the ceiling or the cost assumptions may have changed since the request was raised.
    const problems = next.active ? await loanPriceGuard(tx, next) : [];
    if (problems.length) throw badRequest(problems.join(' '), 'PRICING_GUARD');
    if (next.maxFirstAmount < next.minAmount) throw badRequest('The largest first loan cannot be smaller than the smallest loan', 'BAD_PRODUCT');
    await query(tx, `UPDATE loan_products SET monthly_rate_bps=$2, admin_fee_bps=$3, min_amount=$4, max_first_amount=$5, min_term_months=$6, max_term_months=$7, active=$8, updated_at=now() WHERE code=$1`,
      [p.code, next.monthlyRateBps, next.adminFeeBps, next.minAmount, next.maxFirstAmount, next.minTermMonths, next.maxTermMonths, next.active]);
    await audit(tx, { actor: approver, ctx, action: 'LOAN_PRODUCT_CHANGED', entityType: 'loan_product', entityId: p.code, summary: `Loan product ${p.code}: ${next.monthlyRateBps / 100}% a month plus ${next.adminFeeBps / 100}% admin fee, ${next.minTermMonths} to ${next.maxTermMonths} months`,
      before: { rateBps: before.monthly_rate_bps, feeBps: before.admin_fee_bps, minAmount: before.min_amount, active: before.active }, after: { rateBps: next.monthlyRateBps, feeBps: next.adminFeeBps, minAmount: next.minAmount, active: next.active } });
    return { code: p.code };
  },
});

registerApprovalType('LIMIT_CHANGE', {
  createPermission: 'limits.manage',
  decidePermission: 'settings.manage',
  async execute(tx, req, approver, ctx) {
    const p = req.payload as { tier: string; currency: Currency; values: Record<string, number> };
    const cols: Record<string, string> = { maxBalance: 'max_balance', perTxn: 'per_txn_limit', dailyWithdrawal: 'daily_withdrawal', monthlyWithdrawal: 'monthly_withdrawal', minWithdrawal: 'min_withdrawal', dailyTransfer: 'daily_transfer', monthlyTransfer: 'monthly_transfer', otpThreshold: 'otp_threshold', approvalThreshold: 'approval_threshold' };
    const before = await one<any>(tx, 'SELECT * FROM limit_policies WHERE tier = $1 AND currency = $2 FOR UPDATE', [p.tier, p.currency]);
    if (!before) throw notFound('Limit policy not found');
    for (const [k, v] of Object.entries(p.values)) {
      if (!cols[k] || !Number.isSafeInteger(v) || v < 0) throw badRequest(`Bad limit value ${k}`, 'BAD_LIMIT');
      await query(tx, `UPDATE limit_policies SET ${cols[k]} = $3, updated_by = $4, updated_at = now() WHERE tier = $1 AND currency = $2`, [p.tier, p.currency, v, approver.userId]);
    }
    await audit(tx, { actor: approver, ctx, action: 'LIMITS_CHANGED', entityType: 'limit_policy', entityId: `${p.tier}-${p.currency}`, summary: `Limits for ${p.tier} ${p.currency} changed`, before, after: p.values });
    return { tier: p.tier };
  },
});

registerApprovalType('ROLE_PERMISSIONS_CHANGE', {
  createPermission: 'staff.manage',
  decidePermission: 'settings.manage',
  async execute(tx, req, approver, ctx) {
    const { applyRolePermissions } = await import('./rbac');
    const p = req.payload as { role: string; permissions: string[]; reason: string };
    const plan = await applyRolePermissions(tx, p.role, p.permissions, p.reason, approver, ctx);
    return { role: p.role, added: plan.added, removed: plan.removed };
  },
});

registerApprovalType('OVERDRAFT_FACILITY', {
  createPermission: 'overdrafts.manage',
  decidePermission: 'settings.manage',
  async execute(tx, req, approver, ctx) {
    const { applyOverdraftLimit } = await import('./overdraft');
    const p = req.payload as { accountId: number; limit: number; reason: string };
    await applyOverdraftLimit(tx, p.accountId, p.limit, p.reason, approver, ctx);
    return { accountId: p.accountId, limit: p.limit };
  },
});

registerApprovalType('PRODUCT_CHANGE', {
  createPermission: 'savings.products',
  decidePermission: 'settings.manage',
  async execute(tx, req, approver, ctx) {
    const { saveProduct } = await import('./products');
    const id = await saveProduct(tx, req.payload as any, approver, ctx);
    return { productId: id };
  },
});
