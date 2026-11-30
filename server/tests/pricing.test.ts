import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool, one, query, withTx } from '../src/db/pool';
import { createApp } from '../src/app';
import { Actor, NO_CTX } from '../src/types';
import { createApprovalRequest, decideApproval } from '../src/services/approvals';
import { SETTING_DEFAULTS } from '../src/services/settings';
import { breakEvenPrincipal, costsIn, loanEconomics, loanPriceProblems, reviewPricing } from '../src/services/pricing';
import { quoteLoan } from '../src/lib/loanMath';
import { Client } from './client';
import { bootstrap, makeStaff } from './helpers';

const costs = SETTING_DEFAULTS['pricing.costs'];
const price = (over: Record<string, number> = {}) => ({ monthlyRateBps: 750, adminFeeBps: 300, minAmount: 10_000, minTermMonths: 3, maxTermMonths: 12, currency: 'USD' as const, ...over });

describe('what every price earns', () => {
  let a: Actor, b: Actor;
  let server: Server;
  let base: string;

  beforeAll(async () => {
    await bootstrap();
    a = await makeStaff('Admin A', ['SUPER_ADMIN']);
    b = await makeStaff('Admin B', ['SUPER_ADMIN']);
    server = createApp().listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await new Promise((r) => server.close(r));
    await pool.end();
  });

  describe('the all-in cost of a loan', () => {
    it('counts the admin fee in the monthly rate the Reserve Bank ceiling applies to', () => {
      const q = quoteLoan({ principal: 30_000, termMonths: 3, monthlyRateBps: 750, adminFeeBps: 300, repaymentDay: 25, disbursementDate: '2026-12-01' });
      expect(q.allInMonthlyBps).toBeGreaterThan(750); // the fee makes the true monthly cost higher than the stated rate
      expect(q.allInMonthlyBps).toBeGreaterThanOrEqual(915);
      expect(q.allInMonthlyBps).toBeLessThanOrEqual(925); // 9.2%, as worked out when the prices were chosen
      const longer = quoteLoan({ principal: 30_000, termMonths: 12, monthlyRateBps: 750, adminFeeBps: 300, repaymentDay: 25, disbursementDate: '2026-12-01' });
      expect(longer.allInMonthlyBps).toBeLessThan(q.allInMonthlyBps); // the fee is spread over more months
    });

    it('has no fee effect when there is no fee', () => {
      const q = quoteLoan({ principal: 30_000, termMonths: 6, monthlyRateBps: 800, adminFeeBps: 0, repaymentDay: 25, disbursementDate: '2026-12-01' });
      expect(Math.abs(q.allInMonthlyBps - 800)).toBeLessThanOrEqual(1);
    });
  });

  describe('loan products', () => {
    it('start at prices that are under the ceiling and earn a profit on every loan they allow', async () => {
      const review = await reviewPricing(pool);
      expect(review.ok).toBe(true);
      expect(review.capBps).toBe(1000);
      const private_ = review.loans.find((l) => l.code === 'PAYROLL-PRIVATE-USD')!;
      const civil = review.loans.find((l) => l.code === 'PAYROLL-CIVIL-USD')!;
      expect(private_).toMatchObject({ monthlyRateBps: 750, adminFeeBps: 300, minAmount: 10_000, minTermMonths: 3 });
      expect(civil).toMatchObject({ monthlyRateBps: 775, adminFeeBps: 300, minAmount: 10_000, minTermMonths: 3 });
      for (const l of review.loans) {
        expect(l.allInToBps).toBeLessThanOrEqual(1000);
        expect(l.headroomBps).toBeGreaterThanOrEqual(50); // room to spare, not a price sitting on the line
        expect(l.problems).toEqual([]);
        for (const e of l.examples) expect(e.profit).toBeGreaterThanOrEqual(costs.minProfitPerLoan);
        expect(l.breakEvenPrincipal).toBeLessThanOrEqual(l.minAmount);
      }
      expect(review.findings.find((f) => f.level === 'ERROR')).toBeUndefined();
    });

    it('would have lost money on small loans at the old prices, which the guard now says plainly', () => {
      const old = loanPriceProblems(price({ monthlyRateBps: 400, minAmount: 2_000, minTermMonths: 1 }), 1000, costs, 26.7);
      expect(old.join(' ')).toMatch(/would earn -US\$/);
      expect(old.join(' ')).toMatch(/Set the smallest loan to at least US\$/);
      const c = costsIn(costs, 'USD', 26.7);
      expect(loanEconomics({ monthlyRateBps: 400, adminFeeBps: 300 }, 2_000, 6, c).profit).toBeLessThan(0);
      expect(loanEconomics({ monthlyRateBps: 750, adminFeeBps: 300 }, 10_000, 6, c).profit).toBeGreaterThan(0);
    });

    it('refuses any price whose interest and fee together pass the ceiling at any term the product offers', () => {
      expect(loanPriceProblems(price(), 1000, costs, 26.7)).toEqual([]);
      const over = loanPriceProblems(price({ monthlyRateBps: 1000 }), 1000, costs, 26.7);
      expect(over[0]).toMatch(/ceiling is 10\.00% a month/);
      // The shortest term is where a fee weighs most, so the same rate is fine at three months and not at one.
      expect(loanPriceProblems(price({ monthlyRateBps: 750, minTermMonths: 1 }), 1000, costs, 26.7).join(' ')).toMatch(/1-month loan would cost/);
      expect(loanPriceProblems(price({ monthlyRateBps: 750, adminFeeBps: 100, minTermMonths: 1 }), 1000, costs, 26.7).filter((p) => /ceiling/.test(p))).toEqual([]); // a smaller fee keeps one month under the ceiling
    });

    it('refuses a price under which the smallest loan would not earn what every loan must, and says what to set instead', () => {
      const problems = loanPriceProblems(price({ minAmount: 3_000 }), 1000, costs, 26.7);
      expect(problems[0]).toMatch(/smallest loan, US\$30\.00 over 3 months, would earn/);
      const needed = breakEvenPrincipal(price(), costsIn(costs, 'USD', 26.7), 1_000, costs.minProfitPerLoan)!;
      expect(problems[0]).toContain(`at least US$${(needed / 100).toFixed(2)}`);
      expect(loanPriceProblems(price({ minAmount: needed }), 1000, costs, 26.7)).toEqual([]);
    });

    it('lets a loan product change only with a second person\'s approval, and checks the price again when it is approved', async () => {
      const ask = (changes: Record<string, number>, by: Actor = a) =>
        withTx((tx) => createApprovalRequest(tx, { type: 'LOAN_PRODUCT_CHANGE', title: 'Change loan product', payload: { code: 'PAYROLL-PRIVATE-USD', changes } }, by, NO_CTX));
      const mine = await ask({ monthlyRateBps: 800 });
      await expect(decideApproval(mine.id, 'APPROVE', 'ok', a, NO_CTX)).rejects.toMatchObject({ code: 'SELF_APPROVAL' });
      await decideApproval(mine.id, 'APPROVE', 'ok', b, NO_CTX);
      expect(await one<any>(pool, `SELECT monthly_rate_bps FROM loan_products WHERE code = 'PAYROLL-PRIVATE-USD'`)).toMatchObject({ monthly_rate_bps: 800 });
      expect(await one<any>(pool, `SELECT summary FROM audit_logs WHERE action = 'LOAN_PRODUCT_CHANGED' ORDER BY id DESC LIMIT 1`)).toMatchObject({ summary: expect.stringContaining('8% a month') });
      // A request that was fine when raised can be unlawful by the time it is approved: here the ceiling is lowered in between.
      const risky = await ask({ monthlyRateBps: 850 });
      await query(pool, `INSERT INTO system_settings (key, value) VALUES ('lending.max_effective_monthly_bps', '900'::jsonb) ON CONFLICT (key) DO UPDATE SET value = '900'::jsonb`);
      await expect(decideApproval(risky.id, 'APPROVE', 'ok', b, NO_CTX)).rejects.toMatchObject({ code: 'PRICING_GUARD' });
      expect(await one<any>(pool, `SELECT monthly_rate_bps FROM loan_products WHERE code = 'PAYROLL-PRIVATE-USD'`)).toMatchObject({ monthly_rate_bps: 800 });
      await query(pool, `DELETE FROM system_settings WHERE key = 'lending.max_effective_monthly_bps'`);
      await query(pool, `UPDATE loan_products SET monthly_rate_bps = 750 WHERE code = 'PAYROLL-PRIVATE-USD'`);
    });

    it('is checked when it is proposed over HTTP, so nobody is asked to approve an unlawful price', async () => {
      const email = (await one<any>(pool, 'SELECT email FROM users WHERE id = $1', [a.userId]))!.email;
      const c = new Client(base);
      await c.signIn(email, a.userId);
      const over = await c.call('POST', '/api/admin/loans/products/propose', { code: 'PAYROLL-PRIVATE-USD', changes: { monthlyRateBps: 1000 } });
      expect(over.status).toBe(422);
      expect(over.data.error.code).toBe('PRICING_GUARD');
      expect(over.data.error.message).toMatch(/ceiling is 10\.00% a month/);
      const ok = await c.call('POST', '/api/admin/loans/products/propose', { code: 'PAYROLL-PRIVATE-USD', changes: { monthlyRateBps: 700 } });
      expect(ok.status).toBe(202);
      const review = await c.call('GET', '/api/admin/pricing/review');
      expect(review.status).toBe(200);
      expect(review.data.loans.length).toBe(2);
      const saved = await c.call('PUT', '/api/admin/pricing/costs', { ...costs, physicalCard: 250 });
      expect(saved.status).toBe(200);
      expect(saved.data.costs.physicalCard).toBe(250);
      expect(await one<any>(pool, `SELECT summary FROM audit_logs WHERE action = 'PRICING_COSTS_CHANGED'`)).toBeTruthy();
      await c.call('PUT', '/api/admin/pricing/costs', costs);
    });

    it('blocks a loan application for a product that has somehow been priced above the ceiling', async () => {
      const { assessApplication } = await import('../src/services/loans');
      const { makeCustomer } = await import('./helpers');
      const officer = await makeStaff('Officer', ['BANKING_ADMIN']);
      const dee = await makeCustomer('Dee Ceiling', officer, { tier: 'TIER2' });
      await query(pool, `UPDATE loan_products SET monthly_rate_bps = 1200 WHERE code = 'PAYROLL-PRIVATE-USD'`); // set directly, bypassing the guard
      try {
        const product = await one<any>(pool, `SELECT id FROM loan_products WHERE code = 'PAYROLL-PRIVATE-USD'`);
        const result = await assessApplication(pool, dee.customerId, { productId: product!.id, accountId: dee.account.id, amount: 30_000, termMonths: 6, repaymentDay: 25, purpose: 'School fees', netMonthlyIncome: 200_000, existingObligations: 0, monthsEmployed: 24 });
        const check = result.checks.find((c) => c.code === 'PRICE_CEILING')!;
        expect(check.pass).toBe(false);
        expect(result.blocks.map((c) => c.code)).toContain('PRICE_CEILING');
      } finally {
        await query(pool, `UPDATE loan_products SET monthly_rate_bps = 750 WHERE code = 'PAYROLL-PRIVATE-USD'`);
      }
    });
  });

  describe('charges', () => {
    it('shows what each transaction costs and earns, and which are free by law', async () => {
      const review = await reviewPricing(pool);
      const row = (code: string) => review.fees.find((f) => f.code === code)!;
      expect(row('QR_MERCHANT').status).toBe('PROFIT'); // every chargeable size earns more than it costs
      expect(row('TRF_INTERNAL').status).toBe('PROFIT');
      expect(row('QR_MERCHANT').breakEvenAmount).toBeLessThanOrEqual(600);
      expect(row('CARD_ISSUE_PHYSICAL').status).toBe('AT_COST'); // the law limits a card charge to its cost
      expect(row('WD_CASH').samples.find((s) => s.amount === 10_000)!.profit).toBeGreaterThan(0);
      expect(row('WD_CASH').breakEvenAmount).toBeGreaterThan(3_000); // about US$33: below it a withdrawal costs more than the 2% ceiling allows us to charge
      // With no smallest withdrawal set (bootstrap sets none), small withdrawals lose money by law, and the page says so rather than hiding it.
      expect(review.findings.some((f) => f.level === 'WARN' && /Withdrawal fee/.test(f.text))).toBe(true);
      expect(review.spread.bestLoanMonthlyBps).toBeGreaterThanOrEqual(775);
    });

    it('would flag a card charge above what the card costs, since the law allows only the cost', async () => {
      await query(pool, `UPDATE fee_schedule SET flat_amount = 900 WHERE code = 'CARD_ISSUE_PHYSICAL' AND currency = 'USD'`);
      try {
        const review = await reviewPricing(pool);
        expect(review.ok).toBe(false);
        expect(review.findings.find((f) => f.level === 'ERROR')!.text).toMatch(/above the cost/);
      } finally {
        await query(pool, `UPDATE fee_schedule SET flat_amount = 300 WHERE code = 'CARD_ISSUE_PHYSICAL' AND currency = 'USD'`);
      }
    });
  });
});
