import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool, one, query, withTx } from '../src/db/pool';
import { NO_CTX, Actor } from '../src/types';
import { setBusinessDate, getBusinessDate } from '../src/services/settings';
import { accountSnapshot } from '../src/services/ledger';
import { createApprovalRequest, decideApproval } from '../src/services/approvals';
import { runEndOfDay } from '../src/services/eod';
import { approveInterestRun, getInterestRun, listInterestRuns, payInterestRun, interestSummary } from '../src/services/interest';
import { earlyCloseFixedDeposit, openSavingsAccount } from '../src/services/savings';
import { acceptAgreement, decideApplication, disburseLoan, getApplication, issueAgreement, previewApplication, reviewApplication, submitApplication } from '../src/services/loans';
import { readDocument } from '../src/services/documents';
import { getLoan, repayLoan, settleLoan, settlementQuote } from '../src/services/loanOps';
import { safeguardingPosition } from '../src/services/safeguarding';
import { loanStatementPdf } from '../src/services/loanStatement';
import { naturalBalance } from '../src/services/ledger';
import { bootstrap, deposit, latestOtp, ledgerIsBalanced, makeCustomer, makeStaff, PIN } from './helpers';

let admin: Actor, admin2: Actor, officer: Actor, fin1: Actor, fin2: Actor;

/** Runs an action and, if the bank asks for a one-time code, repeats it with the code that was texted. */
async function withOtp<T>(user: { userId: number }, fn: (otp?: string) => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e: any) {
    if (e.code === 'OTP_REQUIRED') return fn(await latestOtp(user.userId));
    throw e;
  }
}

async function advance(n: number) {
  for (let i = 0; i < n; i++) await runEndOfDay(admin, NO_CTX);
}

async function contribute(amount: number) {
  const req = await withTx((tx) =>
    createApprovalRequest(tx, { type: 'FUND_CONTRIBUTION', title: 'Capital', amount, currency: 'USD', payload: { kind: 'CAPITAL', amount, currency: 'USD', source: 'Founders', evidenceRef: 'RES-001' } }, fin1, NO_CTX),
  );
  await decideApproval(req.id, 'APPROVE', 'ok', admin, NO_CTX);
}

const applyFor = (c: Awaited<ReturnType<typeof makeCustomer>>, amount: number, term: number, income = 45_000) => ({
  productId: 1, accountId: c.account.id, amount, termMonths: term, repaymentDay: 28, purpose: 'School fees', employer: 'Acme Ltd', employmentType: 'PERMANENT', monthsEmployed: 24,
  netMonthlyIncome: income, existingObligations: 0, documentIds: [] as number[],
});

async function takeLoan(c: Awaited<ReturnType<typeof makeCustomer>>, amount: number, term: number, income = 45_000) {
  const app = await submitApplication(applyFor(c, amount, term, income), c.actor, NO_CTX);
  await reviewApplication(app.id, 'Looks fine', fin1, NO_CTX);
  await expect(decideApplication(app.id, 'APPROVE', { notes: 'self' }, fin1, NO_CTX)).rejects.toMatchObject({ code: 'SELF_APPROVAL' });
  await decideApplication(app.id, 'APPROVE', { notes: 'approved' }, fin2, NO_CTX);
  await issueAgreement(app.id, fin2, NO_CTX);
  await acceptAgreement(app.id, { typedName: c.actor.label, pin: PIN }, c.actor, NO_CTX);
  const out = await disburseLoan(app.id, fin1, NO_CTX);
  return { appId: app.id, ...out };
}

describe('savings, interest and lending (simulation mode)', () => {
  beforeAll(async () => {
    await bootstrap();
    await setBusinessDate(pool, '2026-12-01');
    admin = await makeStaff('Admin One', ['SUPER_ADMIN']);
    admin2 = await makeStaff('Admin Two', ['SUPER_ADMIN']);
    officer = await makeStaff('Officer Banking', ['BANKING_ADMIN']);
    fin1 = await makeStaff('Finance One', ['FINANCE_OFFICER']);
    fin2 = await makeStaff('Finance Two', ['FINANCE_OFFICER']);
    await contribute(2_000_000); // US$20,000 of the institution's own funds
  });
  afterAll(async () => {
    await pool.end();
  });

  it('records capital in the institution\'s own cash and equity, not as a customer deposit', async () => {
    expect(await naturalBalance(pool, '1020-USD')).toBe(2_000_000);
    expect(await naturalBalance(pool, '3000-USD')).toBe(2_000_000);
    expect(await naturalBalance(pool, '1010-USD')).toBe(0);
  });

  describe('savings interest', () => {
    let sam: Awaited<ReturnType<typeof makeCustomer>>;
    let savingsId: number;
    it('accrues daily, then runs accrued -> approved -> paid through two different people', async () => {
      sam = await makeCustomer('Sam Saver', officer, { tier: 'TIER2' });
      await deposit(sam, 90_000, officer, fin1);
      const opened = await withOtp(sam, (otp) => openSavingsAccount({ productId: 2, fromAccountId: sam.account.id, amount: 50_000, pin: PIN, otp }, sam.actor, NO_CTX));
      savingsId = opened.id;
      expect((await accountSnapshot(pool, savingsId)).ledger).toBe(50_000);
      await advance(31); // business dates 2026-12-01 .. 2026-12-31, month end included
      const acc = await query<any>(pool, 'SELECT accrual_date, accrued_micro, balance_basis FROM interest_accruals WHERE account_id = $1 ORDER BY accrual_date', [savingsId]);
      expect(acc).toHaveLength(31);
      expect(acc[0].accrued_micro).toBe(5_479_452); // 50,000 cents x 4% / 365
      const summary = await interestSummary(pool, savingsId);
      expect(summary.accrued).toBe(Math.floor((31 * 5_479_452) / 1_000_000)); // 169 cents
      const runs = await listInterestRuns(pool);
      expect(runs).toHaveLength(1);
      expect(runs[0].status).toBe('DRAFT');
      // The accrued interest is a liability in the books before anything is paid.
      expect(await naturalBalance(pool, '2200-USD')).toBeGreaterThan(0);
      await expect(withTx((tx) => approveInterestRun(tx, runs[0].id, admin, NO_CTX))).resolves.not.toThrow();
      await expect(withTx((tx) => payInterestRun(tx, runs[0].id, fin1, NO_CTX))).resolves.toBeTruthy();
      const paid = await getInterestRun(pool, runs[0].id);
      expect(paid.status).toBe('PAID');
      const credited = paid.items.find((i) => i.accountId === savingsId)!.payable;
      expect(credited).toBe(169);
      expect((await accountSnapshot(pool, savingsId)).ledger).toBe(50_000 + 169);
      expect((await interestSummary(pool, savingsId)).paid).toBeGreaterThanOrEqual(168);
    });

    it('does not let the person who prepared an interest run approve it', async () => {
      await advance(31); // January month end
      const run = (await listInterestRuns(pool)).find((r) => r.status === 'DRAFT')!;
      await withTx(async (tx) => { await query(tx, 'UPDATE interest_runs SET created_by = $2 WHERE id = $1', [run.id, fin1.userId]); });
      await expect(withTx((tx) => approveInterestRun(tx, run.id, fin1, NO_CTX))).rejects.toMatchObject({ code: 'SELF_APPROVAL' });
    });
  });

  describe('fixed deposits', () => {
    it('forfeits part of the interest on early closure and releases everything at maturity', async () => {
      const fred = await makeCustomer('Fred Fixed', officer, { tier: 'TIER2' });
      await deposit(fred, 80_000, officer, fin1);
      const fd = await withOtp(fred, (otp) => openSavingsAccount({ productId: 3, fromAccountId: fred.account.id, amount: 20_000, pin: PIN, otp }, fred.actor, NO_CTX));
      const snap = await accountSnapshot(pool, fd.id);
      expect(snap.locked).toBe(true);
      expect(snap.available).toBe(0);
      await advance(10);
      const res = await withOtp(fred, (otp) => earlyCloseFixedDeposit({ accountId: fd.id, toAccountId: fred.account.id, pin: PIN, otp }, fred.actor, NO_CTX));
      expect(res.returned).toBeGreaterThanOrEqual(20_000);
      expect(res.interestForfeited).toBeGreaterThan(0);
      expect(res.interestPaid).toBe(res.interestForfeited); // 50% penalty on a 50/50 split of an even amount
      const fd2 = await withOtp(fred, (otp) => openSavingsAccount({ productId: 3, fromAccountId: fred.account.id, amount: 20_000, pin: PIN, otp }, fred.actor, NO_CTX));
      await advance(91);
      const matured = await accountSnapshot(pool, fd2.id);
      expect(matured.locked).toBe(false);
      expect(matured.ledger).toBeGreaterThan(20_000); // principal plus interest
    });
  });

  describe('loans', () => {
    it('shows eligibility, blocks over-limit and unaffordable requests, and quotes the true cost', async () => {
      const lena = await makeCustomer('Lena Loan', officer, { tier: 'TIER2' });
      const ok = await previewApplication(applyFor(lena, 30_000, 6), lena.actor);
      expect(ok.eligible).toBe(true);
      expect(ok.quote.instalment).toBe(6_391); // US$300 over six months at 7.50% a month
      expect(ok.quote.adminFee).toBe(900);
      expect(ok.quote.allInMonthlyBps).toBeGreaterThanOrEqual(845); // the 7.50% and the 3% admin fee together: about 8.5% a month, under the 10% ceiling
      expect(ok.quote.allInMonthlyBps).toBeLessThanOrEqual(855);
      expect(ok.checks.find((c) => c.code === 'PRICE_CEILING')!.pass).toBe(true);
      await expect(submitApplication(applyFor(lena, 60_000, 6), lena.actor, NO_CTX)).rejects.toMatchObject({ code: 'LOAN_NOT_ELIGIBLE' });
      const pricey = await previewApplication(applyFor(lena, 45_000, 1), lena.actor);
      expect(pricey.eligible).toBe(false); // one big instalment is over 40% of pay
      expect(pricey.checks.find((c) => c.code === 'AFFORDABILITY')!.pass).toBe(false);
      const tier1 = await makeCustomer('Tina Tierone', officer, { tier: 'TIER1' });
      const blocked = await previewApplication(applyFor(tier1, 20_000, 4), tier1.actor);
      expect(blocked.checks.find((c) => c.code === 'KYC_TIER')!.pass).toBe(false);
    });

    let loanId: number;
    let ben: Awaited<ReturnType<typeof makeCustomer>>;
    it('runs the full workflow with four-eyes approval, a signed agreement and own-funds disbursement', async () => {
      ben = await makeCustomer('Ben Borrower', officer, { tier: 'TIER2' });
      const cashBefore = await naturalBalance(pool, '1020-USD');
      const res = await takeLoan(ben, 30_000, 6);
      loanId = res.loanId;
      const loan = await getLoan(pool, loanId);
      expect(loan.principal).toBe(30_000);
      expect(loan.schedule).toHaveLength(6);
      expect(await naturalBalance(pool, '1100-USD')).toBe(30_000);
      expect(await naturalBalance(pool, '1020-USD')).toBe(cashBefore - 30_000); // funded from own money
      expect((await accountSnapshot(pool, ben.account.id)).ledger).toBe(30_000 - 900); // principal less the admin fee
      expect(await naturalBalance(pool, '4230-USD')).toBeGreaterThanOrEqual(900);
      const sig = await one<any>(pool, `SELECT * FROM signatures WHERE subject_type = 'LOAN_AGREEMENT' LIMIT 1`);
      expect(sig.method).toBe('PIN_CONFIRMATION');
    });

    it('rejects a signature that does not match the borrower\'s name', async () => {
      const wendy = await makeCustomer('Wendy Wrongname', officer, { tier: 'TIER2' });
      const app = await submitApplication(applyFor(wendy, 20_000, 4), wendy.actor, NO_CTX);
      await reviewApplication(app.id, 'ok', fin1, NO_CTX);
      await decideApplication(app.id, 'APPROVE', { notes: 'ok' }, fin2, NO_CTX);
      await issueAgreement(app.id, fin2, NO_CTX);
      await expect(acceptAgreement(app.id, { typedName: 'Someone Else', pin: PIN }, wendy.actor, NO_CTX)).rejects.toMatchObject({ code: 'NAME_MISMATCH' });
    });

    it('shows the customer the full cost each month, on the quote and in the agreement they sign', async () => {
      const cora = await makeCustomer('Cora Costshown', officer, { tier: 'TIER2' });
      const { quote } = await previewApplication(applyFor(cora, 30_000, 3), cora.actor);
      expect(quote.allInMonthlyBps).toBeGreaterThan(900); // 7.50% a month plus the 3% fee, over the shortest term
      expect(quote.allInMonthlyBps).toBeLessThanOrEqual(1000); // under the Reserve Bank's ceiling
      const app = await submitApplication(applyFor(cora, 30_000, 3), cora.actor, NO_CTX);
      await reviewApplication(app.id, 'ok', fin1, NO_CTX);
      await decideApplication(app.id, 'APPROVE', { notes: 'ok' }, fin2, NO_CTX);
      await issueAgreement(app.id, fin2, NO_CTX);
      const doc = await readDocument((await getApplication(pool, app.id)).agreementDocumentId!, cora.actor, NO_CTX);
      expect(doc.data.subarray(0, 5).toString()).toBe('%PDF-');
      if (spawnSync('which', ['pdftotext']).status === 0) {
        const file = path.join(os.tmpdir(), `tatmaq-agreement-${process.pid}.pdf`);
        fs.writeFileSync(file, doc.data);
        const text = spawnSync('pdftotext', ['-layout', file, '-'], { encoding: 'utf8' }).stdout.replace(/\s+/g, ' ');
        fs.rmSync(file, { force: true });
        expect(text).toContain(`Full cost each month (interest and fee together) ${(quote.allInMonthlyBps / 100).toFixed(2)}% per month`);
      }
    });

    it('recognises interest when an instalment falls due and applies repayments to the schedule', async () => {
      const loan = await getLoan(pool, loanId);
      const first = loan.schedule[0];
      while ((await getBusinessDate(pool)) <= first.dueDate) await runEndOfDay(admin, NO_CTX);
      expect(await naturalBalance(pool, '1110-USD')).toBeGreaterThan(0);
      const r = await repayLoan({ loanId, amount: loan.instalment, pin: PIN }, ben.actor, NO_CTX);
      expect(r.principal + r.interest).toBe(loan.instalment);
      const after = await getLoan(pool, loanId);
      expect(after.schedule[0].status).toBe('PAID');
      expect(after.principalOutstanding).toBe(30_000 - first.principalDue);
    });

    it('issues a loan statement to the borrower and to staff, and refuses anyone else', async () => {
      const mine = await loanStatementPdf(loanId, ben.actor, NO_CTX);
      expect(mine.buffer.subarray(0, 5).toString()).toBe('%PDF-');
      expect(mine.filename).toMatch(/^LST-LN-/);
      const staffCopy = await loanStatementPdf(loanId, fin1, NO_CTX);
      expect(staffCopy.buffer.length).toBeGreaterThan(1500);
      const stranger = await makeCustomer('Nosy Neighbour', officer);
      await expect(loanStatementPdf(loanId, stranger.actor, NO_CTX)).rejects.toMatchObject({ status: 403 });
      const logged = await one<{ n: number }>(pool, `SELECT count(*) AS n FROM audit_logs WHERE action = 'LOAN_STATEMENT_GENERATED'`);
      expect(logged!.n).toBeGreaterThanOrEqual(2);
    });

    it('ages arrears into buckets and keeps the loan-loss allowance in step', async () => {
      const loan = await getLoan(pool, loanId);
      const second = loan.schedule[1];
      while ((await getBusinessDate(pool)) <= second.dueDate) await runEndOfDay(admin, NO_CTX); // due date passes, unpaid
      await runEndOfDay(admin, NO_CTX);
      let l = await getLoan(pool, loanId);
      expect(l.daysPastDue).toBeGreaterThan(0);
      expect(l.arrearsBucket).toBe('WATCH');
      expect(await naturalBalance(pool, '1190-USD')).toBe(l.provisionAmount); // allowance equals the required provision
      await advance(35);
      l = await getLoan(pool, loanId);
      expect(['SUBSTANDARD', 'DOUBTFUL']).toContain(l.arrearsBucket);
      expect(l.provisionAmount).toBeGreaterThan(Math.round(l.principalOutstanding * 0.05));
    });

    it('settles early charging only the interest accrued, and cancels the future instalments', async () => {
      const cara = await makeCustomer('Cara Early', officer, { tier: 'TIER2' });
      const res = await takeLoan(cara, 30_000, 6);
      await deposit(cara, 40_000, officer, fin1);
      await advance(20);
      const q = await settlementQuote(pool, res.loanId);
      const scheduledInterest = (await getLoan(pool, res.loanId)).schedule.reduce((s, r) => s + r.interestDue, 0);
      expect(q.principal).toBe(30_000);
      expect(q.interestAccrued).toBeLessThan(scheduledInterest);
      await settleLoan({ loanId: res.loanId, pin: PIN }, cara.actor, NO_CTX);
      const done = await getLoan(pool, res.loanId);
      expect(done.status).toBe('CLOSED');
      expect(done.principalOutstanding).toBe(0);
      expect(done.schedule.every((s) => ['PAID', 'CANCELLED'].includes(s.status))).toBe(true);
    });

    it('writes off a loan more than 90 days overdue only through a second person', async () => {
      await advance(70);
      const l = await getLoan(pool, loanId);
      expect(l.daysPastDue).toBeGreaterThan(90);
      expect(l.arrearsBucket).toBe('LOSS');
      const req = await withTx((tx) => createApprovalRequest(tx, { type: 'LOAN_WRITE_OFF', title: `Write off ${l.reference}`, payload: { loanId, reason: 'No contact for 90+ days' } }, admin, NO_CTX));
      await expect(decideApproval(req.id, 'APPROVE', 'ok', admin, NO_CTX)).rejects.toMatchObject({ code: 'SELF_APPROVAL' }); // maker cannot be checker
      await expect(decideApproval(req.id, 'APPROVE', 'ok', fin1, NO_CTX)).rejects.toMatchObject({ code: 'FORBIDDEN' }); // checker needs the permission
      await decideApproval(req.id, 'APPROVE', 'approved', admin2, NO_CTX);
      expect((await getLoan(pool, loanId)).status).toBe('WRITTEN_OFF');
    });
  });

  describe('books', () => {
    it('stay balanced, and customer money stays fully backed after end-of-day safeguarding', async () => {
      const t = await ledgerIsBalanced();
      expect(t.debits).toBe(t.credits);
      expect(t.netSum).toBe(0);
      const pos = await safeguardingPosition(pool, 'USD');
      expect(pos.surplus).toBe(0);
    });
  });
});
