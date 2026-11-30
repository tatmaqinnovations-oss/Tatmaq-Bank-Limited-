import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool, one, query, withTx } from '../src/db/pool';
import { Actor, NO_CTX } from '../src/types';
import { createApprovalRequest, decideApproval } from '../src/services/approvals';
import { seedChargesAndLimits } from '../src/services/fees';
import { accountSnapshot } from '../src/services/ledger';
import { reviewPricing } from '../src/services/pricing';
import { previewWithdrawal, requestWithdrawal } from '../src/services/withdrawals';
import { bootstrap, deposit, makeCustomer, makeStaff, PIN } from './helpers';

/**
 * The Reserve Bank caps the charge on a withdrawal at 2% and a payout costs about US$0.65, so a withdrawal under about US$33 cannot pay for itself.
 * The smallest withdrawal (US$35 as seeded) keeps every withdrawal profitable, and a customer can still always take out everything in an account.
 */
describe('the smallest withdrawal', () => {
  let officer: Actor, finance: Actor, a: Actor, b: Actor;
  let rich: Awaited<ReturnType<typeof makeCustomer>>;
  let small: Awaited<ReturnType<typeof makeCustomer>>;

  const wd = (c: { account: { id: number }; actor: Actor }, amount: number) =>
    requestWithdrawal({ accountId: c.account.id, amount, method: 'MOBILE_MONEY', destination: { provider: 'EcoCash', number: '0771100001' }, pin: PIN }, c.actor, NO_CTX);
  const preview = (c: { account: { id: number }; actor: Actor }, amount: number) => previewWithdrawal({ accountId: c.account.id, amount, method: 'MOBILE_MONEY' }, c.actor);
  const setMin = (usd: number) => query(pool, `UPDATE limit_policies SET min_withdrawal = $1 WHERE currency = 'USD'`, [usd]);

  beforeAll(async () => {
    await bootstrap();
    officer = await makeStaff('Officer', ['BANKING_ADMIN']);
    finance = await makeStaff('Finance', ['FINANCE_OFFICER']);
    a = await makeStaff('Admin A', ['SUPER_ADMIN']);
    b = await makeStaff('Admin B', ['SUPER_ADMIN']);
    rich = await makeCustomer('Rich Rudo', officer, { tier: 'TIER2' });
    small = await makeCustomer('Small Sam', officer, { tier: 'TIER2' });
    await deposit(rich, 20_000, officer, finance); // US$200.00
    await deposit(small, 3_000, officer, finance); // US$30.00
    await setMin(3_500);
  });
  afterAll(async () => {
    await pool.end();
  });

  it('is US$35 for every level as seeded, and the same amount in ZiG at the reference rate', async () => {
    await query(pool, 'DELETE FROM limit_policies');
    await seedChargesAndLimits(pool);
    const rows = await query<{ tier: string; currency: string; min_withdrawal: string }>(pool, 'SELECT tier, currency, min_withdrawal FROM limit_policies ORDER BY currency, tier');
    expect(rows).toHaveLength(8);
    for (const r of rows) expect(Number(r.min_withdrawal)).toBe(r.currency === 'USD' ? 3_500 : 93_500);
    await setMin(3_500);
  });

  it('refuses a withdrawal under it, says why, and holds nothing back', async () => {
    const before = (await accountSnapshot(pool, rich.account.id)).available;
    await expect(wd(rich, 3_000)).rejects.toMatchObject({ code: 'BELOW_MINIMUM', message: expect.stringContaining('The smallest withdrawal is US$35.00') });
    await expect(preview(rich, 1_000)).rejects.toMatchObject({ code: 'BELOW_MINIMUM' });
    expect((await accountSnapshot(pool, rich.account.id)).available).toBe(before);
  });

  it('allows exactly the smallest withdrawal, with the 2% charge on top', async () => {
    const p = await preview(rich, 3_500);
    expect(p.charges.total).toBe(70);
    const w = await wd(rich, 3_500);
    expect(w.status).not.toBe('REJECTED');
    const row = await one<{ fee_amount: string }>(pool, 'SELECT fee_amount FROM withdrawals WHERE id = $1', [w.id]);
    expect(Number(row!.fee_amount)).toBe(70);
  });

  it('never puts a customer\'s money out of reach: everything in an account can be taken out, whatever it holds', async () => {
    // US$30.00 is under the smallest withdrawal. A small amount is refused and the answer names the amount that takes everything.
    await expect(preview(small, 1_000)).rejects.toMatchObject({ code: 'BELOW_MINIMUM', message: expect.stringContaining('withdraw US$29.41') });
    const p = await preview(small, 2_941);
    expect(p.enough).toBe(true);
    expect(2_941 + p.charges.total).toBe(3_000); // the amount and its charge use the whole balance
    await wd(small, 2_941);
    expect((await accountSnapshot(pool, small.account.id)).available).toBe(0);
  });

  it('can be changed like any other limit, by one person and approved by another', async () => {
    const req = await withTx((tx) => createApprovalRequest(tx, { type: 'LIMIT_CHANGE', title: 'Change TIER2 limits (USD)', payload: { tier: 'TIER2', currency: 'USD', values: { minWithdrawal: 2_000 } } }, a, NO_CTX));
    await decideApproval(req.id, 'APPROVE', 'ok', b, NO_CTX);
    const row = await one<{ min_withdrawal: string }>(pool, `SELECT min_withdrawal FROM limit_policies WHERE tier = 'TIER2' AND currency = 'USD'`);
    expect(Number(row!.min_withdrawal)).toBe(2_000);
    await setMin(3_500);
  });

  describe('and the pricing review', () => {
    const withdrawalRow = async () => (await reviewPricing(pool)).fees.find((f) => f.code === 'WD_CASH')!;

    it('finds every withdrawal profitable once the smallest is at or above where 2% covers the cost', async () => {
      const row = await withdrawalRow();
      expect(row.breakEvenAmount).toBe(3_250);
      expect(row.smallestAmount).toBe(3_500);
      expect(row.status).toBe('PROFIT');
      expect(row.samples.every((s) => s.profit > 0)).toBe(true);
      expect(row.samples[0]!.amount).toBe(3_500); // nothing smaller can be taken, so nothing smaller is counted
    });

    it('flags withdrawals again, with what to do, if the smallest is set below it or removed', async () => {
      for (const min of [3_000, 0]) {
        await setMin(min);
        const row = await withdrawalRow();
        expect(row.status).toBe('LOSS');
        expect(row.note).toContain('Set the smallest withdrawal to at least US$32.50');
      }
      await setMin(3_250); // exactly the break-even size earns nothing and loses nothing
      expect((await withdrawalRow()).status).toBe('PROFIT');
      await setMin(3_500);
    });

    it('lists what the law makes free, as the cost it is', async () => {
      const review = await reviewPricing(pool);
      const deposits = review.fees.find((f) => f.code === 'DEPOSIT_FREE')!;
      expect(deposits.status).toBe('FREE_BY_LAW');
      expect(deposits.samples[0]!.cost).toBeGreaterThan(0);
      expect(review.fees.find((f) => f.code === 'BALANCE_FREE')!.status).toBe('FREE_BY_LAW');
      expect(review.findings.some((f) => f.level === 'WARN' && /Withdrawal fee/.test(f.text))).toBe(false);
    });
  });
});
