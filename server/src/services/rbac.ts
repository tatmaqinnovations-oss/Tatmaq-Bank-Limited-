import { Db, Tx, one, query } from '../db/pool';
import { badRequest, forbidden, notFound } from '../lib/errors';
import { Actor, RequestCtx } from '../types';
import { audit } from './audit';
import { notify } from './notifications';

export const PERMISSIONS: Record<string, string> = {
  'customers.view': 'View customer profiles and applications',
  'customers.approve': 'Approve or reject new customer applications',
  'customers.manage': 'Update customer details and set restrictions',
  'kyc.verify': 'Verify identity documents and assign KYC tiers',
  'accounts.view': 'View customer accounts',
  'accounts.restrict': 'Suspend or restrict accounts',
  'accounts.close': 'Approve account closure and reinstatement',
  'deposits.view': 'View deposits',
  'deposits.verify': 'Verify deposits (first check)',
  'deposits.approve': 'Approve verified deposits above the verification threshold (second check)',
  'deposits.record_cash': 'Record cash received at the office',
  'withdrawals.view': 'View withdrawals',
  'withdrawals.approve': 'Approve withdrawal requests',
  'withdrawals.process': 'Pay out approved withdrawals',
  'transfers.view': 'View internal transfers',
  'loans.view': 'View loan applications and loans',
  'loans.review': 'Review and assess loan applications',
  'loans.approve': 'Approve or reject loan applications',
  'loans.approve_large': 'Approve loans above the standard approval threshold',
  'loans.disburse': 'Disburse accepted loans',
  'loans.products': 'Configure loan products',
  'savings.products': 'Configure savings products and interest rates',
  'interest.create_run': 'Prepare interest payment runs',
  'interest.approve_run': 'Approve and release interest payment runs',
  'fund.view': 'View the common fund',
  'fund.contribute': 'Propose capital and funding movements',
  'fund.expense': 'Propose institutional expenditure',
  'fund.approve': 'Approve fund contributions and expenditure',
  'fees.manage': 'Configure charges and levies',
  'limits.manage': 'Configure transaction limits and thresholds',
  'cards.view': 'View cards',
  'cards.manage': 'Approve card requests, print cards and manage cards',
  'cards.merchants': 'Allow customers to accept QR card payments (merchants)',
  'complaints.view': 'View customer complaints',
  'complaints.manage': 'Record, assign, update and resolve customer complaints',
  'reports.view': 'View financial reports',
  'reconciliation.manage': 'Run bank reconciliation',
  'compliance.view': 'View suspicious-activity alerts',
  'compliance.review': 'Review and clear suspicious-activity alerts',
  'audit.view': 'View the audit trail',
  'staff.manage': 'Create staff accounts and assign roles',
  'settings.manage': 'Change system settings',
  'simulation.use': 'Use simulation tools',
  'approvals.view': 'View the approval queue',
  'approvals.decide': 'Approve or reject maker-checker requests',
  'adjustments.create': 'Propose manual ledger adjustments',
  'adjustments.approve': 'Approve manual ledger adjustments',
  'overdrafts.manage': 'Propose or withdraw an overdraft facility on a customer account',
  'system.golive': 'Request and approve the switch to live operation',
  'system.operate': 'View system health, run the daily jobs and see database status',
};

const ALL = Object.keys(PERMISSIONS);

export const ROLES: Record<string, { name: string; description: string; permissions: string[] }> = {
  SUPER_ADMIN: {
    name: 'Super Administrator',
    description: 'Manages the whole platform, configuration, approvals and oversight',
    permissions: ALL,
  },
  BANKING_ADMIN: {
    name: 'Banking Administrator',
    description: 'Runs day-to-day banking operations: onboarding, deposits, withdrawals, cards and customer accounts',
    permissions: [
      'customers.view', 'customers.approve', 'customers.manage', 'kyc.verify',
      'accounts.view', 'accounts.restrict',
      'deposits.view', 'deposits.verify', 'deposits.record_cash',
      'withdrawals.view', 'withdrawals.approve', 'withdrawals.process',
      'transfers.view', 'loans.view', 'cards.view', 'cards.manage',
      'complaints.view', 'complaints.manage',
      'reports.view', 'compliance.view', 'approvals.view',
    ],
  },
  FINANCE_OFFICER: {
    name: 'Finance Officer / Accountant',
    description: 'Credit assessment, loans, interest, reconciliation and financial reporting',
    permissions: [
      'customers.view', 'accounts.view',
      'deposits.view', 'deposits.approve',
      'withdrawals.view', 'transfers.view',
      'loans.view', 'loans.review', 'loans.approve', 'loans.disburse',
      'interest.create_run', 'fund.view', 'fund.contribute', 'fund.expense',
      'reports.view', 'reconciliation.manage', 'compliance.view', 'compliance.review',
      'approvals.view', 'approvals.decide', 'adjustments.create', 'overdrafts.manage',
    ],
  },
};

/**
 * Permissions that only the Super Administrator holds by default. They carry approval authority and control over the platform itself, so
 * the role editor will not hand them to any other role.
 */
export const RESERVED_PERMISSIONS = ALL.filter((p) => !ROLES.BANKING_ADMIN!.permissions.includes(p) && !ROLES.FINANCE_OFFICER!.permissions.includes(p));

/**
 * Creates roles and permissions and grants each role its defaults. A default is granted only the first time the system sees it, so a
 * permission that a Super Administrator has deliberately taken away (through an approved change) is not quietly put back at the next
 * start. A permission introduced by a later release is new to the system and is granted as designed. The Super Administrator always
 * holds everything.
 */
export async function seedRbac(db: Db): Promise<void> {
  for (const [code, description] of Object.entries(PERMISSIONS)) {
    await query(db, `INSERT INTO permissions (code, description) VALUES ($1, $2) ON CONFLICT (code) DO UPDATE SET description = EXCLUDED.description`, [code, description]);
  }
  const memory = await one<{ value: Record<string, string[]> }>(db, `SELECT value FROM system_settings WHERE key = 'rbac.granted_defaults'`);
  const granted: Record<string, string[]> = memory?.value ?? {};
  const next: Record<string, string[]> = {};
  for (const [code, role] of Object.entries(ROLES)) {
    await query(db, `INSERT INTO roles (code, name, description) VALUES ($1, $2, $3) ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name, description = EXCLUDED.description`, [code, role.name, role.description]);
    const already = new Set(granted[code] ?? []);
    for (const p of role.permissions) {
      if (code === 'SUPER_ADMIN' || !already.has(p)) await query(db, `INSERT INTO role_permissions (role_code, permission_code) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [code, p]);
    }
    next[code] = role.permissions;
  }
  await query(db, `INSERT INTO system_settings (key, value) VALUES ('rbac.granted_defaults', $1::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`, [JSON.stringify(next)]);
}

/** Roles as they stand now: names and descriptions from the definitions, permissions from the database, where approved changes are recorded. */
export async function loadRoleDefinitions(db: Db) {
  const rows = await query<{ role_code: string; permission_code: string }>(db, 'SELECT role_code, permission_code FROM role_permissions ORDER BY role_code, permission_code');
  const out: Record<string, { name: string; description: string; permissions: string[]; locked: boolean }> = {};
  for (const [code, role] of Object.entries(ROLES)) {
    out[code] = { name: role.name, description: role.description, permissions: rows.filter((r) => r.role_code === code).map((r) => r.permission_code), locked: code === 'SUPER_ADMIN' };
  }
  return out;
}

/** Checks a proposed permission set for a role and returns what would be added and removed. Used when proposing and again when approving. */
export async function planRoleChange(db: Db, roleCode: string, permissions: string[]) {
  if (!ROLES[roleCode]) throw notFound('Unknown role');
  if (roleCode === 'SUPER_ADMIN') throw forbidden('The Super Administrator role always holds every permission and cannot be edited', 'ROLE_LOCKED');
  const wanted = [...new Set(permissions)];
  if (!wanted.length) throw badRequest('A role needs at least one permission', 'NO_PERMISSIONS');
  const unknown = wanted.filter((p) => !PERMISSIONS[p]);
  if (unknown.length) throw badRequest(`Unknown permission: ${unknown[0]}`, 'BAD_PERMISSION');
  const current = (await query<{ permission_code: string }>(db, 'SELECT permission_code FROM role_permissions WHERE role_code = $1', [roleCode])).map((r) => r.permission_code);
  const added = wanted.filter((p) => !current.includes(p));
  const reserved = added.filter((p) => RESERVED_PERMISSIONS.includes(p));
  if (reserved.length) throw forbidden(`${reserved[0]} is reserved for the Super Administrator and cannot be given to another role`, 'RESERVED_PERMISSION');
  return { wanted, current, added, removed: current.filter((p) => !wanted.includes(p)) };
}

/** Carried out on approval: replaces the role's permissions, records exactly what changed, and tells the people who hold the role. */
export async function applyRolePermissions(tx: Tx, roleCode: string, permissions: string[], reason: string, approver: Actor, ctx: RequestCtx) {
  const plan = await planRoleChange(tx, roleCode, permissions);
  await query(tx, 'DELETE FROM role_permissions WHERE role_code = $1 AND NOT (permission_code = ANY($2::text[]))', [roleCode, plan.wanted]);
  for (const p of plan.added) await query(tx, 'INSERT INTO role_permissions (role_code, permission_code) VALUES ($1, $2) ON CONFLICT DO NOTHING', [roleCode, p]);
  await audit(tx, {
    actor: approver, ctx, action: 'ROLE_PERMISSIONS_CHANGED', entityType: 'role', entityId: roleCode, summary: `${ROLES[roleCode]!.name}: ${plan.added.length} permission(s) added, ${plan.removed.length} removed. ${reason}`,
    before: { permissions: plan.current }, after: { permissions: plan.wanted },
  });
  const holders = await query<{ user_id: number }>(tx, 'SELECT user_id FROM user_roles WHERE role_code = $1', [roleCode]);
  for (const h of holders) {
    await notify(tx, { userId: h.user_id, category: 'SECURITY', title: 'Your access was changed', body: `An administrator changed what the ${ROLES[roleCode]!.name} role can do. The change applies from your next action.` });
  }
  return plan;
}

export async function loadPermissions(db: Db, userId: number): Promise<{ roles: string[]; permissions: Set<string> }> {
  const roles = (await query<{ role_code: string }>(db, 'SELECT role_code FROM user_roles WHERE user_id = $1', [userId])).map((r) => r.role_code);
  const perms = await query<{ permission_code: string }>(
    db,
    `SELECT DISTINCT rp.permission_code FROM user_roles ur JOIN role_permissions rp ON rp.role_code = ur.role_code WHERE ur.user_id = $1`,
    [userId],
  );
  return { roles, permissions: new Set(perms.map((p) => p.permission_code)) };
}
