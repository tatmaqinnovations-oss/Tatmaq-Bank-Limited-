import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool, one, query, withTx } from '../src/db/pool';
import { Actor, NO_CTX } from '../src/types';
import { setBusinessDate } from '../src/services/settings';
import { runEndOfDay } from '../src/services/eod';
import { interestDetail, interestMicro } from '../src/services/interest';
import { interestExplanation, saveProduct, validateProduct, type SavingsProductInput } from '../src/services/products';
import { openSavingsAccount } from '../src/services/savings';
import { requestWithdrawal } from '../src/services/withdrawals';
import { accountPeriodSummary } from '../src/services/statements';
import { bootstrap, deposit, makeCustomer, makeStaff, makeTransactionsFree, PIN } from './helpers';

let admin: Actor, officer: Actor, fin1: Actor;

const product = (over: Partial<SavingsProductInput>): SavingsProductInput => ({
  code: 'X-USD', name: 'Test product', category: 'SAVINGS', currency: 'USD', annualRateBps: 400, payoutFrequency: 'MONTHLY', minOpeningDeposit: 0, minBalance: 0, minBalanceForInterest: 0,
  termDays: null, earlyWithdrawalPenaltyBps: 0, withdrawalNoticeDays: 0, freeWithdrawalsPerMonth: null, active: true, ...over,
});

const eod = async (n: number) => { for (let i = 0; i < n; i++) await runEndOfDay(admin, NO_CTX); };
const accrualRows = (accountId: number) => query<any>(pool, 'SELECT * FROM interest_accruals WHERE account_id = $1 ORDER BY accrual_date', [accountId]);

describe('interest calculation methods', () => {
  beforeAll(async () => {
    await bootstrap();
    await makeTransactionsFree();
    await setBusinessDate(pool, '2027-01-20');
    admin = await makeStaff('Admin One', ['SUPER_ADMIN']);
    officer = await makeStaff('Officer Banking', ['BANKING_ADMIN']);
    fin1 = await makeStaff('Finance One', ['FINANCE_OFFICER']);
  });
  afterAll(async () => {
    await pool.end();
  });

  it('works out interest on the lowest balance of the month, once, on the last day', async () => {
    const productId = await withTx((tx) => saveProduct(tx, product({ code: 'SAV-MIN-USD', name: 'Steady Saver (USD)', interestMethod: 'MINIMUM_BALANCE' }), admin, NO_CTX));
    const mia = await makeCustomer('Mia Minimum', officer);
    await deposit(mia, 20_000, officer, fin1);
    const opened = await openSavingsAccount({ productId, fromAccountId: mia.account.id, amount: 8_000, pin: PIN }, mia.actor, NO_CTX);
    const acct = await one<any>(pool, 'SELECT id FROM accounts WHERE account_number = $1', [opened.accountNumber]);

    await eod(5); // 20 to 24 January at US$80.00
    await requestWithdrawal({ accountId: acct.id, amount: 3_000, method: 'MOBILE_MONEY', destination: { provider: 'EcoCash', number: '0771100001' }, pin: PIN }, mia.actor, NO_CTX); // down to US$50.00 on the 25th
    await eod(3); // 25 to 27 January at US$50.00; the business date is now 28 January

    // Mid-month nothing has accrued yet, but the customer can see where the month stands: lowest balance so far and what it would earn.
    expect(await accrualRows(acct.id)).toHaveLength(0);
    const mid = await interestDetail(pool, acct.id);
    expect(mid.method).toBe('MINIMUM_BALANCE');
    expect(mid.monthToDate).toMatchObject({ lowestBalance: 5_000, days: 9 });
    expect(mid.monthToDate!.indicativeInterest).toBe(Math.floor(interestMicro(5_000, 400, 9, 365) / 1_000_000)); // 4 cents so far

    await eod(3); // 28 to 30 January
    expect(await accrualRows(acct.id)).toHaveLength(0);
    await eod(1); // 31 January: month end
    const rows = await accrualRows(acct.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ accrual_date: '2027-01-31', status: 'ACCRUED', rate_bps: 400 });
    expect(Number(rows[0].balance_basis)).toBe(5_000); // the lowest balance, not the US$80.00 it started the month on
    expect(Number(rows[0].accrued_micro)).toBe(6_575_342); // 5,000 cents x 4% x 12 days / 365, truncated, in micro-cents
    expect(Number(rows[0].accrued_micro)).toBe(interestMicro(5_000, 400, 12, 365));

    // The books show the liability that month end created.
    const gl = await one<any>(pool, `SELECT credit FROM ledger_lines l JOIN journal_entries je ON je.id = l.entry_id JOIN ledger_accounts la ON la.id = l.ledger_account_id WHERE je.entry_type = 'INTEREST_ACCRUAL' AND je.business_date = '2027-01-31' AND la.code = '2200-USD'`);
    expect(Number(gl.credit)).toBe(6);

    // The customer's six figures for the month, from the same ledger as the statement.
    const sum = await accountPeriodSummary(pool, acct.id, '2027-01-01', '2027-01-31');
    expect(sum).toMatchObject({ openingBalance: 0, deposits: 8_000, withdrawals: 3_000, interestEarned: 0, charges: 0, closingBalance: 5_000 });
    expect(sum.breakdown).toEqual(expect.arrayContaining([{ kind: 'SAVINGS_FUNDING', moneyIn: 8_000, moneyOut: 0 }, { kind: 'WITHDRAWAL', moneyIn: 0, moneyOut: 3_000 }]));
  });

  it('honours a 360-day year when a product says so', async () => {
    const productId = await withTx((tx) => saveProduct(tx, product({ code: 'SAV-360-USD', name: 'Actual over 360 (USD)', dayCount: 360 }), admin, NO_CTX));
    const dan = await makeCustomer('Dan Daily', officer);
    await deposit(dan, 20_000, officer, fin1);
    const opened = await openSavingsAccount({ productId, fromAccountId: dan.account.id, amount: 9_000, pin: PIN }, dan.actor, NO_CTX);
    const acct = await one<any>(pool, 'SELECT id FROM accounts WHERE account_number = $1', [opened.accountNumber]);
    await eod(1);
    const [row] = await accrualRows(acct.id);
    expect(Number(row.accrued_micro)).toBe(1_000_000); // 9,000 cents x 4% / 360 is exactly one cent a day. Over 365 it would be 986,301 micro-cents
    expect(Number(row.accrued_micro)).toBeGreaterThan(interestMicro(9_000, 400, 1, 365));
  });

  it('only accepts combinations that make sense', () => {
    expect(() => validateProduct(product({ interestMethod: 'MINIMUM_BALANCE', category: 'FIXED_TERM', termDays: 90, payoutFrequency: 'AT_MATURITY', annualRateBps: 600 }))).toThrow(/lowest-balance/);
    expect(() => validateProduct(product({ interestMethod: 'MINIMUM_BALANCE', payoutFrequency: 'QUARTERLY' }))).toThrow(/lowest-balance/);
    expect(() => validateProduct(product({ interestMethod: 'NONE', annualRateBps: 400 }))).toThrow(/calculation method/);
    expect(() => validateProduct(product({ dayCount: 364 as 365 }))).toThrow(/360 or 365/);
    expect(() => validateProduct(product({ interestMethod: 'MINIMUM_BALANCE' }))).not.toThrow();
  });

  it('explains the calculation in plain words', () => {
    const base = { annualRateBps: 400, payoutFrequency: 'MONTHLY', minBalanceForInterest: 0, currency: 'USD' as const, category: 'SAVINGS' };
    expect(interestExplanation({ ...base, interestMethod: 'MINIMUM_BALANCE', dayCount: 365 })).toMatch(/lowest balance you held that month/);
    expect(interestExplanation({ ...base, interestMethod: 'DAILY_BALANCE', dayCount: 360 })).toMatch(/every day on your closing balance.*over 360/);
    expect(interestExplanation({ ...base, interestMethod: 'DAILY_BALANCE', dayCount: 365, minBalanceForInterest: 5_000 })).toMatch(/at least US\$50\.00/);
    expect(interestExplanation({ ...base, annualRateBps: 0, interestMethod: 'NONE', dayCount: 365 })).toBe('This account does not pay interest.');
  });
});
