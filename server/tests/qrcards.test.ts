import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import QRCode from 'qrcode';
import { pool, one, query } from '../src/db/pool';
import { createApp } from '../src/app';
import { NO_CTX, Actor } from '../src/types';
import { approveCard, activateCard, listCards, printCard, reportCardLost, requestCard, setCardFrozen, setCardLimits, staffView } from '../src/services/cards';
import { acceptMerchantTerms, acceptPayment, cardPaymentsStatus, lookupCard, maskName, merchantOverview, qrLimitsFor, setCardPaymentsEnabled, setMerchant } from '../src/services/qrpay';
import { accountSnapshot } from '../src/services/ledger';
import { RESERVED_PERMISSIONS, ROLES } from '../src/services/rbac';
import { cardAddress, formatCardCode, newCardCode, parseCardCode } from '../src/lib/cardcode';
import { TERMS_VERSION } from '../src/content/legal';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fitLine, renderQrCard } from '../src/services/pdf';
import { Client } from './client';
import { bootstrap, deposit, goLive, ledgerIsBalanced, makeCustomer, makeStaff, PIN, recordPaymentAuthorisation } from './helpers';

const pay = (code: string, amount: number, merchant: Actor, extra: Record<string, unknown> = {}) => acceptPayment({ code, amount, pin: PIN, ...extra } as any, merchant, NO_CTX);
const ledgerBalance = async (accountId: number) => (await accountSnapshot(pool, accountId)).ledger;
const resetPin = () => query(pool, 'UPDATE users SET pin_failed = 0, pin_locked_until = NULL');
const declined = (reason: string | RegExp) => ({ approved: false, reason: typeof reason === 'string' ? reason : expect.stringMatching(reason) });

afterAll(async () => {
  await pool.end();
});

describe('card codes', () => {
  it('are 12 characters from an alphabet with no look-alikes, and do not repeat', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 2000; i++) {
      const c = newCardCode();
      expect(c).toMatch(/^[0-9A-HJKMNP-TV-Z]{12}$/);
      seen.add(c);
    }
    expect(seen.size).toBe(2000);
  });

  it('are read back from whatever a person types or a scanner returns', () => {
    const code = '7K4M92XA3F5Q';
    expect(formatCardCode(code)).toBe('7K4M-92XA-3F5Q');
    for (const input of [code, '7k4m-92xa-3f5q', ' 7K4M 92XA 3F5Q ', cardAddress('https://bank.example', code), `${cardAddress('https://bank.example/', code)}?x=1`]) expect(parseCardCode(input)).toBe(code);
    // As on the printed card, O is read as zero and I or L as one.
    expect(parseCardCode('0O1IL0O1IL01')).toBe('001110011101');
    for (const bad of ['', 'ABC', '7K4M92XA3F5', '7K4M92XA3F5QZ', 'https://bank.example/other/7K4M92XA3F5Q', 'U'.repeat(12), null, undefined]) expect(parseCardCode(bad as any)).toBeNull();
  });

  it('are what the printed QR holds, and a QR can be built for them', () => {
    const address = cardAddress('https://bank.example', newCardCode());
    expect(QRCode.create(address, { errorCorrectionLevel: 'M' }).modules.size).toBeGreaterThan(20);
  });

  it('are masked, so a shopkeeper learns a first name and an initial and nothing more', () => {
    expect(maskName('Tariro Mutasa')).toBe('Tariro M.');
    expect(maskName('Chipo Elizabeth Moyo Ncube')).toBe('Chipo N.');
    expect(maskName('Madonna')).toBe('Madonna');
  });
});

describe('the printed card', () => {
  const measure = (t: string, size: number) => t.length * size * 0.6; // a fixed-width stand-in for the real font
  it('keeps a name that fits at full size', () => {
    expect(fitLine(measure, 'TARIRO MUTASA', 121, 10.5, 6.5)).toEqual({ size: 10.5, text: 'TARIRO MUTASA' });
  });
  it('shrinks a long name before it cuts anything', () => {
    const out = fitLine(measure, 'NOMUSA THANDIWE NCUBE', 121, 10.5, 6.5);
    expect(out.text).toBe('NOMUSA THANDIWE NCUBE');
    expect(out.size).toBeLessThan(10.5);
    expect(measure(out.text, out.size)).toBeLessThanOrEqual(121);
  });
  it('cuts a name that cannot fit even at the smallest size, and shows that it did', () => {
    const out = fitLine(measure, 'CHIPO-MUTAMBARA NOMUSA THANDIWE NCUBE-MOYO', 121, 10.5, 6.5);
    expect(out.size).toBe(6.5);
    expect(out.text.endsWith('…')).toBe(true);
    expect(measure(out.text, out.size)).toBeLessThanOrEqual(121);
    expect(out.text.startsWith('CHIPO-MUTAMBARA')).toBe(true);
  });

  const poppler = spawnSync('which', ['pdftotext']).status === 0;
  it.skipIf(!poppler)('puts even a very long holder name on one line of the card', async () => {
    const code = newCardCode();
    const pdf = await renderQrCard({ holderName: 'Nomusa Thandiwe Chipo-Mutambara Ncube-Moyo', code, expiryMonth: 11, expiryYear: 2030, reference: 'CRD-TEST-000001', address: cardAddress('https://bank.example', code), simulated: false });
    const file = path.join(os.tmpdir(), `tatmaq-card-${process.pid}.pdf`);
    fs.writeFileSync(file, pdf);
    const text = spawnSync('pdftotext', ['-layout', file, '-'], { encoding: 'utf8' }).stdout;
    fs.rmSync(file, { force: true });
    expect(text.split('\n').filter((l) => /NOMUSA/.test(l))).toHaveLength(1);
  });
});

describe('Tatmaq QR cards in live operation', () => {
  let superAdmin: Actor, banker: Actor, finance: Actor;
  let payer: Awaited<ReturnType<typeof makeCustomer>>;
  let shop: Awaited<ReturnType<typeof makeCustomer>>;
  let poor: Awaited<ReturnType<typeof makeCustomer>>;
  let physical: { id: number }, virtual: { id: number };
  let code = '';
  let virtualCode = '';

  const cardRow = (id: number) => one<any>(pool, 'SELECT * FROM cards WHERE id = $1', [id]);
  const qrToday = async () => Number((await one<{ n: string }>(pool, `SELECT COALESCE(SUM(amount), 0) AS n FROM transfers WHERE channel = 'QR_CARD' AND status = 'POSTED' AND card_id = $1`, [physical.id]))!.n);

  beforeAll(async () => {
    await bootstrap('SETUP');
    await query(pool, `INSERT INTO system_settings (key, value) VALUES ('registration.open','true'::jsonb) ON CONFLICT (key) DO UPDATE SET value = 'true'::jsonb`);
    superAdmin = await makeStaff('Super One', ['SUPER_ADMIN']);
    banker = await makeStaff('Banker', ['BANKING_ADMIN']);
    finance = await makeStaff('Finance', ['FINANCE_OFFICER']);
    payer = await makeCustomer('Tariro Mutasa', banker, { tier: 'TIER2' });
    shop = await makeCustomer('Chipo Moyo', banker, { tier: 'TIER2' });
    poor = await makeCustomer('Penniless Pat', banker, { tier: 'TIER2' });
  });

  describe('before launch', () => {
    it('lets a physical card be requested and approved ahead of opening day, with no fee and a code instead of a card number', async () => {
      physical = await requestCard({ accountId: payer.account.id, type: 'PHYSICAL' }, payer.actor, NO_CTX);
      expect(physical).toMatchObject({ status: 'REQUESTED' });
      await approveCard(physical.id, banker, NO_CTX);
      const row = await cardRow(physical.id);
      expect(row).toMatchObject({ status: 'ISSUED', network_label: 'TATMAQ_QR', fee_amount: 0 });
      code = row.public_code;
      expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{12}$/);
      expect(row.last4).toBe(code.slice(-4));
      expect(row.issuer_token).toBe(`tqc_${code}`);
    });

    it('prints a two-page card PDF, records who printed it and how often, and prints only physical cards', async () => {
      const first = await printCard(physical.id, 'https://bank.example', banker, NO_CTX);
      expect(first.buffer.subarray(0, 5).toString()).toBe('%PDF-');
      expect(first.filename).toBe(`tatmaq-card-${(await cardRow(physical.id)).reference}.pdf`);
      expect(first.buffer.toString('latin1').match(/\/Type \/Page\b/g)).toHaveLength(2);
      await printCard(physical.id, 'https://bank.example', banker, NO_CTX);
      expect(await cardRow(physical.id)).toMatchObject({ print_count: 2, printed_by: banker.userId });
      expect(await one(pool, `SELECT count(*) AS n FROM audit_logs WHERE action = 'CARD_PRINTED'`)).toMatchObject({ n: 2 });
    });

    it('issues a virtual card at once, free of charge while the ledger is locked, and will not print it', async () => {
      virtual = await requestCard({ accountId: payer.account.id, type: 'VIRTUAL' }, payer.actor, NO_CTX);
      expect(virtual).toMatchObject({ status: 'ACTIVE' });
      const row = await cardRow(virtual.id);
      expect(row).toMatchObject({ fee_amount: 0, network_label: 'TATMAQ_QR' });
      virtualCode = row.public_code;
      expect(virtualCode).not.toBe(code);
      await expect(printCard(virtual.id, 'https://bank.example', banker, NO_CTX)).rejects.toMatchObject({ code: 'NOT_PHYSICAL' });
    });

    it('activates with the last four characters of the code (any case) and the PIN, and not with the wrong ones', async () => {
      await expect(activateCard(physical.id, { last4: 'ZZZZ', pin: PIN }, payer.actor, NO_CTX)).rejects.toMatchObject({ code: 'BAD_CARD_DETAILS' });
      await activateCard(physical.id, { last4: code.slice(-4).toLowerCase(), pin: PIN }, payer.actor, NO_CTX);
      expect(await cardRow(physical.id)).toMatchObject({ status: 'ACTIVE' });
    });

    it('moves no money: a payment is refused while Tatmaq is in set-up', async () => {
      await expect(pay(code, 500, shop.actor)).rejects.toMatchObject({ code: 'MONEY_LOCKED', status: 423 });
      expect(await one(pool, 'SELECT count(*) AS n FROM journal_entries WHERE entry_type = $1', ['CARD_PAYMENT'])).toMatchObject({ n: 0 });
    });

    it('keeps the decision to allow QR payments, and who may take them, with Super Administrators', () => {
      expect(ROLES.BANKING_ADMIN!.permissions).not.toContain('cards.merchants');
      expect(ROLES.FINANCE_OFFICER!.permissions).not.toContain('cards.merchants');
      expect(RESERVED_PERMISSIONS).toContain('cards.merchants');
    });
  });

  describe('after go-live', () => {
    beforeAll(async () => {
      await goLive();
      await deposit(payer, 90_000, banker, finance); // US$900.00
      await deposit(poor, 2_000, banker, finance); // US$20.00
    });

    it('keeps QR payments off until a Super Administrator switches them on and confirms the licence position', async () => {
      await expect(pay(code, 500, shop.actor)).rejects.toMatchObject({ code: 'CARD_PAYMENTS_OFF', status: 403 });
      await expect(setCardPaymentsEnabled(true, false, superAdmin, NO_CTX)).rejects.toMatchObject({ code: 'CONFIRMATION_REQUIRED' });
      expect(await cardPaymentsStatus(pool)).toMatchObject({ enabled: false, open: false, mode: 'PRODUCTION' });
      // Confirming is not enough on its own: the Reserve Bank's authorisation of the card as a payment instrument must be on record too.
      await expect(setCardPaymentsEnabled(true, true, superAdmin, NO_CTX)).rejects.toMatchObject({ code: 'AUTHORISATION_MISSING' });
      await recordPaymentAuthorisation('RBZ/NPS/2026/0042');
      await setCardPaymentsEnabled(true, true, superAdmin, NO_CTX);
      expect(await cardPaymentsStatus(pool)).toMatchObject({ enabled: true, open: true });
      expect(await one<any>(pool, `SELECT summary FROM audit_logs WHERE action = 'CARD_PAYMENTS_ENABLED'`)).toMatchObject({ summary: expect.stringContaining('RBZ/NPS/2026/0042') });
    });

    it('lets only a customer a Super Administrator has approved accept payments', async () => {
      await expect(pay(code, 500, shop.actor)).rejects.toMatchObject({ code: 'NOT_A_MERCHANT' });
      await expect(lookupCard(code, shop.actor)).rejects.toMatchObject({ code: 'NOT_A_MERCHANT' });
      expect(await merchantOverview(shop.actor)).toMatchObject({ merchant: false });
      await setMerchant(shop.customerId, true, 'Registered tuck shop, Mbare', superAdmin, NO_CTX);
      // Approved is not the same as taking part: the Reserve Bank's guidelines say a merchant must acknowledge the terms first, never automatically.
      expect(await merchantOverview(shop.actor)).toMatchObject({ merchant: true, termsAccepted: false, open: false });
      await expect(lookupCard(code, shop.actor)).rejects.toMatchObject({ code: 'MERCHANT_TERMS_NEEDED' });
      await expect(pay(code, 500, shop.actor)).rejects.toMatchObject({ code: 'MERCHANT_TERMS_NEEDED' });
      await expect(acceptMerchantTerms('0000', shop.actor, NO_CTX)).rejects.toMatchObject({ code: 'BAD_PIN' });
      await resetPin();
      await expect(acceptMerchantTerms(PIN, payer.actor, NO_CTX)).rejects.toMatchObject({ code: 'NOT_A_MERCHANT' }); // only an approved merchant can accept
      await acceptMerchantTerms(PIN, shop.actor, NO_CTX);
      expect(await merchantOverview(shop.actor)).toMatchObject({ merchant: true, termsAccepted: true, open: true });
      expect(await one<any>(pool, 'SELECT merchant_enabled, merchant_enabled_by, merchant_terms_version, merchant_terms_hash FROM customers WHERE id = $1', [shop.customerId])).toMatchObject({ merchant_enabled: true, merchant_enabled_by: superAdmin.userId, merchant_terms_version: TERMS_VERSION, merchant_terms_hash: expect.stringMatching(/^[0-9a-f]{64}$/) });
      expect(await one<any>(pool, `SELECT summary FROM audit_logs WHERE action = 'MERCHANT_TERMS_ACCEPTED'`)).toMatchObject({ summary: expect.stringContaining(TERMS_VERSION) });
      // A new approval starts afresh, so the merchant confirms again.
      await setMerchant(shop.customerId, false, 'Stocktake closure', superAdmin, NO_CTX);
      await setMerchant(shop.customerId, true, 'Registered tuck shop, Mbare', superAdmin, NO_CTX);
      expect(await merchantOverview(shop.actor)).toMatchObject({ merchant: true, termsAccepted: false });
      await acceptMerchantTerms(PIN, shop.actor, NO_CTX);
    });

    it('tells a merchant who the cardholder is by first name and initial only, and nothing about a card that cannot be used', async () => {
      expect(await lookupCard(formatCardCode(code), shop.actor)).toEqual({ code, holder: 'Tariro M.', currency: 'USD', last4: code.slice(-4), quote: null });
      expect(await lookupCard(cardAddress('https://bank.example', code), shop.actor)).toMatchObject({ holder: 'Tariro M.' });
      for (const nope of [newCardCode(), 'not a code', '']) await expect(lookupCard(nope, shop.actor)).rejects.toMatchObject({ code: 'CARD_NOT_USABLE' });
    });

    it('takes a payment: the cardholder pays the merchant, the books balance, and both are told', async () => {
      const before = { payer: await ledgerBalance(payer.account.id), shop: await ledgerBalance(shop.account.id) };
      const out: any = await pay(code, 1_250, shop.actor, { reference: 'Receipt 0042' });
      // The merchant pays Tatmaq's 1.5% charge out of the payment: 19 cents on US$12.50. The cardholder pays exactly the amount.
      expect(out).toMatchObject({ approved: true, amount: 1_250, fee: 19, levy: 0, net: 1_231, total: 1_250, currency: 'USD', holder: 'Tariro M.', merchantName: 'Chipo Moyo' });
      expect(await ledgerBalance(payer.account.id)).toBe(before.payer - 1_250);
      expect(await ledgerBalance(shop.account.id)).toBe(before.shop + 1_231);
      const ledger = await ledgerIsBalanced();
      expect(ledger.debits).toBe(ledger.credits);
      expect(ledger.netSum).toBe(0);
      expect(await one<any>(pool, 'SELECT * FROM transfers WHERE reference = $1', [out.reference])).toMatchObject({ channel: 'QR_CARD', card_id: physical.id, amount: 1_250, narrative: 'Receipt 0042', authorised_with: 'PIN', initiated_by: shop.userId });
      expect(await one<any>(pool, `SELECT * FROM card_transactions WHERE card_id = $1 AND status = 'APPROVED'`, [physical.id])).toMatchObject({ kind: 'PURCHASE', merchant: 'Chipo Moyo', acceptor_customer_id: shop.customerId, amount: 1_250 });
      expect(await one(pool, `SELECT count(*) AS n FROM journal_entries WHERE entry_type = 'CARD_PAYMENT'`)).toMatchObject({ n: 1 });
      expect(await one<any>(pool, 'SELECT title FROM notifications WHERE user_id = $1 ORDER BY id DESC LIMIT 1', [payer.userId])).toMatchObject({ title: 'Card payment' });
      expect(await one<any>(pool, 'SELECT title FROM notifications WHERE user_id = $1 ORDER BY id DESC LIMIT 1', [shop.userId])).toMatchObject({ title: 'Card payment received' });
      expect(await one(pool, `SELECT count(*) AS n FROM audit_logs WHERE action = 'CARD_PAYMENT_POSTED'`)).toMatchObject({ n: 1 });
    });

    it('quotes both sides before the PIN: the merchant\'s charge, any transfer tax, what the cardholder pays and what the merchant keeps', async () => {
      expect((await lookupCard(code, shop.actor, 1_250)).quote).toEqual({ amount: 1_250, fee: 19, levy: 0, total: 1_250, net: 1_231 });
      expect((await lookupCard(code, shop.actor, 500)).quote).toMatchObject({ fee: 0, net: 500 }); // US$5 or less is free
      expect((await lookupCard(code, shop.actor, 9_999)).quote).toMatchObject({ fee: 150, net: 9_849 }); // 1.5%, and never a minimum
    });

    it("shows the merchant today's takings and recent payments", async () => {
      const o: any = await merchantOverview(shop.actor);
      expect(o.today).toEqual([{ currency: 'USD', count: 1, total: 1_250, fees: 19, net: 1_231 }]);
      expect(o.recent[0]).toMatchObject({ status: 'APPROVED', amount: 1_250, holder: 'Tariro M.' });
      expect(o.accounts.map((a: any) => a.id)).toContain(shop.account.id);
    });

    it('declines a wrong PIN, says how many tries are left, locks the PIN after three, and never moves money', async () => {
      const start = await ledgerBalance(payer.account.id);
      await expect(pay(code, 500, shop.actor, { pin: '1111' })).rejects.toMatchObject({ code: 'BAD_PIN', message: expect.stringContaining('2 attempts left') });
      await expect(pay(code, 500, shop.actor, { pin: '1111' })).rejects.toMatchObject({ code: 'BAD_PIN' });
      await expect(pay(code, 500, shop.actor, { pin: '1111' })).rejects.toMatchObject({ status: 429 });
      await expect(pay(code, 500, shop.actor)).rejects.toMatchObject({ status: 429 }); // even the right PIN, while locked
      expect(await ledgerBalance(payer.account.id)).toBe(start);
      expect(await one(pool, `SELECT count(*) AS n FROM card_transactions WHERE decline_reason IN ('Wrong PIN', 'PIN locked')`)).toMatchObject({ n: 4 });
      await resetPin();
    });

    it('keeps each payment below the amount that would need a one-time code', async () => {
      expect(await qrLimitsFor(pool, { kyc_tier: 'TIER2', type: 'INDIVIDUAL' }, 'USD')).toEqual({ perPayment: 9_999, dailyDefault: 20_000 });
      expect(await pay(code, 10_000, shop.actor)).toMatchObject(declined(/limit for a QR payment/));
      expect(await pay(code, 9_999, shop.actor)).toMatchObject({ approved: true });
      expect(await qrToday()).toBe(11_249);
    });

    it('applies a daily cap to the card until its owner changes it', async () => {
      expect(await pay(code, 9_999, shop.actor)).toMatchObject(declined('Over the daily limit for this card')); // 11,249 + 9,999 would pass the 20,000 default
      expect(await pay(code, 8_751, shop.actor)).toMatchObject({ approved: true }); // exactly 20,000: allowed
      expect(await pay(code, 1, shop.actor)).toMatchObject(declined('Over the daily limit for this card'));
      expect(await qrToday()).toBe(20_000);
    });

    it("lets the owner raise the card's cap, but never past the limits on their account, and tells them when a payment was refused for that", async () => {
      await setCardLimits(physical.id, { dailyPurchase: 100_000, dailyAtm: null, onlineEnabled: true }, payer.actor, NO_CTX);
      for (let i = 0; i < 3; i++) expect(await pay(code, 9_999, shop.actor)).toMatchObject({ approved: true }); // 49,997 in all
      expect(await pay(code, 9_999, shop.actor)).toMatchObject(declined('Over a limit on the cardholder’s account')); // a TIER2 account may send 50,000 a day
      expect(await one<any>(pool, `SELECT title FROM notifications WHERE user_id = $1 AND title = 'Card payment declined'`, [payer.userId])).toBeTruthy();
      expect(await qrToday()).toBe(49_997);
    });

    it('declines when the cardholder cannot afford it', async () => {
      const lowCard = await requestCard({ accountId: poor.account.id, type: 'VIRTUAL' }, poor.actor, NO_CTX);
      const lowCode = (await cardRow(lowCard.id)).public_code;
      const have = await ledgerBalance(poor.account.id);
      expect(have).toBeLessThan(9_999);
      expect(await pay(lowCode, have + 1, shop.actor)).toMatchObject(declined('Insufficient funds'));
    });

    it('refuses a frozen, lost or expired card, at the lookup and at the payment, and recovers when unfrozen', async () => {
      await setCardFrozen(physical.id, true, payer.actor, NO_CTX);
      await expect(lookupCard(code, shop.actor)).rejects.toMatchObject({ code: 'CARD_NOT_USABLE' });
      expect(await pay(code, 100, shop.actor)).toMatchObject(declined('This card cannot be used'));
      await setCardFrozen(physical.id, false, payer.actor, NO_CTX);
      expect(await lookupCard(code, shop.actor)).toMatchObject({ holder: 'Tariro M.' });

      await reportCardLost(virtual.id, false, payer.actor, NO_CTX);
      await expect(lookupCard(virtualCode, shop.actor)).rejects.toMatchObject({ code: 'CARD_NOT_USABLE' });
      expect(await pay(virtualCode, 100, shop.actor)).toMatchObject(declined('This card cannot be used'));

      await query(pool, 'UPDATE cards SET expiry_month = 1, expiry_year = 2020 WHERE id = $1', [physical.id]);
      await expect(lookupCard(code, shop.actor)).rejects.toMatchObject({ code: 'CARD_NOT_USABLE' });
      expect(await pay(code, 100, shop.actor)).toMatchObject(declined('This card cannot be used'));
      const nextYear = new Date().getUTCFullYear() + 3;
      await query(pool, 'UPDATE cards SET expiry_month = 12, expiry_year = $2 WHERE id = $1', [physical.id, nextYear]);
      expect(await lookupCard(code, shop.actor)).toMatchObject({ holder: 'Tariro M.' });
    });

    it('refuses to let a card pay its own account holder, or a merchant that cannot receive in its currency', async () => {
      await setMerchant(payer.customerId, true, 'Also trades', superAdmin, NO_CTX);
      await acceptMerchantTerms(PIN, payer.actor, NO_CTX);
      expect(await pay(code, 100, payer.actor)).toMatchObject(declined('A card cannot pay its own account holder'));
      await setMerchant(payer.customerId, false, 'Stopped trading', superAdmin, NO_CTX);

      const zed = await makeCustomer('Zed Zimdollar', banker, { tier: 'TIER2', currencies: ['ZWG'] });
      await deposit(zed, 500_000, banker, finance);
      const zedCard = await requestCard({ accountId: zed.account.id, type: 'VIRTUAL' }, zed.actor, NO_CTX);
      const zedCode = (await cardRow(zedCard.id)).public_code;
      expect(await pay(zedCode, 100, shop.actor)).toMatchObject(declined(/no ZWG account/));
    });

    it('stops a merchant who is switched off, and stops everyone when the facility is switched off', async () => {
      await setMerchant(shop.customerId, false, 'Closed their shop', superAdmin, NO_CTX);
      await expect(pay(code, 100, shop.actor)).rejects.toMatchObject({ code: 'NOT_A_MERCHANT' });
      expect(await one<any>(pool, `SELECT summary FROM audit_logs WHERE action = 'MERCHANT_DISABLED' ORDER BY id DESC LIMIT 1`)).toMatchObject({ summary: expect.stringContaining('Closed their shop') });
      await setMerchant(shop.customerId, true, 'Reopened', superAdmin, NO_CTX);
      await acceptMerchantTerms(PIN, shop.actor, NO_CTX);
      await setCardPaymentsEnabled(false, false, superAdmin, NO_CTX);
      await expect(pay(code, 100, shop.actor)).rejects.toMatchObject({ code: 'CARD_PAYMENTS_OFF' });
      await setCardPaymentsEnabled(true, true, superAdmin, NO_CTX);
    });

    it('checks what it is given: an amount, a code, a card that exists', async () => {
      await expect(pay(code, 0, shop.actor)).rejects.toMatchObject({ code: 'BAD_AMOUNT' });
      await expect(pay(code, 12.5, shop.actor)).rejects.toMatchObject({ code: 'BAD_AMOUNT' });
      await expect(pay('garbage', 100, shop.actor)).rejects.toMatchObject({ code: 'BAD_CARD_CODE' });
      await expect(pay(newCardCode(), 100, shop.actor)).rejects.toMatchObject({ code: 'CARD_NOT_USABLE' });
    });

    it("keeps the whole card code from staff, while the cardholder's own view has it", async () => {
      const cards = await listCards(pool, { customerId: payer.customerId });
      expect(cards[0]!.publicCode).toMatch(/^[0-9A-HJKMNP-TV-Z]{12}$/);
      for (const c of cards.map(staffView)) expect('publicCode' in c).toBe(false);
    });

    it('leaves the books balanced after everything above', async () => {
      const ledger = await ledgerIsBalanced();
      expect(ledger.debits).toBe(ledger.credits);
      expect(ledger.netSum).toBe(0);
    });
  });
});

describe('Tatmaq QR cards over HTTP (simulation)', () => {
  let server: Server;
  let base: string;
  let superAdmin: Actor, banker: Actor, finance: Actor;
  let payer: Awaited<ReturnType<typeof makeCustomer>>;
  let shop: Awaited<ReturnType<typeof makeCustomer>>;
  let code = '';
  let physicalId = 0;
  const emailOf = async (userId: number) => (await one<{ email: string }>(pool, 'SELECT email FROM users WHERE id = $1', [userId]))!.email;

  beforeAll(async () => {
    await bootstrap();
    superAdmin = await makeStaff('Admin Http', ['SUPER_ADMIN']);
    banker = await makeStaff('Banker Http', ['BANKING_ADMIN']);
    finance = await makeStaff('Finance Http', ['FINANCE_OFFICER']);
    payer = await makeCustomer('Pay Er', banker, { tier: 'TIER2' });
    shop = await makeCustomer('Shop Keeper', banker, { tier: 'TIER2' });
    await deposit(payer, 50_000, banker, finance);
    const card = await requestCard({ accountId: payer.account.id, type: 'VIRTUAL' }, payer.actor, NO_CTX);
    code = (await one<any>(pool, 'SELECT public_code FROM cards WHERE id = $1', [card.id]))!.public_code;
    const phys = await requestCard({ accountId: payer.account.id, type: 'PHYSICAL' }, payer.actor, NO_CTX);
    await approveCard(phys.id, banker, NO_CTX);
    physicalId = phys.id;
    await setMerchant(shop.customerId, true, 'Test shop', superAdmin, NO_CTX);
    await acceptMerchantTerms(PIN, shop.actor, NO_CTX);
    server = createApp().listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await new Promise((r) => server.close(r));
  });

  it('refuses anonymous callers and customers who are not merchants', async () => {
    expect((await new Client(base).call('POST', '/api/me/qr/lookup', { code })).status).toBe(401);
    const c = new Client(base);
    await c.signIn(await emailOf(payer.userId), payer.userId);
    expect((await c.call('GET', '/api/me/merchant')).data).toMatchObject({ merchant: false });
    expect((await c.call('POST', '/api/me/qr/lookup', { code })).status).toBe(403);
  });

  it('lets a merchant look a card up by the address in its QR and take a payment once, however often the request is repeated', async () => {
    const c = new Client(base);
    await c.signIn(await emailOf(shop.userId), shop.userId);
    expect((await c.call('GET', '/api/me/merchant')).data).toMatchObject({ merchant: true, open: true });
    const look = await c.call('POST', '/api/me/qr/lookup', { code: cardAddress('https://bank.example', code) });
    expect(look.data).toMatchObject({ holder: 'Pay E.', currency: 'USD' });

    const body = { code, amount: 2_500, pin: PIN, reference: 'Bread and milk' };
    expect((await c.call('POST', '/api/me/qr/pay', body)).status).toBe(400); // an Idempotency-Key is required
    const before = await ledgerBalance(payer.account.id);
    const key = crypto.randomUUID();
    const first = await c.call('POST', '/api/me/qr/pay', body, { idem: key });
    expect(first.status).toBe(200);
    expect(first.data).toMatchObject({ approved: true, amount: 2_500 });
    const again = await c.call('POST', '/api/me/qr/pay', body, { idem: key });
    expect(again.headers.get('idempotent-replay')).toBe('true');
    expect(again.data).toEqual(first.data);
    expect(await ledgerBalance(payer.account.id)).toBe(before - 2_500); // charged once
    const wrong = await c.call('POST', '/api/me/qr/pay', { ...body, pin: '1111' }, { idem: crypto.randomUUID() });
    expect(wrong.status).toBe(401);
    expect(wrong.data.error.code).toBe('BAD_PIN');
    await query(pool, 'UPDATE users SET pin_failed = 0, pin_locked_until = NULL');
  });

  it("gives the cardholder the card's code and what a QR payment can be, and gives staff neither the code nor the means to pay", async () => {
    const c = new Client(base);
    await c.signIn(await emailOf(payer.userId), payer.userId);
    const cards = (await c.call('GET', '/api/me/cards')).data.cards;
    expect(cards.find((x: any) => x.cardType === 'VIRTUAL')).toMatchObject({ publicCode: code, qrLimits: { perPayment: 9_999, dailyDefault: 20_000 } });

    const staff = new Client(base);
    await staff.signIn(await emailOf(banker.userId), banker.userId);
    const list = (await staff.call('GET', '/api/admin/cards?status=ISSUED')).data.cards;
    expect(list.length).toBeGreaterThan(0);
    for (const x of list) expect(x).not.toHaveProperty('publicCode');
  });

  it('prints a card for staff with the right permission, and only physical ones', async () => {
    const staff = new Client(base);
    await staff.signIn(await emailOf(banker.userId), banker.userId);
    const pdf = await staff.call('GET', `/api/admin/cards/${physicalId}/print`);
    expect(pdf.status).toBe(200);
    expect(pdf.headers.get('content-type')).toContain('application/pdf');
    expect((pdf.data as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
    const virtualId = (await one<any>(pool, `SELECT id FROM cards WHERE card_type = 'VIRTUAL'`))!.id;
    expect((await staff.call('GET', `/api/admin/cards/${virtualId}/print`)).status).toBe(409);
  });

  it('reserves the merchant decision and the QR payments switch for Super Administrators', async () => {
    const banking = new Client(base);
    await banking.signIn(await emailOf(banker.userId), banker.userId);
    expect((await banking.call('POST', `/api/admin/customers/${payer.customerId}/merchant`, { enabled: true, reason: 'Trying it on' })).status).toBe(403);
    expect((await banking.call('POST', '/api/admin/card-payments', { enabled: true, confirmed: true })).status).toBe(403);

    const sup = new Client(base);
    await sup.signIn(await emailOf(superAdmin.userId), superAdmin.userId);
    expect((await sup.call('POST', `/api/admin/customers/${payer.customerId}/merchant`, { enabled: true, reason: 'Trades from home' })).status).toBe(200);
    expect((await sup.call('POST', `/api/admin/customers/${payer.customerId}/merchant`, { enabled: false })).status).toBe(422); // a reason is required
    const sw = await sup.call('POST', '/api/admin/card-payments', { enabled: true, confirmed: true });
    expect(sw.status).toBe(200);
    expect(sw.data).toMatchObject({ enabled: true });
  });
  it('enrols nobody automatically: a card is requested by the customer, who confirms the card terms, and the terms are kept with the card', async () => {
    const c = new Client(base);
    await c.signIn(await emailOf(payer.userId), payer.userId);
    const without = await c.call('POST', '/api/me/cards', { accountId: payer.account.id, type: 'VIRTUAL' }, { idem: crypto.randomUUID() });
    expect(without.status).toBe(422);
    expect(JSON.stringify(without.data)).toMatch(/confirm that you have read the card terms/);
    const asked = await c.call('POST', '/api/me/cards', { accountId: payer.account.id, type: 'VIRTUAL', acceptedTerms: true }, { idem: crypto.randomUUID() });
    expect(asked.status).toBe(201);
    expect(await one<any>(pool, 'SELECT terms_version, terms_hash, terms_accepted_at FROM cards WHERE id = $1', [asked.data.id])).toMatchObject({ terms_version: TERMS_VERSION, terms_hash: expect.stringMatching(/^[0-9a-f]{64}$/), terms_accepted_at: expect.anything() });
    expect(await one<any>(pool, `SELECT summary FROM audit_logs WHERE action = 'CARD_REQUESTED' ORDER BY id DESC LIMIT 1`)).toMatchObject({ summary: expect.stringContaining(`card terms ${TERMS_VERSION} accepted`) });
  });

  it('lets a merchant confirm the merchant terms with their PIN, and not before they are approved', async () => {
    const nobody = await makeCustomer('No Body', banker, { tier: 'TIER2' }); // a customer who was never approved as a merchant
    const outsider = new Client(base);
    await outsider.signIn(await emailOf(nobody.userId), nobody.userId);
    expect((await outsider.call('POST', '/api/me/merchant/accept', { pin: PIN })).status).toBe(403);
    await setMerchant(shop.customerId, false, 'Reset for the test', superAdmin, NO_CTX);
    await setMerchant(shop.customerId, true, 'Approved again', superAdmin, NO_CTX);
    const c = new Client(base);
    await c.signIn(await emailOf(shop.userId), shop.userId);
    expect((await c.call('GET', '/api/me/merchant')).data).toMatchObject({ merchant: true, termsAccepted: false, open: false });
    expect((await c.call('POST', '/api/me/qr/lookup', { code })).data.error.code).toBe('MERCHANT_TERMS_NEEDED');
    expect((await c.call('POST', '/api/me/merchant/accept', { pin: '1111' })).status).toBe(401);
    await resetPin();
    const ok = await c.call('POST', '/api/me/merchant/accept', { pin: PIN });
    expect(ok.status).toBe(200);
    expect(ok.data).toMatchObject({ accepted: true, version: TERMS_VERSION });
    expect((await c.call('GET', '/api/me/merchant')).data).toMatchObject({ merchant: true, termsAccepted: true, open: true });
  });
});
