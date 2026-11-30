import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool, one, query, withTx } from '../src/db/pool';
import { Actor, NO_CTX } from '../src/types';
import { createApprovalRequest, decideApproval } from '../src/services/approvals';
import { runEndOfDay } from '../src/services/eod';
import { approveInterestRun, getInterestRun, listInterestRuns, payInterestRun } from '../src/services/interest';
import { naturalBalance, accountSnapshot } from '../src/services/ledger';
import { openSavingsAccount } from '../src/services/savings';
import { getSetting, setBusinessDate } from '../src/services/settings';
import { bootstrap, deposit, latestOtp, ledgerIsBalanced, makeCustomer, makeStaff, PIN } from './helpers';

let admin: Actor, admin2: Actor, officer: Actor, fin1: Actor;

async function withOtp<T>(user: { userId: number }, fn: (otp?: string) => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e: any) {
    if (e.code === 'OTP_REQUIRED') return fn(await latestOtp(user.userId));
    throw e;
  }
}

describe('tax held back from savings interest', () => {
  beforeAll(async () => {
    await bootstrap();
    await setBusinessDate(pool, '2027-02-01');
    admin = await makeStaff('Admin One', ['SUPER_ADMIN']);
    admin2 = await makeStaff('Admin Two', ['SUPER_ADMIN']);
    officer = await makeStaff('Officer Banking', ['BANKING_ADMIN']);
    fin1 = await makeStaff('Finance One', ['FINANCE_OFFICER']);
  });
  afterAll(async () => {
    await pool.end();
  });

  it('is off to begin with, and switched on only with a second person\'s approval', async () => {
    expect(await getSetting(pool, 'tax.interest_withholding')).toEqual({ enabled: false, rateBps: 1500, individualsOnly: true });
    const ask = (payload: Record<string, unknown>) => withTx((tx) => createApprovalRequest(tx, { type: 'INTEREST_TAX_CHANGE', title: 'Hold tax back from interest', payload }, admin, NO_CTX));
    const bad = await ask({ enabled: true, rateBps: 9000, individualsOnly: true });
    await expect(decideApproval(bad.id, 'APPROVE', 'ok', admin2, NO_CTX)).rejects.toMatchObject({ code: 'BAD_RATE' });
    const req = await ask({ enabled: true, rateBps: 1500, individualsOnly: true });
    await expect(decideApproval(req.id, 'APPROVE', 'ok', admin, NO_CTX)).rejects.toMatchObject({ code: 'SELF_APPROVAL' });
    await decideApproval(req.id, 'APPROVE', 'Accountant confirmed resident tax on interest applies', admin2, NO_CTX);
    expect(await getSetting(pool, 'tax.interest_withholding')).toEqual({ enabled: true, rateBps: 1500, individualsOnly: true });
    expect(await one<any>(pool, `SELECT summary FROM audit_logs WHERE action = 'INTEREST_TAX_CHANGED'`)).toMatchObject({ summary: expect.stringContaining('switched on at 15%') });
  });

  it('pays the customer the interest less the tax, keeps the tax for ZIMRA, and shows both', async () => {
    const sam = await makeCustomer('Sam Saver', officer, { tier: 'TIER3' });
    await deposit(sam, 1_000_000, officer, fin1, admin); // US$10,000.00
    const product = (await one<{ id: number }>(pool, `SELECT id FROM savings_products WHERE code = 'SAV-USD'`))!;
    const opened = await withOtp(sam, (otp) => openSavingsAccount({ productId: product.id, fromAccountId: sam.account.id, amount: 1_000_000, pin: PIN, otp }, sam.actor, NO_CTX));
    for (let i = 0; i < 28; i++) await runEndOfDay(admin, NO_CTX); // all of February; the month-end run is prepared on the 28th
    const runs = await listInterestRuns(pool);
    const draft = runs.find((r) => r.status === 'DRAFT')!;
    await withTx((tx) => approveInterestRun(tx, draft.id, admin, NO_CTX));
    const heldBefore = await naturalBalance(pool, '2300-USD');
    const out = await withTx((tx) => payInterestRun(tx, draft.id, fin1, NO_CTX));

    const gross = (await getInterestRun(pool, draft.id)).items.find((i) => i.accountId === opened.id)!.payable;
    const tax = Math.round((gross * 1500) / 10_000);
    expect(gross).toBe(Math.floor((28 * 1_000_000 * 400) / 10_000 / 365)); // 4% on US$10,000 for 28 days: 3,068 cents
    expect(tax).toBeGreaterThan(400);
    expect(out.taxWithheld).toBeGreaterThanOrEqual(tax);
    expect((await accountSnapshot(pool, opened.id)).ledger).toBe(1_000_000 + gross - tax); // the customer receives the interest less the tax
    expect(await naturalBalance(pool, '2300-USD')).toBe(heldBefore + out.taxWithheld); // the tax waits in "levies and taxes payable"
    const ledger = await ledgerIsBalanced();
    expect(ledger.debits).toBe(ledger.credits);
    const entry = await one<any>(pool, `SELECT description, metadata FROM journal_entries WHERE entry_type = 'INTEREST_PAYMENT' ORDER BY id DESC LIMIT 1`);
    expect(entry.description).toContain('tax withheld');
    expect(entry.metadata).toMatchObject({ gross, tax });
    expect(await one<any>(pool, `SELECT body FROM notifications WHERE user_id = $1 AND category = 'INTEREST' ORDER BY id DESC LIMIT 1`, [sam.userId])).toMatchObject({ body: expect.stringContaining('tax was withheld for the Zimbabwe Revenue Authority') });
    expect(await one<any>(pool, `SELECT summary FROM audit_logs WHERE action = 'INTEREST_RUN_PAID' ORDER BY id DESC LIMIT 1`)).toMatchObject({ summary: expect.stringContaining('withheld as tax for ZIMRA') });
  });

  it('pays interest in full when it is off, as it did before', async () => {
    await query(pool, `UPDATE system_settings SET value = '{"enabled": false, "rateBps": 1500, "individualsOnly": true}'::jsonb WHERE key = 'tax.interest_withholding'`);
    const ann = await makeCustomer('Ann Saver', officer, { tier: 'TIER2' });
    await deposit(ann, 90_000, officer, fin1);
    const product = (await one<{ id: number }>(pool, `SELECT id FROM savings_products WHERE code = 'SAV-USD'`))!;
    const opened = await withOtp(ann, (otp) => openSavingsAccount({ productId: product.id, fromAccountId: ann.account.id, amount: 50_000, pin: PIN, otp }, ann.actor, NO_CTX));
    for (let i = 0; i < 31; i++) await runEndOfDay(admin, NO_CTX); // March
    const draft = (await listInterestRuns(pool)).find((r) => r.status === 'DRAFT')!;
    await withTx((tx) => approveInterestRun(tx, draft.id, admin, NO_CTX));
    const heldBefore = await naturalBalance(pool, '2300-USD');
    const out = await withTx((tx) => payInterestRun(tx, draft.id, fin1, NO_CTX));
    expect(out.taxWithheld).toBe(0);
    expect(await naturalBalance(pool, '2300-USD')).toBe(heldBefore);
    const gross = (await getInterestRun(pool, draft.id)).items.find((i) => i.accountId === opened.id)!.payable;
    expect((await accountSnapshot(pool, opened.id)).ledger).toBe(50_000 + gross);
  });
});
