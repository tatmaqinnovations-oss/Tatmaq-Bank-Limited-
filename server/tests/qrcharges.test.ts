import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool, one, query } from '../src/db/pool';
import { Actor, NO_CTX } from '../src/types';
import { accountSnapshot } from '../src/services/ledger';
import { activateCard, approveCard, requestCard } from '../src/services/cards';
import { acceptMerchantTerms, acceptPayment, lookupCard, setCardPaymentsEnabled, setMerchant } from '../src/services/qrpay';
import { computeCharges, validateFeeConfig } from '../src/services/fees';
import { bootstrap, deposit, goLive, ledgerIsBalanced, makeCustomer, makeStaff, PIN, recordPaymentAuthorisation } from './helpers';

/** What a card payment costs each side, and where the money goes: the merchant's charge is Tatmaq's income, and any transfer tax is held for ZIMRA. */
describe('card payment charges', () => {
  let superAdmin: Actor, banker: Actor, finance: Actor;
  let payer: Awaited<ReturnType<typeof makeCustomer>>;
  let shop: Awaited<ReturnType<typeof makeCustomer>>;
  let code = '';
  let poor: Awaited<ReturnType<typeof makeCustomer>>;
  let poorCode = '';

  const pay = (amount: number) => acceptPayment({ code, amount, pin: PIN } as any, shop.actor, NO_CTX);
  const balance = async (accountId: number) => (await accountSnapshot(pool, accountId)).ledger;
  const ledgerNet = async (account: string) => Number((await one<{ n: string }>(pool, `SELECT COALESCE(SUM(l.credit - l.debit), 0) AS n FROM ledger_lines l JOIN ledger_accounts la ON la.id = l.ledger_account_id WHERE la.code = $1`, [account]))!.n);

  beforeAll(async () => {
    await bootstrap('SETUP');
    await query(pool, `INSERT INTO system_settings (key, value) VALUES ('registration.open','true'::jsonb) ON CONFLICT (key) DO UPDATE SET value = 'true'::jsonb`);
    superAdmin = await makeStaff('Super One', ['SUPER_ADMIN']);
    banker = await makeStaff('Banker', ['BANKING_ADMIN']);
    finance = await makeStaff('Finance', ['FINANCE_OFFICER']);
    payer = await makeCustomer('Tariro Mutasa', banker, { tier: 'TIER2' });
    shop = await makeCustomer('Chipo Moyo', banker, { tier: 'TIER2' });
    poor = await makeCustomer('Penniless Pat', banker, { tier: 'TIER2' });
    const card = await requestCard({ accountId: payer.account.id, type: 'PHYSICAL' }, payer.actor, NO_CTX);
    const card2 = await requestCard({ accountId: poor.account.id, type: 'PHYSICAL' }, poor.actor, NO_CTX);
    await approveCard(card.id, banker, NO_CTX);
    await approveCard(card2.id, banker, NO_CTX);
    code = (await one<any>(pool, 'SELECT public_code FROM cards WHERE id = $1', [card.id]))!.public_code;
    poorCode = (await one<any>(pool, 'SELECT public_code FROM cards WHERE id = $1', [card2.id]))!.public_code;
    await goLive();
    await deposit(payer, 90_000, banker, finance);
    await deposit(poor, 2_000, banker, finance); // US$20.00 exactly
    await activateCard(card.id, { last4: code.slice(-4), pin: PIN }, payer.actor, NO_CTX);
    await activateCard(card2.id, { last4: poorCode.slice(-4), pin: PIN }, poor.actor, NO_CTX);
    await recordPaymentAuthorisation();
    await setCardPaymentsEnabled(true, true, superAdmin, NO_CTX);
    await setMerchant(shop.customerId, true, 'Registered tuck shop', superAdmin, NO_CTX);
    await acceptMerchantTerms(PIN, shop.actor, NO_CTX);
  });
  afterAll(async () => {
    await pool.end();
  });

  it('quotes both sides before the PIN: the merchant\'s charge, the transfer tax, what the cardholder pays and what the merchant keeps', async () => {
    expect((await lookupCard(code, shop.actor, 1_250)).quote).toEqual({ amount: 1_250, fee: 19, levy: 0, total: 1_250, net: 1_231 });
    expect((await lookupCard(code, shop.actor, 500)).quote).toMatchObject({ fee: 0, net: 500 }); // US$5 or less is free
    expect((await lookupCard(code, shop.actor, 9_999)).quote).toMatchObject({ fee: 150, net: 9_849 }); // 1.5% of the payment, with no minimum
  });

  it('takes the charge from the merchant\'s side as Tatmaq income, and charges nothing on US$5', async () => {
    const start = { income: await ledgerNet('4210-USD'), payer: await balance(payer.account.id), shop: await balance(shop.account.id) };
    const free: any = await pay(500);
    expect(free).toMatchObject({ approved: true, fee: 0, net: 500, total: 500 });
    const out: any = await pay(5_000);
    expect(out).toMatchObject({ approved: true, amount: 5_000, fee: 75, levy: 0, net: 4_925, total: 5_000 });
    expect(await balance(payer.account.id)).toBe(start.payer - 500 - 5_000);
    expect(await balance(shop.account.id)).toBe(start.shop + 500 + 4_925);
    expect(await ledgerNet('4210-USD')).toBe(start.income + 75);
    const ledger = await ledgerIsBalanced();
    expect(ledger.debits).toBe(ledger.credits);
    expect(await one<any>(pool, 'SELECT fee_amount, levy_amount FROM transfers WHERE reference = $1', [out.reference])).toMatchObject({ fee_amount: 75, levy_amount: 0 });
  });

  it('holds the transfer tax for ZIMRA when it is switched on, and the cardholder pays it on top', async () => {
    const start = { income: await ledgerNet('4210-USD'), tax: await ledgerNet('2300-USD'), payer: await balance(payer.account.id), shop: await balance(shop.account.id) };
    await query(pool, `UPDATE levies SET enabled = TRUE WHERE code = 'IMTT' AND currency = 'USD'`);
    try {
      const out: any = await pay(2_000); // US$20.00: 1.5% merchant charge (30), 2% transfer tax (40)
      expect(out).toMatchObject({ approved: true, amount: 2_000, fee: 30, levy: 40, net: 1_970, total: 2_040 });
      expect(await balance(payer.account.id)).toBe(start.payer - 2_040);
      expect(await balance(shop.account.id)).toBe(start.shop + 1_970);
      expect(await ledgerNet('4210-USD')).toBe(start.income + 30);
      expect(await ledgerNet('2300-USD')).toBe(start.tax + 40);
      const ledger = await ledgerIsBalanced();
      expect(ledger.debits).toBe(ledger.credits);
      expect(await one<any>(pool, 'SELECT body FROM notifications WHERE user_id = $1 ORDER BY id DESC LIMIT 1', [payer.userId])).toMatchObject({ body: expect.stringContaining('plus US$0.40 transfer tax') });
      expect(await one<any>(pool, 'SELECT body FROM notifications WHERE user_id = $1 ORDER BY id DESC LIMIT 1', [shop.userId])).toMatchObject({ body: expect.stringContaining('US$19.70 received (US$20.00 less the US$0.30 merchant charge)') });
    } finally {
      await query(pool, `UPDATE levies SET enabled = FALSE WHERE code = 'IMTT' AND currency = 'USD'`);
    }
  });

  it('declines a payment the cardholder can cover only until the transfer tax is added, and moves nothing', async () => {
    const payPoor = (amount: number) => acceptPayment({ code: poorCode, amount, pin: PIN } as any, shop.actor, NO_CTX);
    await query(pool, `UPDATE levies SET enabled = TRUE WHERE code = 'IMTT' AND currency = 'USD'`);
    try {
      expect(await balance(poor.account.id)).toBe(2_000);
      expect(await payPoor(1_990)).toEqual({ approved: false, reason: 'Insufficient funds' }); // US$19.90 plus US$0.40 tax is more than the US$20.00 held
      expect(await balance(poor.account.id)).toBe(2_000);
    } finally {
      await query(pool, `UPDATE levies SET enabled = FALSE WHERE code = 'IMTT' AND currency = 'USD'`);
    }
    expect(await payPoor(1_990)).toMatchObject({ approved: true, levy: 0 }); // with no tax the same payment goes through
    expect(await balance(poor.account.id)).toBe(10);
  });

  it('never charges a person for moving money between their own accounts', async () => {
    await query(pool, `UPDATE levies SET enabled = TRUE WHERE code = 'IMTT' AND currency = 'USD'`);
    try {
      const own = await computeCharges(pool, { kind: 'TRANSFER', currency: 'USD', amount: 100_000, ownAccounts: true });
      expect(own).toMatchObject({ fees: 0, levies: 0, total: 0, lines: [] });
      const other = await computeCharges(pool, { kind: 'TRANSFER', currency: 'USD', amount: 100_000 });
      expect(other).toMatchObject({ fees: 1_000, levies: 2_000 }); // 1% capped at US$10, and 2% tax
    } finally {
      await query(pool, `UPDATE levies SET enabled = FALSE WHERE code = 'IMTT' AND currency = 'USD'`);
    }
  });

  it('holds the Reserve Bank\'s limits on a card payment charge: 1.5% at most, never more than US$20, no minimum, nothing on US$5', async () => {
    expect((await computeCharges(pool, { kind: 'QR_PAYMENT', currency: 'USD', amount: 5_000_000 })).fees).toBe(2_000); // 1.5% of US$50,000 would be US$750; the ceiling is US$20
    expect((await computeCharges(pool, { kind: 'QR_PAYMENT', currency: 'USD', amount: 500 })).fees).toBe(0);
    expect((await computeCharges(pool, { kind: 'QR_PAYMENT', currency: 'USD', amount: 501 })).fees).toBe(8); // 1.5% of US$5.01, with no minimum
    const row = await one<any>(pool, `SELECT * FROM fee_schedule WHERE code = 'QR_MERCHANT' AND currency = 'USD'`);
    await expect(validateFeeConfig(pool, { ...row, percent_bps: 200 })).rejects.toMatchObject({ code: 'RBZ_RULE' });
    await expect(validateFeeConfig(pool, { ...row, min_amount: 10 })).rejects.toMatchObject({ code: 'RBZ_RULE' });
    await expect(validateFeeConfig(pool, { ...row, max_amount: 5_000 })).rejects.toMatchObject({ code: 'RBZ_RULE' });
    await expect(validateFeeConfig(pool, { ...row, max_amount: null })).rejects.toMatchObject({ code: 'RBZ_RULE' });
    await expect(validateFeeConfig(pool, { ...row, calc: 'FLAT', flat_amount: 50 })).rejects.toMatchObject({ code: 'RBZ_RULE' });
    await expect(validateFeeConfig(pool, { ...row, exempt_amount_up_to: 100 })).rejects.toMatchObject({ code: 'RBZ_RULE' });
    await expect(validateFeeConfig(pool, row)).resolves.toBeUndefined();
  });
});
