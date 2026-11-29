import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool, withTx } from '../src/db/pool';
import { NO_CTX, Actor } from '../src/types';
import { setBusinessDate } from '../src/services/settings';
import { runEndOfDay } from '../src/services/eod';
import { createApprovalRequest, decideApproval } from '../src/services/approvals';
import { createTransfer } from '../src/services/transfers';
import { requestWithdrawal } from '../src/services/withdrawals';
import { openSavingsAccount } from '../src/services/savings';
import { acceptAgreement, decideApplication, disburseLoan, issueAgreement, reviewApplication, submitApplication } from '../src/services/loans';
import { requestCard, approveCard, simulateCardAuthorisation } from '../src/services/cards';
import { REPORT_LIST, reportToCsv, runReport } from '../src/services/reports';
import { adminDashboard } from '../src/services/dashboard';
import { autoMatch, injectStatementException, resolveLine, createReconciliationRecord, approveReconciliation, listStatementLines } from '../src/services/recon';
import { gateStatus } from '../src/services/gate';
import { requestGoLive } from '../src/services/goLive';
import { bootstrap, deposit, makeCustomer, makeStaff, PIN, latestOtp } from './helpers';

let admin: Actor, officer: Actor, fin1: Actor, fin2: Actor;

async function withOtp<T>(user: { userId: number }, fn: (otp?: string) => Promise<T>): Promise<T> {
  try { return await fn(); } catch (e: any) { if (e.code === 'OTP_REQUIRED') return fn(await latestOtp(user.userId)); throw e; }
}

describe('reports, dashboard, reconciliation and the regulatory gate', () => {
  beforeAll(async () => {
    await bootstrap();
    await setBusinessDate(pool, '2026-12-01');
    admin = await makeStaff('Admin', ['SUPER_ADMIN']);
    officer = await makeStaff('Officer', ['BANKING_ADMIN']);
    fin1 = await makeStaff('Fin One', ['FINANCE_OFFICER']);
    fin2 = await makeStaff('Fin Two', ['FINANCE_OFFICER']);
    const req = await withTx((tx) => createApprovalRequest(tx, { type: 'FUND_CONTRIBUTION', title: 'Capital', amount: 3_000_000, currency: 'USD', payload: { kind: 'CAPITAL', amount: 3_000_000, currency: 'USD', source: 'Founders', evidenceRef: 'R1' } }, fin1, NO_CTX));
    await decideApproval(req.id, 'APPROVE', 'ok', admin, NO_CTX);
    const exp = await withTx((tx) => createApprovalRequest(tx, { type: 'FUND_EXPENSE', title: 'Rent', amount: 20_000, currency: 'USD', payload: { category: '5320', amount: 20_000, currency: 'USD', payee: 'Landlord', description: 'December rent' } }, fin1, NO_CTX));
    await decideApproval(exp.id, 'APPROVE', 'ok', admin, NO_CTX);

    const a = await makeCustomer('Anna Report', officer, { tier: 'TIER2', currencies: ['USD', 'ZWG'] });
    const b = await makeCustomer('Bruce Report', officer, { tier: 'TIER2' });
    await deposit(a, 90_000, officer, fin1);
    await createTransfer({ fromAccountId: a.account.id, toAccountNumber: b.account.account_number, amount: 4_000, pin: PIN }, a.actor, NO_CTX);
    for (let i = 0; i < 3; i++) await requestWithdrawal({ accountId: a.account.id, amount: 6_000, method: 'MOBILE_MONEY', destination: { provider: 'EcoCash', number: '0771234567' }, pin: PIN }, a.actor, NO_CTX);
    await withOtp(a, (otp) => openSavingsAccount({ productId: 2, fromAccountId: a.account.id, amount: 30_000, pin: PIN, otp }, a.actor, NO_CTX));
    const app = await submitApplication({ productId: 1, accountId: b.account.id, amount: 30_000, termMonths: 6, repaymentDay: 28, purpose: 'Stock', employer: 'X', monthsEmployed: 24, netMonthlyIncome: 45_000, existingObligations: 0 }, b.actor, NO_CTX);
    await reviewApplication(app.id, 'ok', fin1, NO_CTX);
    await decideApplication(app.id, 'APPROVE', { notes: 'ok' }, fin2, NO_CTX);
    await issueAgreement(app.id, fin2, NO_CTX);
    await acceptAgreement(app.id, { typedName: 'Bruce Report', pin: PIN }, b.actor, NO_CTX);
    await disburseLoan(app.id, fin1, NO_CTX);
    const card = await requestCard({ accountId: a.account.id, type: 'VIRTUAL' }, a.actor, NO_CTX);
    await simulateCardAuthorisation({ cardId: card.id, amount: 1_500, merchant: 'OK Mart Harare', kind: 'PURCHASE' }, admin);
    const phys = await requestCard({ accountId: a.account.id, type: 'PHYSICAL' }, a.actor, NO_CTX);
    await approveCard(phys.id, officer, NO_CTX);
    for (let i = 0; i < 35; i++) await runEndOfDay(admin, NO_CTX);
  });
  afterAll(async () => { await pool.end(); });

  it('produces every report in both currencies without error, and the key statements balance', async () => {
    for (const currency of ['USD', 'ZWG']) {
      for (const r of REPORT_LIST) {
        const rep = await runReport(pool, r.name, { currency, month: '2026-12', account: '1010', from: '2026-12-01', to: '2027-01-04', date: '2026-12-01' });
        expect(Array.isArray(rep.rows), `${r.name} ${currency}`).toBe(true);
        if (currency === 'USD') expect(rep.rows.length, `${r.name} ${currency}`).toBeGreaterThan(0);
        expect(reportToCsv(rep).length).toBeGreaterThan(5);
      }
    }
    const tb = await runReport(pool, 'trial-balance', { currency: 'USD' });
    expect(tb.meta!.balanced).toBe(true);
    const fp = await runReport(pool, 'financial-position', { currency: 'USD' });
    expect(fp.meta!.balanced).toBe(true);
    const cd = await runReport(pool, 'customer-deposits', { currency: 'USD' });
    expect(cd.meta!.surplus).toBe(0);
    const ip = await runReport(pool, 'interest-payable', { currency: 'USD' });
    expect(Math.abs(Number(ip.meta!.difference))).toBeLessThanOrEqual(5);
  });

  it('serves a dashboard grounded in the ledger', async () => {
    const d = await adminDashboard(pool, 'USD');
    expect(d.kpis.members).toBe(2);
    expect(d.kpis.customerDeposits).toBeGreaterThan(0);
    expect(d.kpis.outstandingLoans).toBeGreaterThan(0);
    expect(d.monthly.length).toBeGreaterThan(1);
    expect(d.kpis.institutionalCapital).toBeGreaterThan(0);
  });

  it('reconciles the ledger to the partner bank statement, surfacing and resolving exceptions', async () => {
    await withTx((tx) => autoMatch(tx, 'USD', fin1, NO_CTX));
    await injectStatementException(pool, { currency: 'USD', direction: 'DEBIT', amount: 250, description: 'Partner bank monthly charge' }, admin);
    const before = await listStatementLines(pool, { currency: 'USD', status: 'UNMATCHED' });
    expect(before.some((l) => l.description?.includes('monthly charge'))).toBe(true);
    const rec = await withTx((tx) => createReconciliationRecord(tx, { currency: 'USD', from: '2026-12-01', to: '2027-01-04' }, fin1, NO_CTX));
    await expect(withTx((tx) => approveReconciliation(tx, rec.id, fin2, NO_CTX))).rejects.toMatchObject({ code: 'NOT_RECONCILED' });
    const line = before.find((l) => l.description?.includes('monthly charge'))!;
    await withTx((tx) => resolveLine(tx, line.id, 'POST_BANK_CHARGE', 'Posted to bank charges', fin1, NO_CTX));
    const left = await listStatementLines(pool, { currency: 'USD', status: 'UNMATCHED' });
    expect(left.some((l) => l.id === line.id)).toBe(false);
  });

  it('keeps the go-live gate shut: a demo installation can never go live, and the evidence is incomplete', async () => {
    const g = await gateStatus(pool);
    expect(g.mode).toBe('SIMULATION');
    expect(g.liveAllowed).toBe(false);
    expect(g.items.filter((i) => i.required && !i.done).length).toBeGreaterThan(5);
    await expect(withTx((tx) => requestGoLive(tx, { typedName: 'Admin', attestation: g.attestation }, admin, NO_CTX))).rejects.toMatchObject({ code: 'BAD_STATE' });
  });
});
