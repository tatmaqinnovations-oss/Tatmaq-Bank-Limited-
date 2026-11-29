import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool, one, query, withTx } from '../src/db/pool';
import { Actor, NO_CTX } from '../src/types';
import { createApprovalRequest, decideApproval } from '../src/services/approvals';
import { loadPermissions, loadRoleDefinitions, planRoleChange, PERMISSIONS, RESERVED_PERMISSIONS, ROLES, seedRbac } from '../src/services/rbac';
import { bootstrap, makeStaff } from './helpers';

let admin: Actor, admin2: Actor, officer: Actor, fin: Actor;

const propose = (by: Actor, role: string, permissions: string[]) =>
  withTx(async (tx) => {
    const plan = await planRoleChange(tx, role, permissions);
    return createApprovalRequest(tx, { type: 'ROLE_PERMISSIONS_CHANGE', title: `Change ${role}`, payload: { role, permissions: plan.wanted, reason: 'Review of duties' } }, by, NO_CTX);
  });

describe('managing roles and permissions', () => {
  beforeAll(async () => {
    await bootstrap();
    admin = await makeStaff('Admin One', ['SUPER_ADMIN']);
    admin2 = await makeStaff('Admin Two', ['SUPER_ADMIN']);
    officer = await makeStaff('Officer Banking', ['BANKING_ADMIN']);
    fin = await makeStaff('Finance One', ['FINANCE_OFFICER']);
  });
  afterAll(async () => {
    await pool.end();
  });

  it('starts from the designed roles', async () => {
    const roles = await loadRoleDefinitions(pool);
    expect(roles.FINANCE_OFFICER!.permissions.sort()).toEqual([...ROLES.FINANCE_OFFICER!.permissions].sort());
    expect(roles.SUPER_ADMIN!.permissions).toHaveLength(Object.keys(PERMISSIONS).length);
    expect(roles.SUPER_ADMIN!.locked).toBe(true);
  });

  it('changes a role only after a different Super Administrator approves, and says exactly what changed', async () => {
    const current = (await loadRoleDefinitions(pool)).FINANCE_OFFICER!.permissions;
    const wanted = current.filter((p) => p !== 'compliance.review');
    await expect(propose(officer, 'FINANCE_OFFICER', wanted)).rejects.toMatchObject({ status: 403 }); // a banking administrator cannot manage roles
    const req = await propose(admin, 'FINANCE_OFFICER', wanted);
    expect((await loadPermissions(pool, fin.userId)).permissions.has('compliance.review')).toBe(true); // nothing yet
    await expect(decideApproval(req.id, 'APPROVE', 'ok', admin, NO_CTX)).rejects.toMatchObject({ code: 'SELF_APPROVAL' });
    await expect(decideApproval(req.id, 'APPROVE', 'ok', fin, NO_CTX)).rejects.toMatchObject({ status: 403 }); // nor can the people it affects
    await decideApproval(req.id, 'APPROVE', 'Compliance review moves to the compliance officer', admin2, NO_CTX);

    expect((await loadPermissions(pool, fin.userId)).permissions.has('compliance.review')).toBe(false); // applies from the next action
    const logged = await one<any>(pool, `SELECT summary, before, after FROM audit_logs WHERE action = 'ROLE_PERMISSIONS_CHANGED'`);
    expect(logged.summary).toMatch(/0 permission\(s\) added, 1 removed/);
    expect(logged.before.permissions).toContain('compliance.review');
    expect(logged.after.permissions).not.toContain('compliance.review');
    const told = await query<any>(pool, `SELECT 1 FROM notifications WHERE user_id = $1 AND title = 'Your access was changed'`, [fin.userId]);
    expect(told).toHaveLength(1);
  });

  it('keeps a deliberate removal across restarts, but grants permissions that are new to the system', async () => {
    await seedRbac(pool); // what happens on every server start
    expect((await loadRoleDefinitions(pool)).FINANCE_OFFICER!.permissions).not.toContain('compliance.review');
    // Pretend a later release introduces a permission the system has never granted before: it is granted as designed.
    const memory = await one<any>(pool, `SELECT value FROM system_settings WHERE key = 'rbac.granted_defaults'`);
    memory.value.FINANCE_OFFICER = memory.value.FINANCE_OFFICER.filter((p: string) => p !== 'reconciliation.manage');
    await query(pool, `DELETE FROM role_permissions WHERE role_code = 'FINANCE_OFFICER' AND permission_code = 'reconciliation.manage'`);
    await query(pool, `UPDATE system_settings SET value = $1::jsonb WHERE key = 'rbac.granted_defaults'`, [JSON.stringify(memory.value)]);
    await seedRbac(pool);
    expect((await loadRoleDefinitions(pool)).FINANCE_OFFICER!.permissions).toContain('reconciliation.manage');
    expect((await loadRoleDefinitions(pool)).FINANCE_OFFICER!.permissions).not.toContain('compliance.review');
  });

  it('will not hand Super Administrator authority to another role, or edit the Super Administrator role', async () => {
    const current = (await loadRoleDefinitions(pool)).FINANCE_OFFICER!.permissions;
    expect(RESERVED_PERMISSIONS).toEqual(expect.arrayContaining(['settings.manage', 'staff.manage', 'adjustments.approve']));
    await expect(planRoleChange(pool, 'FINANCE_OFFICER', [...current, 'settings.manage'])).rejects.toMatchObject({ code: 'RESERVED_PERMISSION' });
    await expect(planRoleChange(pool, 'SUPER_ADMIN', ['reports.view'])).rejects.toMatchObject({ code: 'ROLE_LOCKED' });
    await expect(planRoleChange(pool, 'BANKING_ADMIN', [])).rejects.toMatchObject({ code: 'NO_PERMISSIONS' });
    await expect(planRoleChange(pool, 'BANKING_ADMIN', ['reports.view', 'made.up'])).rejects.toMatchObject({ code: 'BAD_PERMISSION' });
    await expect(planRoleChange(pool, 'NOPE', ['reports.view'])).rejects.toMatchObject({ status: 404 });
  });

  it('can move an ordinary permission between the working roles', async () => {
    const banking = (await loadRoleDefinitions(pool)).BANKING_ADMIN!.permissions;
    expect(banking).not.toContain('reconciliation.manage');
    const req = await propose(admin, 'BANKING_ADMIN', [...banking, 'reconciliation.manage']);
    await decideApproval(req.id, 'APPROVE', 'Banking administrators help with reconciliation', admin2, NO_CTX);
    expect((await loadPermissions(pool, officer.userId)).permissions.has('reconciliation.manage')).toBe(true);
  });

  it('always leaves the Super Administrator with everything', async () => {
    await query(pool, `DELETE FROM role_permissions WHERE role_code = 'SUPER_ADMIN' AND permission_code = 'audit.view'`);
    await seedRbac(pool);
    const roles = await loadRoleDefinitions(pool);
    expect(roles.SUPER_ADMIN!.permissions).toContain('audit.view');
    expect(roles.SUPER_ADMIN!.permissions).toHaveLength(Object.keys(PERMISSIONS).length);
  });
});
