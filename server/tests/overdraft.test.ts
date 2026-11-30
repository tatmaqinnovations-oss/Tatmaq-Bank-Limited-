import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool, one, query, withTx } from '../src/db/pool';
import { Actor, NO_CTX } from '../src/types';
import { decideApproval } from '../src/services/approvals';
import { accountSnapshot, naturalBalance } from '../src/services/ledger';
import { lendingCapacity } from '../src/services/fund';
import { requestOverdraftChange } from '../src/services/overdraft';
import { safeguardingPosition } from '../src/services/safeguarding';
import { requestWithdrawal } from '../src/services/withdrawals';
import { runReport } from '../src/services/reports';
import { runEndOfDay } from '../src/services/eod';
import { bootstrap, deposit, fundInstitution, latestOtp, ledgerIsBalanced, makeCustomer, makeStaff, makeTransactionsFree, PIN } from './helpers';

let admin: Actor, admin2: Actor, officer: Actor, fin1: Actor;
let olu: Awaited<ReturnType<typeof makeCustomer>>;

async function withOtp<T>(user: { userId: number }, fn: (otp?: string) => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e: any) {
    if (e.code === 'OTP_REQUIRED') return fn(await latestOtp(user.userId));
    throw e;
  }
}

const take = (amount: number) => withOtp(olu, (otp) => requestWithdrawal({ accountId: olu.account.id, amount, method: 'MOBILE_MONEY', destination: { provider: 'EcoCash', number: '0771100001' }, pin: PIN, otp }, olu.actor, NO_CTX));
const ask = (limit: number, by: Actor = fin1, accountId = olu.account.id) => withTx((tx) => requestOverdraftChange(tx, { accountId, limit, reason: 'Salary paid into the account every month' }, by, NO_CTX));

describe('authorised overdraft facility', () => {
  beforeAll(async () => {
    await bootstrap();
    await makeTransactionsFree();
    admin = await makeStaff('Admin One', ['SUPER_ADMIN']);
    admin2 = await makeStaff('Admin Two', ['SUPER_ADMIN']);
    officer = await makeStaff('Officer Banking', ['BANKING_ADMIN']);
    fin1 = await makeStaff('Finance One', ['FINANCE_OFFICER']);
    await fundInstitution(1_000_000); // US$10,000 of the institution's own money
    olu = await makeCustomer('Olu Overdraft', officer);
    await deposit(olu, 30_000, officer, fin1); // US$300.00
  });
  afterAll(async () => {
    await pool.end();
  });

  it('refuses to pay out more than the balance when there is no facility', async () => {
    await expect(take(36_000)).rejects.toMatchObject({ code: 'INSUFFICIENT_FUNDS' });
    expect((await accountSnapshot(pool, olu.account.id)).ledger).toBe(30_000);
  });

  it('can only be raised by someone with the authority, and decided by a different person', async () => {
    await expect(ask(10_000, officer)).rejects.toMatchObject({ status: 403 }); // a banking administrator cannot lend
    const req = await ask(10_000, fin1);
    await expect(decideApproval(req.id, 'APPROVE', 'ok', fin1, NO_CTX)).rejects.toMatchObject({ status: 403 }); // nor can the requester, nor a finance officer, approve it
    const own = await withTx((tx) => requestOverdraftChange(tx, { accountId: olu.account.id, limit: 9_000, reason: 'Raised by a super administrator' }, admin, NO_CTX));
    await expect(decideApproval(own.id, 'APPROVE', 'mine', admin, NO_CTX)).rejects.toMatchObject({ code: 'SELF_APPROVAL' });
    await decideApproval(own.id, 'REJECT', 'Superseded by the request from finance', admin2, NO_CTX);

    expect((await accountSnapshot(pool, olu.account.id)).overdraftLimit).toBe(0); // nothing changed yet
    await decideApproval(req.id, 'APPROVE', 'Salary account, good record', admin, NO_CTX);
    const snap = await accountSnapshot(pool, olu.account.id);
    expect(snap.overdraftLimit).toBe(10_000);
    expect(snap.available).toBe(40_000);
    const row = await one<any>(pool, 'SELECT max_net_debit FROM ledger_balances WHERE ledger_account_id = $1', [snap.ledgerAccountId]);
    expect(Number(row.max_net_debit)).toBe(10_000); // the database now allows exactly this much debit and no more
    const audited = await one<any>(pool, `SELECT count(*) AS n FROM audit_logs WHERE action = 'OVERDRAFT_SET'`);
    expect(Number(audited.n)).toBe(1);
  });

  it('counts every authorised facility against the institution\'s own lending capacity', async () => {
    const cap = await lendingCapacity(pool, 'USD');
    expect(cap.overdraftLimits).toBe(10_000);
    expect(cap.available).toBe(1_000_000 - 10_000);
  });

  it('lets the customer spend into the facility, funded by own cash and never by other customers\' money', async () => {
    const ownBefore = await naturalBalance(pool, '1020-USD');
    await take(36_000); // US$360 against a US$300 balance
    const snap = await accountSnapshot(pool, olu.account.id);
    expect(snap.ledger).toBe(-6_000);
    expect(snap.available).toBe(4_000);
    const pos = await safeguardingPosition(pool, 'USD');
    expect(pos.customerLiabilities).toBe(0); // an overdrawn account owes us; it is not a deposit
    expect(pos.surplus).toBe(0); // and customer money is still fully backed
    expect(ownBefore - (await naturalBalance(pool, '1020-USD'))).toBe(6_000); // own cash covered the overdraft
    await expect(take(5_000)).rejects.toMatchObject({ code: 'INSUFFICIENT_FUNDS' }); // beyond the limit
    const t = await ledgerIsBalanced();
    expect(t.debits).toBe(t.credits);
  });

  it('shows overdrawn accounts as money owed to the institution, and the books still balance', async () => {
    const tb = await runReport(pool, 'trial-balance', { currency: 'USD' });
    expect(tb.meta?.balanced).toBe(true);
    expect(tb.rows.find((r: any) => r.code === '1200')).toMatchObject({ debit: 6_000, credit: 0 });
    const fp = await runReport(pool, 'financial-position', { currency: 'USD' });
    expect(fp.meta?.balanced).toBe(true);
    expect(fp.rows.find((r: any) => String(r.item).startsWith('1200'))).toMatchObject({ amount: 6_000 });
    expect(fp.rows.find((r: any) => String(r.item).startsWith('2100'))).toMatchObject({ amount: 0 });
    const cd = await runReport(pool, 'customer-deposits', { currency: 'USD' });
    expect(cd.rows.find((r: any) => r.customer === 'Total owed to customers')).toMatchObject({ balance: 0 });
  });

  it('will not lower or withdraw the facility below what is in use', async () => {
    await expect(ask(5_000)).rejects.toMatchObject({ code: 'OVERDRAFT_IN_USE' });
    await expect(ask(0)).rejects.toMatchObject({ code: 'OVERDRAFT_IN_USE' });
    expect((await query<any>(pool, `SELECT 1 FROM approval_requests WHERE type = 'OVERDRAFT_FACILITY' AND status = 'PENDING'`)).length).toBe(0);
  });

  it('reminds an overdrawn customer once a week to pay it back', async () => {
    const count = () => query<any>(pool, `SELECT 1 FROM notifications WHERE user_id = $1 AND category = 'OVERDRAFT'`, [olu.userId]);
    await runEndOfDay(admin, NO_CTX);
    expect(await count()).toHaveLength(1);
    await runEndOfDay(admin, NO_CTX);
    expect(await count()).toHaveLength(1); // not again the next day
  });

  it('can be withdrawn once the money is paid back, and the database stops allowing any overdraft', async () => {
    await deposit(olu, 20_000, officer, fin1);
    expect((await accountSnapshot(pool, olu.account.id)).ledger).toBe(14_000);
    const req = await ask(0);
    await decideApproval(req.id, 'APPROVE', 'Facility closed at the customer\'s request', admin, NO_CTX);
    const snap = await accountSnapshot(pool, olu.account.id);
    expect(snap.overdraftLimit).toBe(0);
    const row = await one<any>(pool, 'SELECT max_net_debit FROM ledger_balances WHERE ledger_account_id = $1', [snap.ledgerAccountId]);
    expect(Number(row.max_net_debit)).toBe(0);
    expect((await lendingCapacity(pool, 'USD')).overdraftLimits).toBe(0);
  });

  it('is only for verified customers, current or business accounts, and sensible amounts', async () => {
    const small = await makeCustomer('Tina Tier One', officer, { tier: 'TIER1' });
    await expect(ask(5_000, fin1, small.account.id)).rejects.toMatchObject({ code: 'KYC_TIER_TOO_LOW' });
    await expect(ask(25_000)).rejects.toMatchObject({ code: 'ABOVE_MAXIMUM' }); // the default cap is US$200
    await expect(ask(-5)).rejects.toMatchObject({ code: 'BAD_LIMIT' });
    const savings = await one<any>(pool, `SELECT id FROM savings_products WHERE code = 'SAV-USD'`);
    const { openSavingsAccount } = await import('../src/services/savings');
    const acct = await openSavingsAccount({ productId: savings.id, fromAccountId: olu.account.id, amount: 5_000, pin: PIN }, olu.actor, NO_CTX);
    const sav = await one<any>(pool, 'SELECT id FROM accounts WHERE account_number = $1', [acct.accountNumber]);
    await expect(ask(5_000, fin1, sav.id)).rejects.toMatchObject({ code: 'BAD_ACCOUNT' });
  });
});
