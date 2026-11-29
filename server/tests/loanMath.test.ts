import { describe, expect, it } from 'vitest';
import { buildSchedule, bucketFor, effectiveAnnualRate, firstDueDate, instalmentAmount, quoteLoan } from '../src/lib/loanMath';
import { dailyInterestMicro } from '../src/services/interest';

describe('loan mathematics', () => {
  it('matches the planning model: US$300 over 6 months at 4% a month', () => {
    expect(instalmentAmount(30_000, 400, 6)).toBe(5_723);
    const q = quoteLoan({ principal: 30_000, termMonths: 6, monthlyRateBps: 400, adminFeeBps: 300, repaymentDay: 28, disbursementDate: '2026-12-01' });
    expect(q.totalInterest).toBeGreaterThanOrEqual(4_336);
    expect(q.totalInterest).toBeLessThanOrEqual(4_338);
    expect(q.adminFee).toBe(900);
    expect(q.totalCost).toBeGreaterThan(5_230);
    expect(q.totalCost).toBeLessThan(5_240);
  });

  it('always ends at exactly zero and never overpays principal', () => {
    for (const [p, r, n] of [[30_000, 400, 6], [100_000, 500, 12], [12_345, 333, 7], [999, 100, 3], [50_000, 0, 5]] as const) {
      const rows = buildSchedule(p, r, n, '2027-01-28', 28);
      expect(rows).toHaveLength(n);
      expect(rows.reduce((s, x) => s + x.principal, 0)).toBe(p);
      expect(rows[n - 1].balanceAfter).toBe(0);
      expect(rows.every((x) => x.principal >= 0 && x.interest >= 0)).toBe(true);
    }
  });

  it('charges interest only on the reducing balance', () => {
    const rows = buildSchedule(30_000, 400, 6, '2027-01-28', 28);
    expect(rows[0].interest).toBe(1_200); // 4% of 300.00
    expect(rows[1].interest).toBe(Math.round((30_000 - rows[0].principal) * 0.04));
    expect(rows[5].interest).toBeLessThan(rows[0].interest);
  });

  it('puts due dates on the repayment day and clamps to short months', () => {
    expect(firstDueDate('2026-12-01', 28)).toBe('2026-12-28');
    expect(firstDueDate('2026-12-20', 28)).toBe('2027-01-28');
    const rows = buildSchedule(10_000, 300, 4, firstDueDate('2026-12-20', 28), 28);
    expect(rows.map((r) => r.dueDate)).toEqual(['2027-01-28', '2027-02-28', '2027-03-28', '2027-04-28']);
  });

  it('reports the true effective annual rate including the fee', () => {
    const q = quoteLoan({ principal: 30_000, termMonths: 6, monthlyRateBps: 400, adminFeeBps: 300, repaymentDay: 28, disbursementDate: '2026-12-01' });
    // 4% a month alone compounds to about 60%; the 3% fee pushes the all-in rate higher.
    expect(q.aprBps).toBeGreaterThan(6_000);
    expect(effectiveAnnualRate(30_000, Array(6).fill(5_723))).toBeGreaterThan(0.59);
  });

  it('buckets arrears and daily interest deterministically', () => {
    expect([0, 1, 30, 31, 60, 61, 90, 91].map(bucketFor)).toEqual(['CURRENT', 'WATCH', 'WATCH', 'SUBSTANDARD', 'SUBSTANDARD', 'DOUBTFUL', 'DOUBTFUL', 'LOSS']);
    // US$1,000 at 4% for one day = 10.9589 cents.
    expect(dailyInterestMicro(100_000, 400, 365)).toBe(10_958_904);
    expect(dailyInterestMicro(0, 400, 365)).toBe(0);
  });
});
